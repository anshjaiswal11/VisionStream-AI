# Image annotation workflow

Use images you have permission to process. Install the training dependencies in the root README. Paths below are relative to the repository root.

1. Place images in `datasets/raw`. Run `python services/cv-inference/training/annotate.py prepare datasets/raw`. This decodes and normalizes images to PNG, skips corrupted images and duplicate pixel buffers, and generates YOLO proposals in `datasets/review/labels` alongside the corresponding images and class list. It preserves existing label files.
2. Review every image with a YOLO-compatible editor such as CVAT. Correct the class, remove false positives, tighten boxes and add missed objects. Keep an empty text file for confirmed negative images. A proposal by itself is not ground truth.
3. Export plain YOLO detection labels. Use the same class order in `classes.txt`, one class per line. Each label line is `class_id center_x center_y width height` with zero-based IDs and coordinates normalized by image width and height. Split by recording session or camera before training so that adjacent frames do not leak into validation.
4. Create `datasets/review/images/train`, `images/val`, `labels/train`, and `labels/val` under the review directory. Each image needs one matching stem in the corresponding label folder. Keep a separate untouched test set when reporting final accuracy.
5. Run `python services/cv-inference/training/annotate.py audit datasets/review`. It checks class IDs, bounds, numeric validity, duplicated annotations and exact duplicate images across splits. Fix failures and repeat until it writes `datasets/review/data.yaml`.
6. Run `python services/cv-inference/training/train.py --dataset datasets/review/data.yaml --epochs 30`. Adjust batch size and device to suit your hardware. Keep human-reviewed data and model versions together outside Git.

The small COCO8 reproduction in [model evaluation](../docs/model-evaluation.md) uses an existing annotated dataset. No human annotations are claimed for the bundled traffic videos.
