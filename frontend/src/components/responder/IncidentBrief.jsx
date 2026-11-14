import { Panel, Section } from '../analytics/Panel.jsx'
import { BarChart, LineChart } from '../analytics/charts.jsx'
import { RESOURCE_STYLE, fmtHours, fmtNum } from './riskStyle.js'

const QUESTIONS = [
  { key: 'spread', q: 'Where could the fire spread in the next few hours?' },
  { key: 'settlements', q: 'Which settlements are potentially at risk?' },
  { key: 'roads', q: 'Which roads may become inaccessible?' },
  { key: 'evacuate', q: 'Which locations should be evacuated?' },
  { key: 'resources', q: 'Where should firefighting resources be positioned?' },
]

const clock = (iso, plusH) => {
  const d = new Date(Date.parse(iso) + plusH * 3600e3)
  return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' })
}

export default function IncidentBrief({ sim, loading, error, focus, setFocus, incident, onClear }) {
  if (!sim && !loading && !error) return null
  return (
    <Section title="Live incident: spread and response">
      {error && <p className="hint warn">{error}</p>}
      {loading && <div className="stats-empty">Modelling spread: terrain, fuel, hourly wind, settlements and roads…</div>}
      {sim && (
        <>
          <div className="incident-head">
            <div>
              <strong>{incident ? `Incident #${incident.id}${incident.near ? ` · ${incident.near}` : ''}` : 'Simulated ignition'}</strong>
              <span>
                Spread modelled from {clock(sim.start, 0)} to {clock(sim.start, sim.hours)} (Italian time) · {sim.cell_m} m cells · computed in {sim.model_seconds}s
                {sim.roads_status === 'pending' && ' · roads still loading'}
              </span>
              {sim.stale && incident && <span className="stale-note">The last detection is {incident.age_h} h old; modelled from now as if the fire were still burning there.</span>}
            </div>
            <button className="btn" onClick={onClear}>Clear</button>
          </div>

          <div className="qa-grid" role="list">
            {QUESTIONS.map((q) => (
              <button key={q.key} role="listitem" className={`qa-card ${focus === q.key ? 'on' : ''}`} onClick={() => setFocus(focus === q.key ? null : q.key)}>
                <span className="qa-q">{q.q}</span>
                <span className="qa-a">{sim.brief[q.key]}</span>
                <span className="qa-more">{focus === q.key ? 'Shown on the map ▴' : 'Show on map ▾'}</span>
              </button>
            ))}
          </div>

          <div className="stats-cols">
            <Panel title="Burned area by hour (km²)" note={`Head: ${sim.head.direction}, ${sim.head.km} km · terrain ${sim.terrain.min_m}–${sim.terrain.max_m} m, mean slope ${sim.terrain.mean_slope_deg}°`}>
              <LineChart labels={sim.growth.map((g) => `+${g.hour}h`)} series={[{ name: 'Burned area (km²)', values: sim.growth.map((g) => g.km2), color: '#dc2626' }]} area markers={sim.now_h > 0.2 ? [{ index: Math.max(0, Math.round(sim.now_h) - 1), label: 'now' }] : []} />
            </Panel>
            <Panel title="Hourly wind driving the model (km/h)" note={`Fuels burning: ${sim.fuels.map((f) => `${f.class} ${Math.round(f.share * 100)}%`).join(', ') || '—'}`}>
              <BarChart labels={sim.weather.map((w, i) => (i % 2 ? '' : clock(w.time, 0)))} series={[{ name: 'Wind', values: sim.weather.map((w) => w.wind), color: '#0f766e' }, { name: 'Gusts', values: sim.weather.map((w) => w.gust), color: '#94a3b8' }]} />
            </Panel>
          </div>

          <div className="stats-cols">
            <div className="stats-card">
              <h3>Settlements</h3>
              <div className="table-scroll">
                <table className="dist-table data-table">
                  <thead><tr><th>Place</th><th>People</th><th>Fire arrives</th><th>Action</th></tr></thead>
                  <tbody>
                    {sim.settlements.filter((s) => s.action !== 'No action').slice(0, 15).map((s) => (
                      <tr key={`${s.lon},${s.lat}`}>
                        <td>{s.name}</td>
                        <td>{fmtNum(s.people)}</td>
                        <td>{s.arrival_h != null ? `~${fmtHours(s.arrival_h)}` : `${s.distance_km} km away`}</td>
                        <td><span className={`action-pill a-${s.action.split(' ')[0].toLowerCase()}`}>{s.action}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!sim.population_available && <p className="hint">Population raster still downloading; settlements will appear shortly.</p>}
            </div>
            <div className="stats-card">
              <h3>Roads that may be cut</h3>
              {sim.roads_cut.length ? (
                <div className="table-scroll">
                  <table className="dist-table data-table">
                    <thead><tr><th>Road</th><th>Type</th><th>Reached after</th></tr></thead>
                    <tbody>
                      {sim.roads_cut.slice(0, 15).map((r) => (
                        <tr key={r.name + r.cut_h}><td>{r.ref ? `${r.ref} · ` : ''}{r.name}</td><td>{r.class}</td><td>~{fmtHours(r.cut_h)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="hint">{sim.roads_status === 'pending' ? 'Loading roads from OpenStreetMap…' : sim.roads_status === 'unavailable' ? 'Road data is unavailable right now (OpenStreetMap servers busy). Re-run the model in a minute.' : 'No main road is reached in the modelled time.'}</p>
              )}
            </div>
            <div className="stats-card wide">
              <h3>Resource positioning</h3>
              <ul className="resource-list">
                {sim.resources.map((r) => (
                  <li key={r.label}>
                    <span className="res-badge" style={{ background: `rgb(${RESOURCE_STYLE[r.kind].color.slice(0, 3).join(',')})` }}>{RESOURCE_STYLE[r.kind].letter}</span>
                    <span><strong>{r.label}</strong><small>{r.why}{r.on_road ? ' · on a road the fire reaches later' : ''} · {r.lat.toFixed(4)}, {r.lon.toFixed(4)}</small></span>
                  </li>
                ))}
              </ul>
              <p className="hint">
                Model: minimum travel time over a {sim.cell_m} m grid with WorldCover fuels, AWS terrain slope, Open-Meteo hourly wind and humidity (fuel moisture).
                A planning aid to support, not replace, an incident commander's judgement.
              </p>
            </div>
          </div>
        </>
      )}
    </Section>
  )
}
