import { useState, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowRight,
  Bell,
  ChartNoAxesCombined,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  CloudUpload,
  LayoutDashboard,
  LogOut,
  Plus,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react'
import '@fontsource-variable/inter/index.css'
import './style.css'
import {
  api,
  User,
  Source,
  Stats,
  Frame,
  Row,
  Alerts,
  System,
  clock,
  duration,
  title,
  pct,
  fileForm,
} from './data'
import { Monitor, SelectSource } from './Monitor'
import { Metrics, Charts } from './charts'

const tabs = ['Dashboard', 'History', 'Analytics', 'Alerts']
const icons = [LayoutDashboard, Clock3, ChartNoAxesCombined, Bell]
function Brand() {
  return (
    <div className="brand">
      <img src="/logo.svg" />
      VisionStream<span>AI</span>
    </div>
  )
}
function Login({ login, demo }: { login: (u: User) => void; demo: boolean }) {
  const [error, set] = useState('')
  async function send(path: string, body: any) {
    try {
      login(await api('auth/' + path, body))
    } catch (e) {
      set((e as Error).message)
    }
  }
  return (
    <div className="center">
      <form
        className="panel form"
        onSubmit={(e) => {
          e.preventDefault()
          send('login', Object.fromEntries(new FormData(e.currentTarget)))
        }}
      >
        <Brand />
        <h1>Sign in</h1>
        <label>
          Email
          <input name="email" type="email" required />
        </label>
        <label>
          Password
          <input name="password" type="password" required />
        </label>
        <button className="primary">
          Sign in <ArrowRight />
        </button>
        {error && <p>{error}</p>}
        {demo && (
          <>
            <small>Local demo access</small>
            <div className="row">
              {['admin', 'viewer'].map((role) => (
                <button className="secondary" key={role} type="button" onClick={() => send('demo', { role })}>
                  {title(role)}
                </button>
              ))}
            </div>
          </>
        )}
      </form>
    </div>
  )
}
function UploadModal({ add, close }: { add: (s: Source) => void; close: () => void }) {
  const [file, set] = useState<File>(),
    [tracking, track] = useState(false),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  async function upload() {
    if (!file) return
    if (file.size > 100 * 1024 ** 2) return fail('The file exceeds 100 MB.')
    wait(true)
    try {
      add(
        await api(
          tracking && file.type.startsWith('video/') ? 'upload?tracking=true' : 'upload',
          fileForm(file),
        ),
      )
    } catch (e) {
      fail((e as Error).message)
      wait(false)
    }
  }
  return (
    <div
      className="shade"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) close()
      }}
    >
      <div role="dialog" aria-label="Upload media" className="panel form">
        <div className="between">
          <h2>Upload media</h2>
          <button className="icon" disabled={busy} onClick={close}>
            <X />
          </button>
        </div>
        <label
          className="drop"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            set(e.dataTransfer.files[0])
          }}
        >
          <CloudUpload />
          <b>{file ? file.name : 'Drop a file here or browse'}</b>
          <small>
            JPEG, PNG, WebP, MP4 or WebM
            <br />
            Up to 100 MB and 2 minutes
          </small>
          <input
            hidden
            type="file"
            accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
            onChange={(e) => set(e.target.files?.[0])}
          />
        </label>
        {file?.type.startsWith('video/') && (
          <label className="track-option">
            <input type="checkbox" checked={tracking} onChange={(e) => track(e.target.checked)} />
            Track vehicles and count crossings
          </label>
        )}
        {error && <small>{error}</small>}
        <button className="primary" disabled={!file || busy} onClick={upload}>
          {busy ? 'Uploading…' : 'Run detection'}
          <ArrowRight />
        </button>
      </div>
    </div>
  )
}
type PageProps = { sources: Source[]; sys: System; fail: (s: string) => void }
function History({
  sources,
  sys,
  fail,
  inspect,
  initial,
}: { initial: string; inspect: (r: Row) => void } & PageProps) {
  const [source, choose] = useState(initial),
    [page, go] = useState(1),
    [label, filter] = useState('')
  const [records, set] = useState<{ items: Row[]; more: boolean }>()
  useEffect(() => {
    let valid = true
    api('history?' + new URLSearchParams({ source, label, page: String(page) }))
      .then((r) => {
        if (valid) set(r)
      })
      .catch((e) => fail(e.message))
    return () => {
      valid = false
    }
  }, [source, label, page])
  return (
    <section className="panel list">
      <div className="row toolbar">
        <select
          aria-label="History source"
          value={source}
          onChange={(e) => {
            choose(e.target.value)
            go(1)
          }}
        >
          <option value="">All sources</option>
          {sources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Object class"
          value={label}
          onChange={(e) => {
            filter(e.target.value)
            go(1)
          }}
        >
          <option value="">All classes</option>
          {sys.labels.map((l) => (
            <option value={l} key={l}>
              {title(l)}
            </option>
          ))}
        </select>
      </div>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              {['Object', 'Confidence', 'Source', 'Captured', 'Frame time', 'Inference', ''].map((l) => (
                <th key={l}>{l}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {records?.items.map((r, i) => (
              <tr key={i} onClick={() => inspect(r)}>
                <td>{title(r.label)}</td>
                <td className="highlight">{pct(r.score)}</td>
                <td>{sources.find((s) => s.id === r.source)?.name}</td>
                <td>
                  {new Date(r.stamp).toLocaleDateString()} · {clock(r.stamp)}
                </td>
                <td>{r.time.toFixed(2)}s</td>
                <td>{r.latency.toFixed(1)} ms</td>
                <td>
                  <button aria-label="Inspect frame">
                    <ChevronRight />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!records?.items.length && <p className="blank">{records ? 'No matching detections' : 'Loading…'}</p>}
      <div className="row toolbar">
        <button className="icon" disabled={page === 1} onClick={() => go(page - 1)}>
          <ChevronLeft />
        </button>
        Page {page}
        <button className="icon" disabled={!records?.more} onClick={() => go(page + 1)}>
          <ChevronRight />
        </button>
      </div>
    </section>
  )
}

function RuleNote({ sys, value }: { sys: System; value: number }) {
  if (sys.cutoff == null) return <small>Inference cutoff unknown.</small>
  const floor = Math.max(sys.cutoff, value)
  return (
    <small className="cutoff" role="status">
      {value < sys.cutoff && 'Below inference cutoff. '}
      New detections need ≥ {pct(floor)}.
      {sys.replayCutoff != null &&
        value < sys.replayCutoff &&
        ' Recorded samples retain ≥ ' + pct(sys.replayCutoff) + '.'}{' '}
      Rules apply to new events only.
    </small>
  )
}

function Notifications({
  sources,
  sys,
  alerts,
  admin,
  fail,
  refresh,
}: PageProps & { alerts: Alerts; admin: boolean; refresh: () => void }) {
  const [label, set] = useState(''),
    [min, change] = useState(70)
  async function send(path: string, body?: object) {
    try {
      await api(path, body, body ? 'POST' : 'DELETE')
      refresh()
    } catch (e) {
      fail((e as Error).message)
    }
  }
  return (
    <div className="grid notifications">
      <section className="panel list">
        <div className="panelhead">
          <h2>Recent alerts</h2>
          {admin && alerts.alerts.length > 0 && (
            <button onClick={() => send('alerts/read', {})}>Mark all read</button>
          )}
        </div>
        {alerts.alerts.map((a) => (
          <div className="notice" key={a.id}>
            <Bell color={a.seen ? 'gray' : 'var(--accent)'} />
            <div>
              {title(a.label)} · {pct(a.score)}
              <small>{sources.find((s) => s.id === a.source)?.name}</small>
            </div>
            <small>{new Date(a.stamp).toLocaleString()}</small>
          </div>
        ))}
        {!alerts.alerts.length && <p className="blank">No alerts yet. Rules apply to new detections.</p>}
      </section>
      <section className="panel list">
        <div className="panelhead">
          <h2>Alert rules</h2>
        </div>
        {alerts.rules.map((r) => (
          <div className="notice" key={r.label}>
            <div>
              {title(r.label)} ≥ {pct(r.threshold)}
              <RuleNote sys={sys} value={r.threshold} />
              {sys.ready && !sys.labels.includes(r.label) && <small>Current model lacks this class.</small>}
            </div>
            {admin && (
              <button onClick={() => send('rules/' + encodeURIComponent(r.label))} aria-label="Delete rule">
                <Trash2 />
              </button>
            )}
          </div>
        ))}
        {admin ? (
          <div className="form">
            <label>
              Object class
              <select value={label} onChange={(e) => set(e.target.value)}>
                <option value="">Choose a class</option>
                {sys.labels.map((l) => (
                  <option key={l} value={l}>
                    {title(l)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Minimum confidence · {min}%
              <input type="range" min="10" max="100" value={min} onChange={(e) => change(+e.target.value)} />
              <RuleNote sys={sys} value={min / 100} />
            </label>
            <button
              disabled={!label}
              className="primary"
              onClick={() => send('rules', { label, threshold: min / 100 })}
            >
              <Plus />
              Save rule
            </button>
          </div>
        ) : (
          <p className="blank">Only administrators can change rules.</p>
        )}
      </section>
    </div>
  )
}
function Workspace({ user, logout }: { user: User; logout: () => void }) {
  const [tab, navigate] = useState(0),
    [sources, setSources] = useState<Source[]>([]),
    [id, setId] = useState('central')
  const [frames, setFrames] = useState<Frame[]>([]),
    [stats, setStats] = useState<Stats[]>([]),
    [seek, seekTo] = useState(0)
  const [sys, system] = useState<System>({ ready: false, local: false, labels: [] })
  const [alerts, setAlerts] = useState<Alerts>({ alerts: [], rules: [] })
  const [upload, modal] = useState(false),
    [menu, open] = useState(false),
    [error, fail] = useState(''),
    [initial, setInitial] = useState('')
  const [stream, camera] = useState<MediaStream | null>(null)
  const admin = user.role === 'admin'
  const source = sources.find((s) => s.id === id)
  async function refresh() {
    const [s, a, c] = await Promise.all([api('sources'), api('alerts'), api('system')])
    setSources(s)
    setAlerts(a)
    system(c)
  }
  useEffect(() => {
    const update = () => refresh().catch((e) => fail(e.message))
    update()
    const t = setInterval(update, 3500)
    return () => clearInterval(t)
  }, [])
  useEffect(() => () => stream?.getTracks().forEach((t) => t.stop()), [stream])
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        open(false)
        modal(false)
      }
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [])
  useEffect(() => {
    let valid = true,
      checks = 0,
      t: number
    const load = async () => {
      try {
        const [f, a] = await Promise.all([stream ? [] : api('frames/' + id), api('analytics/' + id)])
        if (!valid) return
        if (!stream) setFrames(f)
        setStats(a)
        if (
          stream ||
          source?.status === 'processing' ||
          (source?.status === 'ready' && ++checks <= 20 && (checks < 3 || !f.length || a.length !== f.length))
        )
          t = window.setTimeout(load, 1200)
      } catch (e) {
        if (valid) fail((e as Error).message)
      }
    }
    if (source) load()
    return () => {
      valid = false
      clearTimeout(t)
    }
  }, [id, source?.status, stream])
  function select(next: string, seek = 0, live: MediaStream | null = null) {
    camera(live)
    setFrames([])
    setStats([])
    setId(next)
    seekTo(seek)
    fail('')
    if (next === id) {
      api('frames/' + id).then(setFrames)
      api('analytics/' + id).then(setStats)
    }
  }
  function go(i: number, filter = '') {
    open(false)
    setInitial(filter)
    navigate(i)
    seekTo(0)
    if (i !== 0) camera(null)
  }
  function add(s: Source, live: MediaStream | null = null) {
    setSources((prev) => [s, ...prev.filter((x) => x.id !== s.id)])
    modal(false)
    select(s.id, 0, live)
  }
  async function start() {
    if (stream) return camera(null)
    let live
    try {
      live = await navigator.mediaDevices.getUserMedia({ video: true, audio: false })
      add(await api('camera', {}), live)
    } catch (e) {
      live?.getTracks().forEach((t) => t.stop())
      fail('Could not start camera. Check browser permissions and camera availability.')
    }
  }
  const common = { sys, sources, fail }
  return (
    <>
      <header>
        <div className="shell top">
          <Brand />
          <nav>
            {tabs.map((t, i) => {
              const Icon = icons[i]
              return (
                <button key={t} className={tab === i ? 'current' : ''} onClick={() => go(i)}>
                  <Icon />
                  {t}
                  {i === 3 && alerts.alerts.some((a) => !a.seen) && <i className="dot" />}
                </button>
              )
            })}
          </nav>
          <div className="account row">
            <div className="online row">
              <i className={sys.ready ? 'dot' : 'dot off'} />
              {sys.ready ? 'System online' : 'Inference offline'}
            </div>
            <button className="row" aria-label="Account menu" onClick={() => open(!menu)}>
              <span className="avatar">{admin ? 'AD' : 'VW'}</span>
              <ChevronDown size={15} />
            </button>
            {menu && (
              <div className="popup profile">
                <b>{title(user.role)}</b>
                <small>{user.email}</small>
                <small>{sys.local ? 'Local demo' : 'Distributed mode'}</small>
                <button className="row" onClick={logout}>
                  <LogOut />
                  Sign out
                </button>
              </div>
            )}
          </div>
        </div>
      </header>
      <main className="shell">
        <div className="between heading">
          <h1>{['Dashboard', 'Detection history', 'Analytics', 'Alerts'][tab]}</h1>
          {tab === 0 && admin && (
            <div className="row">
              <button className="secondary" onClick={start}>
                <Video />
                {stream ? 'Stop camera' : 'Start camera'}
              </button>
              <button className="primary" onClick={() => modal(true)}>
                <Upload />
                Upload media
              </button>
            </div>
          )}
          {tab === 2 && source && <SelectSource {...{ source, sources, select }} />}
        </div>
        {error && (
          <div role="alert" className="between error">
            {error}
            <button onClick={() => fail('')}>
              <X />
            </button>
          </div>
        )}
        {(tab === 0 || tab === 2) && source && (
          <>
            <Metrics stats={stats} />
            {tab === 0 && (
              <Monitor
                key={id + '-' + seek}
                {...{ source, sources, frames, select, seek, stream, fail }}
                replayCutoff={sys.replayCutoff}
                onFrame={(f) => setFrames((last) => [...last.slice(-999), f])}
                stop={() => camera(null)}
                history={() => go(1, id)}
              />
            )}
            <Charts stats={stats} />
          </>
        )}
        {tab === 1 && (
          <History
            {...common}
            initial={initial}
            inspect={(r) => {
              go(0)
              select(r.source, r.time || 0.0001)
            }}
          />
        )}
        {tab === 3 && <Notifications {...common} {...{ admin, alerts, refresh }} />}
      </main>
      {upload && <UploadModal add={add} close={() => modal(false)} />}
    </>
  )
}

function App() {
  const [user, login] = useState<User | null>(),
    [demo, set] = useState(false)
  useEffect(() => {
    api('auth/session')
      .then(async (r) => {
        set(r.demo)
        if (!r.user && r.demo && !sessionStorage.signedOut) login(await api('auth/demo', {}))
        else login(r.user)
      })
      .catch(() => login(null))
    window.addEventListener('expired', () => login(null))
  }, [])
  return user ? (
    <Workspace
      user={user}
      logout={async () => {
        await api('auth/logout', {})
        sessionStorage.signedOut = 'yes'
        login(null)
      }}
    />
  ) : user === undefined ? (
    <div className="center">
      <Brand />
    </div>
  ) : (
    <Login login={login} demo={demo} />
  )
}
createRoot(document.getElementById('root')!).render(<App />)
