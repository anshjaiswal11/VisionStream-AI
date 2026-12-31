# Decision criteria

**Validation decision before final evaluation.** Keep the pretrained ONNX FP32 model. Relative to 0.4414 validation mAP50–95, the traffic candidate scored 0.4028 and INT8 scored 0.4229. Both miss the permitted 0.01 loss. Evaluate all four artifacts once on test with four threads for transparency. Keep the existing serving thread setting pending timing results.

Set before the thread sweep, quantization and test comparison. Keep the runtime graph unchanged. Consider a candidate on validation only if its mAP50–95 is within 0.01 absolute of FP32, no supported class loses more than 0.05 AP, and operating recall drops by at most 0.02. Report uncertainty with sparse classes. Require at least 10% lower median latency in all three paired repeats and no p95 regression before recommending a performance change. A test run cannot select a new winner.

Use identical 640 px letterbox, batch one, score floor 0.001 for AP, 0.35 for displayed precision/recall and benchmark timing, class-aware NMS at IoU 0.45 and at most 100 results per image. Report COCO AP and a separate greedy confusion matrix at IoU 0.5. Restrict comparisons to the four vehicle labels by name. Use the same unaugmented examples. Treat this pilot as exploratory because COCO was used in pretraining and the held-out subset is very small. Do not silently replace a detector when it drops supported labels.
