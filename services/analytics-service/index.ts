import { Detection, query } from '../store'

export async function aggregate(e: Detection) {
  const counts: Record<string, number> = Object.create(null)
  let confidence = 0
  for (const box of e.boxes) {
    counts[box.label] = (counts[box.label] || 0) + 1
    confidence += box.score
  }
  await query('INSERT INTO stats VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING', [
    e.id,
    e.source,
    e.stamp,
    e.latency,
    JSON.stringify(counts),
    confidence,
  ])
}
