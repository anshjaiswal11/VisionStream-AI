import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { Pool } from 'pg'
import { MongoClient } from 'mongodb'
import { createClient } from 'redis'

export const env = process.env
export const role = env.SERVICE || 'local'
export const local = role === 'local'
export const dir = resolve(env.DATA_DIR || 'data')
export type Box = { label: string; score: number; box: number[]; trackId?: number; path?: [number, number][] }
export type Tracking = {
  confirmed: number
  entries: number
  exits: number
  line: number
  crossings: { id: string; trackId: number; direction: 'entry' | 'exit' }[]
}
export type Frame = { time: number; boxes: Box[]; latency: number; cutoff?: number; tracking?: Tracking }
export type Detection = Frame & { id: string; source: string; stamp: number }
export type Source = {
  id: string
  name: string
  kind: string
  status: string
  created: number
  error?: string
  mime: string
}

const schema = [
  'CREATE TABLE IF NOT EXISTS users (email TEXT PRIMARY KEY, password TEXT NOT NULL, role TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS sources (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, created DOUBLE PRECISION NOT NULL, status TEXT NOT NULL, mime TEXT NOT NULL, error TEXT)',
  'CREATE TABLE IF NOT EXISTS stats (id TEXT PRIMARY KEY, source TEXT NOT NULL, stamp DOUBLE PRECISION NOT NULL, latency REAL NOT NULL, counts TEXT NOT NULL, confidence REAL NOT NULL)',
  'CREATE INDEX IF NOT EXISTS stats_source ON stats(source,stamp)',
  'CREATE TABLE IF NOT EXISTS rules (label TEXT PRIMARY KEY, threshold REAL NOT NULL)',
  'CREATE TABLE IF NOT EXISTS alerts (id TEXT PRIMARY KEY, source TEXT NOT NULL, stamp DOUBLE PRECISION NOT NULL, label TEXT NOT NULL, score REAL NOT NULL, seen INTEGER DEFAULT 0)',
  'CREATE INDEX IF NOT EXISTS alerts_stamp ON alerts(stamp DESC)',
]

let db: DatabaseSync
let pool: Pool
let mongo: MongoClient
let redis: ReturnType<typeof createClient>
export async function query(sql: string, args: (string | number)[] = []): Promise<any[]> {
  if (!local) {
    let i = 0
    return (
      await pool.query(
        sql.replace(/\?/g, () => '$' + ++i),
        args,
      )
    ).rows
  }
  return db.prepare(sql).all(...args)
}

export async function openStore() {
  if (local) {
    mkdirSync(dir, { recursive: true })
    db = new DatabaseSync(resolve(dir, 'vision.db'))
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;')
    db.exec(
      'CREATE TABLE IF NOT EXISTS frames(id TEXT PRIMARY KEY, source TEXT, stamp REAL, value TEXT); CREATE INDEX IF NOT EXISTS frame_source ON frames(source,stamp); CREATE TABLE IF NOT EXISTS dead(id TEXT PRIMARY KEY, value TEXT)',
    )
  } else {
    pool = new Pool({ connectionString: env.DATABASE_URL, max: 8 })
    pool.on('error', console.error)
    if (['gateway', 'detection'].includes(role)) {
      mongo = new MongoClient(env.MONGO_URL!, { maxPoolSize: 12 })
      await mongo.connect()
      await collection().createIndex({ source: 1, stamp: -1 })
      await collection().createIndex({ 'boxes.label': 1, stamp: -1 })
    }
    if (role === 'gateway') {
      redis = createClient({ url: env.REDIS_URL, disableOfflineQueue: true })
      redis.on('error', (e) => console.error(e.message))
      await redis.connect()
    }
  }
  // Serialize first boot across replicas, including concurrent CREATE INDEX.
  if (local) for (const sql of schema) await query(sql)
  else {
    const c = await pool.connect()
    try {
      await c.query('BEGIN')
      await c.query('SELECT pg_advisory_xact_lock(165020)')
      for (const sql of schema) await c.query(sql)
      await c.query('COMMIT')
    } catch (e) {
      await c.query('ROLLBACK')
      throw e
    } finally {
      c.release()
    }
  }
}

function collection() {
  return mongo.db().collection<Detection & { _id: string }>('frames')
}
export async function saveFrame(e: Detection) {
  if (local)
    await query('INSERT OR IGNORE INTO frames VALUES(?,?,?,?)', [e.id, e.source, e.stamp, JSON.stringify(e)])
  else await collection().updateOne({ _id: e.id }, { $setOnInsert: e }, { upsert: true })
}
export async function getFrames(source: string) {
  if (local)
    return (await query('SELECT value FROM frames WHERE source=? ORDER BY stamp DESC LIMIT 1000', [source]))
      .reverse()
      .map((r) => JSON.parse(r.value))
  return (await collection().find({ source }).sort({ stamp: -1 }).limit(1000).toArray()).reverse()
}
export async function history(source: string, label: string, page: number) {
  const skip = (page - 1) * 20
  let rows
  if (local) {
    rows = (
      await query(
        `SELECT f.value,j.value AS item FROM frames f, json_each(f.value,'$.boxes') j
      WHERE (?='' OR source=?) AND (?='' OR json_extract(j.value,'$.label')=?)
      ORDER BY stamp DESC, f.id, j.key LIMIT 21 OFFSET ?`,
        [source, source, label, label, skip],
      )
    ).map((r) => {
      const { boxes, ...frame } = JSON.parse(r.value)
      return { ...frame, ...JSON.parse(r.item) }
    })
  } else {
    rows = await collection()
      .aggregate([
        { $match: { ...(source ? { source } : {}), ...(label ? { 'boxes.label': label } : {}) } },
        { $sort: { stamp: -1, _id: 1 } },
        { $unwind: '$boxes' },
        ...(label ? [{ $match: { 'boxes.label': label } }] : []),
        { $skip: skip },
        { $limit: 21 },
        { $replaceRoot: { newRoot: { $mergeObjects: ['$$ROOT', '$boxes'] } } },
        { $unset: 'boxes' },
      ])
      .toArray()
  }
  return { items: rows.slice(0, 20), more: rows.length > 20 }
}
export async function stats(source: string) {
  const key = 'stats:' + source
  const hit = await redis?.get(key).catch(() => null)
  if (hit) return JSON.parse(hit)
  const rows = await query(
    'SELECT stamp,latency,counts,confidence FROM stats WHERE source=? ORDER BY stamp DESC LIMIT 1000',
    [source],
  )
  const data = rows.reverse().map((r) => ({ ...r, counts: JSON.parse(r.counts) }))
  await redis?.set(key, JSON.stringify(data), { EX: 2 }).catch(() => null)
  return data
}
export async function closeStore() {
  db?.close()
  await Promise.all([pool?.end(), mongo?.close(), redis?.isOpen && redis.close()])
}
