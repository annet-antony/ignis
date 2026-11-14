import { useEffect, useRef } from 'react'

// Hexagon comparison: a small bar on the map while picking, and a centred
// dialog with the side-by-side profile of the one or two picked hexagons.

// Map outlines use bright cyan / magenta; on the light dialog the darker
// tones of the same hues keep text and bars readable.
const C = ['#22d3ee', '#e879f9'] // same cyan / magenta as the map outlines
const C_SOFT = ['rgba(34, 211, 238, 0.1)', 'rgba(232, 121, 249, 0.1)']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const fmtDay = (iso) => {
  if (!iso) return '–'
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return `${d} ${MONTHS[m - 1]} ${y}`
}
const num = (v, d = 0) => (v == null ? '–' : Number(v).toLocaleString(undefined, { maximumFractionDigits: d }))
const pct = (v) => (v == null ? '–' : `${Math.round(v * 100)}%`)
export function distKm([x1, y1], [x2, y2]) {
  const r = Math.PI / 180
  const a = Math.sin(((y2 - y1) * r) / 2) ** 2 + Math.cos(y1 * r) * Math.cos(y2 * r) * Math.sin(((x2 - x1) * r) / 2) ** 2
  return 6371 * 2 * Math.asin(Math.sqrt(a))
}

const Num = ({ k, small }) => (
  <span className={`hx-num ${small ? 'small' : ''}`} style={{ background: C[k] }}>
    {k + 1}
  </span>
)

// --- Bar on the map while picking -------------------------------------------------

export function HexPickBar({ picks, places, onOpen, onClear }) {
  return (
    <div className="hx-bar-map" role="status">
      {picks.map((p, k) => (
        <span key={k} className="hx-chip">
          <Num k={k} small />
          {places[k] || `${p.center[1].toFixed(2)}°N ${p.center[0].toFixed(2)}°E`}
        </span>
      ))}
      {picks.length === 1 && <span className="hx-bar-hint">Click a second hexagon to compare</span>}
      <button className="btn primary" onClick={onOpen}>{picks.length === 2 ? 'Open comparison' : 'View profile'}</button>
      <button className="btn" onClick={onClear}>Clear</button>
    </div>
  )
}

// --- Metric rows -------------------------------------------------------------------

// Burnt km² on one land-cover class: footprint × share of fire pixels on that class.
const burntOn = (p, keys) =>
  p.land?.cover && p.fire.detections ? p.burnt_km2 * p.land.cover.filter((c) => keys.includes(c.key)).reduce((s, c) => s + c.burned_share, 0) : null
const steepBurnt = (p) => p.landslide?.steep_burnt_km2 ?? (p.terrain && p.burnt_km2 ? p.burnt_km2 * p.terrain.steep_share : null)
const km2 = (v) => (v == null ? '–' : `${num(v, 2)} km²`)

const BURNT = {
  title: 'Burnt area',
  rows: [
    { label: 'Burnt footprint', get: (p) => p.burnt_km2, fmt: km2 },
    { label: 'In hectares', get: (p) => p.burnt_km2 * 100, fmt: (v) => `${num(v)} ha` },
    { label: 'Share of the cell burnt', get: (p) => p.burnt_share, fmt: pct },
    { label: 'Forest & shrubland burnt', get: (p) => burntOn(p, ['trees', 'shrubs']), fmt: km2 },
    { label: 'Grassland burnt', get: (p) => burntOn(p, ['grass']), fmt: km2, optional: true },
    { label: 'Farmland burnt', get: (p) => burntOn(p, ['crops']), fmt: km2, optional: true },
    { label: 'Burnt on steep slopes (≥ 23°)', get: steepBurnt, fmt: km2 },
    { label: 'Burnt on built-up land', get: (p) => burntOn(p, ['built']), fmt: km2, optional: true },
  ],
}

