import { Panel, Section } from '../analytics/Panel.jsx'
import { BarChart, LineChart, MONTHS } from '../analytics/charts.jsx'
import { dayName, driverText, fmtNum, levelHex, levelTextHex, shortDate } from './riskStyle.js'

// Half-circle gauge for a 0-100 score.
function Gauge({ score, level }) {
  const a = Math.PI * (1 - Math.min(100, Math.max(0, score)) / 100)
  const x = 60 + 48 * Math.cos(a)
  const y = 60 - 48 * Math.sin(a)
  return (
    <svg viewBox="0 0 120 70" className="gauge" role="img" aria-label={`Risk ${Math.round(score)} of 100, ${level}`}>
      <defs>
        <linearGradient id="gauge-grad" x1="0" x2="1">
          <stop offset="0" stopColor="rgb(34,197,94)" />
          <stop offset="0.45" stopColor="rgb(234,179,8)" />
          <stop offset="0.75" stopColor="rgb(249,115,22)" />
          <stop offset="1" stopColor="rgb(127,29,29)" />
        </linearGradient>
      </defs>
      <path d="M12 60 A48 48 0 0 1 108 60" fill="none" stroke="url(#gauge-grad)" strokeWidth="10" strokeLinecap="round" />
      <line x1="60" y1="60" x2={x} y2={y} stroke="var(--text)" strokeWidth="3" strokeLinecap="round" />
      <circle cx="60" cy="60" r="4" fill="var(--text)" />
    </svg>
  )
}

function Cond({ label, value, usual, unit, worseHigh = true }) {
  const diff = usual == null ? null : value - usual
  const worse = diff != null && (worseHigh ? diff > 0 : diff < 0)
  return (
    <div className="cond">
      <span>{label}</span>
      <strong>{fmtNum(value, 1)}{unit}</strong>
      {usual != null && <small className={worse ? 'worse' : 'better'}>{diff >= 0 ? '+' : ''}{fmtNum(diff, 1)} vs usual {fmtNum(usual, 0)}</small>}
    </div>
  )
}

// The AI model behind the 7-day risk: shown last on the page, closed until opened.
export function RiskModelDetails({ risk }) {
  if (!risk?.model) return null
  const m = risk.model
  return (
    <Section title="How the prediction works (AI model)" defaultOpen={false}>
      <div className="stats-cols">
        <div className="stats-card">
          <h3>The AI model</h3>
          <dl className="model-card">
            <div><dt>Model</dt><dd>{m.name}</dd></div>
            <div><dt>Trained on</dt><dd>{fmtNum(m.trained_days)} days, {m.first.slice(0, 4)}–{m.last.slice(0, 4)}</dd></div>
            <div><dt>Skill (last 2 years, unseen)</dt><dd>{m.auc != null ? `AUC ${m.auc.toFixed(2)}` : '—'} <small>{m.auc_task}</small></dd></div>
            <div><dt>Weather points</dt><dd>{risk.points.length} NASA POWER grid point{risk.points.length > 1 ? 's' : ''} where fires burn</dd></div>
          </dl>
        </div>
        <div className="stats-card">
          <h3>What the model relies on</h3>
          <ul className="importance">
            {m.importance.map((i) => (
              <li key={i.key}><span>{i.label}</span><i style={{ width: `${i.share * 100}%` }} /><b>{Math.round(i.share * 100)}%</b></li>
            ))}
          </ul>
        </div>
      </div>
    </Section>
  )
}

