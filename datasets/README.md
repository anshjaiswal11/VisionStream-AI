# Review traffic data locally

Use only recordings and photos you have permission to process. Run commands from the repository root with the [training environment](../README.md#computer-vision-work). The training data, original videos and review exports stay outside version control.

## Create a proposal queue

```sh
A=services/cv-inference/training/annotate.py
python "$A" extract frontend/public/central.mp4 --session central --out datasets/frames26 --rate 4
python "$A" extract frontend/public/highway.mp4 --session highway --out datasets/frames26 --rate 4
python "$A" prepare datasets/frames26 --traffic --out datasets/review26 --limit 150
```

Extraction writes a new CSV per session with the filename, source video, frame index and seconds. It refuses a reused session. Use the same group for clips from the same camera when preparing the final source list. For still images pass `--session camera1`. The legacy `python services/cv-inference/training/annotate.py prepare datasets/raw` keeps its full class list, hash names and existing label files in `datasets/review/labels`. Use a fresh directory if changing model or class order.

The two included clips yielded 95 and 72 frames. Sampling the ordered list evenly yielded **150 pending images** (86 intersection and 64 highway). Of those, 139 had no proposal or at least one score below 0.55. No corrupt or exact duplicate inputs were reported for the sampled queue. Zero images have human sign-off. Two recordings cannot support three independent splits. Add at least one more independent source and aim for 1,000–3,000 diverse, reviewed images spanning lighting, distance, occlusion and genuine negatives.

## Correct boxes and import decisions

1. Use a local CVAT installation. Define labels in `classes.txt` order, car 0, bus 1, truck 2, motorcycle 3. Create a task with `images/*.png`. For YOLO 1.1 import, copy `classes.txt` to `obj.names`, put copies of `proposals/*.txt` in `obj_train_data/` with matching image stems, and include the training file list and `obj.data`. A CVAT YOLO export from the task provides the template. Keep private media on your computer.
2. Check **every** image. Draw a tight rectangle around the visible vehicle, correct the class, remove duplicates and false detections, add missed vehicles and flag ambiguous cases for another pass. Never treat a missing detection as a negative without viewing the frame.
3. Export YOLO detection annotations into a separate `datasets/manual/labels` directory. Keep one file per reviewed stem. Use rows `class_id center_x center_y width height` normalized to the original image. Copy the exported class list to `datasets/manual/classes.txt`. Save a zero-byte label only for a confirmed negative. Make `datasets/manual/decisions.csv` with header `id,decision` and one stem without extension per row followed by `,reviewed` or `,negative`. Omit unresolved images.
4. Import into a **new** directory. The output review manifest preserves pending records and counts changed text rows as removals and additions. Review the result visually. Use a real reviewed stem for `ID` below.

```sh
A=services/cv-inference/training/annotate.py
python "$A" review datasets/review26 --corrections datasets/manual --out datasets/approved
ID=$(sed -n '2s/,.*//p' datasets/manual/decisions.csv)
python "$A" compare datasets/review26 --corrections datasets/approved --id "$ID" --out runs/review.png
python "$A" split datasets/approved --out datasets/traffic --seed 42
python "$A" audit datasets/traffic
```

The comparison command requires an existing output parent. A second review uses another output directory. Never edit proposals to simulate review. No human comparison is included yet.

## Import another YOLO collection

Supply `images/` and `labels/` with unique matching stems, `classes.txt` in the original zero-based order and `sources.csv` with `id,session,status`. Use `dataset` for provider annotations or `reviewed` for completed human work. Optional column `split` must specify train, val or test consistently across all groups. When official splits exist, preserve them. Otherwise the splitter shuffles sorted groups with seed 42, targets 70/20/10 by group and requires at least three groups. It remaps only supported labels by name. Add augmentation during training only.

```sh
python services/cv-inference/training/annotate.py split datasets/local --out datasets/traffic
python services/cv-inference/training/annotate.py audit datasets/traffic
```

Existing train/val-only datasets still support `python services/cv-inference/training/annotate.py audit datasets/review` with `images/{train,val}` and `labels/{train,val}`. Include test for evaluation. Audit checks decode, row format, finite values, bounds, duplicates, pairs, class IDs, empty labels, manifest coverage and session leakage when a manifest exists. Look at `audit.json` for errors and potential near duplicates (64-bit difference hash distance ≤4). Inspect flagged pairs, group or exclude related images and rebuild from the source list. Similarity is a warning, not proof. A clean audit creates portable `data.yaml` or `audited.yaml` if a different configuration already exists. The manifest and fingerprint identify the evaluated split.

## Reproduce the public pilot

[COCO terms](https://cocodataset.org/dataset/termsofuse.htm) cover annotations under CC BY 4.0. Images have individual licenses. This converter filters the 2017 validation metadata to [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/) vehicle photos, saves Flickr attribution links and licenses in `sources.csv` and omits target crowd annotations by excluding those images. Keep original author/source credits with any redistribution. The repository contains identifiers, metrics and plots only. This vehicle subset includes varied scenes and is not a camera-specific traffic benchmark.

```sh
mkdir -p datasets
curl -fL --retry 3 https://s3.amazonaws.com/images.cocodataset.org/annotations/annotations_trainval2017.zip -o datasets/annotations.zip
unzip datasets/annotations.zip annotations/instances_val2017.json -d datasets
python services/cv-inference/training/coco_vehicles.py datasets/annotations/instances_val2017.json datasets/vehicle-raw
python services/cv-inference/training/annotate.py split datasets/vehicle-raw --out datasets/pilot26 --seed 42
python services/cv-inference/training/annotate.py audit datasets/pilot26
```

140 eligible images remained after the license and crowd filters. Each still photo ID is a group. Camera and photographer independence cannot be established. This internal split is separate from official COCO evaluation. The provider labels are the sole training targets. See the [audit](../docs/evidence/pilot-audit.json), [split manifest](../docs/evidence/pilot-split.json) and [training commands](../docs/traffic-experiment.md).
