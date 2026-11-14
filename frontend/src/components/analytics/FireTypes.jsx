import { BarChart, MONTHS, fmt } from './charts.jsx'
import { Panel, Section } from './Panel.jsx'

// "What kind of fires were these?" for one side or both (A/B).
// The rules checked against EFFIS burnt-area perimeters (all Italy): how the
// rules had labelled the detections that EFFIS maps inside a burnt area.
function EffisCheck({ check }) {
  const said = check.rules_said
  const total = check.detections_in_perimeters || 1
  const rows = [
    ['wildfire', 'Wildfire', '#CC3311'],
    ['uncertain', 'Uncertain', '#BBBBBB'],
    ['agricultural', 'Agricultural burn', '#009988'],
    ['industrial', 'Industrial / static', '#0077BB'],
    ['urban', 'Urban / built-up', '#33BBEE'],
  ].filter(([k]) => said[k])
  return (
    <div className="stats-card">
      <h3>Checked against EU burnt areas (EFFIS)</h3>
      <div className="drv-big">
        <strong>{fmt(check.rules_agree * 100, 1)}%</strong>
        <span>of detections inside EFFIS burnt areas were already called wildfire by the rules</span>
      </div>
      <ul className="ft-bars">
        {rows.map(([k, label, c]) => (
          <li key={k}>
            <span><i style={{ background: c }} />{label}</span>
            <b style={{ width: `${Math.max(0.5, (100 * said[k]) / total)}%`, background: c }} />
            <small>{fmt((100 * said[k]) / total, 1)}% · {fmt(said[k])}</small>
          </li>
        ))}
      </ul>
      <p className="hint">Burnt areas: EFFIS, © European Union 1995–2026.</p>
    </div>
  )
}

export default function FireTypes({ sides, rules, check }) {
  const withTypes = sides.filter(([, s]) => s.fire_types)
  if (!withTypes.length) return null
  const cmp = withTypes.length > 1
  return (
    <Section title="Fire types">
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
        {check?.rules_agree != null && <EffisCheck check={check} />}
      </div>
      {rules?.length > 0 && (
        <details className="data-details">
          <summary>How fires are classified</summary>
          <ul className="plan-rules">{rules.map((r) => <li key={r}>{r}</li>)}</ul>
          <p className="hint">Rules on satellite data, not ground truth: a 375 m–1 km pixel can mix a field and a forest edge, and a burn that escapes starts small. Detections inside an EFFIS burnt-area perimeter of the same year (2016 onwards) are always wildfires.</p>
        </details>
      )}
    </Section>
  )
}
