import { Section } from '../analytics/Panel.jsx'
import { fmtNum } from './riskStyle.js'

export const SCAR_COLORS = {
  High: [185, 28, 28],
  Moderate: [234, 88, 12],
  Low: [234, 179, 8],
  'Very low': [148, 163, 184],
}
const hex = (l) => `rgb(${SCAR_COLORS[l].join(',')})`
const ago = (m) => (m < 1 ? 'this month' : m < 12 ? `${Math.round(m)} mo ago` : `${(m / 12).toFixed(1)} yr ago`)
const day = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })

// Post-fire landslide / debris-flow risk: recently burned steep slopes.
export default function BurnScar({ data, loading, error, onFocus }) {
  const title = 'After the fire: landslide risk on burned slopes'
  if (error) return <Section title={title}><p className="hint warn">{error}</p></Section>
  if (!data) {
    return (
      <Section title={title}>
        <div className="stats-empty">{loading ? 'Reading 30 m Copernicus elevation under every recent burn…' : 'Choose an area.'}</div>
      </Section>
    )
  }
  const serious = data.cells.filter((c) => c.level === 'High' || c.level === 'Moderate')
  return (
    <Section title={title}>
      <p className="past-intro">
        Fire strips the roots and plants that hold a slope; the first heavy rain can turn a burned steep slope into a mudslide.
        Flat burned land is not a concern, so each burned ~5 km cell is scored by how much of its burned ground is steeper than {data.method.steep_deg}°.
      </p>
      <div className="kpi-grid">
        <div className="kpi"><span className="kpi-label">High-risk burn scars</span><strong className="kpi-value" style={{ color: hex('High') }}>{data.counts.High}</strong><span className="kpi-hint">{data.counts.Moderate} moderate · {data.cells.length} burned cells checked</span></div>
        <div className="kpi"><span className="kpi-label">People living below</span><strong className="kpi-value">{fmtNum(data.people_below)}</strong><span className="kpi-hint">downhill of high/moderate scars, within 2 km</span></div>
        <div className={`kpi ${data.watch.length ? 'scar-alert' : ''}`}>
          <span className="kpi-label">Heavy rain on a scar (7 days)</span>
          <strong className="kpi-value">{data.watch.length ? `${data.watch.length} alert${data.watch.length > 1 ? 's' : ''}` : 'None'}</strong>
          <span className="kpi-hint">{data.watch.length ? `First: ${data.watch[0].place}, ${day(data.watch[0].trigger.date)}` : `no burst ≥ ${data.method.rain_hourly_mm} mm/h or ${data.method.rain_daily_mm} mm/day forecast`}</span>
        </div>
        <div className="kpi"><span className="kpi-label">Flat burns ruled out</span><strong className="kpi-value">{data.flat_burned_cells}</strong><span className="kpi-hint">burned, but under 5% steep ground</span></div>
      </div>
      {serious.length > 0 ? (
        <div className="stats-card">
          <h3>Burn scars to watch</h3>
          <table className="dist-table data-table scar-table">
            <thead>
              <tr><th>Place</th><th>Risk</th><th className="num">Steep burned</th><th className="num">Slope</th><th>Burned</th><th className="num">People below</th><th>Rain, next 7 days</th></tr>
            </thead>
            <tbody>
              {serious.slice(0, 12).map((c) => (
                <tr key={`${c.ci}-${c.cj}`} className={c.watch ? 'watch' : ''} onClick={() => onFocus?.(c)} title="Show on the map">
                  <td>{c.place}</td>
                  <td><span className="scar-level" style={{ background: hex(c.level) }}>{c.level}</span></td>
                  <td className="num">{fmtNum(c.steep_km2, 1)} km² <small>({Math.round(c.steep_share * 100)}%)</small></td>
                  <td className="num">{c.mean_slope}°</td>
                  <td>{ago(c.months_since)}</td>
                  <td className="num">{c.people_below != null ? fmtNum(c.people_below) : '—'}</td>
                  <td>{c.trigger ? <b className="scar-rain">⚠ {day(c.trigger.date)}: {c.trigger.total} mm ({c.trigger.peak_hour} mm/h)</b> : c.rain_week != null ? `${c.rain_week} mm, no burst` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="hint">No recently burned steep slopes in this area.</p>
      )}
      <p className="hint">
        Burned ground: NASA FIRMS hotspots, {data.window} (farm and wildfires; industrial and urban sources left out). Slope: {data.method.dem}.
        Steep = {data.method.steep_deg}° or more, the gradient used by the USGS post-fire debris-flow model. Risk fades as plants regrow over ~2 years.
        Rain: Open-Meteo forecast. People: WorldPop, below the burned ground. A screening index, not a calibrated debris-flow model.
        {data.skipped_cells > 0 ? ` Only the ${data.cells.length} most-burned cells were checked; ${data.skipped_cells} more were skipped.` : ''}
      </p>
    </Section>
  )
}
