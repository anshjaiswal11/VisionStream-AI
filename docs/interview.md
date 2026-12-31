# Rudra Dynamics interview notes

Traffic monitoring is the project scenario. It makes no assumption about the employer’s products.

## Two-minute explanation

Open the [dashboard](demo/dashboard.png), then show a [fresh upload](demo/tracking.png). Contrast the number of frame detections with the number of confirmed tracks. Seek back to a crossing. Show the original frame, matching history row and alert. Explain the [validation decision](experiment-policy.md) before presenting the [test metrics](traffic-experiment.md). A useful result here was finding that the smaller INT8 graph increased latency on the tested laptop.

| Topic | How it works here | Trade-off |
| --- | --- | --- |
| Letterboxing | [Detector](../services/cv-inference/detector.py) scales the long side to 640, pads with 114 and reverses the offsets before normalizing coordinates. | Keeping aspect ratio spends pixels on padding. |
| NMS | The same detector keeps scores at the confidence cutoff, then suppresses overlapping lower scores within a class at IoU 0.45. | Nearby real vehicles can overlap. |
| Annotation | [Review import](../services/cv-inference/training/annotate.py) requires explicit decisions including empty negatives. | Reviewing every image takes time but prevents training on unchecked model errors. |
| Leakage | [Dataset assembly](../services/cv-inference/training/dataset.py) assigns groups before augmentation and checks pixels across splits. | Whole sessions may skew the ratios. Similarity warnings need inspection. |
| Class mapping | The [evaluator](../services/cv-inference/training/evaluate.py) maps labels by name. Car is target index 0 while the COCO model uses index 2. | Classes outside the four-label task do not contribute to vehicle AP. |
| mAP | Average precision summarizes a precision-recall curve. COCO mAP50–95 averages over classes and ten IoU thresholds from 0.50 to 0.95. | AP can hide a weak class. Here test has only one truck. |
| ONNX | [Export](../services/cv-inference/export.py) freezes a square input and verifies raw outputs, matched labels and boxes. | Static shape simplifies serving but restricts resolution. |
| Quantization | [Calibration](../services/cv-inference/quantize.py) estimates activation ranges using 32 training photos and quantizes convolutional layers. | Quantize/dequantize work and CPU kernels can outweigh reduced storage. |
| OOP and algorithms | [VehicleTracker](../services/cv-inference/tracker.py) uses a dictionary of Track objects, bounded deques, sets and a greedy sorted candidate list. | O(TD + C log C) per sample. A nearest neighbor can switch identities during occlusion. |
| Kafka key | [Publisher](../services/kafka.ts) uses the source UUID so frames for that source share a partition. | A busy source can create uneven load. There is no global order. |
| Retries | Four total attempts with 100, 200 and 400 ms waits, followed by a service-specific payload on the dead-letter topic. | A failing event delays its partition. |
| Idempotency | [Storage](../services/store.ts) uses frame IDs for insert-once writes. [Alerts](../services/notification-service/index.ts) coalesce by source, label and ten-second bucket. | A redelivery cannot correct an already inserted frame. Coalescing can hide repeated matches. |
| Eventual consistency | [Video](../services/video-service/index.ts) marks ready after publication. Independent consumers, dashboard polling and the Redis TTL can delay a view. | Fast upload acknowledgement requires visible processing status. |
| Scale | [Compose](../compose.yaml) has one broker, three partitions and one sequential upload worker. | Multi-host ingestion needs durable shared media, coordinated jobs, replication and monitoring. A consumer restart test gives no assurance of broker failover. |

## Recruiter paragraph

I built VisionStream AI to trace a traffic video from upload to an explainable detection, crossing estimate and alert. The app combines a NestJS gateway, Python inference, Kafka consumers and a React dashboard. I trained and evaluated a four-class YOLO11n pilot, compared PyTorch, ONNX and INT8 on the same CPU, and kept the pretrained graph after reviewing the accuracy and latency results. I also tested recovery with duplicate events and a consumer restart.

## Resume bullets

- Implemented opt-in vehicle tracking and directional crossing estimates in Python, with bounded paths, deterministic matching and a React overlay for uploaded videos.
- Fine-tuned YOLO11n on a 140-photo vehicle pilot and evaluated four artifacts on a common 14-image test split, documenting class-level errors and export parity.
- Tested three Kafka consumer groups with 100 messages across three keys, verifying 90 unique frame records, coalesced alerts, dead-letter routing and recovery to zero lag.

## Alignment

Strongest evidence covers Python OOP and data structures, OpenCV and YOLO, model comparison, Node.js, NestJS, FastAPI, React, TypeScript, JWT, RBAC, Kafka, SQL, MongoDB, Redis, Git and Docker. Linux container execution was tested through Docker Desktop. Dedicated Linux host operation, production capacity and team experience remain unproven. Manual annotation is pending. PostgreSQL is the relational database used here. There is no claim of implementation in Rust, MySQL, Neo4j, Elasticsearch, n8n or Three.js.
