import { useMemo, useState } from 'react'
import { Panel, Section } from '../analytics/Panel.jsx'
import { BarChart, MonthMatrix } from '../analytics/charts.jsx'
import { ALTERNATIVES, CROPS, EF, INCENTIVES, MONTHS } from './crops.js'

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
export const dayLabel = (iso) => {
  const d = new Date(iso + 'T12:00:00')
  return `${DAY[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`
}
export const hh = (h) => `${String(h).padStart(2, '0')}:00`
const STATUS_TEXT = { green: 'Good to burn', amber: 'Possible with care', red: "Don't burn", banned: 'Banned (legal period)', night: 'Not in daylight hours' }
const fmt = (v, d = 0) => (v ?? 0).toLocaleString('en-GB', { maximumFractionDigits: d })

export function AlertsStrip({ alerts }) {
  if (!alerts?.length) return <div className="farm-alert ok">No fires or danger warnings around your field right now.</div>
  return (
    <div className="farm-alerts" role="status">
      {alerts.map((a, i) => (
        <div key={i} className={`farm-alert ${a.level}`}>{a.text}</div>
      ))}
    </div>
  )
}

export function BurnWindow({ plan, sel, setSel, smoke, smokeLoading, onEscape, escapeLoading, escape, onBook }) {
  const hours = useMemo(() => {
    const all = plan.days.flatMap((d) => d.hours.map((h) => h.hour))
    return Array.from({ length: 15 }, (_, i) => i + 6) // 06:00-20:00
      .filter((h) => all.includes(h))
  }, [plan])
  const best = plan.windows[0]
  const day = plan.days.find((d) => d.date === sel?.date)
  const hour = day?.hours.find((h) => h.hour === sel?.hour)
  const sh = smoke?.date === sel?.date ? smoke.hours.find((h) => h.hour === sel?.hour) : null
  // A better smoke hour the same day: green, fewest people downwind.
  const better = useMemo(() => {
    if (!smoke || !day || !sh) return null
    const ok = day.hours.filter((h) => h.status === 'green' || h.status === 'amber').map((h) => h.hour)
    const cands = smoke.hours.filter((x) => ok.includes(x.hour) && x.hour !== sh.hour && x.people != null)
    if (!cands.length || sh.people == null) return null
    const b = cands.reduce((a, c) => (c.people < a.people ? c : a))
    return b.people < sh.people * 0.6 ? b : null
  }, [smoke, day, sh])

  return (
    <Section title="Safe burn window: next 14 days">
      <div className={`best-window ${best ? '' : 'none'}`}>
        {best ? (
          <>
            <span>Best window</span>
            <strong>{dayLabel(best.date)}, {hh(best.start)}–{hh(best.end)}</strong>
            <button className="btn" onClick={() => setSel({ date: best.date, hour: best.start })}>Show</button>
            {plan.windows.slice(1, 4).map((w) => (
              <button key={w.date + w.start} className="chip-btn" onClick={() => setSel({ date: w.date, hour: w.start })}>
                {dayLabel(w.date)} {hh(w.start)}–{hh(w.end)}
              </button>
            ))}
          </>
        ) : (
          <><span>No good window in the next 14 days.</span><strong>Wait for calmer, damper days, or use an alternative to burning (below).</strong></>
        )}
      </div>

      <div className="bw-scroll">
        <table className="bw-grid" aria-label="Burn conditions by day and hour">
          <thead>
            <tr>
              <th />
              {hours.map((h) => <th key={h}>{String(h).padStart(2, '0')}</th>)}
              <th className="bw-risk">AI risk</th>
              <th className="bw-risk">Slots</th>
            </tr>
          </thead>
          <tbody>
            {plan.days.map((d) => (
              <tr key={d.date} className={d.legal.banned ? 'banned-row' : ''}>
                <th>{dayLabel(d.date)}</th>
                {hours.map((h) => {
                  const x = d.hours.find((k) => k.hour === h)
                  if (!x) return <td key={h} className="bw-cell past" />
                  const on = sel?.date === d.date && sel?.hour === h
                  return (
                    <td key={h}>
                      <button
                        className={`bw-cell ${x.status} ${on ? 'on' : ''}`}
                        onClick={() => setSel({ date: d.date, hour: h })}
                        title={`${dayLabel(d.date)} ${hh(h)}: ${STATUS_TEXT[x.status]}\n${x.reasons.join('\n')}`}
                        aria-label={`${dayLabel(d.date)} ${hh(h)}: ${STATUS_TEXT[x.status]}`}
                      />
                    </td>
                  )
                })}
                <td className={`bw-risk lvl-${(d.risk?.level || 'na').replace(' ', '-').toLowerCase()}`}>{d.risk ? d.risk.level : '—'}</td>
                <td className={`bw-risk ${d.slots_used >= d.slots_cap ? 'full' : ''}`}>{d.slots_used}/{d.slots_cap}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="bw-legend">
        {['green', 'amber', 'red', 'banned', 'night'].map((s) => <span key={s}><i className={`bw-cell ${s}`} />{STATUS_TEXT[s]}</span>)}
        <span className="hint">AI risk covers the next {plan.ai_days} days. Slots: planned burns in your ~10 km valley that day.</span>
      </div>

      {hour && (
        <div className="stats-cols">
          <div className={`stats-card hour-card ${hour.status}`}>
            <h3>{dayLabel(sel.date)}, {hh(sel.hour)}: {STATUS_TEXT[hour.status]}</h3>
            <ul className="hour-reasons">{hour.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
            <div className="cond-grid small">
              <div className="cond"><span>Wind</span><strong>{fmt(hour.wind)} km/h</strong><small>gusts {fmt(hour.gust)}</small></div>
              <div className="cond"><span>Humidity</span><strong>{fmt(hour.rh)}%</strong></div>
              <div className="cond"><span>Temperature</span><strong>{fmt(hour.temp, 1)} °C</strong></div>
              <div className="cond"><span>Mixing height</span><strong>{hour.blh != null ? `${fmt(hour.blh)} m` : '—'}</strong><small>{hour.blh != null && hour.blh < 600 ? 'smoke stays low' : 'smoke rises'}</small></div>
              <div className="cond"><span>Rain</span><strong>{fmt(hour.rain, 1)} mm</strong><small>{fmt(hour.rain_prob)}% chance</small></div>
              <div className="cond"><span>AI fire danger</span><strong>{day.risk?.level ?? '—'}</strong></div>
            </div>
            <div className="hour-actions">
              <button className="btn" onClick={onEscape} disabled={escapeLoading}>{escapeLoading ? 'Modelling…' : 'What if it escapes?'}</button>
              <button className="btn active" onClick={() => onBook(sel)} disabled={hour.status === 'banned' || hour.status === 'night'}>Book this slot</button>
            </div>
          </div>
          <div className="stats-card">
            <h3>Smoke at {hh(sel.hour)}</h3>
            {smokeLoading && !sh && <p className="hint">Working out the smoke drift…</p>}
            {sh && (
              <>
                <p className="smoke-line">
                  Smoke drifts <b>{sh.toward_name}</b> about {sh.length_km} km{sh.trapped ? ', staying low (low mixing height)' : ''}.
                  {sh.people != null && <> About <b>{fmt(sh.people)}</b> people live under the plume.</>}
                </p>
                {sh.hits.length ? (
                  <ul className="smoke-hits">
                    {sh.hits.slice(0, 6).map((p) => <li key={p.name + p.km} className={p.kind}><b>{p.name}</b> · {p.kind} · {p.km} km</li>)}
                  </ul>
                ) : <p className="hint">No town, school, hospital or motorway under the plume.</p>}
                {better && <p className="smoke-better">Try <b>{hh(better.hour)}</b>: smoke goes {better.toward_name}, about {fmt(better.people)} people downwind.</p>}
                {smoke.pois_source !== 'openstreetmap' && <p className="hint">Schools, hospitals and motorways come from OpenStreetMap, which is busy right now; showing main towns only.</p>}
              </>
            )}
          </div>
          {escape && (
            <div className="stats-card wide">
              <h3>If the burn escaped at {hh(sel.hour)}</h3>
              <p className="smoke-line">{escape.brief.spread}</p>
              <p className="smoke-line">{escape.brief.settlements}</p>
              <p className="hint">Shown on the map in red–yellow (arrival time over {escape.hours} h). Spread model: WorldCover fuels, terrain slope, forecast wind and humidity.</p>
            </div>
          )}
        </div>
      )}
    </Section>
  )
}

export function BookingForm({ farm, slot, plan, onSubmit, onCancel, busy, error }) {
  const day = plan.days.find((d) => d.date === slot.date)
  const maxM3 = farm.area_ha ? Math.round(plan.legal.max_m3_per_ha * farm.area_ha * 10) / 10 : null
  const [hours, setHours] = useState(2)
  const [volume, setVolume] = useState(maxM3 ? Math.min(maxM3, 3) : 3)
  return (
    <div className="booking-form">
      <h3>Book a burn: {dayLabel(slot.date)}, {hh(slot.hour)}</h3>
      <div className="two-col">
        <label className="field"><span>Duration: <strong>{hours} h</strong></span><input type="range" min={1} max={4} value={hours} onChange={(e) => setHours(+e.target.value)} /></label>
        <label className="field"><span>Residue volume (m³)</span><input type="number" min={0.1} step={0.1} value={volume} onChange={(e) => setVolume(+e.target.value)} /></label>
      </div>
      <p className="hint">
        {maxM3 ? `Legal limit for your ${fmt(farm.area_ha, 1)} ha: ${maxM3} m³ a day. ` : ''}
        Valley slots that day: {day?.slots_used ?? 0} of {day?.slots_cap ?? 3} taken. Responders will see this burn as planned.
      </p>
      {error && <p className="hint warn">{error}</p>}
      <div className="two-col">
        <button className="btn" onClick={onCancel}>Cancel</button>
        <button className="btn active" disabled={busy} onClick={() => onSubmit({ hours, volume })}>{busy ? 'Booking…' : 'Confirm booking'}</button>
      </div>
    </div>
  )
}

export function MyBurns({ burns, onCancel }) {
  if (!burns?.length) return <p className="hint">No burns booked. Pick a green hour in the calendar and press “Book this slot”.</p>
  return (
    <ul className="my-burns">
      {burns.map((b) => (
        <li key={b.id} className={`st-${b.status}`}>
          <strong>{dayLabel(b.date)}, {hh(b.start)} · {b.hours} h</strong>
          <small>{b.crop} · {b.volume_m3} m³</small>
          <span className="burn-status">{b.status_note}</span>
          {b.status === 'booked' && <button className="link-btn" onClick={() => onCancel(b)}>Cancel</button>}
        </li>
      ))}
    </ul>
  )
}

export function LegalCard({ plan, sel }) {
  const day = plan.days.find((d) => d.date === sel?.date) ?? plan.days[0]
  const s = new Date(day.legal.ban_start + 'T12:00:00')
  const e = new Date(day.legal.ban_end + 'T12:00:00')
  return (
    <div className="stats-card">
      <h3>The rules{plan.region ? ` in ${plan.region.name}` : ''}</h3>
      <p className={`legal-now ${day.legal.banned ? 'banned' : 'ok'}`}>
        {day.legal.banned ? `Burning is banned on ${dayLabel(day.date)}.` : `${dayLabel(day.date)} is outside the ban period.`} Usual high-danger period: {s.getDate()} {MONTHS[s.getMonth()]} – {e.getDate()} {MONTHS[e.getMonth()]}.
      </p>
      <ul className="plan-rules">{plan.legal.rules.map((r) => <li key={r}>{r}</li>)}</ul>
      <p className="hint">
        {plan.legal.disclaimer} Law: <a href={plan.legal.law_url} target="_blank" rel="noreferrer">{plan.legal.law}</a>.
      </p>
    </div>
  )
}

export function SafetyCard({ safety, loading }) {
  return (
    <div className="stats-card">
      <h3>Field safety check</h3>
      {!safety ? (
        <p className="hint">{loading ? 'Reading satellite land cover around your field…' : 'Land cover unavailable right now.'}</p>
      ) : (
        <>
          <div className="cond-grid small">
            <div className="cond"><span>Nearest woodland</span><strong>{safety.nearest_woodland_m != null ? `${safety.nearest_woodland_m} m` : '> 300 m'}</strong></div>
            <div className="cond"><span>Nearest building</span><strong>{safety.nearest_building_m != null ? `${safety.nearest_building_m} m` : '> 300 m'}</strong></div>
          </div>
          <ul className="safety-advice">{safety.advice.map((a) => <li key={a.text} className={a.level}>{a.text}</li>)}</ul>
          <p className="hint">From ESA WorldCover (10 m). Turn on “Land cover” on the map to see it; the dashed rings are 100 m and 200 m from your field.</p>
        </>
      )}
    </div>
  )
}

export function NeighboursCalendar({ cal, crop }) {
  if (!cal) return null
  const c = CROPS.find((x) => x.id === crop)
  const weekLabels = cal.weekly.map((_, k) => (k % 4 === 0 ? MONTHS[Math.min(11, Math.floor((k * 7) / 30.5))] : ''))
  const peak = cal.peak_weeks.map((k) => {
    const d = new Date(2025, 0, 1 + k * 7)
    return `${d.getDate()} ${MONTHS[d.getMonth()]}`
  })
  return (
    <Section title="When the neighbours burn" defaultOpen={false}>
      <p className="past-intro">
        Agricultural burns seen by NASA satellites within {cal.radius_km} km of your field since {cal.years[0]} (about {fmt(cal.total)} burning
        cells on the VIIRS scale; dashed months before 2012 are converted from MODIS, as in the scientist view). Busiest weeks: {peak.join(', ')}.
        {c && <> Usual window for {c.name.toLowerCase()}: {c.months.map((m) => MONTHS[m - 1]).join(', ')}.</>}
      </p>
      <div className="stats-cols">
        <Panel title="Agricultural burns nearby, by year and month">
          <MonthMatrix years={cal.years} values={cal.matrix} converted={cal.converted} unit={cal.unit} color="#65a30d" />
        </Panel>
        <Panel title="An average year, week by week">
          <BarChart labels={weekLabels} series={[{ name: 'Burning cells per week', values: cal.weekly, color: '#65a30d' }]} />
        </Panel>
      </div>
    </Section>
  )
}

export function CropAdvice({ crop, setCrop, areaHa }) {
  const c = CROPS.find((x) => x.id === crop) ?? CROPS[0]
  const ha = areaHa || 1
  const tonnes = c.residue * ha
  const alts = ALTERNATIVES.filter((a) => a.crops.includes(c.id))
  return (
    <Section title="Crop-aware advice and alternatives">
      <div className="crop-row">
        {CROPS.map((x) => (
          <button key={x.id} className={`preset ${x.id === c.id ? 'on' : ''}`} onClick={() => setCrop(x.id)}>
            <strong>{x.name}</strong>
            <small>{x.months.map((m) => MONTHS[m - 1]).join(' ')}</small>
          </button>
        ))}
      </div>
      <p className="past-intro">
        {c.note} About {fmt(c.residue, 1)} t of residue per hectare, so ~{fmt(tonnes, 1)} t for {areaHa ? `your ${fmt(areaHa, 1)} ha` : 'one hectare'}.
        Burning it releases roughly <b>{fmt(tonnes * EF.co2_t_per_t, 1)} t CO₂</b> and <b>{fmt(tonnes * EF.pm25_kg_per_t, 1)} kg of fine particles (PM2.5)</b>.
      </p>
      <div className="alt-grid">
        {alts.map((a) => (
          <div key={a.id} className="alt-card">
            <strong>{a.name}</strong>
            <p>{a.text}</p>
            <span className="alt-save">Avoids ~{fmt(tonnes * EF.co2_t_per_t * a.saves, 1)} t CO₂ · {fmt(tonnes * EF.pm25_kg_per_t * a.saves, 1)} kg PM2.5</span>
          </div>
        ))}
      </div>
      <p className="hint">
        Incentives: {INCENTIVES.map((i, k) => <span key={i.url}>{k ? ' · ' : ''}<a href={i.url} target="_blank" rel="noreferrer">{i.name}</a></span>)}.
        Emission factors for crop-residue burning (Akagi et al. 2011); estimates for guidance.
      </p>
    </Section>
  )
}
