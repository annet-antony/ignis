import { useEffect, useState } from 'react'
import { Section } from '../analytics/Panel.jsx'
import { fmtNum } from './riskStyle.js'
import { presentPopulation } from './plan.js'

export default function LandExposure({ land, loading, error }) {
  const [tick, setTick] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setTick(new Date()), 60_000)
    return () => clearInterval(id)
  }, [])
  if (error) return <Section title="What is on the ground (AI-detected)"><p className="hint warn">{error}</p></Section>
  if (!land) return <Section title="What is on the ground (AI-detected)"><div className="stats-empty">{loading ? 'Reading satellite land cover and population for this area…' : 'Choose an area.'}</div></Section>
  const pop = land.population
  const present = presentPopulation(pop, tick)
  const landClasses = land.classes.filter((c) => c.share != null)
  return (
    <Section title="What is on the ground (AI-detected)">
      <div className="kpi-grid">
        <div className="kpi"><span className="kpi-label">Trees & shrubs</span><strong className="kpi-value">{fmtNum(land.vegetation_km2, 0)} km²</strong><span className="kpi-hint">burnable land {fmtNum(land.burnable_km2, 0)} km²</span></div>
        <div className="kpi"><span className="kpi-label">Buildings & built-up</span><strong className="kpi-value">{fmtNum(land.built_km2, 1)} km²</strong><span className="kpi-hint">{fmtNum(land.wui_km2, 1)} km² next to woodland (interface)</span></div>
        {pop ? (
          <>
            <div className="kpi live-kpi">
              <span className="kpi-label"><i className="live-dot" />People here now (est.)</span>
              <strong className="kpi-value">{fmtNum(present.value)}</strong>
              <span className="kpi-hint">{present.note} · {tick.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' })}</span>
            </div>
            <div className="kpi"><span className="kpi-label">Living next to vegetation</span><strong className="kpi-value">{fmtNum(pop.in_wui)}</strong><span className="kpi-hint">of {fmtNum(pop.resident)} residents · {fmtNum(pop.density_km2)}/km²</span></div>
          </>
        ) : (
          <div className="kpi"><span className="kpi-label">Population</span><strong className="kpi-value">…</strong><span className="kpi-hint">{land.population_status === 'downloading' ? 'Downloading the WorldPop raster (one time)…' : 'Unavailable'}</span></div>
        )}
      </div>
      <div className="stats-cols">
        <div className="stats-card">
          <h3>Land cover detected from Sentinel imagery</h3>
          <ul className="lc-bars">
            {landClasses.map((c) => (
              <li key={c.id}>
                <span><i style={{ background: c.color }} />{c.label}</span>
                <b style={{ width: `${Math.max(1, c.share * 100)}%`, background: c.color }} />
                <small>{Math.round(c.share * 100)}% · {fmtNum(c.km2, c.km2 < 10 ? 1 : 0)} km²</small>
              </li>
            ))}
          </ul>
          <p className="hint">Turn on “Land cover (AI)” on the map: interface homes glow magenta. {land.grid.pixel_m} m analysis grid.</p>
        </div>
        <div className="stats-card">
          <h3>Places where people meet the forest</h3>
          {land.assets.length ? (
            <div className="table-scroll">
              <table className="dist-table data-table">
                <thead><tr><th>Location</th><th>People in interface</th><th>Interface</th></tr></thead>
                <tbody>
                  {land.assets.slice(0, 8).map((a) => (
                    <tr key={`${a.lon},${a.lat}`}><td>{a.lat.toFixed(3)}, {a.lon.toFixed(3)}</td><td>{fmtNum(a.people)}</td><td>{a.wui_km2} km²</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="hint">No built-up land sits inside dense vegetation here.</p>}
          <p className="hint">Sources: {land.sources.landcover}; {land.sources.population}. “Now” adjusts residents for time of day and tourist season.</p>
        </div>
      </div>
    </Section>
  )
}
