# VisionStream AI

A computer vision dashboard backed by a real YOLO11n inference engine and an event-driven processing pipeline. Upload an image or video, run a browser camera, inspect timestamped detections and configure confidence-based alerts.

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

1. Play **Central Intersection** or **North Highway**. The Replay badge marks recorded clips with actual saved YOLO results. The sample timestamps are relative to first import. Pause, seek, filter by class or confidence, click a detection to isolate it and save an annotated PNG. To keep dense demo scenes readable, up to six separated boxes appear together. The feed lists all matches.
2. Under **Alerts**, add a Car rule at 60%. Use **Upload media** on `tests/traffic.jpg`. Inspect the new source, its detections and the alert. Upload a browser-compatible MP4 to watch results populate incrementally.
3. Select **Start camera** to use a webcam. The browser requests camera access and sends JPEG samples to your own gateway. Stop the camera to end capture. Only detection metadata is retained for camera sessions. The media service keeps uploaded files.
4. **History** is paginated by object. Click an uploaded or sample video row to return to the corresponding frame. **Analytics** shows average objects per sampled frame over time and class shares. Summary cards cover the selected source's most recent 1,000 frames. Objects may appear repeatedly across frames.

## Verify

With FastAPI on port 8000 and a completed Node build, run the local integration and Python tests. The Node suite creates an isolated database and exercises real inference. The Python annotation tests also need PyYAML.

```sh
uv pip install pytest httpx PyYAML
npm test
uv run --no-project python -m pytest -q tests
```

To test a running Compose stack, run `node --env-file=.env scripts/verify-cluster.mjs` on a development instance. It verifies both roles, media byte ranges, inference and all three Kafka consumers. It temporarily sets a car rule, restores it and leaves a test image and its results in the workspace.

## Computer vision work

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

## Assets

- Sample media adapted from [an intersection by 友杰 傅](https://www.pexels.com/video/an-aerial-view-of-a-busy-intersection-with-cars-and-buses-9322363/) and [Cars On Highway by Pixabay](https://www.pexels.com/video/cars-on-highway-854671/) on Pexels. The intersection is cropped, slowed down and color adjusted. The highway excerpt is trimmed and resized. The test image comes from the intersection clip.
- The included ONNX file is an export of [Ultralytics YOLO11n](https://github.com/ultralytics/ultralytics). See [the upstream license](docs/ultralytics-LICENSE). The fine-tuning dataset and generated training outputs are excluded from Git.
