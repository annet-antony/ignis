import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import { LineChart, fmt } from './charts.jsx'
import { Panel, Section } from './Panel.jsx'

const WEATHER = new Set(['heat', 'dry_air', 'wind', 'rain', 'drought'])
const HOT = '#ea580c'
const COOL = '#0d9488'
const pct = (v) => `${v > 0 ? '+' : ''}${fmt(v)}%`

// "How does the environment drive these fires?" NASA POWER weather vs fire
// activity, for side A's area (and period, when one is chosen).
export default function EnvDrivers({ query, token, label }) {
  const [res, setRes] = useState({ data: null, error: null, loading: false })
  const key = query ? JSON.stringify(query) : null

  useEffect(() => {
    if (!key) return
    const ctrl = new AbortController()
    setRes((r) => ({ ...r, loading: true, error: null }))
    api('/drivers', { token, method: 'POST', body: JSON.parse(key), signal: ctrl.signal })
      .then((data) => setRes({ data, error: null, loading: false }))
      .catch((e) => e.name !== 'AbortError' && setRes({ data: null, error: 'Could not load NASA POWER weather for this area.', loading: false }))
    return () => ctrl.abort()
  }, [key, token])

  if (!key) return null
  const d = res.data
  return (
    <Section title="Environmental drivers">
      <p className="past-intro">
        How NASA POWER weather (temperature, humidity, wind, rain, soil moisture) shapes fire activity in {label}.
        An AI model (gradient-boosted trees) learns fire cell-days from weather and the calendar; each parameter is also
        checked directly against the fire record.
      </p>
      {res.loading && !d && <div className="stats-empty">Fetching 25 years of NASA POWER weather and training the model…</div>}
      {res.error && <p className="hint warn">{res.error}</p>}
      {d && (
        <div className={`stats-cols ${res.loading ? 'is-loading' : ''}`}>
          <Contributions model={d.model} />
          {d.period ? <PeriodEffect p={d.period} /> : <PeriodHint note={d.period_note} />}
          <ParamEffects params={d.params} baseline={d.baseline} />
        </div>
      )}
      <ClimateOutlook query={key} token={token} />
    </Section>
  )
}

// 1. Share of the model's skill that comes from each factor.
function Contributions({ model }) {
  const max = Math.max(...model.importance.map((i) => i.share), 0.01)
  const weatherShare = model.importance.filter((i) => WEATHER.has(i.key)).reduce((s, i) => s + i.share, 0)
  return (
    <div className="stats-card">
      <h3>What drives fires here: contribution to the AI model</h3>
      <div className="drv-big"><strong>{fmt(weatherShare * 100)}%</strong><span>of the model's skill comes from weather</span></div>
      <ul className="drv-bars">
        {model.importance.map((i) => (
          <li key={i.key} className={WEATHER.has(i.key) ? '' : 'muted'}>
            <span>{i.label}</span>
            <b><i style={{ width: `${(100 * i.share) / max}%`, background: WEATHER.has(i.key) ? HOT : '#94a3b8' }} /></b>
            <small>{fmt(i.share * 100)}%</small>
          </li>
        ))}
      </ul>
      <p className="hint">
        Permutation importance: how much worse the model predicts the two held-out years when one factor is scrambled.
        Trained on {fmt(model.trained_days)} days ({model.first.slice(0, 4)}–{model.last.slice(0, 4)})
        {model.auc != null ? `; AUC ${fmt(model.auc, 2)} for ${model.auc_task}` : ''}.
      </p>
    </div>
  )
}

