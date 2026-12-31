import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'

const base = 'http://127.0.0.1:' + (process.env.WEB_PORT || 3001) + '/api/'
let cookie = ''
async function send(route, data, method = data ? 'POST' : 'GET') {
  const multipart = data instanceof FormData
  const res = await fetch(base + route, {
    method,
    headers: { cookie, ...(multipart ? {} : { 'content-type': 'application/json' }) },
    body: multipart ? data : JSON.stringify(data),
  })
  if (!res.ok) throw Error(route + ' ' + res.status + ' ' + (await res.text()).slice(0, 200))
  if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0]
  return res.json()
}
async function eventually(fn) {
  for (let i = 0; i < 90; i++) {
    if (await fn()) return
    await sleep(1000)
  }
  throw Error('Event projection timeout')
}

assert.equal((await send('auth/session')).demo, false)
const viewer = await send('auth/login', {
  email: 'viewer@visionstream.local',
  password: process.env.VIEWER_PASSWORD,
})
assert.equal(viewer.role, 'viewer')
await assert.rejects(send('camera', {}), /403/)
await send('auth/login', { email: 'admin@visionstream.local', password: process.env.ADMIN_PASSWORD })
assert.equal((await send('system')).ready, true)
await eventually(async () => (await send('frames/central')).length > 100)
const rule = (await send('alerts')).rules.find((r) => r.label === 'car')
try {
  await send('rules', { label: 'car', threshold: 0.4 })
  const form = new FormData()
  form.append(
    'file',
    new Blob([await readFile('tests/traffic.jpg')], { type: 'image/jpeg' }),
    'Cluster check.jpg',
  )
  const start = performance.now()
  const { id } = await send('upload', form)
  await eventually(async () => {
    const s = (await send('sources')).find((s) => s.id === id)
    if (s.status === 'failed') throw Error(s.error)
    return (
      (await send('history?source=' + id)).items.length > 0 &&
      (await send('analytics/' + id)).length === 1 &&
      (await send('alerts')).alerts.some((a) => a.source === id)
    )
  })
  console.log(
    'Image upload through visible history, analytics and alert (ms)',
    Math.round(performance.now() - start),
  )
  const media = await fetch(base + 'media/' + id, { headers: { cookie, Range: 'bytes=0-99' } })
  assert.equal(media.status, 206)
  if (process.argv.includes('--video')) {
    form.set(
      'file',
      new Blob([await readFile('frontend/public/highway.mp4')], { type: 'video/mp4' }),
      'highway.mp4',
    )
    const video = await send('upload?tracking=true', form)
    await eventually(async () => {
      const source = (await send('sources')).find((s) => s.id === video.id)
      if (source.status === 'failed') throw Error(source.error)
      const frames = await send('frames/' + video.id)
      return (
        source.status === 'ready' &&
        frames.at(-1)?.tracking?.confirmed > 0 &&
        frames.length === (await send('analytics/' + video.id)).length
      )
    })
    console.log('Verified tracked MP4 through the broker')
  }
  console.log(
    'Verified sign-in, viewer restrictions, inference, range playback and all three Kafka consumers',
  )
} finally {
  if (rule) await send('rules', rule)
  else await send('rules/car', undefined, 'DELETE')
}
