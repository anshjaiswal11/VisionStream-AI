# VisionStream AI

How many cars passed the camera, and which frames triggered an alert? VisionStream AI lets you upload a traffic clip, inspect YOLO11n detections and optionally estimate directional crossings. The React dashboard links history to individual video frames. The same Python detector serves the SQLite demo and the Kafka deployment.

[![VisionStream checks](https://github.com/anshjaiswal11/VisionStream-AI/actions/workflows/checks.yml/badge.svg)](https://github.com/anshjaiswal11/VisionStream-AI/actions/workflows/checks.yml)
[![Recovery test](https://img.shields.io/badge/Kafka-recovery%20report-365d46)](docs/evidence/recovery.json)

![Dashboard showing a recorded intersection replay](docs/demo/dashboard.png)

**[Watch the 75-second walkthrough](docs/demo/walkthrough.mp4)** · [Fresh tracked upload](docs/demo/tracking.png) · [Mobile dashboard](docs/demo/mobile.png) · [Verification report](docs/implementation-report.md)

The recording starts with saved replay, then sets a rule, uploads an image and an MP4, toggles tracks, inspects history and checks analytics and alerts. The default detector is pretrained ONNX FP32. Tracking is off until selected on a video upload.

## Follow a frame

```mermaid
flowchart LR
  UI[React] --> G[NestJS gateway]
  G --> A[Auth]
  G --> V[Video service]
  V -->|Media| I[FastAPI YOLO11n]
  I -->|NDJSON| V
  V -->|Source key| K[Kafka v1]
  K --> D[Detection] --> M[(MongoDB)]
  K --> S[Analytics] --> P[(PostgreSQL)]
  K --> N[Notification] --> P
  A --> P
  V --> P
  G --> M
  G --> P
  G --> R[(Redis cache)]
```

In Compose the gateway authenticates an upload, the video process saves the file and schedules inference, and FastAPI streams each sampled frame back. **Video publishes** the source-keyed event. For example, the first frame ID is the upload UUID followed by `:0`. Independent groups persist boxes, aggregate counts and match rules. The dashboard polls for these projections. Locally, one Node process calls the same handlers in memory and stores data in SQLite. FastAPI remains a separate process.

| Skill | Inspect | Verify |
| --- | --- | --- |
| Python OOP, matching and counting | [Tracker](services/cv-inference/tracker.py) | [Synthetic sequences](tests/test_tracker.py) |
| OpenCV, annotation and splits | [Data guide](datasets/README.md) | [Import and audit tests](tests/test_traffic.py) |
| YOLO training and evaluation | [Colab notebook](notebooks/traffic.ipynb) | [Traffic pilot](docs/traffic-experiment.md) |
| Inference optimization | [CPU benchmark](services/cv-inference/benchmark.py) | [Nine configurations](docs/evidence/cpu.md) |
| Node.js, NestJS, JWT and roles | [Gateway](services/api-gateway/index.ts) · [Auth](services/auth-service/index.ts) | [Integration tests](tests/platform.test.mjs) |
| FastAPI and Kafka | [Inference](services/cv-inference/app.py) · [Consumers](services/kafka.ts) | [Recovery evidence](docs/evidence/recovery.json) |
| SQL, MongoDB and Redis | [Storage](services/store.ts) | [Replay test](tests/retry.test.mjs) |
| React and TypeScript | [Monitor](frontend/src/Monitor.tsx) | [Browser checks](scripts/browser-check.mjs) |
| Docker, Linux and CI | [Compose](compose.yaml) | [Ubuntu workflow](.github/workflows/checks.yml) |

## Run the full stack

Use Docker with Linux containers and Compose v2, plus Node.js 22.16+ for the setup and verification scripts. The ONNX model and two sample clips are included.

```sh
node scripts/configure.mjs
docker compose up -d --build --wait --wait-timeout 240
```

Skip the first command if `.env` already exists. Open [VisionStream on port 3001](http://127.0.0.1:3001). Sign in as `admin@visionstream.local` with `ADMIN_PASSWORD` from the generated local `.env`, or `viewer@visionstream.local` with `VIEWER_PASSWORD`. Keep the file private. The viewer can inspect sources, detections, analytics and alerts. Only the admin can upload, start cameras or change rules.

```sh
docker compose ps
docker compose logs -f video detection analytics notification
docker compose stop
docker compose up -d --wait
```

The stack runs on a Linux Docker host using the same commands. Only the gateway publishes a port, bound to loopback. Use an SSH tunnel to access a remote Linux host. See [architecture and deployment](docs/architecture.md) before opening access beyond localhost.

## Quick local demo

For development without Docker, use Node 22.16+ and Python 3.12. The gateway, auth, video and event handlers run together using SQLite in `data/`. Inference still runs as a separate FastAPI server using the bundled ONNX model. This mode has one-click demo access and binds to loopback. Do not expose it remotely.

```sh
uv venv --python 3.12 .venv
uv pip install -r services/cv-inference/requirements.txt
npm ci
npm run build
npm run dev
```

Open [the demo on port 3000](http://127.0.0.1:3000). An admin demo session opens automatically. To inspect viewer access, sign out from the avatar menu and choose Viewer. Use Ctrl+C to stop a foreground run. Rebuild after editing the TypeScript or React code. `npm start` runs the built Node server alone if a separate inference process is already running.

## Walkthrough

For a fresh tracked run, choose **Upload media**, select `frontend/public/highway.mp4`, check **Track vehicles and count crossings** and run detection. Pause near 2 seconds. The cyan line counts confirmed tracks crossing downward as entries and upward as exits. The path overlay and IDs can be hidden. Counts are estimates for the whole source up to that frame. Occlusion and crowded lanes can switch IDs. Replays and webcams remain detection-only. [Policy and limitations](docs/architecture.md#tracking-policy)

1. Play **Central Intersection** or **North Highway**. The Replay badge marks recorded clips with actual saved YOLO results. The sample timestamps are relative to first import. Pause, seek, filter by class or confidence, click a detection to isolate it and save an annotated PNG. To keep dense demo scenes readable, up to six separated boxes appear together. The feed lists all matches.
2. Under **Alerts**, add a Car rule at 60%. Use **Upload media** on `tests/traffic.jpg`. Inspect the new source, its detections and the alert. Upload a browser-compatible MP4 to watch results populate incrementally.
3. Select **Start camera** to use a webcam. The browser requests camera access and sends JPEG samples to your own gateway. Stop the camera to end capture. Only detection metadata is retained for camera sessions. The media service keeps uploaded files.
4. **History** is paginated by object. Click an uploaded or sample video row to return to the corresponding frame. **Analytics** shows average objects per sampled frame over time and class shares. Summary cards cover the selected source's most recent 1,000 frames. Objects may appear repeatedly across frames.

## Verify

For a complete disposable cluster test run `node scripts/recovery.mjs --disposable --events 90`. This builds its own Linux containers, checks both upload types, stops and restarts one test consumer and removes its own stack. [Commands, test results and limitations](docs/implementation-report.md)

With FastAPI on port 8000 and a completed Node build, run the local integration and Python tests. The Node suite creates an isolated database and exercises real inference. The Python annotation tests also need PyYAML.

```sh
uv pip install pytest httpx PyYAML
npm test
uv run --no-project python -m pytest -q tests
```

To test a running Compose stack, run `node --env-file=.env scripts/verify-cluster.mjs` on a development instance. It verifies both roles, media byte ranges, inference and all three Kafka consumers. It temporarily sets a car rule, restores it and leaves a test image and its results in the workspace.

## Computer vision work

The [vehicle pilot](docs/traffic-experiment.md) used 140 provider-labelled photos, split 98/28/14. On 14 held-out photos, pretrained FP32 scored 0.4142 mAP50–95, compared with 0.3543 after fine-tuning and 0.3845 for pretrained INT8. On a Ryzen 5 5600H, four-thread ONNX FP32 had a 61.75 ms median across three 100-call repeats. Timing includes preprocessing and NMS and excludes video decode and transport. These results support retaining the bundled graph for this demo. The sample videos have no human-reviewed accuracy score.

Install the training tools in a separate environment for PyTorch experiments.

```sh
uv venv --python 3.12 .training
uv pip install --python .training -r services/cv-inference/training/requirements.txt --torch-backend cpu
```

Activate with `.training\Scripts\Activate.ps1` on Windows or `source .training/bin/activate` on Linux. The training environment uses the standard OpenCV package, which may need system OpenGL libraries on Linux.

- [Data cleaning and annotation](datasets/README.md)
- [Training, validation, ONNX export and CPU benchmarks](docs/model-evaluation.md)
- [Service boundaries, failure handling and operations](docs/architecture.md)
- [HTTP API and event schema](docs/api-documentation.md)

The two-epoch COCO8 smoke experiment produced 0.5838 precision, 0.8500 recall and 0.6363 mAP50–95 on four validation images. This tiny, potentially overlapping validation split is unsuitable for real-world accuracy claims. The pretrained graph is the default runtime model.

## Troubleshooting

- **Inference offline** — check `/health` on port 8000 locally or `docker compose logs inference`. Use a compatible static graph and clear `MODEL_PATH` to restore the default.
- **No boxes after filtering** — reset the class and score controls. Lowering the display filter cannot restore predictions below the source cutoff. New uploads retain scores from 35% and recorded samples from 40%.
- **Delayed results** — check the source status, consumer lag and the two-second Redis cache. A ready upload can precede its projections. Use an H.264 MP4 or VP9 WebM up to 100 MiB and two minutes.
- **Ports in use** — choose another `WEB_PORT` for a separate Compose instance. For local development set `PORT` and point `CV_URL` to an available FastAPI instance. Never run the verifier against live data.

## Assets

- Sample media adapted from [an intersection by 友杰 傅](https://www.pexels.com/video/an-aerial-view-of-a-busy-intersection-with-cars-and-buses-9322363/) and [Cars On Highway by Pixabay](https://www.pexels.com/video/cars-on-highway-854671/) on Pexels. The intersection is cropped, slowed down and color adjusted. The highway excerpt is trimmed and resized. The test image comes from the intersection clip.
- The included ONNX file is an export of [Ultralytics YOLO11n](https://github.com/ultralytics/ultralytics). See [the upstream license](docs/ultralytics-LICENSE). The fine-tuning dataset and generated training outputs are excluded from Git.
