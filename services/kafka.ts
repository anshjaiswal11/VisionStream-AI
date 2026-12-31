import { Kafka, Consumer, Producer, Partitioners } from 'kafkajs'
import { Detection, env, local, role, saveFrame, query } from './store'
import { aggregate } from './analytics-service'
import { notify } from './notification-service'
import { setTimeout as sleep } from 'node:timers/promises'

const topic = 'vision.detections.v1'
const dead = topic + '.dead'
const handlers: Record<string, (event: Detection) => Promise<void>> = {
  detection: saveFrame,
  analytics: aggregate,
  notification: notify,
}
let producer: Producer, consumer: Consumer
let ready = local
export const busReady = () => ready

export async function deliver(service: string, raw: string) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const event = JSON.parse(raw)
      if (!event.id || !event.source || !Array.isArray(event.boxes)) throw Error('Invalid frame')
      await handlers[service](event)
      return
    } catch (error) {
      console.warn(service, attempt + 1, String(error))
      if (attempt < 3) await sleep(100 * 2 ** attempt)
      else {
        const value = JSON.stringify({ service, raw, error: String(error) })
        if (local) await query('INSERT INTO dead VALUES(?,?)', [crypto.randomUUID(), value])
        else await producer.send({ topic: dead, messages: [{ value }] })
      }
    }
  }
}

export async function startBus() {
  if (local || !(role in handlers || role === 'video')) return
  const client = new Kafka({
    brokers: env.KAFKA_BROKERS!.split(','),
    clientId: 'vision-' + role,
    retry: { retries: 8 },
  })
  const admin = client.admin()
  await admin.connect()
  try {
    const existing = new Set(await admin.listTopics())
    const missing = [topic, dead].filter((name) => !existing.has(name))
    if (missing.length) {
      await admin.createTopics({
        waitForLeaders: true,
        topics: missing.map((topic) => ({ topic, numPartitions: 3, replicationFactor: 1 })),
      })
    }
  } finally {
    await admin.disconnect()
  }
  producer = client.producer({ createPartitioner: Partitioners.DefaultPartitioner })
  await producer.connect()
  if (role in handlers) {
    consumer = client.consumer({ groupId: 'vision-' + role + '-v1' })
    consumer.on(consumer.events.CRASH, () => {
      ready = false
    })
    consumer.on(consumer.events.GROUP_JOIN, () => {
      ready = true
    })
    await consumer.connect()
    await consumer.subscribe({ topic, fromBeginning: true })
    await consumer.run({ eachMessage: async ({ message }) => deliver(role, message.value?.toString() || '') })
  }
  ready = true
}
export async function publish(e: Detection) {
  const value = JSON.stringify(e)
  if (local) await Promise.all(Object.keys(handlers).map((s) => deliver(s, value)))
  else await producer.send({ topic, messages: [{ key: e.source, value }] })
}
export async function stopBus() {
  await consumer?.disconnect()
  await producer?.disconnect()
}