const GROUPS = [
  BURNT,
  {
    title: 'Fire activity',
    rows: [
      { label: 'Detections', get: (p) => p.fire.detections, fmt: num },
      { label: 'Fire days', get: (p) => p.fire.active_days, fmt: num },
      { label: 'Longest run of fire days', get: (p) => p.fire.longest_run, fmt: (v) => (v == null ? '–' : `${v} d`) },
      { label: 'Detected at night', get: (p) => p.fire.night_share, fmt: pct },
    ],
  },
  {
    title: 'Intensity (fire radiative power)',
    rows: [
      { label: 'Total', get: (p) => p.fire.frp_total, fmt: (v) => `${num(v)} MW` },
      { label: 'Mean per detection', get: (p) => p.fire.frp_mean, fmt: (v) => `${num(v, 1)} MW` },
      { label: 'Strongest pixel', get: (p) => p.fire.frp_max, fmt: (v) => `${num(v)} MW` },
    ],
  },
  {
    title: 'Terrain, fuel and people',
    rows: [
      { label: 'Mean slope', get: (p) => p.terrain?.slope_mean, fmt: (v) => (v == null ? '–' : `${v}°`) },
      { label: 'Steep ground (≥ 23°)', get: (p) => p.terrain?.steep_share, fmt: pct },
      { label: 'Slope under the fires', get: (p) => p.terrain?.fire_slope_mean, fmt: (v) => (v == null ? '–' : `${v}°`) },
      { label: 'Mean elevation', get: (p) => p.terrain?.elev_mean, fmt: (v) => (v == null ? '–' : `${num(v)} m`), neutral: true },
      { label: 'Fuel index (0–1)', get: (p) => p.land?.fuel_index, fmt: (v) => (v == null ? '–' : v.toFixed(2)) },
      { label: 'People living here', get: (p) => p.land?.people, fmt: num },
    ],
  },
]

function Row({ row, ps }) {
  const vals = ps.map((p) => row.get(p))
  if (row.optional && vals.every((v) => !v)) return null // e.g. no farmland burnt in either cell
  if (ps.length === 1) {
    return (
      <div className="hx-row single">
        <span className="hx-label">{row.label}</span>
        <b>{row.fmt(vals[0])}</b>
      </div>
    )
  }
  const [a, b] = vals.map((v) => (v == null ? null : Number(v)))
  const max = Math.max(Math.abs(a ?? 0), Math.abs(b ?? 0)) || 1
  // The side with "more" (or, for humidity, less) is bold and full colour.
  const hot = a == null || b == null || a === b || row.neutral ? -1 : (row.lowerIsWorse ? a < b : a > b) ? 0 : 1
  const w = (v) => `${v == null || v === 0 ? 0 : Math.max(3, (100 * Math.abs(v)) / max)}%`
  return (
    <div className="hx-row">
      <span className={`hx-val left ${hot === 0 ? 'hot' : ''}`}>{row.fmt(vals[0])}</span>
      <span className="hx-track left"><i style={{ width: w(a), background: C[0], opacity: hot === 1 ? 0.35 : 1 }} /></span>
      <span className="hx-label">{row.label}</span>
      <span className="hx-track"><i style={{ width: w(b), background: C[1], opacity: hot === 0 ? 0.35 : 1 }} /></span>
      <span className={`hx-val ${hot === 1 ? 'hot' : ''}`}>{row.fmt(vals[1])}</span>
    </div>
  )
}

// --- Cards and charts ----------------------------------------------------------------

// The cell outline with an inner hexagon whose area is the burnt share.
function BurnGauge({ share, k }) {
  const s = Math.min(1, share || 0)
  const hex = (r) => [0, 1, 2, 3, 4, 5].map((i) => `${50 + r * Math.sin((i * Math.PI) / 3)},${50 - r * Math.cos((i * Math.PI) / 3)}`).join(' ')
  return (
    <svg viewBox="0 0 100 100" width="92" height="92" role="img" aria-label={`${pct(s)} of the cell burnt`}>
      <defs>
        <radialGradient id={`hx-ember-${k}`}>
          <stop offset="0" stopColor="#fbbf24" />
          <stop offset="1" stopColor="#dc2626" />
        </radialGradient>
      </defs>
      <polygon points={hex(46)} fill={C_SOFT[k]} stroke={C[k]} strokeWidth="3" />
      {s > 0 && <polygon points={hex(46 * Math.sqrt(s))} fill={`url(#hx-ember-${k})`} />}
      <text x="50" y="56" textAnchor="middle" fontSize="18" fontWeight="800" fill="#fff" stroke="rgba(6, 30, 28, 0.85)" strokeWidth="4" paintOrder="stroke">
        {pct(s)}
      </text>
    </svg>
  )
}

