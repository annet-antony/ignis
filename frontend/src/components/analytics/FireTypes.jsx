import { BarChart, MONTHS, fmt } from './charts.jsx'
import { Panel, Section } from './Panel.jsx'

// "What kind of fires were these?" for one side or both (A/B).
export default function FireTypes({ sides, rules }) {
  const withTypes = sides.filter(([, s]) => s.fire_types)
  if (!withTypes.length) return null
  const cmp = withTypes.length > 1
  return (
    <Section title="Fire types">
      <p className="past-intro">
        Each detection is grouped into a fire event (neighbouring ~1 km cells on the same or next day) and classified from
        what burns there (ESA WorldCover), how the event spreads, how intense it is, the month, and how often the same spot burns
        year after year (industry burns day and night, every year). Colours match the map.
      </p>
      <div className="stats-cols">
        {withTypes.map(([k, s]) => (
          <div className="stats-card" key={k || 'a'}>
            <h3>{k ? `${k}: ` : ''}Share of detections by fire type</h3>
            <ul className="ft-bars">
              {s.fire_types.types.map((t) => (
                <li key={t.key}>
                  <span><i style={{ background: t.color }} />{t.label}</span>
                  <b style={{ width: `${Math.max(0.5, t.share)}%`, background: t.color }} />
                  <small>{t.share}% · {fmt(t.detections)}</small>
                </li>
              ))}
            </ul>
            <table className="dist-table data-table ft-table">
              <thead><tr><th>Type</th><th className="num">Fire cell-days</th><th className="num">Total FRP (MW)</th><th className="num">Mean FRP</th></tr></thead>
              <tbody>
                {s.fire_types.types.map((t) => (
                  <tr key={t.key}><td><i className="ft-dot" style={{ background: t.color }} />{t.label}</td><td className="num">{fmt(t.cell_days)}</td><td className="num">{fmt(t.frp)}</td><td className="num">{fmt(t.mean_frp, 1)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
        {withTypes.map(([k, s]) => (
          <Panel key={`m${k}`} title={`${k ? `${k}: ` : ''}Fire types by month (detections)`} wide={!cmp} note="Agricultural burns follow the harvest and pruning calendar; wildfires peak in the dry summer">
            <BarChart
              labels={MONTHS}
              series={s.fire_types.types.filter((t) => t.detections > 0).map((t) => ({ name: t.label, values: s.fire_types.monthly[t.key], color: t.color }))}
            />
          </Panel>
        ))}
      </div>
      {rules?.length > 0 && (
        <details className="data-details">
          <summary>How fires are classified</summary>
          <ul className="plan-rules">{rules.map((r) => <li key={r}>{r}</li>)}</ul>
          <p className="hint">Rules on satellite data, not ground truth: a 375 m–1 km pixel can mix a field and a forest edge, and a burn that escapes starts small. Official wildfire perimeters (EFFIS) can be added to confirm wildfires.</p>
        </details>
      )}
    </Section>
  )
}
