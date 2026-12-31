# HTTP and Kafka contracts

All dashboard requests are same-origin. Send the session cookie set during login. JSON is the default request and response format. All routes below have prefix `/api`. Authentication is required except for the auth routes.

| Method and path | Access | Behavior |
| --- | --- | --- |
| POST /auth/login | Public | Fields `email`, `password`. Sets an HTTP-only same-site JWT cookie |
| GET /auth/session | Public | Current user and demo availability |
| POST /auth/logout | Public | Clear cookie |
| POST /auth/demo | Local demo only | Sign in as `admin` or `viewer` via the role field |
| GET /system | Viewer | Model readiness, input size, label list and local mode flag |
| GET /sources | Viewer | IDs, names, kinds, timestamps, MIME types, status and errors |
| POST /upload | Admin | Multipart `file`. Returns 202 and the new source |
| GET /media/:id | Viewer | Uploaded file or sample clip, supports Range and 206 |
| POST /camera | Admin | Open a camera session |
| POST /camera/:id | Admin | Multipart JPEG `file`, at most 4 MiB. Returns frame results |
| GET /frames/:id | Viewer | Latest 1,000 frames in ascending order |
| GET /history | Viewer | Optional `source`, `label`, and one-based `page`. Returns up to 20 items and `more` |
| GET /analytics/:id | Viewer | Per-frame counts, sum of confidence values and inference time |
| GET /alerts | Viewer | Configured rules and latest 100 alerts |
| POST /rules | Admin | Upsert a class rule with `label` and fractional `threshold` |
| DELETE /rules/:label | Admin | Remove a class rule |
| POST /alerts/read | Admin | Acknowledge all alerts |

Uploads support JPEG, PNG, WebP, MP4 and WebM up to 100 MiB. Videos are limited to two minutes and 8.5 megapixels. Use H.264 MP4 or VP9 WebM for browser playback. A file can pass the size check and fail asynchronously during decoding. Check `status` and `error` on the source. Unauthenticated requests receive 401, viewer writes receive 403.

The internal FastAPI service accepts multipart `POST /detect?confidence=0.35`. Each NDJSON line contains time in seconds, model latency in milliseconds and boxes. The service emits one record for a still image. A streaming decode error is returned as a terminal error record.

The video process adds an immutable frame ID, source ID and millisecond timestamp to each detection. The Kafka topic is `vision.detections.v1`. The following TypeScript describes the payload.

```ts
type Detection = {
  id: string
  source: string
  stamp: number
  time: number
  latency: number
  cutoff?: number
  tracking?: {
    confirmed: number
    entries: number
    exits: number
    line: number
    crossings: Array<{id: string, trackId: number, direction: 'entry' | 'exit'}>
  }
  boxes: Array<{
    label: string
    score: number
    trackId?: number
    path?: Array<[number, number]>
    box: [number, number, number, number]
  }>
}
```

Boxes use normalized left, top, right and bottom coordinates in the original image. Scores range from zero to one. File timestamps use the upload time plus the frame offset. A camera event uses its gateway receipt time. The default confidence cutoff for new inputs is 0.35 and the bundled replay files use 0.40.

Use `POST /api/upload?tracking=true` with a video to opt in. Direct `POST /detect?confidence=0.35&tracking=true&session=clip1` accepts a multipart `file`, emitting one NDJSON object per sampled frame. Omit `session` for a generated namespace. Reuse a session only for deterministic retries of the same input. The gateway supplies the source UUID. A crossing ID is `source:trackId:direction`. A path contains up to eight normalized center points. An absent tracking block means no tracking. Counters are cumulative through that frame. Replay of a frame cannot create a second stored row.

`GET /api/system` forwards the detector's `cutoff` and `replayCutoff` when available. Direct confidence and rule values are inclusive fractions in [0.1, 1]. The display slider spans 0–100% of already retained predictions. A rule at 10% still needs ≥35% on new default inference. Recorded clips cannot recover boxes below 40%. Changing a rule leaves prior results intact. Uploaded historical frames lacking cutoff metadata display an unknown cutoff.
