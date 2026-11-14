// Small SVG charts for the analytics dashboard (no chart library needed).
// Colours: A = orange, B = blue (colour-blind safe), differences diverge.
//
// Every chart is pure SVG and carries its own data (data-table, data-legend,
// data-label on its wrapper) so a panel can enlarge it, export it as PNG/SVG
// and download its numbers as CSV without knowing which chart it holds.
// Inside <DetailContext value={true}> charts draw a taller, denser version.
import { createContext, useContext } from 'react'

export const COLOR_A = '#f97316'
export const COLOR_B = '#3b82f6'
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export const DetailContext = createContext(false)

const fmt = (v, d = 0) => (v ?? 0).toLocaleString('en-GB', { maximumFractionDigits: d })
const round = (v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v)
const niceMax = (v) => {
  if (v <= 0) return 1
  const p = 10 ** Math.floor(Math.log10(v))
  return Math.ceil(v / p) * p
}
// Y scale: [max, gridline fractions]. The detail view uses ~5 round steps.
function yScale(v, detail) {
  if (!detail) return [niceMax(v), [0, 0.5, 1]]
  const raw = Math.max(v, 1e-9) / 5
  const p = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw)
  const max = Math.max(step, Math.ceil(v / step) * step)
  const n = Math.round(max / step)
  return [max, Array.from({ length: n + 1 }, (_, i) => i / n)]
}

// Wrapper with the chart's data attached for export and the detail view.
function ChartBox({ className = '', columns, rows, legend, label, children }) {
  return (
    <div
      className={`chart ${className}`}
      data-table={JSON.stringify({ columns, rows: rows.map((r) => r.map(round)) })}
      data-legend={legend && legend.length > 1 ? JSON.stringify(legend) : undefined}
      data-label={label || undefined}
    >
      {label && <span className={`tag ${label.toLowerCase()}`}>{label}</span>}
      {legend && legend.length > 1 && (
        <div className="chart-legend">
          {legend.map((s) => (
            <span key={s.name}><i style={{ background: s.color }} />{s.name}</span>
          ))}
        </div>
      )}
      {children}
    </div>
  )
}

const seriesTable = (labels, series, labelName = 'Label') => ({
  columns: [labelName, ...series.map((s) => s.name)],
  rows: labels.map((l, i) => [l ?? i + 1, ...series.map((s) => s.values[i] ?? 0)]),
})

