# Architecture and operations

```mermaid
flowchart LR
    UI[React + TypeScript] --> G[NestJS gateway]
    G --> A[Auth]
    A --> P[(PostgreSQL)]
    G --> V[Video and camera ingestion]
    V --> P
    V --> CV[FastAPI / OpenCV / ONNX Runtime]
    V --> K[Kafka]
    K --> D[Detection worker]
    D --> M[(MongoDB)]
    K --> S[Analytics worker]
    K --> N[Notification worker]
    S --> P
    N --> P
    G --> M
    G --> P
    G --> R[(Redis)]
```

## Processing

The Node roles share a build and run as independent processes selected by `SERVICE`. PostgreSQL schema creation is serialized with an advisory lock. The auth process provisions the two configured users with salted scrypt hashes. The gateway checks signed eight-hour JWTs, restricts write routes, limits login attempts and forwards media requests without buffering them in the gateway. The dashboard is built using Vite and served by the gateway.

The video process accepts a bounded multipart upload onto a persistent volume, stores its status in PostgreSQL and returns 202. Its sequential job queue bounds concurrent file memory. A restart resumes rows still marked processing. Inference streams NDJSON results, sampling uploaded videos at up to four frames per second. A browser camera sends one JPEG at a time with a 250 ms delay between responses and the next capture. The browser displays returned boxes immediately. It polls background analytics and notifications. Sample clips use precomputed detections at eight frames per second and pass through the same event handlers on first import.

Kafka events are keyed by source to preserve partition order. Each of the three consumers has an independent group, with three partitions per topic. Object history is stored by frame in MongoDB and unwound on read. PostgreSQL stores compact per-frame class counts, total confidence and latency. Redis caches source analytics for two seconds. Composite indexes support source and time lookups. SQL and MongoDB connection pools are bounded.

Publish and consumption are asynchronous. A ready source means publishing finished. The three views may catch up slightly later. Event IDs are stable for replayed file frames. MongoDB upserts and SQL primary keys make replay idempotent. The alert worker coalesces matches into one alert per source, class and ten-second time bucket. Notifications appear inside the app.

A consumer retries a failed event three times after 100, 200 and 400 ms. Persistent failures go to `vision.detections.v1.dead` with the raw event, service and error. A failed dead-letter publish propagates to the Kafka consumer. Inspect the cause and restore the relevant dependency before replaying the original payload. Consumers process at least once. The database and broker are not a single transaction. An inference or publish failure marks the job failed, retaining previously published frames. Re-upload to retry a failed job.

## Operations

- Each Node role exposes `GET /health` and Prometheus-compatible `GET /metrics`. The latter includes process memory, uptime, HTTP requests and errors. FastAPI exposes model readiness and labels at `/health`. The dashboard status checks inference connectivity. Use Compose health and consumer lag to assess the entire system.
- Inspect stdout with `docker compose logs --tail=100 video gateway analytics detection notification`.
- Check lag with `docker compose exec kafka /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 --all-groups --describe`.
- Inspect failures with `docker compose exec kafka /opt/kafka/bin/kafka-console-consumer.sh --bootstrap-server localhost:9092 --topic vision.detections.v1.dead --from-beginning --timeout-ms 5000`.
- SIGTERM closes listeners, drains the active job and disconnects consumers, producers and databases. Long jobs interrupted by the Compose grace period resume at the next startup. Named volumes persist across restarts.
- Scale each of the three consumer roles up to the partition count. Keep one video process per local media volume. Multiple ingestion replicas would require shared object storage and coordinated job claims.
- CPU concurrency defaults to two inference slots and four ONNX threads per session. Tune `CONCURRENCY` and `ORT_THREADS` for the host. Default endpoints are configured in Compose. The gateway port is `WEB_PORT`. For local mode use `PORT`, `DATA_DIR`, `CV_URL`, and `MODEL_PATH`.

## Tracking policy

The [video service](../services/video-service/index.ts) saves an empty `<uuid>.track` marker beside an opted-in upload before scheduling. A resumed job reads the same marker, timestamps and UUID. Keep markers with their media. Each FastAPI stream owns one [VehicleTracker](../services/cv-inference/tracker.py), released with its generator. Camera requests are stateless JPEGs and lack worker affinity, so they stay detection-only.

For each car, bus, truck or motorcycle, match the nearest same-class center in normalized coordinates. Sort candidates by distance, track number and detection index, then accept each endpoint at most once. The gate is 0.14 at 250 ms, expands up to 0.28 after gaps and expires tracks after more than one second. The second matched observation confirms a track. Keep eight points per active track. A crossing requires consecutive stable sides of y = 0.5 outside a ±0.025 band. Downward is entry. Upward is exit. Count each direction once during a track's lifetime. A reappearing vehicle may receive a new ID after expiration. Close objects, class changes and low sampling rates can also break associations.

With T active tracks and D detections, distance checks cost O(TD). Sorting C feasible pairs costs O(C log C). Working memory is O(T + D + C) with bounded paths and at most two counted directions per track. Only counters and the next integer ID survive expiration. IDs are scoped to the source. The UI reads cumulative estimates from the selected frame and never adds snapshots together. Filters hide boxes and paths without resetting or recomputing counts. Frame analytics keep their original meaning.

## Recovery and scaling

Run `node scripts/recovery.mjs --disposable --events 90` with Docker available. The [harness](../scripts/recovery.mjs) generates a fresh name, port, credentials and build tags, runs the image and tracked video verifier, and then injects [synthetic Kafka events](../scripts/broker-fixture.cjs). Its temporary database trigger raises once before a successful stats insert. An arrival table records the actual SQL insert order. The test stops only its own detection process, publishes a second batch and restarts it. It checks offsets, all three dead letters, stats order per source, MongoDB IDs, crossings and coalesced alerts. Results go under `runs/recovery`. Counts are bounded to 12–900 unique inputs. See [measurements](implementation-report.md#broker-recovery).

Multiple hosts require replicated brokers and durable databases, health-aware routing, shared media storage and coordinated job ownership. Adding consumers beyond the partition count leaves extra consumers idle.

## Scope

This Compose deployment is a single-host development system. It uses one broker with replication factor one. The services and data stores trust their isolated network and have no published ports apart from the gateway. The two roles share one workspace. Uploaded media and records persist until an operator removes them. For production use, plan retention, backups, request quotas, an authenticated broker and database network, replicated storage, TLS termination, secure cookie settings and a managed secret store. Keep demo access disabled. Camera capture needs a secure browser context such as localhost or HTTPS.
