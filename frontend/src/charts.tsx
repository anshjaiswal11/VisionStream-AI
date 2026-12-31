import { useState } from 'react'
import { ScanLine, Crosshair, Timer, Layers3, ChevronDown } from 'lucide-react'
import { AreaChart, Area, CartesianGrid, Tooltip, XAxis, YAxis, ResponsiveContainer } from 'recharts'
import { Stats, totals, palette, title, pct } from './data'

function Spark({ data, color, index }: { data: number[]; color: string; index: number }) {
  const min = Math.min(...data),
    range = Math.max(...data) - min || 1
  const pts = data.map((v, i) => [(i * 116) / (data.length - 1 || 1), 32 - ((v - min) / range) * 28])
  let d = 'M0 ' + (pts[0]?.[1] || 32)
  pts.slice(1).forEach(([x, y], i) => {
    const mid = (pts[i][0] + x) / 2
    d += ' C' + mid + ' ' + pts[i][1] + ' ' + mid + ' ' + y + ' ' + x + ' ' + y
  })
  return (
    <svg className="spark" viewBox="0 0 116 44" preserveAspectRatio="none" aria-hidden>
      <defs>
        <linearGradient id={'spark' + index} x1="0" x2="0" y1="0" y2="1">
          <stop stopColor={color} stopOpacity=".24" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={d + ' V44 H0 Z'} fill={'url(#spark' + index + ')'} />
      <path d={d} strokeWidth="1.8" stroke={color} fill="none" />
    </svg>
  )
}

export function Metrics({ stats }: { stats: Stats[] }) {
  const summary = totals(stats)
  const samples = stats.slice(-28).map((s) => totals([s]))
  return (
    <div className="metrics">
      {[
        {
          label: 'Total detections',
          value: summary.count.toLocaleString('en-US'),
          icon: ScanLine,
          points: samples.map((s) => s.count),
        },
        {
          label: 'Object classes',
          value: summary.classes.length,
          icon: Layers3,
          points: samples.map((s) => s.classes.length),
        },
        {
          label: 'Avg. confidence',
          value: pct(summary.confidence),
          icon: Crosshair,
          points: samples.map((s) => s.confidence),
        },
        {
          label: 'Inference time',
          value: summary.latency.toFixed(1),
          unit: 'ms',
          icon: Timer,
          points: samples.map((s) => s.latency),
        },
      ].map(({ label, value, unit, icon: Icon, points }, i) => (
        <div
          key={label}
          className="panel metric"
          title={label + ' for selected source. Trend shows the most recent 28 frames.'}
        >
          <div className="row">
            <Icon color={palette[i]} size={18} />
            {label}
          </div>
          <div className="between">
            <strong>
              {value}
              <small>{unit}</small>
            </strong>
            <Spark index={i} color={palette[i]} data={points} />
          </div>
        </div>
      ))}
    </div>
  )
}

export function Charts({ stats }: { stats: Stats[] }) {
  const [range, set] = useState(0)
  const slice = stats.slice(-range),
    { count, classes } = totals(slice)
  const step = Math.ceil(slice.length / 55) || 1
  const series = slice
    .filter((_, i) => i % step === 0)
    .map((s, i) => {
      const segment = slice.slice(i * step, i * step + step)
      return {
        second: +((s.stamp - slice[0].stamp) / 1000).toFixed(2),
        Objects: +(totals(segment).count / segment.length).toFixed(1),
      }
    })
  let angle = 0
  const stops = classes.map(([, num], i) => {
    const start = angle
    angle += (num / count) * 360
    return palette[i % 6] + ' ' + start + 'deg ' + angle + 'deg'
  })
  return (
    <div className="grid charts">
      <section className="panel">
        <div className="panelhead">
          <h2>Detection activity</h2>
          <label className="select">
            <select aria-label="Chart range" value={range} onChange={(e) => set(+e.target.value)}>
              <option value={0}>All frames</option>
              <option value={50}>Last 50 frames</option>
              <option value={100}>Last 100 frames</option>
            </select>
            <ChevronDown />
          </label>
        </div>
        <div className="graph">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={series} margin={{ top: 12, right: 18, bottom: 6, left: -16 }}>
              <defs>
                <linearGradient id="activity" x1="0" x2="0" y1="0" y2="1">
                  <stop stopColor={palette[0]} stopOpacity={0.27} />
                  <stop offset="1" stopColor={palette[0]} stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="#323438" vertical={false} strokeDasharray="4 5" />
              <XAxis
                dataKey="second"
                tickFormatter={(n) => n + 's'}
                minTickGap={38}
                tickMargin={10}
                tickLine={false}
                axisLine={false}
              />
              <YAxis tickLine={false} axisLine={false} allowDecimals={false} />
              <Tooltip
                labelFormatter={(n) => 'Time · ' + n + 's'}
                contentStyle={{ background: '#202226', border: '1px solid #34383a', borderRadius: 8 }}
              />
              <Area
                type="monotone"
                dataKey="Objects"
                stroke={palette[0]}
                fill="url(#activity)"
                strokeWidth={2}
                dot={series.length === 1}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </section>
      <section className="panel">
        <div className="panelhead">
          <h2>Class distribution</h2>
        </div>
        <div className="breakdown">
          <div
            className="ring"
            style={{ background: count ? 'conic-gradient(' + stops.join(',') + ')' : '#333' }}
          >
            <div>
              <strong>{count.toLocaleString('en-US')}</strong>Objects
            </div>
          </div>
          <div className="legend">
            {classes.map(([label, n], i) => (
              <div className="row" key={label}>
                <i style={{ background: palette[i % 6] }} />
                {title(label)}
                <span>{pct(n / count)}</span>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  )
}
