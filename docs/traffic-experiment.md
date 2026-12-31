# Vehicle detection experiment

**Decision.** Retain pretrained YOLO11n FP32 on ONNX Runtime at four threads. Neither the four-class checkpoint nor static INT8 met the [validation criteria](experiment-policy.md). The best CPU time in this sweep came from the existing four-thread setting. No deployed graph, replay JSON or saved prediction was replaced.

## Data and training

The [public import](../datasets/README.md#reproduce-the-public-pilot) uses COCO val2017 annotations. We used only vehicle-positive CC BY 2.0 photos without target crowd boxes. This left 140 photos. Grouping by photo ID prevents exact photo reuse but cannot establish independence of camera or photographer. The underlying model was developed on COCO. Selection bias, possible overlap with earlier development and scarce examples limit generalization. This is a small four-class experiment. It does not measure accuracy on the dashboard videos.

| Split | Images | Cars | Buses | Trucks | Motorcycles |
| --- | ---: | ---: | ---: | ---: | ---: |
| Train | 98 | 235 | 23 | 56 | 42 |
| Validation | 28 | 64 | 12 | 14 | 5 |
| Test | 14 | 36 | 5 | 1 | 9 |

The [audit](evidence/pilot-audit.json) and [manifest](evidence/pilot-split.json) use seed 42. There were no missing pairs, detected duplicates or empty labels. A separate [COCO8 smoke run](evidence/smoke.json) reproduced the [historical check](model-evaluation.md). Its four validation images are excluded from these metrics.

The [traffic preset](../services/cv-inference/training/traffic.yaml) starts from YOLO11n at 640 px, batch 4, frozen first ten layers to limit retraining on scarce data, zero loader workers and no AMP. Patience 6 stopped the 30-epoch budget after epoch 7. Training took 307.13 s on CPU and 312.29 s including trainer validation and export. Only training uses augmentation. The trainer's own validation uses Ultralytics defaults. Use the common evaluator below to compare artifacts. [Config, versions and hashes](evidence/experiment.json) · [Curves](evidence/results.svg) · [Epoch CSV](evidence/results.csv)

## Comparison

| Artifact | Validation AP50–95 | Test AP50 | Test AP50–95 | Precision | Recall | Test evidence |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Pretrained ONNX | .4414 | .6105 | .4142 | .8846 | .4510 | [PR](evidence/test-0-pr.png) · [matrix](evidence/test-0-confusion.png) · [errors](evidence/test-0-errors.json) |
| Fine-tuned ONNX | .4028 | .5275 | .3543 | .4231 | .6471 | [PR](evidence/test-1-pr.png) · [matrix](evidence/test-1-confusion.png) · [errors](evidence/test-1-errors.json) |
| Pretrained INT8 | .4229 | .6092 | .3845 | .8462 | .4314 | [PR](evidence/test-2-pr.png) · [matrix](evidence/test-2-confusion.png) · [errors](evidence/test-2-errors.json) |
| Pretrained PyTorch | .4414 | .6105 | .4142 | .8846 | .4510 | [PR](evidence/test-3-pr.png) · [matrix](evidence/test-3-confusion.png) · [errors](evidence/test-3-errors.json) |

[Validation JSON](evidence/validation.json) and [test JSON](evidence/test.json) include image IDs, hashes, per-class AP and confusion counts. The evaluator remaps by name, uses the same 640 px letterbox, class-aware NMS at 0.45 IoU and a 100-box detector cap before filtering to vehicle classes. COCOeval uses scores from 0.001. Operating precision and recall use a separate greedy, score-ordered IoU ≥0.50 match at confidence ≥0.35. Error files index car, bus, truck, motorcycle as 0–3 and use -1 for background. PR plots use IoU 0.50.

Fine-tuning improved recall on this split but added 36 unmatched car predictions versus two for pretrained FP32. On photo 000000078823 the candidate assigned truck to a car at score 0.7944. Neither model detected the single test truck correctly at the operating point. This is too little evidence for a class-wide conclusion. INT8 lost 0.0185 validation AP, exceeding the allowed loss of 0.01. Test results did not drive selection.

## Reproduction on Linux

Run from a fresh checkout in the [training environment](../README.md#computer-vision-work). Install the CPU build of PyTorch for these timings. For Colab, use the [notebook](../notebooks/traffic.ipynb) and its GPU check. Keep an interrupted run's `last.pt` and use `--resume runs/traffic/traffic/weights/last.pt` only for that run. Choose fresh output paths for repeats.

```sh
CV=services/cv-inference
T=$CV/training
P=$CV/models/yolo11n.pt
O=$CV/models/yolo11n.onnx
D=datasets/pilot26
W=runs/traffic/traffic/weights
mkdir -p datasets runs "$CV/models"
curl -fL https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11n.pt -o "$P"
echo "0ebbc80d4a7680d14987a577cd21342b65ecfd94632bd9a8da63ae6417644ee1  $P" | sha256sum -c -
curl -fL https://github.com/ultralytics/assets/releases/download/v0.0.0/coco8.zip -o datasets/coco8.zip
unzip datasets/coco8.zip -d datasets
python "$T/train.py" --out runs/smoke26
# Complete the public import or reviewed split in datasets/README.md before proceeding.
python "$T/annotate.py" audit "$D"
python "$T/train.py" --config "$T/traffic.yaml"
python "$CV/export.py" --model "$P" --check "$O" --images tests/traffic.jpg --report runs/baseline-parity.json
python "$CV/export.py" --model "$W/best.pt" --check "$W/best.onnx" --images $(find "$D/images/val" -name '*.jpg' | sort | head -3) --report runs/traffic-parity.json
python "$CV/quantize.py" "$O" "$D" runs/int8-26.onnx --limit 32
python "$T/evaluate.py" "$D" --models "$O" "$W/best.onnx" runs/int8-26.onnx "$P" --split val --out runs/val26 --threads 4
# Lock the decision on validation before this final comparison.
python "$T/evaluate.py" "$D" --models "$O" "$W/best.onnx" runs/int8-26.onnx "$P" --split test --out runs/test26 --threads 4
```

The training command automatically exports static FP32 opset 17. To create an additional export use `python "$CV/export.py" --model "$W/best.pt" --out runs/export/vehicles.onnx`. Export checks fixed shapes, names and raw predictions (box tolerance 0.02 px plus 1e-4 relative, score tolerance 1e-4), then compares retained labels, normalized boxes and scores within 0.0002. [Baseline parity](evidence/baseline-parity.json) matched 13 detections on the intersection image. [Traffic parity](evidence/traffic-parity.json) matched 48 across three validation photos.

## Timing scope

```sh
python services/cv-inference/benchmark.py frontend/public/central.mp4
python services/cv-inference/benchmark.py frontend/public/central.mp4 --torch services/cv-inference/models/yolo11n.pt --int8 runs/int8-26.onnx --threads 1 2 4 --samples 100 --repeats 3 --out runs/cpu.json
```

[Generated table](evidence/cpu.md) · [Repeat-level JSON](evidence/cpu.json) · [Training-only calibration IDs](evidence/int8-26.json)

AMD Ryzen 5 5600H, Windows 11, CPU only, ONNX Runtime 1.32.0, PyTorch 2.16.0+cpu. Five warmups precede each repeat. The same 16 decoded frames cycle in order, one at a time, with OpenCV at one thread. Each row takes the median across three repeat summaries. Preprocessing, graph and NMS medians need not sum to the total median. Throughput divides calls by sequential elapsed time. Decode, tracking, HTTP and persistence are outside the timer. Peak working set is cumulative for the entire process, including earlier backends. It cannot rank models by memory. The PyTorch file stores a checkpoint, while execution is FP32.

An initial 20-call profile under load spent about 168 ms of 182 ms in model execution. That motivated the thread sweep. ONNX FP32 median latency was 112.94, 78.12 and 61.75 ms at one, two and four threads. Four threads gave p95 78.81 ms and 15.49 calls/s. PyTorch FP32 at four threads measured 94.46 ms median. The QDQ Conv graph ran on CPU and shrank from 10.21 to 3.04 MiB, but measured 95.28 ms. This shared machine was not load-controlled. Retain the current four-thread default. Video sampling targets 4 source frames/s and replay samples 8. Neither value describes compute throughput.

The initial video comparison stopped on one raw coordinate difference of 0.048386 px in 705,600 tensor elements. The revised benchmark compares every anchor score and the labels and normalized boxes delivered after NMS. The independent export test retains its stricter raw-coordinate assertion. Missing optional engines are reported separately. For unsupported INT8 omit that artifact from evaluation and timing, retaining FP32.

## Opt in and roll back

For a separate CPU trial run `MODEL_PATH="$PWD/runs/traffic/traffic/weights/best.onnx" ORT_THREADS=4 python -m uvicorn app:app --app-dir services/cv-inference --port 8010`. In a separate checkout use `PORT=3010 DATA_DIR=runs/trial CV_URL=http://127.0.0.1:8010 npm start` after building. Only the four vehicle names can trigger new rules from this model. The dashboard flags unavailable classes. Recorded history and samples keep their original labels. To roll back, stop the trial processes, unset the overrides and restart normally. No table changes or media rewrites are required.