// 2. For the chosen period: what each factor added or removed.
function PeriodEffect({ p }) {
  const weatherPct = p.expected_normal > 0 ? (100 * (p.expected - p.expected_normal)) / p.expected_normal : 0
  const max = Math.max(...p.groups.map((g) => Math.abs(g.effect)), 0.01)
  return (
    <div className="stats-card">
      <h3>This period: did the weather push fires up or down?</h3>
      <div className="drv-big">
        <strong style={{ color: weatherPct >= 0 ? HOT : COOL }}>{pct(weatherPct)}</strong>
        <span>fire activity expected from the real weather vs a normal {p.days}-day stretch</span>
      </div>
      <ul className="drv-diverge">
        {p.groups.map((g) => {
          const w = (50 * Math.abs(g.effect)) / max
          return (
            <li key={g.key}>
              <span>{g.label}</span>
              <b>
                <i style={g.effect >= 0 ? { left: '50%', width: `${w}%`, background: HOT } : { right: '50%', width: `${w}%`, background: COOL }} />
              </b>
              <small>{g.effect >= 0 ? '+' : ''}{fmt(g.effect, 1)}</small>
            </li>
          )
        })}
      </ul>
      <table className="dist-table data-table drv-table">
        <thead><tr><th>Parameter</th><th className="num">Period</th><th className="num">Normal</th></tr></thead>
        <tbody>
          {p.anomalies.map((a) => {
            const worse = (a.value - a.normal) * a.danger > 0
            return (
              <tr key={a.key}>
                <td>{a.label}</td>
                <td className="num" style={{ color: Math.abs(a.value - a.normal) < 1e-9 ? undefined : worse ? HOT : COOL, fontWeight: 700 }}>{fmt(a.value, 1)} {a.unit}</td>
                <td className="num">{fmt(a.normal, 1)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <p className="hint">
        Bars: fire cell-days the model adds (orange) or removes (teal) when that factor takes its real value instead of the normal
        for the date. Expected {fmt(p.expected, 1)} vs {fmt(p.expected_normal, 1)} with normal weather{p.actual != null ? `; observed ${fmt(p.actual)}` : ''}.
      </p>
    </div>
  )
}

function PeriodHint({ note }) {
  return (
    <div className="stats-card drv-hint">
      <h3>This period</h3>
      <p className="hint">{note || 'Pick dates in the sidebar to see which weather factors pushed fires up or down in that period.'}</p>
    </div>
  )
}

// 3. One mini chart per parameter: fire activity by fifths of its anomaly.
function ParamEffects({ params, baseline }) {
  return (
    <div className="stats-card wide">
      <h3>How each parameter changes fire activity</h3>
      <div className="drv-grid">
        {params.map((p) => {
          const max = Math.max(...p.bins.map((b) => b.cell_days), 1e-6)
          const strong = p.ratio != null && p.ratio >= 1.5
          return (
            <div key={p.key} className="drv-tile">
              <div className="drv-tile-head">
                <span>{p.label}</span>
                <strong style={{ color: strong ? HOT : 'var(--muted)' }}>{p.ratio != null ? `${fmt(p.ratio, 1)}×` : '—'}</strong>
              </div>
              <div className="drv-mini">
                {p.bins.map((b, i) => {
                  const danger = p.danger > 0 ? i === 4 : i === 0
                  return (
                    <i key={b.name} style={{ height: `${Math.max(3, (100 * b.cell_days) / max)}%`, background: danger ? HOT : '#cbd5e1' }}
                      title={`${b.name} than normal (${b.range[0]} to ${b.range[1]} ${p.unit}): ${fmt(b.cell_days, 2)} fire cell-days/day, fire on ${b.fire_day_pct}% of days`} />
                  )
                })}
              </div>
              <div className="drv-axis"><span>lower</span><span>normal</span><span>higher</span></div>
            </div>
          )
        })}
      </div>
      <p className="hint">
        Each bar is a fifth of days, from much lower to much higher than normal for the date ({baseline}), so the season itself
        does not drive the result. The number is fire activity on the most dangerous fifth (orange) vs the safest fifth; below 1× means
        fires here happen more in the other direction (for example farm burns after rain).
      </p>
    </div>
  )
}

// 4. Fire weather to 2050: climate models through the same fire-risk model.
const roll = (a, k = 5) => a.map((_, i) => {
  const w = a.slice(Math.max(0, i - k + 1), i + 1).filter((v) => v != null && !Number.isNaN(v))
  return w.length ? w.reduce((x, y) => x + y, 0) / w.length : null
})

function ClimateOutlook({ query, token }) {
  const [res, setRes] = useState({ data: null, error: null, loading: false })
  useEffect(() => {
    const ctrl = new AbortController()
    const body = JSON.parse(query)
    setRes((r) => ({ ...r, loading: true, error: null }))
    api('/climate', { token, method: 'POST', body: { area: body.area }, signal: ctrl.signal })
      .then((data) => setRes({ data, error: null, loading: false }))
      .catch((e) => e.name !== 'AbortError' && setRes({ data: null, error: 'Climate projections are unavailable right now.', loading: false }))
    return () => ctrl.abort()
  }, [query, token])

  const c = res.data
  if (res.error) return <p className="hint warn">{res.error}</p>
  if (!c) return res.loading ? <div className="stats-empty">Running 3 climate models to 2050 through the fire-risk model…</div> : null
  const last = c.decades.at(-1)
  const base = c.decades[0]
  const ext = c.series.extreme
  const labels = c.years
  return (
    <div className="stats-cols climate-cols">
      <div className="stats-card">
        <h3>Fire weather to 2050: climate projection</h3>
        <div className="drv-big">
          <strong style={{ color: last.index >= 0 ? HOT : COOL }}>{pct(last.index)}</strong>
          <span>fire activity the weather supports in 2041–2050 vs {c.baseline}</span>
        </div>
        <div className="climate-kpis">
          <div><b>{fmt(last.extreme)}</b><span>extreme fire-weather days a year by the 2040s<br />(now {fmt(base.extreme)})</span></div>
          <div><b>{last.tmax >= base.tmax ? '+' : ''}{fmt(last.tmax - base.tmax, 1)} °C</b><span>summer max temperature</span></div>
          <div><b>{pct(base.rain ? (100 * (last.rain - base.rain)) / base.rain : 0)}</b><span>fire-season rain (Jun–Sep)</span></div>
        </div>
        <table className="dist-table data-table drv-table">
          <thead><tr><th>Decade</th><th className="num">Fire weather</th><th className="num">Extreme days</th><th className="num">Summer max</th></tr></thead>
          <tbody>
            {c.decades.map((d) => (
              <tr key={d.label}><td>{d.label}</td><td className="num">{pct(d.index)}</td><td className="num">{fmt(d.extreme)}</td><td className="num">{fmt(d.tmax, 1)} °C</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <Panel title="Extreme fire-weather days per year, 1991–2050" note={`Days above this area's 90th-percentile fire weather. Line: mean of ${c.models.length} climate models (${c.models.join(', ')}), 5-year average; shading: model range. ${c.scenario}. Weather is bias-corrected to NASA POWER, then run through the same AI fire-risk model as the forecast, so only the climate changes.`}>
        <LineChart
          labels={labels}
          markers={[{ index: labels.indexOf(2026), label: 'Today' }]}
          band={{ lo: roll(ext.min), hi: roll(ext.max), name: 'Model range', color: 'rgba(234, 88, 12, 0.15)' }}
          series={[{ name: 'Extreme fire-weather days', color: HOT, values: roll(ext.mean) }]}
        />
      </Panel>
    </div>
  )
}