export default function RiskOutlook({ risk, loading, error, dayIdx, setDayIdx, scenario }) {
  if (error) return <Section title="7-day fire risk (AI forecast)"><p className="hint warn">{error}</p></Section>
  if (!risk) return <Section title="7-day fire risk (AI forecast)"><div className="stats-empty">{loading ? 'Training the risk model on this area: NASA POWER weather since 2001 and every fire recorded here…' : 'Choose an area to forecast its fire risk.'}</div></Section>
  const days = risk.forecast.days
  const d = days[dayIdx] ?? days[0]
  const sc = scenario?.days?.[dayIdx]
  const now = risk.now
  const month = new Date(d.date).getUTCMonth()
  return (
    <Section title="7-day fire risk (AI forecast)">
      <div className={`risk-days ${loading ? 'is-loading' : ''}`} role="tablist">
        {days.map((x, i) => (
          <button key={x.date} role="tab" aria-selected={i === dayIdx} className={`risk-day ${i === dayIdx ? 'on' : ''}`} onClick={() => setDayIdx(i)} style={{ '--lvl': levelHex(x.level), '--lvl-text': levelTextHex(x.level) }}>
            <span className="rd-name">{i === 0 ? 'Tomorrow' : dayName(x.date)}</span>
            <span className="rd-date">{shortDate(x.date)}</span>
            <strong>{Math.round(x.score)}</strong>
            <span className="rd-level">{x.level}</span>
            {scenario?.days?.[i] && Math.round(scenario.days[i].score) !== Math.round(x.score) && (
              <span className="rd-what">what-if {Math.round(scenario.days[i].score)}</span>
            )}
            <span className="rd-wx">{Math.round(x.weather.tmax)}° · {Math.round(x.weather.rh)}% · {Math.round(x.weather.wind)} km/h</span>
          </button>
        ))}
      </div>

      <div className="stats-cols">
        <div className="stats-card risk-focus">
          <h3>{dayName(d.date)} {shortDate(d.date)}: {d.level}</h3>
          <div className="risk-focus-body">
            <Gauge score={d.score} level={d.level} />
            <div>
              <strong className="risk-score" style={{ color: levelTextHex(d.level) }}>{Math.round(d.score)}<small>/100</small></strong>
              <p>Riskier than {Math.round(d.score)}% of all days on record here.</p>
              <p>Chance of at least one fire: <b>{Math.round(d.p_fire * 100)}%</b>; expected burning 5 km cells: <b>{fmtNum(d.expected, 2)}</b> (likely {fmtNum(d.low, 1)}–{fmtNum(d.high, 1)}).</p>
              {sc && <p className="what-if-line">What-if: <b style={{ color: levelTextHex(sc.level) }}>{Math.round(sc.score)} · {sc.level}</b> ({sc.score >= d.score ? '+' : ''}{Math.round(sc.score - d.score)})</p>}
            </div>
          </div>
          <h4>Why: compared with a usual {MONTHS[month]} day</h4>
          <ul className="drivers">
            {d.drivers.filter((x) => Math.abs(x.effect) > 0.02).slice(0, 4).map((x) => {
              const t = driverText(x)
              return (
                <li key={x.key} className={t.up ? 'up' : 'down'}>
                  <span>{t.text}</span>
                  <i style={{ width: `${Math.min(100, Math.abs(t.pct))}%` }} />
                  <b>{t.pct > 0 ? '+' : ''}{t.pct}%</b>
                </li>
              )
            })}
            {!d.drivers.some((x) => Math.abs(x.effect) > 0.02) && <li className="hint">Close to a usual day for the season.</li>}
          </ul>
        </div>

        <Panel title="Expected fire activity, next 7 days" note={`Median and 10–90% range of ${risk.forecast.members} weather scenarios built from NASA records of past years`}>
          <LineChart
            labels={days.map((x) => shortDate(x.date))}
            series={[
              { name: 'Forecast', values: days.map((x) => x.expected), color: '#dc2626' },
              ...(scenario ? [{ name: 'What-if', values: scenario.days.map((x) => x.expected), color: '#7c3aed', dashed: true }] : []),
            ]}
            band={{ lo: days.map((x) => x.low), hi: days.map((x) => x.high), name: 'Likely range', color: '#f97316' }}
            markers={[{ index: dayIdx, label: 'selected' }]}
          />
        </Panel>
      </div>

      <div className="stats-cols">
        <div className="stats-card wide">
          <h3>Conditions now · NASA POWER, {shortDate(now.date)} (latest available)</h3>
          <div className="cond-grid">
            <Cond label="Max temperature" value={now.tmax} usual={now.tmax_usual} unit="°C" />
            <Cond label="Humidity" value={now.rh} usual={now.rh_usual} unit="%" worseHigh={false} />
            <Cond label="Max wind" value={now.wind} usual={now.wind_usual} unit=" km/h" />
            <Cond label="Rain, last 30 days" value={now.p30} usual={now.p30_usual} unit=" mm" worseHigh={false} />
            <Cond label="Drought index (KBDI)" value={now.kbdi} usual={now.kbdi_usual} unit="" />
            <Cond label="Days since rain" value={now.dsr} unit="" />
            {now.soil != null && <Cond label="Topsoil wetness" value={now.soil} unit="" />}
          </div>
          <p className="hint">Anomaly now: {risk.forecast.anomaly.tmax >= 0 ? '+' : ''}{risk.forecast.anomaly.tmax}°C, humidity {risk.forecast.anomaly.rh >= 0 ? '+' : ''}{risk.forecast.anomaly.rh} pts, wind {risk.forecast.anomaly.wind >= 0 ? '+' : ''}{risk.forecast.anomaly.wind} km/h (last 7 days vs usual). Fire records run to {shortDate(risk.fires_through)}.</p>
        </div>
        <Panel title="Last 30 days: heat and dryness">
          <LineChart
            labels={now.recent.dates.map(shortDate)}
            series={[{ name: 'Max temp (°C)', values: now.recent.tmax, color: '#f97316' }, { name: 'Drought index ÷ 5', values: now.recent.kbdi.map((v) => v / 5), color: '#a16207', dashed: true }]}
          />
        </Panel>
        <Panel title="Rain, last 30 days (mm)">
          <BarChart labels={now.recent.dates.map(shortDate)} series={[{ name: 'Rain', values: now.recent.precip, color: '#2563eb' }]} />
        </Panel>
      </div>

      <div className="stats-cols">
        <Panel title="Usual fire activity by month" note={`${fmtNum(risk.history.fire_days_per_year, 0)} fire days a year on average since 2012`}>
          <BarChart labels={MONTHS} series={[{ name: 'Fire cells per month', values: risk.history.monthly, color: '#f97316' }]} highlight={month} />
        </Panel>
      </div>
    </Section>
  )
}