// Multi-series line chart. `labels` are x tick labels (sparse is fine).
// `band` = {lo, hi, name, color} shades a range (e.g. the normal 10th–90th
// percentile); series with `faint` are thin context lines (e.g. past years)
// kept out of the legend and data table.
export function LineChart({ series, labels, height = 180, markers = [], yLabel, area = false, band }) {
  const detail = useContext(DetailContext)
  const W = 640
  const H = detail ? 330 : height
  const pad = { l: 44, r: 10, t: 10, b: 24 }
  const n = Math.max(...series.map((s) => s.values.length), 1)
  const [max, grid] = yScale(Math.max(1, ...series.flatMap((s) => s.values), ...(band?.hi ?? [])), detail)
  const main = series.filter((s) => !s.faint)
  const faint = series.filter((s) => s.faint)
  const legend = [
    ...main,
    ...(band ? [{ name: band.name, color: band.color }] : []),
    ...(faint.length ? [{ name: faint[0].group || 'Other years', color: faint[0].color }] : []),
  ]
  const table = seriesTable(labels, [
    ...main,
    ...(band ? [{ name: `${band.name} (low)`, values: band.lo }, { name: `${band.name} (high)`, values: band.hi }] : []),
  ])
  const x = (i) => pad.l + (n === 1 ? 0 : (i / (n - 1)) * (W - pad.l - pad.r))
  const y = (v) => pad.t + (1 - v / max) * (H - pad.t - pad.b)
  const tickEvery = Math.max(1, Math.ceil(n / (detail ? 12 : 8)))
  const dots = detail && n <= 400
  return (
    <ChartBox {...table} legend={legend}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={yLabel || 'Line chart'}>
        {band && (
          <path
            d={`${band.hi.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('')}${band.lo.map((_, k) => {
              const i = band.lo.length - 1 - k
              return `L${x(i).toFixed(1)},${y(band.lo[i]).toFixed(1)}`
            }).join('')}Z`}
            fill={band.color}
            opacity="0.22"
          />
        )}
        {faint.map((s) => (
          <path key={s.name} d={s.values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('')} fill="none" stroke={s.color} strokeWidth="1" opacity="0.45">
            <title>{`${s.name}: ${fmt(s.values.at(-1))}`}</title>
          </path>
        ))}
        {grid.map((f) => (
          <g key={f}>
            <line x1={pad.l} x2={W - pad.r} y1={y(max * f)} y2={y(max * f)} className="grid" />
            <text x={pad.l - 6} y={y(max * f) + 3} className="tick" textAnchor="end">{fmt(max * f, 2)}</text>
          </g>
        ))}
        {markers.map((m) => (
          <g key={m.label}>
            <line x1={x(m.index)} x2={x(m.index)} y1={pad.t} y2={H - pad.b} className="marker" />
            <text x={x(m.index) + 4} y={pad.t + 10} className="tick marker-label">{m.label}</text>
          </g>
        ))}
        {main.map((s) => {
          const d = s.values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('')
          return (
            <g key={s.name}>
              {area && <path d={`${d}L${x(s.values.length - 1)},${y(0)}L${x(0)},${y(0)}Z`} fill={s.color} opacity="0.12" />}
              <path d={d} fill="none" stroke={s.color} strokeWidth={s.dashed ? 1.5 : 2} strokeDasharray={s.dashed ? '4 3' : undefined} />
              {dots && s.values.map((v, i) => (
                <circle key={i} cx={x(i)} cy={y(v)} r={n > 120 ? 1.6 : 2.6} fill={s.color}>
                  <title>{`${labels[i] ?? i + 1}: ${fmt(v, 2)}${main.length > 1 ? ` (${s.name})` : ''}${band ? ` · ${band.name} ${fmt(band.lo[i], 1)}–${fmt(band.hi[i], 1)}` : ''}`}</title>
                </circle>
              ))}
            </g>
          )
        })}
        {labels.map((l, i) => (i % tickEvery === 0 || (i === labels.length - 1 && i % tickEvery >= tickEvery / 2)) && l != null && (
          <text key={i} x={x(i)} y={H - 6} className="tick" textAnchor="middle">{l}</text>
        ))}
        {yLabel && <text x={4} y={pad.t + 2} className="tick axis-label">{yLabel}</text>}
      </svg>
    </ChartBox>
  )
}

// Grouped vertical bars. `highlight` marks one index (e.g. the selected year).
export function BarChart({ labels, series, height = 170, highlight, yLabel, showValues, refLines = [] }) {
  const detail = useContext(DetailContext)
  const W = 640
  const H = detail ? 320 : height
  const pad = { l: 44, r: 8, t: detail ? 16 : 12, b: 26 }
  const [max, grid] = yScale(Math.max(1, ...series.flatMap((s) => s.values), ...refLines.map((r) => r.value)), detail)
  const groupW = (W - pad.l - pad.r) / Math.max(1, labels.length)
  const barW = Math.max(2, (groupW * 0.78) / series.length)
  const y = (v) => pad.t + (1 - v / max) * (H - pad.t - pad.b)
  const tickEvery = Math.max(1, Math.ceil(labels.length / (detail ? 26 : 14)))
  const values = showValues || (detail && labels.length * series.length <= 40)
  return (
    <ChartBox {...seriesTable(labels, series)} legend={series}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={yLabel || 'Bar chart'}>
        {grid.map((f) => (
          <g key={f}>
            <line x1={pad.l} x2={W - pad.r} y1={y(max * f)} y2={y(max * f)} className="grid" />
            <text x={pad.l - 6} y={y(max * f) + 3} className="tick" textAnchor="end">{fmt(max * f, 2)}</text>
          </g>
        ))}
        {labels.map((l, i) => {
          const gx = pad.l + i * groupW + groupW * 0.11
          return (
            <g key={i}>
              {i === highlight && <rect x={pad.l + i * groupW} y={pad.t} width={groupW} height={H - pad.t - pad.b} className="highlight" />}
              {series.map((s, k) => {
                const v = s.values[i] ?? 0
                return (
                  <g key={s.name}>
                    <rect x={gx + k * barW} y={y(v)} width={barW - 1} height={Math.max(0, y(0) - y(v))} fill={s.color} opacity={s.faded?.[i] ? 0.35 : 1}>
                      <title>{`${l}: ${fmt(v, 2)}${series.length > 1 ? ` (${s.name})` : ''}`}</title>
                    </rect>
                    {values && v > 0 && <text x={gx + k * barW + barW / 2} y={y(v) - 3} className="tick" textAnchor="middle">{fmt(v, v < 10 ? 1 : 0)}</text>}
                  </g>
                )
              })}
              {(i % tickEvery === 0) && <text x={pad.l + i * groupW + groupW / 2} y={H - 8} className="tick" textAnchor="middle">{l}</text>}
            </g>
          )
        })}
        {refLines.map((r, k) => (
          <g key={r.label}>
            <line x1={pad.l} x2={W - pad.r} y1={y(r.value)} y2={y(r.value)} stroke={r.color || '#334155'} strokeWidth="1.5" strokeDasharray="5 4" />
            {/* Several reference lines: labels side by side so they never overlap. */}
            <text x={W - pad.r - (refLines.length - 1 - k) * 150} y={y(r.value) - 4} className="tick ref-label" textAnchor="end" style={r.color ? { fill: r.color } : undefined}>{`${r.label} ${fmt(r.value, r.value < 10 ? 2 : 0)}`}</text>
          </g>
        ))}
        {yLabel && <text x={4} y={pad.t - 4} className="tick axis-label">{yLabel}</text>}
      </svg>
    </ChartBox>
  )
}