function HexCard({ p, pick, k, onRemove }) {
  const f = p?.fire
  return (
    <div className="hx-card" style={{ borderColor: C[k], background: C_SOFT[k] }}>
      <div className="hx-card-head">
        <Num k={k} />
        <div>
          <b>{p?.place || (p?.complete ? 'Unnamed area' : 'Locating…')}</b>
          <small>
            {pick.center[1].toFixed(3)}°N, {pick.center[0].toFixed(3)}°E{p && ` · ${num(p.area_km2, 1)} km² cell`}
          </small>
        </div>
        {onRemove && (
          <button className="hx-x" onClick={onRemove} aria-label={`Remove hexagon ${k + 1}`} title="Remove this hexagon">×</button>
        )}
      </div>
      {p && (
        <div className="hx-card-body">
          <BurnGauge share={p.burnt_share} k={k} />
          <div className="hx-card-facts">
            <div className="hx-big">
              {num(p.burnt_km2, 2)} km²
              {p.burnt_band && <small className="hx-range"> ({num(p.burnt_band[0], 2)}–{num(p.burnt_band[1], 2)})</small>}
            </div>
            <div className="hx-sub">
              burnt footprint · {num(p.burnt_km2 * 100)} ha · {pct(p.burnt_share)} of the cell
            </div>
            {p.burnt_source && p.burnt_source !== 'none' && (
              <div className={`hx-scale ${p.burnt_band ? 'converted' : ''}`}>
                VIIRS scale · {p.burnt_source}
                {p.burnt_ratio && <> (MODIS footprint × {p.burnt_ratio.k} for {p.burnt_ratio.region}{p.burnt_ratio.local != null && p.burnt_ratio.local !== 1 ? ` × ${p.burnt_ratio.local} for this cell` : ''})</>}
              </div>
            )}
            <div className="hx-badges">
              <span className={`hx-badge ${f.detections ? '' : 'quiet'}`}>{f.behaviour ?? 'No fires in this period'}</span>
              {p.landslide && <span className={`hx-badge ls-${p.landslide.level.toLowerCase()}`}>Landslide risk: {p.landslide.level}</span>}
            </div>
            {f.detections > 0 && (
              <div className="hx-sub">
                Peak {fmtDay(f.peak_day)} · {f.peak_day_detections} detections
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function Section({ title, children }) {
  return (
    <section className="hx-section">
      <h3>{title}</h3>
      {children}
    </section>
  )
}

function DailyChart({ ps, start, end }) {
  const n = ps[0].fire.daily.length
  if (n < 2) return null
  const max = Math.max(1, ...ps.flatMap((p) => p.fire.daily))
  const W = 400, H = 90
  const x = (i) => (i / (n - 1)) * W
  const y = (v) => H - (v / max) * (H - 6)
  return (
    <Section title="Detections per day">
      <svg viewBox={`0 0 ${W} ${H + 16}`} className="hx-chart" preserveAspectRatio="none" role="img" aria-label="Detections per day for each hexagon">
        <line x1="0" x2={W} y1={H} y2={H} stroke="var(--border)" />
        {ps.map((p, k) => (
          <polyline
            key={k}
            fill="none"
            stroke={C[k]}
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
            points={p.fire.daily.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}
          />
        ))}
      </svg>
      <div className="hx-axis">
        <span>{fmtDay(start)}</span>
        <span>peak {max} / day</span>
        <span>{fmtDay(end)}</span>
      </div>
    </Section>
  )
}

function HistoryStrip({ ps }) {
  const years = Object.keys(ps[0].history.per_year)
  const max = Math.max(1, ...ps.flatMap((p) => Object.values(p.history.per_year)))
  return (
    <Section title={`Fire history ${years[0]}–${years[years.length - 1]}`}>
      {ps.map((p, k) => (
        <div className="hx-years" key={k}>
          <Num k={k} small />
          <div className="hx-year-cells">
            {years.map((yr) => {
              const v = p.history.per_year[yr]
              return (
                <i key={yr} title={`${yr}: ${v} detections`} style={{ background: v ? C[k] : 'var(--surface-2)', opacity: v ? 0.3 + 0.7 * Math.sqrt(v / max) : 1 }} />
              )
            })}
          </div>
          <span className="hx-years-n">
            burned in <b>{p.history.fire_years}</b> of {p.history.n_years} years
          </span>
        </div>
      ))}
      <div className="hx-axis years">
        <span>{years[0]}</span>
        <span>{years[years.length - 1]}</span>
      </div>
    </Section>
  )
}

function CoverBar({ cover, field, caption }) {
  const items = cover.filter((c) => c[field] > 0)
  return (
    <div className="hx-cover-line">
      <small>{caption}</small>
      <div className="hx-cover">
        {items.map((c) => (
          <i key={c.key} style={{ width: `${100 * c[field]}%`, background: c.color }} title={`${c.label}: ${pct(c[field])}`} />
        ))}
      </div>
    </div>
  )
}

function LandCover({ ps }) {
  if (!ps.some((p) => p.land?.cover?.length)) return null
  const legend = new Map()
  ps.forEach((p) => p.land?.cover.forEach((c) => legend.set(c.key, c)))
  return (
    <Section title="Land cover">
      {ps.map((p, k) =>
        p.land ? (
          <div className="hx-cover-row" key={k}>
            <Num k={k} small />
            <div>
              <CoverBar cover={p.land.cover} field="share" caption="Whole cell" />
              {p.fire.detections > 0 && <CoverBar cover={p.land.cover} field="burned_share" caption="Under the fires" />}
            </div>
          </div>
        ) : null,
      )}
      <div className="hx-legend">
        {[...legend.values()].map((c) => (
          <span key={c.key}><i style={{ background: c.color }} />{c.label}</span>
        ))}
      </div>
    </Section>
  )
}

// --- The dialog ----------------------------------------------------------------------

export default function HexCompareDialog({ picks, result, loading, error, onRemove, onClear, onClose, onRetry }) {
  const closeBtn = useRef(null)
  const ps = result?.hexagons ?? []
  const ready = ps.length === picks.length && ps.length > 0 && !loading
  const two = picks.length === 2
  const partial = ready && ps.some((p) => !p.complete) // terrain and land cover still on their way

  useEffect(() => {
    closeBtn.current?.focus()
    const onKey = (e) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="hx-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="hx-dialog" role="dialog" aria-modal="true" aria-labelledby="hx-title">
        <header className="hx-header">
          <div>
            <h2 id="hx-title">{two ? 'Hexagon comparison' : 'Hexagon profile'}</h2>
            {result && (
              <p>
                {fmtDay(result.start)} – {fmtDay(result.end)}
                {two && ` · ${distKm(picks[0].center, picks[1].center).toFixed(1)} km apart`}
              </p>
            )}
          </div>
          <button ref={closeBtn} className="hx-close" onClick={onClose} aria-label="Close" title="Close (Esc)">×</button>
        </header>

        <div className="hx-scroll">
          <div className={`hx-cards ${two ? 'two' : ''}`}>
            {picks.map((pick, k) => (
              <HexCard key={k} k={k} pick={pick} p={ready ? ps[k] : null} onRemove={() => onRemove(k)} />
            ))}
            {!two && (
              <div className="hx-card empty">
                <b>Compare with another hexagon</b>
                <span>Close this window and click a second hexagon on the map.</span>
              </div>
            )}
          </div>

          {loading && (
            <div className="hx-loading">
              <span className="hx-spin" />
              Reading fires, terrain and land cover…
            </div>
          )}
          {error && !loading && (
            <div className="hx-error">
              {error} <button className="btn" onClick={onRetry}>Try again</button>
            </div>
          )}

          {ready && (
            <>
              {result.insights?.length > 0 && (
                <div className="hx-insights">
                  <h3>What stands out</h3>
                  <ul>
                    {result.insights.map((s) => <li key={s}>{s}</li>)}
                  </ul>
                </div>
              )}

              {partial && (
                <div className="hx-loading inline">
                  <span className="hx-spin" />
                  Adding terrain, slope and land cover…
                </div>
              )}
              <div className="hx-grid">
                <div className="hx-col">
                  {two && (
                    <div className="hx-colhead">
                      <span style={{ color: C[0] }}>Hexagon 1</span>
                      <span style={{ color: C[1] }}>Hexagon 2</span>
                    </div>
                  )}
                  {GROUPS.map((g) => (
                    <Section key={g.title} title={g.title}>
                      {g.rows.map((r) => <Row key={r.label} row={r} ps={ps} />)}
                    </Section>
                  ))}
                </div>
                <div className="hx-col">
                  <DailyChart ps={ps} start={result.start} end={result.end} />
                  <HistoryStrip ps={ps} />
                  <LandCover ps={ps} />
                </div>
              </div>
            </>
          )}
        </div>

        <footer className="hx-footer">
          <p className="hx-note">
            Burnt footprint on the VIIRS scale, like the harmonised record: from Feb 2012 the VIIRS 375 m fire pixels inside the
            cell; before that the MODIS ~1 km footprint × the region's VIIRS/MODIS ratio × this cell's own factor (both measured 2013–2025, range in brackets).
            An estimate, not a mapped scar.
            Terrain: Copernicus DEM GLO-30 · Land cover: ESA WorldCover 2021 · People: WorldPop 2020.
          </p>
          <div className="hx-actions">
            <button className="btn" onClick={onClear}>Clear hexagons</button>
            <button className="btn primary" onClick={onClose}>Close</button>
          </div>
        </footer>
      </div>
    </div>
  )
}
