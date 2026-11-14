import { Section } from '../analytics/Panel.jsx'
import { dayName, fmtNum, levelHex, shortDate } from './riskStyle.js'
import { peakWindow, planDays, stagingSites } from './plan.js'

export default function ResourcePlan({ risk, scenario, land }) {
  if (!risk) return null
  const usingWhatIf = Boolean(scenario)
  const days = (scenario ?? risk.forecast).days
  const plan = planDays(days, land, risk.history)
  const sites = stagingSites(land, risk.history.cells)
  const peak = peakWindow(risk.history.hours)
  const totals = plan.reduce((a, p) => ({ crews: a.crews + p.crews, aircraft: a.aircraft + p.aircraft, patrols: a.patrols + p.patrols }), { crews: 0, aircraft: 0, patrols: 0 })
  return (
    <Section title="Resource schedule: next 7 days">
      <p className="past-intro">
        Planned from the {usingWhatIf ? <b>what-if scenario</b> : 'AI forecast'}, the land cover and the people living next to vegetation.
        Fires here are most often detected between {String(peak.start).padStart(2, '0')}:00 and {String(peak.end).padStart(2, '0')}:00 ({Math.round((peak.share ?? 0) * 100)}% of detections), so shifts peak then.
      </p>
      <div className="table-scroll">
        <table className="dist-table data-table plan-table">
          <thead>
            <tr><th>Day</th><th>Risk</th><th>Readiness</th><th>Ground crews</th><th>Engines</th><th>Aircraft</th><th>Patrols</th><th>Peak shift</th></tr>
          </thead>
          <tbody>
            {plan.map((p) => (
              <tr key={p.date}>
                <td><strong>{dayName(p.date)}</strong> {shortDate(p.date)}</td>
                <td><span className="level-pill" style={{ background: levelHex(p.level) }}>{p.level} {Math.round(p.score)}</span></td>
                <td>{p.readiness}{p.alert && <small className="plan-alert">{p.alert}</small>}{p.windy && <small className="plan-alert">Strong wind: keep aircraft close</small>}</td>
                <td className="num">{p.crews}</td>
                <td className="num">{p.engines}</td>
                <td className="num">{p.aircraft}</td>
                <td className="num">{p.patrols}</td>
                <td>{p.shift}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr><td colSpan={3}>Crew-days this week</td><td className="num">{totals.crews}</td><td className="num">{totals.crews}</td><td className="num">{totals.aircraft}</td><td className="num">{totals.patrols}</td><td /></tr>
          </tfoot>
        </table>
      </div>
      <div className="stats-cols">
        <div className="stats-card">
          <h3>Pre-position at</h3>
          {sites.length ? (
            <ol className="site-list">
              {sites.map((s) => (
                <li key={`${s.lon},${s.lat}`}>
                  <strong>{s.lat.toFixed(3)}, {s.lon.toFixed(3)}</strong>
                  <small>{fmtNum(s.people)} people in the wildland-urban interface · {Math.round(s.fireShare * 100)}% of this season's fires within 5 km</small>
                </li>
              ))}
            </ol>
          ) : <p className="hint">Waiting for land cover…</p>}
        </div>
        <div className="stats-card">
          <h3>How the plan is worked out</h3>
          <ul className="plan-rules">
            <li>Crews: the larger of a minimum per risk level (0 / 1 / 2 / 4 / 6, scaled by burnable area) and the 90th-percentile expected fire cells, +50% where many people live next to vegetation.</li>
            <li>Aircraft: from High upwards, doubled at Very high/Extreme or when forests and shrubs exceed a quarter of the land, or wind exceeds 35 km/h.</li>
            <li>Patrols: one lookout or drone patrol per 250 km² of trees and shrubs from Moderate, doubled at Very high.</li>
            <li>Staging: interface settlements ranked by people and nearby seasonal fire activity.</li>
          </ul>
        </div>
      </div>
    </Section>
  )
}
