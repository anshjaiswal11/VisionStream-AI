# Historical YOLO11n smoke experiment

For the separate four-class training run, test metrics, model selection and current CPU sweep, see the [vehicle pilot](traffic-experiment.md).

This is a reproducibility check on COCO8. It has four training images and four validation images. The checkpoint was pretrained on COCO, so there can also be pretraining overlap. The numbers do not establish generalization to traffic or industrial sites.

| Validation metric | Fine-tuned PyTorch checkpoint |
| --- | ---: |
| Precision | 0.5838 |
| Recall | 0.8500 |
| mAP at IoU 0.50 | 0.8603 |
| mAP at IoU 0.50–0.95 | 0.6363 |

[Validation JSON](metrics.json) · [Training log](training.csv)

The run used Ultralytics 8.4.268, PyTorch 2.16 CPU, Python 3.12, seed 42, 640 px, batch 4, two epochs and the first ten layers frozen. The two epochs had effectively identical validation scores. The deployed checkpoint remains the original pretrained YOLO11n. The small experiment does not justify replacing it.

## CPU inference

| ONNX graph | Median | p95 | Sequential throughput |
| --- | ---: | ---: | ---: |
| [Pretrained](baseline.json) | 50.82 ms | 56.08 ms | 19.72 frames/s |
| [Fine-tuned](benchmark.json) | 49.61 ms | 53.70 ms | 20.47 frames/s |

AMD Ryzen 5 5600H, Windows, ONNX Runtime 1.32.0 CPU provider, 4 intra-op threads, static FP32 graph, opset 17, batch 1. Five warmups precede 100 sequential calls cycling through 16 decoded intersection frames. Timing includes letterbox, tensor conversion, graph execution, class-aware NMS and box conversion. It excludes decoding, HTTP, Kafka and storage. These are individual measurements under changing host load. The difference is too small to claim a speedup.

## Reproduce

Activate the training environment from the README. Download [COCO8](https://github.com/ultralytics/assets/releases/download/v0.0.0/coco8.zip) and unpack so `datasets/coco8/images/train` exists. Get [yolo11n.pt](https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11n.pt) in `services/cv-inference/models`. Its SHA-256 is `0ebbc80d4a7680d14987a577cd21342b65ecfd94632bd9a8da63ae6417644ee1`.

```sh
python services/cv-inference/training/train.py
python services/cv-inference/benchmark.py frontend/public/central.mp4 --model runs/finetune/weights/best.onnx
python services/cv-inference/benchmark.py frontend/public/central.mp4
```

When repeating, use the new run folder printed by the trainer. `python services/cv-inference/export.py` writes a separate graph under `runs/export` and checks it. Set `MODEL_PATH` for a separate test process. Recorded samples retain the original model's labels. The original `--demo` syntax still works. Write comparisons outside tracked assets.

```sh
python services/cv-inference/benchmark.py frontend/public/central.mp4 --demo runs/replay/central.json
python services/cv-inference/benchmark.py frontend/public/highway.mp4 --demo runs/replay/highway.json
```

The provided sample labels are model predictions. Counts include repeat appearances of an object across frames. This system does not identify unique people or vehicles. Small distant objects, motion blur and overhead camera angles are common sources of errors.
