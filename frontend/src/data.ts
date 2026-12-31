export type User = { role: 'admin' | 'viewer'; email: string }
export type Source = {
  id: string
  name: string
  kind: string
  mime: string
  status: string
  created: number
  error?: string
}
export type Box = { label: string; score: number; box: number[]; trackId?: number; path?: [number, number][] }
export type Tracking = {
  confirmed: number
  entries: number
  exits: number
  line: number
  crossings: { id: string; trackId: number; direction: 'entry' | 'exit' }[]
}
export type Frame = {
  id: string
  source: string
  time: number
  stamp: number
  boxes: Box[]
  latency: number
  cutoff?: number
  tracking?: Tracking
}
export type Row = Frame & Box
export type Stats = { stamp: number; counts: Record<string, number>; confidence: number; latency: number }
export type Alerts = {
  rules: { label: string; threshold: number }[]
  alerts: { id: string; source: string; stamp: number; label: string; score: number; seen: number }[]
}
export type System = {
  ready: boolean
  local: boolean
  labels: string[]
  cutoff?: number
  replayCutoff?: number
}
export async function api<T = any>(path: string, body?: any, method = body ? 'POST' : 'GET'): Promise<T> {
  const form = body instanceof FormData
  const r = await fetch('/api/' + path, {
    method,
    headers: form ? {} : { 'Content-Type': 'application/json' },
    body: form ? body : JSON.stringify(body),
  })
  const result = await r.json().catch(() => ({}))
  if (r.status === 401 && !path.startsWith('auth')) window.dispatchEvent(new Event('expired'))
  if (!r.ok) throw Error(result.message || 'Request failed (' + r.status + ')')
  return result
}
export const pct = (v: number) => (v * 100).toFixed(1) + '%'
export const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour12: false })
export const duration = (t: number) =>
  [Math.floor(t / 60), Math.floor(t % 60)].map((v) => String(v).padStart(2, '0')).join(':')
export const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
export const palette = ['#b5fa68', '#ac98ff', '#52d9ee', '#ffb465', '#ff818d', '#68a5ff']
export function totals(stats: Stats[]) {
  const counts: Record<string, number> = {}
  let score = 0,
    latency = 0,
    count = 0
  for (const s of stats) {
    for (const [label, n] of Object.entries(s.counts)) {
      counts[label] = (counts[label] || 0) + n
      count += n
    }
    score += s.confidence
    latency += s.latency
  }
  return {
    count,
    classes: Object.entries(counts).sort((a, b) => b[1] - a[1]),
    confidence: score / (count || 1),
    latency: latency / (stats.length || 1),
  }
}
export const fileForm = (file: Blob) => {
  const form = new FormData()
  form.append('file', file, file instanceof File ? file.name : 'webcam.jpg')
  return form
}
