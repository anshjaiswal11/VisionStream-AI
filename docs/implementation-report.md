# VisionStream implementation and verification

Work started from a clean `main` at `37ba21191a2a3e41faf8d96761c9479b956b8813` and continued on `feature/traffic-evidence`. The experiments ran before the changes were committed, so their records identify that parent and flag the local changes. The database schema, saved predictions and default model remain unchanged.

## Phases and results

| Phase | Delivered | Verification |
| --- | --- | --- |
| 0 · Baseline | Traced uploads and replay. A frame travels from React through the gateway and video process to FastAPI, then back to video, which assigns the event ID and publishes. Fixed range playback under hidden checkout paths. | Before changing behavior, characterization brought the suites to 6 Python and 6 Node passing. The hidden path regression also passed after the fix. |
| 1 · Data | [Extraction, proposals and human review import](../datasets/README.md), class remapping, group assignment, manifest and audit | 9 Python tests passed. [Queue](evidence/review-queue.json) contains 150 pending images. [Pilot audit](evidence/pilot-audit.json) covers 140 provider-labelled photos. |
| 2 · Training | [Configurable trainer](../services/cv-inference/training/train.py), [evaluator](../services/cv-inference/training/evaluate.py), [Colab](../notebooks/traffic.ipynb) and static export | Two-epoch COCO8 check and a seven-epoch CPU vehicle run completed. Checked baseline and fine-tuned export parity, validation metrics and plots. No GPU run. |
| 3 · Optimization | [Profile and thread sweep](evidence/cpu.md), optional PyTorch and static INT8 on training images | 11 Python tests passed. An initial raw-coordinate mismatch stopped timing. [Method and correction](traffic-experiment.md#timing-scope) document it. The full comparison finished with nine configurations, 2,700 measured calls and no unavailable engines. |
| 4 · Thresholds | Inclusive detector threshold, source metadata, separate rule and display controls, unknown legacy state | Build, 12 Python and 6 Node tests passed, including default and direct overrides, invalid scores and recorded replay. |
| 5 · Tracking | [Source-scoped matching](../services/cv-inference/tracker.py), persisted opt-in, additive [event fields](api-documentation.md), overlays and PNG export | Build, 15 Python and 6 Node tests passed. The same MP4 yielded equal underlying detections with tracking on and off. Baseline handlers accepted a tracked event and the updated reader reopened the old disposable SQLite database and deduplicated delivery. |
| 6 · Reliability | [Recovery harness](../scripts/recovery.mjs), [broker fixture](../scripts/broker-fixture.cjs), [workflow](../.github/workflows/checks.yml) | Refused execution without the disposable flag. Real broker test and fresh image and video inference passed twice. |
| 7 · Demo | [README](../README.md), [walkthrough](demo/walkthrough.mp4), [desktop](demo/tracking.png), [mobile](demo/mobile.png) and [interview notes](interview.md) | Chrome exercised the application against real inference, a temporary SQLite directory and synthetic camera. Inspected the captures and sampled the recorded video. |
| 8 · Final | Fresh npm install, isolated serving environment, cluster rerun, smoke rerun, compatibility checks and asset review | Results below. The training environment also passed all 17 Python tests. |

## Before and after

Commands run from the project root or an isolated copy of exactly the relevant source files. FastAPI was started before Node tests. Port 18800 served the original checkout, 18804 and 18805 the intermediate changes and 18808 the final isolated copy. Node tests create their own database and random port. The existing application and its volumes were left running separately.

| Command | Baseline | Final |
| --- | --- | --- |
| `npm ci` | Pass, 227 packages added, one critical audit finding | Pass, same dependency warning |
| `npm run build` | Pass | Pass, TypeScript and Vite |
| `python -m pytest -q tests` | 5 passed | 17 passed, one Starlette TestClient deprecation warning in the serving environment |
| `python -m uvicorn app:app --app-dir services/cv-inference --port 18808` and `GET /health` | Pass at 18800 | Pass at 18808 |
| `CV_URL=http://127.0.0.1:18808 npm test` | 5 passed at 18800 in normal checkout. First hidden-copy attempt had 4 passes and one 404 instead of 206. | 6 passed in the hidden copy, 0 failures or skips |
| `node scripts/configure.mjs` and isolated Compose startup | First `docker compose -p vscheck26base up -d --build --wait --wait-timeout 240` hit a Docker unknown-blob error after image export. Retrying with `--no-build` passed. | Passed twice, building each image once and using fresh project names. |
| `node --env-file=.env scripts/verify-cluster.mjs` | Pass in isolated cluster | Pass with additional `--video` check in each run |
| `node scripts/recovery.mjs --disposable --events 90` | Absent | Pass twice, [first](evidence/recovery.json) and [final](evidence/recovery-final.json) |
| `node scripts/browser-check.mjs` and `node scripts/browser-check.mjs --record` | Absent | Both passed. Final unrecorded run also passed. |
| `python services/cv-inference/training/train.py --out runs/smoke26` | Historical report only | Pass, reproduced in an additional temporary run |
| `python services/cv-inference/export.py --out .work/vs26/export-final.onnx --report .work/vs26/exp-final.json` | Separate path unavailable | Pass with actual baseline weights |
| `git diff --check` | Clean starting tree | Pass. Checked new files separately. |
| GitHub-hosted workflow | [Historical run](https://github.com/anshjaiswal11/VisionStream-AI/actions/runs/52918775049) passed with an action runtime warning | See [GitHub Actions runs on main](https://github.com/anshjaiswal11/VisionStream-AI/actions/workflows/checks.yml?query=branch%3Amain) for results after publication. |
| Colab GPU and manual labels | No evidence | **Pending**. Notebook schema, cell compilation and locally feasible CPU steps passed. No hosted runtime, Drive mount or browser download was tested. |

The original local and Compose paths already provided login, JWT sessions, two roles, rate limiting, uploads, camera capture, NDJSON, samples, MongoDB, SQL, Redis, retries, dead letters and graceful shutdown. Regression coverage includes viewer restrictions, bad media, byte ranges, ordered frames, paginated history, rule readback, alert acknowledgement, replayed events and aggregates. Browser checks include password login, viewer UI, fresh JPEG and MP4, recorded replay, pause, seek, class and score filters, tracks, PNG signature, history inspection, analytics, alert matching, synthetic camera start/stop and horizontal overflow at 390 px. The desktop viewport was 1440 × 1000. Chrome used an ephemeral profile. Physical webcams and other browsers were not tested.

The CI action metadata confirms Node 24 in [checkout](https://raw.githubusercontent.com/actions/checkout/v6/action.yml), [setup-node](https://raw.githubusercontent.com/actions/setup-node/v6/action.yml) and [setup-python](https://raw.githubusercontent.com/actions/setup-python/v6/action.yml). Updated only these action majors. The Ubuntu job still selects Node 22 and Python 3.12. Training, timing, browser recording and recovery stay optional.

## Broker recovery

The opt-in harness copies build inputs to a temporary directory, creates fresh credentials, checks the rendered project, port and volume names, builds gateway and inference once, then runs `docker compose -p "$ID" -f compose.yaml up -d --no-build --wait --wait-timeout 240`. It runs the real JPEG/MP4 verifier first. The separate Kafka workload sends 90 unique fixtures, nine repeats and one malformed payload on three keys. During interruption the detection group's lag reached 67 in both runs. The test resumes that process and waits for group offsets to catch up. Each run removes only the project it just created.

| Observation | [Run 1](evidence/recovery.json) | [Final](evidence/recovery-final.json) |
| --- | ---: | ---: |
| Committed offset advance per group, including invalid data | 100 | 100 |
| MongoDB frames / SQL stats | 90 / 90 | 90 / 90 |
| Distinct crossings / coalesced alerts | 3 / 3 | 3 / 3 |
| Failed-then-successful SQL attempts for first event | 2 | 2 |
| Dead letters, one per group | 3 | 3 |
| Final lag for detection, analytics and notification | 0 / 0 / 0 | 0 / 0 / 0 |
| Batch send to SQL insert, median / p95 | 78.0 / 215.2 ms | 312.8 / 1,169.1 ms |
| First batch start through catch-up | 12.759 s | 12.749 s |
| JPEG request start to history + analytics + alert visible | 3.834 s | 1.302 s |

The SQL probe checks per-source first-insert order. The offset delta measures progress, not every handler invocation. Latency uses the producer container’s wall clock before each batch send and the database clock at insertion on the same host. The JPEG measurement includes upload, scheduling, inference, projections, caching and polling at roughly one-second intervals. It ends at API visibility, before browser painting. The synthetic workload bypasses inference. Shared host load varied, so these observations cannot establish a throughput guarantee. This is at-least-once processing with idempotent storage on a single broker. See [scaling limits](architecture.md#recovery-and-scaling).

## Reproduction and rollback

Use Node 22.16+ and Python 3.12. Linux shell examples follow. For Windows use `.venv\Scripts\Activate.ps1` and set variables via `$env:CV_URL='http://127.0.0.1:8000'`. Use a fresh checkout for trial runs.

```sh
uv venv --python 3.12 .venv
source .venv/bin/activate
uv pip install -r services/cv-inference/requirements.txt pytest httpx PyYAML
npm ci
npm run build
npm run dev
```

The combined demo is on port 3000. For tests, stop that run first, then use two terminals with the same environment.

```sh
python -m pytest -q tests
python -m uvicorn app:app --app-dir services/cv-inference --port 8000
```

```sh
curl -fsS http://127.0.0.1:8000/health
npm test
npm install --no-save --package-lock=false playwright@1.66.1
npx playwright install ffmpeg
node scripts/browser-check.mjs
node scripts/browser-check.mjs --record
```

Chrome is required by default. The recording goes into `runs/browser`. Use Docker Desktop with Linux containers or a Linux Docker host for the full stack.

```sh
# Only configure a fresh checkout without credentials.
test -f .env || node scripts/configure.mjs
docker compose up -d --build --wait --wait-timeout 240
docker compose ps
# The independent harness always creates its own project.
node scripts/recovery.mjs --disposable --events 90
```

Use [the login and quick-start guide](../README.md#run-the-full-stack). Do not run the standalone cluster verifier on a live installation. It temporarily changes a rule and writes media. A logged-in admin can enable tracking on a new upload. For direct inference with the separate local FastAPI process use the following requests.

```sh
curl -fsS -F file=@frontend/public/highway.mp4 'http://127.0.0.1:8000/detect?tracking=true&session=demo1'
curl -fsS -F file=@frontend/public/highway.mp4 http://127.0.0.1:8000/detect
```

Clear **Show tracks** to hide the overlay. Leave the upload option unchecked for detection-only processing. The earlier frame schema remains readable. No migration or database rollback is required. Keep local media, marker files, secrets and volumes when rolling back the application. Use `docker compose stop` to preserve data. Refer to the [data preparation and manual import commands](../datasets/README.md), [training, evaluation, export, quantization and comparison commands](traffic-experiment.md#reproduction-on-linux) and [model rollback](traffic-experiment.md#opt-in-and-roll-back).

## Open work and recommendation

- **Manual annotation** — correct the [150 pending proposals](evidence/review-queue.json), record explicit decisions and run the comparison tool. Obtain at least one more independent session before a three-way traffic split. Collect broader coverage before drawing accuracy conclusions.
- **GPU** — upload the edited source ZIP and audited data ZIP as `/content/visionstream.zip` and `/content/vehicles.zip` in a free GPU Colab runtime. Run [the notebook](../notebooks/traffic.ipynb) in order. Leave its final test switch off until the experiment is locked. The supplied pilot already has published local test measurements, so use genuinely new holdout data for future selection.
- **Dependencies** — the original npm lockfile reports a critical MongoDB driver finding. Review the [SRV advisory](https://github.com/advisories/GHSA-qmhq-mh7j-xr7c) and [OIDC advisory](https://github.com/advisories/GHSA-c5cf-gf4q-92vj) before external deployment. The shipped Compose connection uses a fixed `mongodb://mongo:27017/vision` URL. The suggested automatic fix crosses a major version. No forced upgrade was applied.
- **Infrastructure** — physical camera, dedicated Linux host, multi-host failure and broker failover testing remain outside the demonstrated results.

**Recommendation.** Suitable for a student portfolio and technical interview as a measured prototype. Present the training result honestly, including the decision to keep the baseline. Reserve claims of human annotation, GPU performance, production reliability and general traffic accuracy for work supported by independent evidence. See [JD mapping, interview guide and resume text](interview.md).
