// Piped only into the temporary project's gateway. Never add failure hooks to the services.
const assert = require('node:assert/strict')
const { Kafka, logLevel, Partitioners } = require('kafkajs')
const { Client } = require('pg')
const { MongoClient } = require('mongodb')
const { setTimeout: sleep } = require('node:timers/promises')
const [run, step, count, state] = process.argv.slice(2)
const n = Number(count)
assert.ok(
  /^vscheck[a-f0-9]{16}$/.test(run) &&
    run === process.env.VS_TEST_ID &&
    process.env.SERVICE === 'gateway' &&
    process.env.KAFKA_BROKERS === 'kafka:9092',
)
assert.ok(n >= 12 && n <= 900 && Number.isInteger(n))
const before = JSON.parse(state)
const kafka = new Kafka({ brokers: ['kafka:9092'], logLevel: logLevel.ERROR })
const admin = kafka.admin()
const producer = kafka.producer({ createPartitioner: Partitioners.DefaultPartitioner })
const pg = new Client({ connectionString: process.env.DATABASE_URL })
const mongo = new MongoClient(process.env.MONGO_URL)
const topic = 'vision.detections.v1',
  dead = topic + '.dead'
const services = ['analytics', 'detection', 'notification']
const source = (i) => run + '-' + (i % 3)
const keys = [0, 1, 2].map(source)
const cut = Math.floor(n / 3)
const malformed = JSON.stringify({ run, invalid: true })
const duplicates = Math.ceil(n / 10)
const sum = (rows) => rows.reduce((total, p) => total + Math.max(0, Number(p.offset)), 0)
async function offsets() {
  const result = {
    published: sum(await admin.fetchTopicOffsets(topic)),
    dead: sum(await admin.fetchTopicOffsets(dead)),
  }
  for (const service of services) {
    const [data] = await admin.fetchOffsets({ groupId: 'vision-' + service + '-v1', topics: [topic] })
    result[service] = sum(data.partitions)
  }
  return result
}
async function until(check) {
  for (let i = 0; i < 120; i++) {
    const value = await check()
    if (value) return value
    await sleep(500)
  }
  throw Error('Timed out during ' + step + ' ' + JSON.stringify(await offsets()))
}
async function send(from, to, epoch) {
  const messages = []
  const sentAt = Date.now()
  for (let i = from; i < to; i++) {
    const key = source(i)
    const trackId = 1
    const value = JSON.stringify({
      id: run + ':' + i,
      source: key,
      time: Math.floor(i / 3) / 1000,
      stamp: epoch + Math.floor(i / 3),
      latency: 1,
      boxes: [
        {
          label: 'car',
          score: 0.4,
          box: [0.1, 0.4, 0.2, 0.65],
          trackId,
          path: [
            [0.15, 0.46],
            [0.15, 0.525],
          ],
        },
      ],
      tracking: {
        line: 0.5,
        confirmed: 1,
        entries: 1,
        exits: 0,
        crossings: i < 3 ? [{ id: key + ':1:entry', trackId, direction: 'entry' }] : [],
      },
    })
    messages.push({ key, value })
    if (i % 10 === 0) messages.push({ key, value })
  }
  if (to === n) messages.push({ key: keys[0], value: malformed })
  await producer.send({ topic, messages })
  return sentAt
}
async function main() {
  await Promise.all([pg.connect(), admin.connect(), producer.connect()])
  if (step === 'start') {
    const initial = await until(async () => {
      const data = await offsets()
      return services.every((k) => data[k] === data.published) && data
    })
    assert.equal(initial.dead, 0, 'Unexpected DLQ records before workload')
    // PostgreSQL sequences survive transaction rollback, forcing precisely one retry.
    await pg.query(`
      INSERT INTO rules VALUES ('car',0.4) ON CONFLICT(label) DO UPDATE SET threshold=0.4;
      CREATE SEQUENCE attempts;
      CREATE TABLE arrivals(seq serial, id text, ms double precision);
      CREATE FUNCTION observe() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.id = '${run}:0' THEN
          IF nextval('attempts') = 1 THEN RAISE EXCEPTION 'test transient'; END IF;
        END IF;
        INSERT INTO arrivals(id,ms) VALUES(NEW.id,extract(epoch FROM clock_timestamp())*1000);
        RETURN NEW;
      END $$;
      CREATE TRIGGER observe AFTER INSERT ON stats FOR EACH ROW EXECUTE FUNCTION observe();`)
    const epoch = Math.floor(Date.now() / 10000) * 10000
    const first = await send(0, cut, epoch)
    return { initial, epoch, first }
  }
  if (step === 'paused') {
    const second = await send(cut, n, before.epoch)
    const data = await offsets()
    const lag = data.published - data.detection
    assert.ok(lag >= n - cut, 'No backlog on the stopped consumer')
    return { second, lag }
  }
  assert.equal(step, 'finish')
  const sent = n + duplicates + 1
  const last = await until(async () => {
    const data = await offsets()
    return (
      data.published >= before.initial.published + sent &&
      services.every((k) => data[k] === data.published) &&
      data
    )
  })
  const elapsedMs = Date.now() - before.first
  assert.equal(last.published - before.initial.published, sent)
  assert.equal(last.dead, 3, 'Expected one rejection per consumer group')
  const rejected = []
  const reader = kafka.consumer({ groupId: run + '-audit' })
  await reader.connect()
  await reader.subscribe({ topic: dead, fromBeginning: true })
  await reader.run({
    eachMessage: async ({ message }) => {
      rejected.push(JSON.parse(message.value.toString()))
    },
  })
  await until(() => rejected.length >= 3)
  await reader.disconnect()
  assert.deepEqual(rejected.map((d) => d.service).sort(), services)
  assert.ok(rejected.every((d) => d.raw === malformed))
  const attempts = Number((await pg.query('SELECT last_value FROM attempts')).rows[0].last_value)
  assert.equal(attempts, 2)
  const rows = (await pg.query('SELECT * FROM arrivals ORDER BY seq')).rows
  assert.equal(rows.length, n, 'Unexpected stats inserts')
  const times = rows
    .map((r) => r.ms - (Number(r.id.split(':')[1]) < cut ? before.first : before.paused.second))
    .sort((a, b) => a - b)
  assert.ok(times[0] >= 0, 'Container clocks disagree')
  await mongo.connect()
  const frames = await mongo
    .db()
    .collection('frames')
    .find({ source: { $in: keys } })
    .toArray()
  assert.equal(frames.length, n, 'Unexpected number of frames')
  const alerts = (await pg.query('SELECT source FROM alerts WHERE source=ANY($1)', [keys])).rows
  assert.deepEqual(alerts.map((r) => r.source).sort(), keys)
  const crossings = frames.flatMap((f) => f.tracking.crossings.map((c) => c.id))
  assert.deepEqual(
    crossings.sort(),
    keys.map((k) => k + ':1:entry'),
  )
  for (const key of keys) {
    const expected = Array.from({ length: n }, (_, i) => i).filter((i) => source(i) === key)
    assert.deepEqual(
      rows.map((r) => Number(r.id.split(':')[1])).filter((i) => source(i) === key),
      expected,
    )
    assert.deepEqual(
      frames
        .filter((f) => f.source === key)
        .map((f) => Number(f.id.split(':')[1]))
        .sort((a, b) => a - b),
      expected,
    )
  }
  const consumed = Object.fromEntries(services.map((k) => [k, last[k] - before.initial[k]]))
  return {
    run,
    keys: 3,
    sent,
    unique: n,
    duplicates,
    malformed: 1,
    consumed,
    stats: rows.length,
    frames: frames.length,
    crossings: crossings.length,
    alerts: alerts.length,
    deadLetters: rejected.map((d) => d.service),
    attempts,
    orderedAnalytics: true,
    pausedLag: before.paused.lag,
    finalLag: services.map((k) => last.published - last[k]),
    elapsedMs,
    batchSendToStatsInsertMs: { median: times[Math.floor(n / 2)], p95: times[Math.ceil(n * 0.95) - 1] },
  }
}
main()
  .then((result) => console.log(JSON.stringify(result)))
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => Promise.all([pg.end(), mongo.close(), producer.disconnect(), admin.disconnect()]))
