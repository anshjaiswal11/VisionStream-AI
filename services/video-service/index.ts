import { Router, Request, Response } from 'express'
import multer from 'multer'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Frame, Source, dir, env, query } from '../store'
import { publish } from '../kafka'

export const cv = env.CV_URL || 'http://127.0.0.1:8000'
const samples: Record<string, string> = { central: 'Central Intersection', highway: 'North Highway' }
const assets = resolve('frontend/dist')
const mimeTypes = ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm']
const jobs = new Set<Promise<void>>()
let queue = Promise.resolve()
let stopping = false
function schedule(source: Source) {
  queue = queue
    .then(async () => {
      if (stopping) return
      try {
        const commit = async (f: Frame) =>
          publish({
            ...f,
            id: source.id + ':' + f.time,
            stamp: source.created + Math.round(f.time * 1000),
            source: source.id,
          })
        if (source.kind === 'sample') {
          const frames: Frame[] = JSON.parse(readFileSync(join(assets, source.id + '.json'), 'utf8'))
          for (const f of frames) await commit(f)
        } else {
          const path = join(dir, source.id)
          await infer(
            await readFile(path),
            source.mime,
            commit,
            existsSync(path + '.track') ? source.id : undefined,
          )
        }
        await query("UPDATE sources SET status='ready' WHERE id=?", [source.id])
        console.log('Processed', source.id)
      } catch (err) {
        console.error(source.id, err)
        await query("UPDATE sources SET status='failed',error=? WHERE id=?", [
          String(err).slice(0, 180),
          source.id,
        ])
      }
    })
    .catch(console.error)
  jobs.add(queue)
  const current = queue
  void current.finally(() => jobs.delete(current))
}
export async function drain() {
  stopping = true
  await Promise.allSettled(jobs)
}
async function infer(bytes: Buffer, mime: string, commit: (f: Frame) => Promise<void>, session?: string) {
  const data = new FormData()
  data.append('file', new Blob([new Uint8Array(bytes)], { type: mime }), 'media')
  const params = session ? '?tracking=true&session=' + encodeURIComponent(session) : ''
  const result = await fetch(cv + '/detect' + params, {
    body: data,
    method: 'POST',
    signal: AbortSignal.timeout(240000),
  })
  if (!result.ok || !result.body)
    throw Error(result.status === 422 ? 'Unsupported or damaged media' : 'Inference unavailable')
  const reader = result.body.pipeThrough(new TextDecoderStream()).getReader()
  let pending = '',
    count = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    const lines = (pending + value).split('\n')
    pending = lines.pop()!
    for (const line of lines) {
      if (!line) continue
      const f = JSON.parse(line)
      if (f.error) throw Error(f.error)
      await commit(f)
      count++
    }
  }
  if (!count || pending) throw Error('No complete frames received')
}
async function insert(s: Source) {
  await query(
    'INSERT INTO sources(id,name,kind,created,status,mime) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING',
    [s.id, s.name, s.kind, s.created, s.status, s.mime],
  )
}
export async function videoService() {
  mkdirSync(dir, { recursive: true })
  for (const [id, name] of Object.entries(samples)) {
    await insert({
      id,
      name,
      created: Date.now() - (id === 'central' ? 60000 : 120000),
      mime: 'video/mp4',
      kind: 'sample',
      status: 'processing',
    })
  }
  for (const source of await query("SELECT * FROM sources WHERE status='processing' ORDER BY created DESC"))
    schedule(source)
  const upload = multer({ dest: dir, limits: { fileSize: 100 * 1024 * 1024, files: 1, fields: 0 } })
  const router = Router()
  router.post('/upload', upload.single('file'), async (req: Request, res: Response) => {
    const file = req.file
    if (!file) return res.status(400).json({ message: 'Select a file' })
    if (!mimeTypes.includes(file.mimetype) || !file.size) {
      await unlink(file.path)
      return res.status(415).json({ message: 'Unsupported or empty media' })
    }
    const id = crypto.randomUUID()
    await rename(file.path, join(dir, id))
    // Persist the opt-in beside this upload so a restarted worker repeats the same request.
    if (req.query.tracking === 'true' && file.mimetype.startsWith('video/'))
      await writeFile(join(dir, id + '.track'), '', { flag: 'wx' })
    const source = {
      id,
      name: file.originalname.slice(0, 100),
      kind: file.mimetype.split('/')[0],
      mime: file.mimetype,
      status: 'processing',
      created: Date.now(),
    }
    await insert(source)
    schedule(source)
    res.status(202).json(source)
  })
  router.get('/media/:id', async (req, res) => {
    const [s] = await query('SELECT * FROM sources WHERE id=?', [req.params.id])
    if (!s || s.kind === 'camera') return res.sendStatus(404)
    res.type(s.mime)
    // Check only the relative filename for dotfiles, even in a hidden checkout.
    const sample = s.kind === 'sample'
    res.sendFile(sample ? s.id + '.mp4' : s.id, { root: sample ? assets : dir })
  })
  router.post('/camera', async (_, res) => {
    const s = {
      id: crypto.randomUUID(),
      name: 'Webcam',
      kind: 'camera',
      created: Date.now(),
      status: 'ready',
      mime: 'image/jpeg',
    }
    await insert(s)
    res.json(s)
  })
  const capture = multer({ limits: { fileSize: 4 * 1024 * 1024, files: 1, fields: 0 } })
  router.post('/camera/:id', capture.single('file'), async (req, res) => {
    const [s] = await query("SELECT * FROM sources WHERE kind='camera' AND id=?", [String(req.params.id)])
    if (!s || !req.file || req.file.size < 3 || req.file.buffer.readUInt16BE(0) !== 0xffd8)
      return res.sendStatus(400)
    const stamp = Date.now()
    let event
    await infer(req.file.buffer, 'image/jpeg', async (f) => {
      event = { ...f, id: crypto.randomUUID(), source: s.id, stamp, time: (stamp - s.created) / 1000 }
      await publish(event)
    })
    res.json(event)
  })
  return router
}
