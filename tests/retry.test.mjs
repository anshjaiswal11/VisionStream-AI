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
  const { deliver, publish } = await import('../dist/kafka.js')
  await store.openStore()
  try {
    const frame = { id: '1', stamp: 1, source: 'unit', time: 0, boxes: [], latency: 2 }
    await publish(frame)
    await publish(frame)
    assert.equal((await store.getFrames('unit')).length, 1)
    assert.equal((await store.stats('unit')).length, 1)
    await deliver('analytics', '{}')
    const [dead] = await store.query('SELECT value FROM dead')
    assert.equal(JSON.parse(dead.value).service, 'analytics')
  } finally {
    await store.closeStore()
    await rm(tmp, { recursive: true, force: true })
  }
})
