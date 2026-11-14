import { Panel, Section } from '../analytics/Panel.jsx'
import { BarChart } from '../analytics/charts.jsx'
import { dayName, levelTextHex, shortDate } from './riskStyle.js'

export const NEUTRAL = { temp: 0, rh: 0, wind: 1, dry: false, rain: [0, 0, 0, 0, 0, 0, 0], ignitions: 1 }

const PRESETS = [
  { id: 'heatwave', label: 'Heatwave', hint: '+6 °C, drier air', s: { temp: 6, rh: -15, wind: 1, dry: true, ignitions: 1 } },
  { id: 'scirocco', label: 'Scirocco wind', hint: 'hot, gusty southerly', s: { temp: 4, rh: -25, wind: 1.8, dry: true, ignitions: 1 } },
  { id: 'storm', label: 'Storm front', hint: 'rain mid-week, cooler', s: { temp: -3, rh: 15, wind: 1.3, dry: false, ignitions: 1, rain: [0, 0, 25, 10, 0, 0, 0] } },
  { id: 'holiday', label: 'Holiday weekend', hint: 'more people, more ignitions', s: { temp: 0, rh: 0, wind: 1, dry: false, ignitions: 1.6 } },
  { id: 'drought', label: 'Long drought', hint: 'no rain, dry air', s: { temp: 2, rh: -10, wind: 1, dry: true, ignitions: 1.2 } },
]
const RAIN_STEPS = [0, 5, 15, 40]

function Slider({ label, value, min, max, step, onChange, format }) {
  return (
    <label className="field whatif-slider">
      <span>{label}: <strong>{format(value)}</strong></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(+e.target.value)} />
    </label>
  )
}

export default function WhatIf({ risk, scenario, setScenario, result, loading }) {
  if (!risk) return null
  const base = risk.forecast.days
  const s = scenario
  const set = (patch) => setScenario({ ...s, ...patch })
  const active = JSON.stringify(s) !== JSON.stringify(NEUTRAL)
  const res = active ? result?.days : null
  const peak = (ds) => Math.max(...ds.map((d) => d.score))
  const high = (ds) => ds.filter((d) => ['High', 'Very high', 'Extreme'].includes(d.level)).length

  return (
    <Section title="What-if planning simulator" defaultOpen={false}>
      <p className="past-intro">
        Change the coming week's weather or the number of people around and the AI model re-forecasts instantly, keeping the same physics (hotter, drier and windier never lowers risk).
        Use it to plan for a forecast heatwave, a wind event or a holiday weekend.
      </p>
      <div className="preset-row">
        {PRESETS.map((p) => (
          <button key={p.id} className="preset" onClick={() => setScenario({ ...NEUTRAL, ...p.s, rain: p.s.rain ?? NEUTRAL.rain })}>
            <strong>{p.label}</strong><small>{p.hint}</small>
          </button>
        ))}
        <button className="preset reset" onClick={() => setScenario(NEUTRAL)} disabled={!active}><strong>Reset</strong><small>back to the forecast</small></button>
      </div>
      <div className="stats-cols">
        <div className="stats-card">
          <h3>Scenario</h3>
          <Slider label="Temperature" value={s.temp} min={-8} max={10} step={0.5} onChange={(v) => set({ temp: v })} format={(v) => `${v > 0 ? '+' : ''}${v} °C`} />
          <Slider label="Humidity" value={s.rh} min={-40} max={30} step={1} onChange={(v) => set({ rh: v })} format={(v) => `${v > 0 ? '+' : ''}${v} pts`} />
          <Slider label="Wind" value={s.wind} min={0.4} max={2.5} step={0.1} onChange={(v) => set({ wind: v })} format={(v) => `×${v.toFixed(1)}`} />
          <Slider label="People and ignitions" value={s.ignitions} min={0.5} max={2.5} step={0.1} onChange={(v) => set({ ignitions: v })} format={(v) => `×${v.toFixed(1)}`} />
          <label className="toggle">
            <input type="checkbox" checked={s.dry} onChange={(e) => set({ dry: e.target.checked })} />
            <span className="switch" aria-hidden="true" />
            <span className="toggle-text"><strong>Dry week</strong><small>Remove all rain from the outlook</small></span>
          </label>
          <span className="field-label">Add rain on a day (tap to cycle 0 / 5 / 15 / 40 mm)</span>
          <div className="rain-row">
            {base.map((d, i) => (
              <button
                key={d.date}
                className={`rain-chip r${RAIN_STEPS.indexOf(s.rain[i])}`}
                onClick={() => {
                  const rain = [...s.rain]
                  rain[i] = RAIN_STEPS[(RAIN_STEPS.indexOf(rain[i]) + 1) % RAIN_STEPS.length]
                  set({ rain })
                }}
              >
                <span>{dayName(d.date)}</span>
                <strong>{s.rain[i] ? `${s.rain[i]}mm` : '—'}</strong>
              </button>
            ))}
          </div>
        </div>
        <Panel title="Risk score: forecast vs what-if" note={active ? (loading ? 'Re-forecasting…' : null) : 'Move a slider or pick a preset to compare'}>
          <BarChart
            labels={base.map((d) => shortDate(d.date))}
            series={[{ name: 'Forecast', values: base.map((d) => Math.round(d.score)), color: '#94a3b8' }, ...(res ? [{ name: 'What-if', values: res.map((d) => Math.round(d.score)), color: '#7c3aed' }] : [])]}
            refLines={[{ value: 70, label: 'High', color: '#f97316' }, { value: 88, label: 'Very high', color: '#dc2626' }]}
            showValues
          />
        </Panel>
      </div>
      {res && (
        <div className="whatif-summary">
          <div><span>Peak risk</span><strong>{Math.round(peak(base))} → <b style={{ color: levelTextHex(res.reduce((a, b) => (b.score > a.score ? b : a)).level) }}>{Math.round(peak(res))}</b></strong></div>
          <div><span>Days at High or worse</span><strong>{high(base)} → <b>{high(res)}</b></strong></div>
          <div><span>Expected fire cells this week</span><strong>{base.reduce((a, d) => a + d.expected, 0).toFixed(1)} → <b>{res.reduce((a, d) => a + d.expected, 0).toFixed(1)}</b></strong></div>
          <div><span>Chance of ≥1 fire on the worst day</span><strong>{Math.round(Math.max(...base.map((d) => d.p_fire)) * 100)}% → <b>{Math.round(Math.max(...res.map((d) => d.p_fire)) * 100)}%</b></strong></div>
        </div>
      )}
    </Section>
  )
}
