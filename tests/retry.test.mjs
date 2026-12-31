import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('replayed frames are idempotent and invalid events reach the dead-letter store', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'vision-events-'))
  process.env.DATA_DIR = tmp
  process.env.SERVICE = 'local'
  const store = await import('../dist/store.js')
  const { deliver, publish, validFrame } = await import('../dist/kafka.js')
  await store.openStore()
  try {
    const frame = { id: '1', stamp: 1, source: 'unit', time: 0, boxes: [], latency: 2 }
    await publish(frame)
    await publish(frame)
    assert.equal((await store.getFrames('unit')).length, 1)
    assert.equal((await store.stats('unit')).length, 1)
    await store.query("INSERT INTO rules VALUES('car',?)", [Math.fround(0.4)])
    const crossing = { id: 'unit:1:entry', direction: 'entry', trackId: 1 }
    const tracked = {
      ...frame,
      id: '2',
      stamp: 2,
      cutoff: 0.35,
      boxes: [
        {
          label: 'car',
          score: 0.4,
          box: [0, 0, 0.5, 0.5],
          trackId: 1,
          path: [
            [0.1, 0.2],
            [0.2, 0.3],
          ],
        },
      ],
      tracking: { line: 0.5, confirmed: 1, entries: 1, exits: 0, crossings: [crossing] },
    }
    assert.ok(validFrame(frame) && validFrame(tracked))
    assert.ok(!validFrame({ ...tracked, tracking: { ...tracked.tracking, crossings: [crossing, crossing] } }))
    await publish(tracked)
    await publish(tracked)
    const history = await store.getFrames('unit')
    assert.equal(history.length, 2)
    assert.deepEqual(history[1], tracked)
    assert.equal((await store.query("SELECT * FROM alerts WHERE source='unit'")).length, 1)
    await deliver('analytics', '{}')
    const [dead] = await store.query('SELECT value FROM dead')
    assert.equal(JSON.parse(dead.value).service, 'analytics')
  } finally {
    await store.closeStore()
    await rm(tmp, { recursive: true, force: true })
  }
})
