import { Detection, query } from '../store'

export async function notify(e: Detection) {
  const rules = await query('SELECT * FROM rules')
  for (const { label, threshold } of rules) {
    const best = Math.max(...e.boxes.filter((b) => b.label === label).map((b) => b.score))
    // PostgreSQL REAL stores percentages as float32, including 0.4 as 0.400000006.
    if (best < Number(Number(threshold).toPrecision(7))) continue
    // One notification per source, class and 10-second interval.
    const id = [e.source, label, Math.floor(e.stamp / 10000)].join(':')
    await query(
      'INSERT INTO alerts(id,source,stamp,label,score) VALUES(?,?,?,?,?) ON CONFLICT(id) DO NOTHING',
      [id, e.source, e.stamp, label, best],
    )
  }
}
