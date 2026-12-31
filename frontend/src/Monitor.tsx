import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  ArrowUpRight,
  Camera,
  ChevronDown,
  EyeOff,
  Film,
  Maximize,
  Pause,
  Play,
  Scan,
  SlidersHorizontal,
  Video,
  X,
  Square,
} from 'lucide-react'
import { api, Box, Frame, Source, clock, duration, pct, title, fileForm } from './data'

export function SelectSource({
  source,
  sources,
  select,
}: {
  source: Source
  sources: Source[]
  select: (id: string) => void
}) {
  return (
    <label className="select source">
      <Video />
      <select aria-label="Media source" value={source.id} onChange={(e) => select(e.target.value)}>
        {sources.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
            {s.kind === 'camera' ? ' · ' + clock(s.created) : ''}
          </option>
        ))}
      </select>
      <ChevronDown />
    </label>
  )
}

type Props = {
  replayCutoff?: number
  source: Source
  sources: Source[]
  frames: Frame[]
  select: (id: string) => void
  history: () => void
  stream: MediaStream | null
  stop: () => void
  fail: (s: string) => void
  seek: number
  onFrame: (frame: Frame) => void
}
type Media = HTMLVideoElement | HTMLImageElement | HTMLCanvasElement
function dimensions(node: Media) {
  if (node instanceof HTMLCanvasElement) return [node.width, node.height]
  return node instanceof HTMLVideoElement
    ? [node.videoWidth, node.videoHeight]
    : [node.naturalWidth, node.naturalHeight]
}
function Thumb({ item, node }: { item: Box; node: Media | null }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    if (!node || !ref.current) return
    const [w, h] = dimensions(node)
    if (!w || !h) return
    const [x, y, r, b] = item.box
    const width = Math.min(w, Math.max((r - x) * w, (b - y) * h * 1.45) * 1.34)
    const height = width / 1.45
    const ctx = ref.current.getContext('2d')!
    ctx.drawImage(
      node,
      Math.max(0, Math.min(w - width, ((x + r) * w) / 2 - width / 2)),
      Math.max(0, Math.min(h - height, ((y + b) * h) / 2 - height / 2)),
      width,
      height,
      0,
      0,
      132,
      90,
    )
  }, [item, node])
  return <canvas width="132" height="90" ref={ref} />
}

function overlays(boxes: Box[], sample: boolean, tracks: boolean) {
  const used: number[][] = []
  return boxes.map((item, i) => {
    const [x, y, r, b] = item.box
    if (
      sample &&
      boxes.length > 1 &&
      (used.length >= 6 ||
        y < 0.11 ||
        b > 0.93 ||
        x > 0.91 ||
        used.some(([a, c, d, e]) => x < d + 0.015 && r + 0.015 > a && y < e + 0.06 && b + 0.06 > c))
    )
      return null
    used.push(item.box)
    return (
      <div
        key={i}
        className="boundary"
        style={{
          left: x * 100 + '%',
          top: y * 100 + '%',
          width: (r - x) * 100 + '%',
          height: (b - y) * 100 + '%',
        }}
      >
        <b
          style={{
            top: y < 0.07 ? 0 : undefined,
            left: x > 0.78 ? 'auto' : undefined,
            right: x > 0.78 ? -2 : undefined,
          }}
        >
          {title(item.label)}
          {tracks && item.trackId ? ' #' + item.trackId : ''} {Math.round(item.score * 100)}%
        </b>
      </div>
    )
  })
}

