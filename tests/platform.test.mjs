import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'

const tmp = await mkdtemp(join(tmpdir(), 'vision-test-'))
let service, base, admin, viewer
const pass = crypto.randomUUID()
async function call(path, body, token = admin, method = body ? 'POST' : 'GET') {
  const form = body instanceof FormData
  return fetch(base + '/api/' + path, {
    method,
    headers: { cookie: token || '', ...(form ? {} : { 'Content-Type': 'application/json' }) },
    body: form ? body : JSON.stringify(body),
  })
}
async function until(check) {
  for (let i = 0; i < 180; i++) {
    const v = await check().catch(() => null)
    if (v) return v
    await sleep(200)
  }
  throw Error('Timed out')
}
before(async () => {
  const port = await new Promise((done) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const port = s.address().port
      s.close(() => done(port))
    })
  })
  base = 'http://127.0.0.1:' + port
  service = spawn(process.execPath, ['dist/main.js'], {
    env: { ...process.env, PORT: String(port), SERVICE: 'local', DATA_DIR: tmp, ADMIN_PASSWORD: pass },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  await until(async () => (await fetch(base + '/health')).ok)
  admin = (await call('auth/login', { email: 'admin@visionstream.local', password: pass })).headers
    .get('set-cookie')
    ?.split(';')[0]
  viewer = (await call('auth/demo', { role: 'viewer' })).headers.get('set-cookie')?.split(';')[0]
  assert.ok(admin && viewer)
})
after(async () => {
  if (service && service.exitCode === null)
    await new Promise((done) => {
      service.once('exit', done)
      service.kill()
    })
  await rm(tmp, { recursive: true, force: true, maxRetries: 3 })
})
test('JWT and roles enforce read and write access', async () => {
  assert.equal((await call('sources', undefined, '')).status, 401)
  assert.equal(
    (await call('auth/login', { email: 'admin@visionstream.local', password: 'invalid' })).status,
    401,
  )
  assert.equal((await call('sources', undefined, viewer)).status, 200)
  for (const path of ['upload', 'camera', 'rules', 'alerts/read'])
    assert.equal((await call(path, {}, viewer)).status, 403)
  assert.equal((await call('rules', { label: 'car', threshold: 2 })).status, 400)
})
test('paginated history and analytics agree with the imported video', async () => {
  const frames = await (await call('frames/central')).json()
  const stats = await (await call('analytics/central')).json()
  assert.equal(frames.length, stats.length)
  const count = frames.flatMap((f) => f.boxes).length
  assert.ok(count > 40)
  assert.equal(
    stats.reduce((sum, s) => sum + Object.values(s.counts).reduce((a, b) => a + b, 0), 0),
    count,
  )
  const page = await (await call('history?source=central&label=car&page=2')).json()
  assert.equal(page.items.length, 20)
  assert.ok(page.more && page.items.every((r) => r.source === 'central' && r.label === 'car'))
  assert.equal(
    (await fetch(base + '/api/media/central', { headers: { cookie: admin, Range: 'bytes=0-99' } })).status,
    206,
  )
})
test('real image and camera inference, rule matching, acknowledgement and failures', async () => {
  const bytes = await readFile('tests/traffic.jpg')
  const form = new FormData()
  form.append('file', new Blob([bytes], { type: 'image/jpeg' }), 'sample.jpg')
  assert.equal((await call('rules', { label: 'car', threshold: 0.4 })).status, 201)
  const s = await (await call('upload', form)).json()
  assert.ok(s.id)
  const status = async (id) => (await (await call('sources')).json()).find((r) => r.id === id).status
  await until(async () => (await status(s.id)) === 'ready')
  const camera = await (await call('camera', {})).json()
  const result = await (await call('camera/' + camera.id, form)).json()
  assert.ok(result.boxes.some((b) => b.label === 'car'))
  const getAlerts = async () => (await (await call('alerts')).json()).alerts
  assert.ok((await getAlerts()).some((a) => a.source === s.id && !a.seen))
  await call('alerts/read', {})
  assert.ok((await getAlerts()).every((a) => a.seen))
  assert.equal((await call('rules/car', undefined, admin, 'DELETE')).status, 200)
  form.set('file', new Blob(['bad image'], { type: 'image/jpeg' }), 'invalid.jpg')
  const bad = await (await call('upload', form)).json()
  await until(async () => (await status(bad.id)) === 'failed')
})
test('MP4 processing produces ordered time-coded frames', async () => {
  const body = new FormData()
  body.append(
    'file',
    new Blob([await readFile('frontend/public/highway.mp4')], { type: 'video/mp4' }),
    'highway.mp4',
  )
  const source = await (await call('upload', body)).json()
  const status = await until(async () => {
    const s = (await (await call('sources')).json()).find((r) => r.id === source.id)
    if (s.status !== 'processing') return s
  })
  assert.equal(status.status, 'ready', status.error)
  const frames = await (await call('frames/' + source.id)).json()
  assert.ok(frames.length > 5 && frames[0].time === 0 && frames[1].time > 0)
  assert.ok(frames.every((f) => !f.tracking && f.boxes.every((b) => b.trackId === undefined)))
  assert.ok(frames.every((f) => f.cutoff === 0.35))
  const tracked = await (await call('upload?tracking=true', body)).json()
  await until(async () =>
    (await (await call('sources')).json()).some((s) => s.id === tracked.id && s.status === 'ready'),
  )
  const next = await (await call('frames/' + tracked.id)).json()
  assert.deepEqual(
    next.map((f) => f.boxes.map(({ trackId, path, ...b }) => b)),
    frames.map((f) => f.boxes),
  )
  assert.ok(next.at(-1).tracking.confirmed > 0)
  assert.ok(next.some((f) => f.boxes.some((b) => b.trackId && b.path.length >= 2)))
  const ids = next.flatMap((f) => f.tracking.crossings.map((c) => c.id))
  assert.equal(new Set(ids).size, next.at(-1).tracking.entries + next.at(-1).tracking.exits)
})

test('saved replay data, original IDs and legacy rules stay usable', async () => {
  for (const id of ['central', 'highway']) {
    const original = JSON.parse(await readFile('frontend/public/' + id + '.json', 'utf8'))
    const frames = await (await call('frames/' + id)).json()
    assert.deepEqual(
      frames.map(({ time, boxes, latency }) => ({ time, boxes, latency })),
      original,
    )
    assert.equal(frames[0].id, id + ':0')
  }
  for (const threshold of [0.1, 0.35, 0.4, 1]) {
    assert.equal((await call('rules', { label: 'bus', threshold })).status, 201)
    assert.equal(
      (await (await call('alerts')).json()).rules.find((r) => r.label === 'bus').threshold,
      threshold,
    )
  }
  await call('rules/bus', undefined, admin, 'DELETE')
})
