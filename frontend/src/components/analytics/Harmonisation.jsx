import { fmt } from './charts.jsx'
import { Section } from './Panel.jsx'

const TIER_COLOR = { High: '#15803d', Medium: '#b45309', Low: '#b91c1c', 'Not usable': '#b91c1c' }

// Model v3.1 validation on held-out years (methods document, Italy).
const VALIDATION = [
  ['Yearly totals', '2.8% error'],
  ['Monthly, per region', '15.7% error'],
  ['2012 jump (held-out test)', '×1.85 straight splice → ×0.90 harmonised'],
  ['NOAA-20 vs S-NPP', 'NOAA-20 counts 1.05× S-NPP; corrected with ×0.953'],
]

// Does fire intensity jump at the 2012 switch? Same test as for fire counts, on
// total FRP and on high-intensity fire cell-days (this selection, else all Italy).
function IntensityStep({ h }) {
  const st = h.intensity_step ?? h.intensity.italy_step
  const groups = [
    ['High-intensity fire cell-days', st.high_cell_days],
    ['Total fire radiative power', st.total_frp],
  ]
  const max = Math.max(1.2, ...groups.flatMap(([, g]) => [g.splice || 0, g.harmonised || 0, g.modis_only || 0]))
  return (
    <div className="stats-card">
      <h3>Does fire intensity jump in 2012?</h3>
      <p className="hint" style={{ marginTop: 0 }}>2013–2017 vs 2008–2012{h.intensity_step ? '' : ', all Italy'}. 1× = no change across the sensor switch.</p>
      {groups.map(([title, g]) => (
        <div key={title}>
          <p className="hint" style={{ margin: '6px 0 2px', fontWeight: 700 }}>{title}</p>
          <ul className="drv-bars harm-bars">
            {[
              ['Straight splice (raw)', g.splice, '#94a3b8'],
              ['Harmonised (this app)', g.harmonised, '#ea580c'],
              ['MODIS only (one sensor)', g.modis_only, '#0d9488'],
            ].map(([label, v, c]) => (
              <li key={label}>
                <span>{label}</span>
                <b><i style={{ width: `${v ? (100 * v) / max : 0}%`, background: c }} /><em style={{ left: `${100 / max}%` }} /></b>
                <small>{v != null ? `×${fmt(v, 2)}` : '—'}</small>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}

// How the MODIS and VIIRS records were joined for this selection, and how far to trust it.
export default function Harmonisation({ sides }) {
  const withH = sides.filter(([, s]) => s.harmonisation)
  if (!withH.length) return null
  return (
    <Section title="Harmonisation: one record from two satellites" defaultOpen={false}>
      <p className="past-intro">
        MODIS (1 km, from 2000) misses most small fires that VIIRS (375 m, from 2012) sees. Joined as they are, fires seem to jump
        in 2012. Here VIIRS is used as observed from February 2012, and earlier MODIS months are converted to the VIIRS scale by a
        model calibrated on the years both satellites flew (harmonisation v3.1).
      </p>
      <div className="stats-cols">
        {withH.map(([k, s]) => {
          const h = s.harmonisation
          const st = h.step
          const max = Math.max(st.splice || 0, st.harmonised || 0, st.modis_only || 0, 1.2)
          const rel = h.reliability
          return (
            <div className="stats-card" key={k || 'a'}>
              <h3>{k ? `${k}: ` : ''}Does the 2012 jump disappear?</h3>
              <p className="hint" style={{ marginTop: 0 }}>Fire cell-days per year, {st.label.split(',')[0]}. 1× = no change across the sensor switch.</p>
              <ul className="drv-bars harm-bars">
                {[
                  ['Straight splice (raw MODIS + VIIRS)', st.splice, '#94a3b8'],
                  ['Harmonised (this app)', st.harmonised, '#ea580c'],
                  ['MODIS only (one sensor)', st.modis_only, '#0d9488'],
                ].map(([label, v, c]) => (
                  <li key={label}>
                    <span>{label}</span>
                    <b><i style={{ width: `${v ? (100 * v) / max : 0}%`, background: c }} /><em style={{ left: `${100 / max}%` }} /></b>
                    <small>{v != null ? `×${fmt(v, 2)}` : '—'}</small>
                  </li>
                ))}
              </ul>
              <div className="harm-tier">
                <span>Reliability here: <b>{rel.tier}</b></span>
                <span>Yearly <b style={{ color: TIER_COLOR[rel.yearly.split(' ')[0]] }}>{rel.yearly}</b></span>
                <span>Monthly <b style={{ color: TIER_COLOR[rel.monthly.split(' ')[0]] }}>{rel.monthly}</b></span>
              </div>
              <p className="hint">{rel.note}</p>
            </div>
          )
        })}
        {withH[0][1].harmonisation.intensity && <IntensityStep h={withH[0][1].harmonisation} />}
        <div className="stats-card">
          <h3>Model and validation</h3>
          <dl className="harm-dl">
            <div><dt>Join rule</dt><dd>{withH[0][1].harmonisation.join_rule}</dd></div>
            <div><dt>Unit</dt><dd>{withH[0][1].harmonisation.unit}; series from {withH[0][1].harmonisation.first_year}</dd></div>
            <div><dt>Model</dt><dd>{withH[0][1].harmonisation.model}: per-region negative binomial blended with a boosted model (NASA POWER weather), calibrated Feb 2012 – Dec 2025</dd></div>
            {VALIDATION.map(([a, b]) => <div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}
            {withH[0][1].harmonisation.intensity && (() => {
              const it = withH[0][1].harmonisation.intensity
              return (
                <>
                  <div><dt>Intensity (FRP)</dt><dd>VIIRS from Feb 2012; MODIS × regional ratio before (Italy {fmt(it.ratio_italy, 2)}), calibrated {it.train_years}</dd></div>
                  <div><dt>High-intensity cell-day</dt><dd>≥ {fmt(it.high_mw_viirs)} MW on VIIRS = ≥ {fmt(it.high_mw_modis, 1)} MW on MODIS (matched counts)</dd></div>
                  <div><dt>Intensity, held out {it.test_years}</dt><dd>total FRP {fmt(it.error_total_frp * 100, 1)}% error · high-intensity cell-days {fmt(it.error_high_cell_days * 100, 1)}% error</dd></div>
                </>
              )
            })()}
          </dl>
          <p className="hint">
            Use it for yearly and seasonal trends, ranks and anomalies. Not for weekly or daily values before 2012, or for where a
            pre-2012 fire burned: MODIS cannot recover that. Before 2012 the map shows MODIS 1 km detections as observed.
          </p>
        </div>
      </div>
    </Section>
  )
}