export function Monitor({
  replayCutoff,
  source,
  sources,
  select,
  frames,
  history,
  seek,
  stream,
  stop,
  fail,
  onFrame,
}: Props) {
  const player = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const preview = useRef<HTMLCanvasElement>(null)
  const photo = useRef<HTMLImageElement>(null)
  const [pos, setPos] = useState(seek),
    [length, setLength] = useState(0),
    [playing, setPlaying] = useState(false)
  const [visible, show] = useState(true),
    [tracks, showTracks] = useState(true),
    [settings, toggle] = useState(false),
    [min, setMin] = useState(0)
  const [ratio, setRatio] = useState(16 / 9),
    [active, focus] = useState(-1),
    [filter, setFilter] = useState('')
  const camera = source.kind === 'camera',
    image = source.kind === 'image',
    sample = source.kind === 'sample'
  const src = '/api/media/' + source.id
  const nearest = frames.findLast((f) => f.time <= pos + (sample ? 0.063 : 0.125)) ?? frames[0]
  const frame = camera
    ? frames.at(-1)
    : image || !nearest || Math.abs(pos - nearest.time) < 0.32
      ? nearest
      : undefined
  const boxes = frame?.boxes.filter((b) => b.score >= min / 100 && (!filter || b.label === filter)) || []
  const labels = useMemo(
    () => Array.from(new Set(frames.flatMap((f) => f.boxes.map((b) => b.label)))).sort(),
    [frames],
  )
  const media = image ? photo.current : camera ? video.current : preview.current
  const cutoff = sample ? replayCutoff : (frame?.cutoff ?? frames[0]?.cutoff)
  const selected = active >= 0 && boxes[active] ? [boxes[active]] : boxes
  const tracking = frame?.tracking
  const drawTracks = !!tracking && tracks && visible
  // Draw once per decoded frame. Cropping each thumbnail from the video directly
  // can force a separate video texture read for every object in a crowded scene.
  function paint(el: HTMLVideoElement, time: number) {
    const c = preview.current
    if (!c || !el.videoWidth || el.readyState < 2) return
    if (c.width !== el.videoWidth || c.height !== el.videoHeight) {
      c.width = el.videoWidth
      c.height = el.videoHeight
    }
    c.getContext('2d', { alpha: false })!.drawImage(el, 0, 0)
    flushSync(() => setPos(time))
  }
  useEffect(() => {
    const el = video.current
    if (!el || !stream || !camera) return
    el.srcObject = stream
    let cancelled = false,
      timer: number
    const canvas = document.createElement('canvas')
    async function capture() {
      if (cancelled || !el) return
      try {
        if (el.videoWidth && !el.paused) {
          canvas.width = Math.min(960, el.videoWidth)
          canvas.height = (canvas.width * el.videoHeight) / el.videoWidth
          canvas.getContext('2d')!.drawImage(el, 0, 0, canvas.width, canvas.height)
          const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88))
          if (blob && !cancelled) {
            const result = await api<Frame>('camera/' + source.id, fileForm(blob))
            if (!cancelled) onFrame(result)
          }
        }
      } catch (e) {
        if (!cancelled) {
          fail(String(e))
          stop()
        }
        return
      }
      timer = window.setTimeout(capture, 250)
    }
    capture()
    return () => {
      cancelled = true
      clearTimeout(timer)
      el.srcObject = null
    }
  }, [stream, source.id])
  useEffect(() => {
    const el = video.current
    if (!playing || camera || !el) return
    if (!el.requestVideoFrameCallback) {
      const id = setInterval(() => paint(el, el.currentTime), 30)
      return () => clearInterval(id)
    }
    let handle: number
    const update: VideoFrameRequestCallback = (_, meta) => {
      paint(el, meta.mediaTime)
      handle = el.requestVideoFrameCallback(update)
    }
    handle = el.requestVideoFrameCallback(update)
    return () => el.cancelVideoFrameCallback(handle)
  }, [playing, camera])
  function playback() {
    const el = video.current
    if (!el) return
    focus(-1)
    if (el.paused) void el.play().catch(() => fail('This browser cannot play the selected video.'))
    else el.pause()
  }
  function snapshot() {
    if (!media) return
    const [w, h] = dimensions(media)
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    const ctx = c.getContext('2d')!
    ctx.drawImage(media, 0, 0)
    if (drawTracks) {
      ctx.strokeStyle = '#52d9ee'
      ctx.lineWidth = 3
      ctx.beginPath()
      ctx.moveTo(0, h * tracking.line)
      ctx.lineTo(w, h * tracking.line)
      for (const item of selected) {
        item.path?.forEach(([x, y], i) => (i ? ctx.lineTo(x * w, y * h) : ctx.moveTo(x * w, y * h)))
      }
      ctx.stroke()
    }
    if (visible)
      for (const {
        label,
        score,
        trackId,
        box: [x, y, r, b],
      } of selected) {
        ctx.strokeStyle = ctx.fillStyle = '#b5fa68'
        ctx.lineWidth = 3
        ctx.font = 'bold 17px sans-serif'
        ctx.strokeRect(x * w, y * h, (r - x) * w, (b - y) * h)
        ctx.fillText(
          title(label) + (drawTracks && trackId ? ' #' + trackId : '') + ' ' + pct(score),
          x * w,
          Math.max(18, y * h - 5),
        )
      }
    const a = document.createElement('a')
    a.download = source.name + '-capture.png'
    a.href = c.toDataURL()
    a.click()
  }
  const status =
    source.status === 'processing'
      ? 'Processing'
      : camera
        ? stream
          ? 'Live'
          : 'Offline'
        : sample
          ? 'Replay'
          : image
            ? 'Image'
            : 'Video'
  const available = source.status !== 'failed' && (!camera || stream)
  return (
    <div className="grid monitor">
      <section className="panel screen">
        <div className="panelhead">
          <h2>Live monitor</h2>
          <SelectSource {...{ source, sources, select }} />
        </div>
        <div className="player" ref={player}>
          <div
            className="scene"
            style={{
              aspectRatio: ratio,
              width: ratio >= 16 / 9 ? '100%' : 'auto',
              height: ratio >= 16 / 9 ? 'auto' : '100%',
            }}
          >
            {source.status === 'failed' ? (
              <p className="blank">{source.error}</p>
            ) : image ? (
              <img
                ref={photo}
                src={src}
                onLoad={(e) => setRatio(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)}
              />
            ) : available ? (
              <>
                {!camera && <canvas className="preview" ref={preview} onClick={playback} />}
                <video
                  ref={video}
                  className={camera ? undefined : 'decoder'}
                  src={camera ? undefined : src}
                  autoPlay={!seek}
                  playsInline
                  muted
                  loop
                  onClick={playback}
                  onLoadedMetadata={(e) => {
                    const v = e.currentTarget
                    setRatio(v.videoWidth / v.videoHeight)
                    if (!camera) {
                      setLength(v.duration)
                      if (seek) v.currentTime = seek
                      else void v.play().catch(() => setPlaying(false))
                    }
                  }}
                  onPlay={() => setPlaying(true)}
                  onPause={(e) => {
                    setPlaying(false)
                    setPos(e.currentTarget.currentTime)
                  }}
                  onLoadedData={(e) => paint(e.currentTarget, e.currentTarget.currentTime)}
                  onSeeked={(e) => paint(e.currentTarget, e.currentTarget.currentTime)}
                  onError={() => {
                    if (!camera) fail('Video preview unavailable. Try an H.264 MP4 or VP9 WebM.')
                  }}
                />
              </>
            ) : (
              <p className="blank">Camera stopped. Only detections were saved.</p>
            )}
            {available && drawTracks && (
              <svg className="paths" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
                <line x1={0} x2={1} y1={tracking.line} y2={tracking.line} />
                {selected.map((b) => b.path && <polyline key={b.trackId} points={b.path.join(' ')} />)}
              </svg>
            )}
            {available && visible && overlays(selected, sample, drawTracks)}
          </div>
          <div className="badge">
            <i className={available ? 'dot' : 'dot off'} />
            {!playing && !image && available ? 'Paused' : status}
          </div>
          {frame && <div className="stamp">{clock(frame.stamp)}</div>}
          <div className="controls">
            {!image && available && (
              <button aria-label={playing ? 'Pause' : 'Play'} onClick={playback}>
                {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
              </button>
            )}
            {!image && !camera && available && (
              <>
                <span>
                  {duration(pos)} / {duration(length)}
                </span>
                <input
                  aria-label="Video position"
                  type="range"
                  min="0"
                  max={length || 1}
                  step=".01"
                  value={pos}
                  style={{
                    background:
                      'linear-gradient(to right, var(--accent) ' +
                      (pos / (length || 1)) * 100 +
                      '%,#ffffff50 0)',
                  }}
                  onChange={(e) => {
                    video.current!.currentTime = +e.target.value
                    setPos(+e.target.value)
                    focus(-1)
                  }}
                />
              </>
            )}
            <div style={{ flex: 1, display: !camera && !image ? 'none' : 'block' }} />
            {camera && stream && (
              <button onClick={stop} title="Stop camera">
                <Square />
              </button>
            )}
            <button
              onClick={() => show(!visible)}
              title={visible ? 'Hide detections' : 'Show detections'}
              className={visible ? 'highlight' : ''}
            >
              {visible ? <Scan /> : <EyeOff />}
            </button>
            <button onClick={snapshot} disabled={!available} title="Save snapshot">
              <Camera />
            </button>
            <button
              title="Fullscreen"
              onClick={() =>
                document.fullscreenElement ? document.exitFullscreen() : player.current?.requestFullscreen()
              }
            >
              <Maximize />
            </button>
          </div>
        </div>
        {(sample || source.kind === 'video') && (
          <div className="tracking">
            {frames[0]?.tracking ? (
              <>
                <label className="track-option">
                  <input type="checkbox" checked={tracks} onChange={(e) => showTracks(e.target.checked)} />
                  Show tracks
                </label>
                {tracks &&
                  (tracking ? (
                    <span>
                      All vehicles · ~{tracking.confirmed} tracks · {tracking.entries} in ↓ · {tracking.exits}{' '}
                      out ↑
                    </span>
                  ) : (
                    'No sample at this time'
                  ))}
              </>
            ) : sample ? (
              'Recorded replay · tracking unavailable'
            ) : source.status === 'processing' ? (
              'Analyzing upload…'
            ) : (
              'Tracking unavailable for this recording'
            )}
          </div>
        )}
      </section>
      <section className="panel feed">
        <div className="panelhead">
          <h2>
            Detection feed <span className="counter">{boxes.length}</span>
          </h2>
          <button
            className={filter || min ? 'icon highlight' : 'icon'}
            aria-label="Filter detections"
            onClick={() => toggle(!settings)}
          >
            <SlidersHorizontal />
          </button>
          {settings && (
            <div className="popup filters">
              <div className="between">
                <b>Filter detections</b>
                <button className="icon" onClick={() => toggle(false)}>
                  <X />
                </button>
              </div>
              <label>
                Object class
                <select
                  value={filter}
                  onChange={(e) => {
                    focus(-1)
                    setFilter(e.target.value)
                  }}
                >
                  <option value="">All classes</option>
                  {labels.map((l) => (
                    <option key={l} value={l}>
                      {title(l)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Display filter · {min}%
                <input
                  value={min}
                  onChange={(e) => {
                    focus(-1)
                    setMin(+e.target.value)
                  }}
                  type="range"
                  min="0"
                  max="100"
                />
              </label>
              <small className="cutoff">
                {cutoff == null ? 'Original cutoff unknown.' : 'Retained range ' + pct(cutoff) + ' – 100%.'}{' '}
                Lowering this filter cannot recover discarded detections.
              </small>
              <div className="between">
                <button
                  onClick={() => {
                    setFilter('')
                    setMin(0)
                  }}
                >
                  Reset
                </button>
                <button className="primary small" onClick={() => toggle(false)}>
                  Apply
                </button>
              </div>
            </div>
          )}
        </div>
        <div className="feedbody">
          <div>
            {boxes.map((box, i) => (
              <button
                className={'event ' + (active === i ? 'chosen' : '')}
                key={i}
                onClick={() => {
                  video.current?.pause()
                  show(true)
                  focus(active === i ? -1 : i)
                }}
                title="Isolate detection"
              >
                {available ? <Thumb item={box} node={media} /> : <Film />}
                <div>
                  <b>{title(box.label)}</b>
                  <span>{clock(frame!.stamp)}</span>
                </div>
                <section>
                  <b>{pct(box.score)}</b>
                  <div>
                    <i style={{ width: box.score * 100 + '%' }} />
                  </div>
                </section>
              </button>
            ))}
            {!boxes.length && (
              <div className="blank">
                {source.status === 'processing'
                  ? 'Processing media…'
                  : min || filter
                    ? 'No matching objects'
                    : 'No objects detected'}
              </div>
            )}
          </div>
        </div>
        <button className="all" onClick={history}>
          View history <ArrowUpRight size={16} />
        </button>
      </section>
    </div>
  )
}
