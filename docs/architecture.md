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

## Scope

This Compose deployment is a single-host development system. It uses one broker with replication factor one. The services and data stores trust their isolated network and have no published ports apart from the gateway. The two roles share one workspace. Uploaded media and records persist until an operator removes them. For production use, plan retention, backups, request quotas, an authenticated broker and database network, replicated storage, TLS termination, secure cookie settings and a managed secret store. Keep demo access disabled. Camera capture needs a secure browser context such as localhost or HTTPS.