// Horizontal ranking bars (regions, cities, places).
export function RankBars({ items, color = COLOR_A, unit = '' }) {
  const detail = useContext(DetailContext)
  const W = 640
  const row = detail ? 30 : 24
  const H = items.length * row + 4
  const nameW = 240
  const valW = 70
  const max = Math.max(1, ...items.map((i) => i.value))
  const clip = (s) => (s.length > 24 ? `${s.slice(0, 23)}…` : s)
  return (
    <ChartBox className="rank-chart" columns={['Name', `Value${unit}`]} rows={items.map((i) => [i.name, i.value])}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Ranking">
        {items.map((it, k) => {
          const yy = k * row + 2
          const w = ((W - nameW - valW - 12) * it.value) / max
          return (
            <g key={it.name}>
              <text x={0} y={yy + row / 2 + 4} className="tick rank-label">{clip(it.name)}<title>{it.name}</title></text>
              <rect x={nameW} y={yy + row * 0.2} width={W - nameW - valW - 12} height={row * 0.6} rx="3" className="track" />
              <rect x={nameW} y={yy + row * 0.2} width={Math.max(1, w)} height={row * 0.6} rx="3" fill={color} />
              <text x={W} y={yy + row / 2 + 4} className="tick rank-value" textAnchor="end">{fmt(it.value)}{unit}</text>
            </g>
          )
        })}
      </svg>
    </ChartBox>
  )
}

// Daily calendar heatmap (weeks as columns, Monday on top).
export function CalendarDaily({ start, values, color = COLOR_A, label }) {
  const detail = useContext(DetailContext)
  const s = new Date(start + 'T00:00:00Z')
  const offset = (s.getUTCDay() + 6) % 7
  const max = Math.max(1, ...values)
  const weeks = Math.ceil((values.length + offset) / 7)
  const cell = 12
  const W = 30 + weeks * (cell + 2)
  const H = 7 * (cell + 2) + 18
  const date = (i) => new Date(s.getTime() + i * 864e5).toISOString().slice(0, 10)
  const months = []
  values.forEach((_, i) => {
    const d = new Date(s.getTime() + i * 864e5)
    if (d.getUTCDate() === 1 || i === 0) months.push({ i, label: MONTHS[d.getUTCMonth()] })
  })
  return (
    <ChartBox className="calendar-chart" columns={['Date', 'Detections']} rows={values.map((v, i) => [date(i), v])} label={label}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ maxWidth: detail ? W * 3 : W * 1.6 }} role="img" aria-label="Daily activity calendar">
        {['Mo', 'We', 'Fr'].map((d, k) => <text key={d} x={0} y={18 + k * 2 * (cell + 2) + cell - 2} className="tick">{d}</text>)}
        {months.map((m) => <text key={m.i} x={30 + Math.floor((m.i + offset) / 7) * (cell + 2)} y={10} className="tick">{m.label}</text>)}
        {values.map((v, i) => {
          const k = i + offset
          return (
            <rect key={i} x={30 + Math.floor(k / 7) * (cell + 2)} y={16 + (k % 7) * (cell + 2)} width={cell} height={cell} rx="2"
              fill={v ? color : 'var(--surface-2)'} opacity={v ? 0.25 + 0.75 * Math.sqrt(v / max) : 1}>
              <title>{`${date(i)}: ${fmt(v)} detections`}</title>
            </rect>
          )
        })}
      </svg>
    </ChartBox>
  )
}

// Years x months heatmap for long periods.
export function MonthMatrix({ years, values, color = COLOR_A, converted, unit = 'detections', partial }) {
  const detail = useContext(DetailContext)
  const max = Math.max(1, ...values.flat())
  const cw = 26
  const ch = 12
  const W = 40 + 12 * (cw + 2)
  const H = 16 + years.length * (ch + 2)
  return (
    <ChartBox className="month-matrix" columns={['Year', ...MONTHS]} rows={years.map((y, i) => [y, ...values[i]])}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Detections by year and month">
        {MONTHS.map((m, j) => <text key={m} x={40 + j * (cw + 2) + cw / 2} y={10} className="tick" textAnchor="middle">{m}</text>)}
        {years.map((y, i) => (
          <g key={y}>
            <text x={34} y={16 + i * (ch + 2) + ch - 2} className="tick" textAnchor="end">{y}</text>
            {values[i].map((v, j) => (
              <g key={j}>
                <rect x={40 + j * (cw + 2)} y={14 + i * (ch + 2)} width={cw} height={ch} rx="2"
                  fill={v ? color : 'var(--surface-2)'} opacity={v ? 0.2 + 0.8 * Math.sqrt(v / max) : 1}>
                  <title>{`${MONTHS[j]} ${y}: ${fmt(v)} ${unit}${converted?.[i]?.[j] ? ' (converted from MODIS)' : ''}${partial && partial[0] === y && partial[1] === j + 1 ? ' (incomplete month, so far)' : ''}`}</title>
                </rect>
                {converted?.[i]?.[j] && (
                  <rect x={40 + j * (cw + 2) + 0.5} y={14 + i * (ch + 2) + 0.5} width={cw - 1} height={ch - 1} rx="2" fill="none" stroke="var(--muted)" strokeWidth="0.6" strokeDasharray="2 1.5" pointerEvents="none" />
                )}
                {detail && v > 0 && <text x={40 + j * (cw + 2) + cw / 2} y={14 + i * (ch + 2) + ch - 3} className="cell-value" textAnchor="middle">{v >= 1000 ? `${fmt(v / 1000, 1)}k` : fmt(v)}</text>}
              </g>
            ))}
          </g>
        ))}
      </svg>
    </ChartBox>
  )
}

// 24 bars for detections by UTC hour (satellite overpass times).
export function HourStrip({ hours, color = COLOR_A, label }) {
  const detail = useContext(DetailContext)
  const W = 640
  const H = detail ? 200 : 80
  const pad = { b: 16, t: detail ? 14 : 4 }
  const max = Math.max(1, ...hours)
  const bw = W / 24
  return (
    <ChartBox columns={['Hour (UTC)', 'Detections']} rows={hours.map((v, h) => [`${String(h).padStart(2, '0')}:00`, v])} label={label}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Detections by hour of day (UTC)">
        {hours.map((v, h) => {
          const bh = ((H - pad.b - pad.t) * v) / max
          return (
            <g key={h}>
              <rect x={h * bw + 1} y={H - pad.b - bh} width={bw - 2} height={Math.max(v ? 1 : 0, bh)} rx="2" fill={color}>
                <title>{`${String(h).padStart(2, '0')}:00 UTC: ${fmt(v)}`}</title>
              </rect>
              {(detail || h % 6 === 0) && <text x={h * bw + bw / 2} y={H - 3} className="tick" textAnchor="middle">{h}</text>}
              {detail && v > 0 && <text x={h * bw + bw / 2} y={H - pad.b - bh - 3} className="tick" textAnchor="middle">{fmt(v)}</text>}
            </g>
          )
        })}
      </svg>
    </ChartBox>
  )
}

export { MONTHS, fmt }
