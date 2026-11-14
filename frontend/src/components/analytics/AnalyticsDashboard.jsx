import { COLOR_A, COLOR_B, BarChart, CalendarDaily, HourStrip, LineChart, MONTHS, MonthMatrix, RankBars, fmt } from './charts.jsx'
import { Panel, ScopeContext, Section } from './Panel.jsx'
import PastAnalysis from './PastAnalysis.jsx'
import FireTypes from './FireTypes.jsx'
import EnvDrivers from './EnvDrivers.jsx'
import Harmonisation from './Harmonisation.jsx'

// Short title for each of the 11 selection cases.
export const CASES = {
  1: { title: 'Area history' },
  2: { title: 'All of Italy' },
  3: { title: 'One day' },
  4: { title: 'Period' },
  5: { title: 'Two areas' },
  6: { title: 'Two areas, one day' },
  7: { title: 'Two areas, one period' },
  8: { title: 'Two days' },
  9: { title: 'Two periods' },
  10: { title: 'Two areas, two days' },
  11: { title: 'Two areas, two periods' },
}

const fmtDay = (iso) => {
  const [y, m, d] = iso.split('-').map(Number)
  return `${d} ${MONTHS[m - 1]} ${y}`
}
const addDay = (iso, n) => new Date(Date.parse(iso) + n * 864e5).toISOString().slice(0, 10)
// 1st, 2nd, 3rd, 4th … 11th, 12th, 13th, 21st …
const ordinal = (n) => {
  const v = Math.round(n)
  const t = v % 100
  return `${v}${t >= 11 && t <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][v % 10] || 'th'}`
}
const levelText = (r) => (r == null ? '' : r >= 1.05 ? `${fmt(r, 1)}× the usual level` : r <= 0.95 ? `${fmt((1 - r) * 100)}% below the usual level` : 'about the usual level')
const cumsum = (a) => a.reduce((acc, v) => [...acc, (acc.at(-1) ?? 0) + v], [])
const pctText = (p) => (p == null ? '—' : `${p > 0 ? '+' : ''}${fmt(p, 1)}%`)
// "B had 2.1× the … of A" / "35% more … than" / "about the same … as".
function compareSentence(aName, bName, pa, pb) {
  const what = 'fire detections per 1,000 km² per day'
  if (!pa && !pb) return `Neither ${aName} nor ${bName} had any fire detections`
  if (!pa) return `${bName} had fire detections while ${aName} had none`
  const r = pb / pa
  if (r >= 2) return `${bName} had ${fmt(r, 1)}× the ${what} of ${aName}`
  if (r >= 1.05) return `${bName} had ${fmt((r - 1) * 100)}% more ${what} than ${aName}`
  if (r <= 0.5) return `${aName} had ${fmt(1 / r, 1)}× the ${what} of ${bName}`
  if (r <= 0.95) return `${bName} had ${fmt((1 - r) * 100)}% fewer ${what} than ${aName}`
  return `${bName} had about the same ${what} as ${aName}`
}

function Verdict({ side }) {
  const v = side?.history?.verdict
  if (!v) return <span className="verdict none">No history verdict</span>
  const tone = v.z >= 2 ? 'hot' : v.z >= 1 ? 'warm' : v.z > -1 ? 'normal' : 'cool'
  return (
    <span className={`verdict ${tone}`} title={`Baseline: ${v.baseline}. ${v.unit}: ${v.current} vs median ${v.median}.`}>
      {v.label} · {ordinal(v.percentile)} percentile · z {fmt(v.z, 1)}
    </span>
  )
}

function Card({ label, value, hint, children }) {
  return (
    <div className="kpi">
      <span className="kpi-label">{label}</span>
      <strong className="kpi-value">{value}</strong>
      {hint && <span className="kpi-hint">{hint}</span>}
      {children}
    </div>
  )
}

function PairCard({ label, a, b, d = 0, pct, suffix = '' }) {
  return (
    <div className="kpi">
      <span className="kpi-label">{label}</span>
      <div className="kpi-pair">
        <div><small>A</small><strong>{a == null ? '—' : `${fmt(a, d)}${suffix}`}</strong></div>
        <div><small>B</small><strong>{b == null ? '—' : `${fmt(b, d)}${suffix}`}</strong></div>
        {pct !== undefined && <span className={`chg ${pct == null ? '' : pct > 0 ? 'up' : pct < 0 ? 'down' : ''}`}>{pctText(pct)}</span>}
      </div>
    </div>
  )
}

// Level 1: one sentence with the key numbers.
function headline(caseId, a, b, labels) {
  const t = a.totals
  if (!b) {
    const v = a.history?.verdict
    const period = a.whole_history ? `since ${fmtDay(a.start)}` : a.days === 1 ? `on ${fmtDay(a.start)}` : `over ${a.days} days`
    let s = `${labels.aArea} had ${fmt(t.detections)} fire detections ${period}`
    s += a.days > 1 ? ` (${fmt(t.per_day, 1)} per day, on ${fmt(t.active_days)} active days).` : '.'
    if (v) {
      const when = a.history.window ? `${a.history.window} is` : 'That is'
      s += ` ${when} ${v.label.toLowerCase()} for these dates: ${v.ratio != null ? `${levelText(v.ratio)}, ` : ''}${ordinal(v.percentile)} percentile.`
    }
    if (a.trend) s += ` Since ${a.trend.years.split('–')[0]}, activity has ${a.trend.pct_per_year >= 0 ? 'risen' : 'fallen'} by about ${fmt(Math.abs(a.trend.pct_per_year), 1)}% a year.`
    return s
  }
  const pa = a.totals.per_1000km2_per_day
  const pb = b.totals.per_1000km2_per_day
  const va = a.history?.verdict
  const vb = b.history?.verdict
  const relative = va && vb
    ? `Against their own history, A was at the ${ordinal(va.percentile)} percentile (${va.label.toLowerCase()}) and B at the ${ordinal(vb.percentile)} (${vb.label.toLowerCase()}).`
    : ''
  let raw = compareSentence(labels.aShort, labels.bShort, pa, pb)
  if (pa && pb) raw += ` (A ${fmt(pa, 3)} vs B ${fmt(pb, 3)}).`
  else if (!raw.endsWith('.')) raw += '.'
  // Different areas and dates (cases 10, 11): each side's own normal is the fair common unit, so lead with it.
  if (caseId >= 10 && relative) return `${relative} In raw terms: ${raw}`
  return caseId >= 6 && relative ? `${raw} ${relative}` : raw
}

function toCsv(rows) {
  return rows.map((r) => r.map((c) => (/[",\n]/.test(String(c ?? '')) ? `"${String(c).replace(/"/g, '""')}"` : c ?? '')).join(',')).join('\n')
}

function exportCsv(caseId, data, labels) {
  const { a, b, comparison } = data
  const rows = [['Ignis analytics export'], ['View', CASES[caseId].title], ['A', labels.a], ...(b ? [['B', labels.b]] : []), []]
  rows.push(['Metric', 'A', ...(b ? ['B', 'Difference', '% change'] : [])])
  const keys = Object.keys(a.totals).filter((k) => typeof a.totals[k] === 'number')
  keys.forEach((k) => {
    const d = comparison?.diffs?.[k]
    rows.push([k, a.totals[k], ...(b ? [b.totals[k], d?.diff ?? '', d?.pct ?? ''] : [])])
  })
  if (a.daily) {
    rows.push([], ['Day', 'A date', 'A detections', ...(b?.daily ? ['B date', 'B detections'] : [])])
    a.daily.forEach((v, i) => rows.push([i + 1, addDay(a.start, i), v, ...(b?.daily ? [addDay(b.start, i), b.daily[i] ?? ''] : [])]))
  }
  const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: 'text/csv' }))
  const el = document.createElement('a')
  el.href = url
  el.download = `ignis-analytics-case${caseId}.csv`
  el.click()
  URL.revokeObjectURL(url)
}

export default function AnalyticsDashboard({ caseId, data, labels, loading, error, note, fireTypeRules, fireTypeCheck, driversQuery, token }) {
  if (error) return <section className="stats-section"><p className="hint warn">{error}</p></section>
  if (!caseId || !data) {
    return (
      <section className="stats-section" aria-label="Analytics">
        <header className="stats-head"><h2>Analytics</h2></header>
        <div className="stats-empty">
          {loading ? 'Loading analytics…' : note || 'Choose an area (a region, city, drawn shape or pin) and/or dates in the sidebar to see analytics here.'}
        </div>
      </section>
    )
  }

  const { a, b, comparison } = data
  const cmp = Boolean(b)
  const single = caseId <= 4
  const oneDay = a.days === 1
  const longView = a.whole_history
  const sameDates = b && a.start === b.start && a.end === b.end
  const sideColor = (k) => (k === 'B' ? COLOR_B : COLOR_A)
  const sides = cmp ? [['A', a], ['B', b]] : [['', a]]
  const dayLabels = (s) => (s.daily ? s.daily.map((_, i) => (cmp && !sameDates ? `Day ${i + 1}` : fmtDay(addDay(s.start, i)).replace(/ \d{4}$/, ''))) : [])
  const d = comparison?.diffs ?? {}
  const harm = Boolean(a.harmonisation)
  const yrs = (s) => (s.yearly ?? []).filter((r) => r.cell_days != null)

  return (
    <ScopeContext.Provider value={labels.b ? `A: ${labels.a}  ·  B: ${labels.b}` : labels.a}>
    <section className={`stats-section ${loading ? 'is-loading' : ''}`} aria-label="Analytics">
      {/* Selection summary: what is being analysed, always visible. */}
      <header className="stats-head">
        <h2>Analytics</h2>
        <div className="stats-scope">
          <span><b className="tag a">{cmp ? 'A' : 'Selection'}</b>{labels.a} · {fmt(a.area_km2)} km² · {fmt(a.days)} day{a.days === 1 ? '' : 's'}</span>
          {cmp && <span><b className="tag b">B</b>{labels.b} · {fmt(b.area_km2)} km² · {fmt(b.days)} day{b.days === 1 ? '' : 's'}</span>}
          {data.dataset && <span><b className="tag data">Data</b>{data.dataset.label}{data.dataset.id === 'viirs' ? ` · from ${fmtDay(data.dataset.start)}` : ''}</span>}
        </div>
        {data.dataset?.trimmed?.length > 0 && (
          <p className="hint warn stats-note">
            {data.dataset.trimmed.join(' and ')}'s period starts before VIIRS; analysed from {fmtDay(data.dataset.start)}.
          </p>
        )}
        {note && <p className="hint warn stats-note">{note}</p>}
      </header>

      <div className="headline">
        <p>{headline(caseId, a, b, labels)}</p>
        <div className="verdicts">
          {cmp ? (<><span className="tag a">A</span><Verdict side={a} /><span className="tag b">B</span><Verdict side={b} /></>) : <Verdict side={a} />}
        </div>
      </div>

      {/* 1. Overview */}
      <Section title="Overview">
        {single ? (
          <div className="kpi-grid">
            <Card label="Fire detections" value={fmt(a.totals.detections)} hint={a.days > 1 ? `${fmt(a.totals.per_day, 1)} per day` : null} />
            <Card label="Total FRP (MW)" value={fmt(a.totals.total_frp)} hint="VIIRS scale" />
            <Card label="Average FRP (MW)" value={fmt(a.totals.mean_frp, 1)} hint={`per ${a.totals.intensity_sensor ?? ''} detection`} />
            {!oneDay && <Card label="Active fire days" value={fmt(a.totals.active_days)} hint={`${fmt(a.totals.active_day_share, 1)}% of ${fmt(a.days)} days`} />}
            {longView ? (
              <Card label="Peak fire year" value={a.peak_year ?? '—'} hint={a.peak_month ? `Peak month: ${MONTHS[a.peak_month - 1]}` : null} />
            ) : !oneDay ? (
              <Card label="Peak fire day" value={a.totals.peak_day ? fmtDay(a.totals.peak_day.date) : '—'} hint={a.totals.peak_day ? `${fmt(a.totals.peak_day.detections)} detections` : null} />
            ) : null}
            <Card label={`Maximum FRP (MW, ${a.totals.intensity_sensor ?? ''})`} value={fmt(a.totals.max_frp, 1)} hint={a.totals.max_frp_place ? `${a.totals.max_frp_place.name}${oneDay ? '' : `, ${fmtDay(a.totals.max_frp_place.date)}`}` : null} />
            <Card label="High-intensity fire cell-days" value={fmt(a.totals.high_cell_days)} hint="≥ 100 MW per 5 km cell-day, VIIRS scale" />
            {caseId === 2 ? (
              <Card label="Most affected region" value={a.regions[0]?.name ?? '—'} hint={a.regions[0] ? `${fmt(a.regions[0].detections)} detections` : null} />
            ) : (
              <Card label="Cells that burned" value={fmt(a.totals.active_cells)} hint={`${fmt(a.recurring_hotspots)} recurring (3+ years)`} />
            )}
          </div>
        ) : (
          <div className="kpi-grid">
            {(caseId >= 8 || caseId === 6) && (
              <PairCard label="Percentile vs own history" a={a.history?.verdict?.percentile} b={b.history?.verdict?.percentile} suffix="th" />
            )}
            <PairCard label="Per 1,000 km² per day" a={a.totals.per_1000km2_per_day} b={b.totals.per_1000km2_per_day} d={3} pct={d.per_1000km2_per_day?.pct} />
            <PairCard label="Fire detections" a={a.totals.detections} b={b.totals.detections} pct={d.detections?.pct} />
            {(a.days > 1 || b.days > 1) && <PairCard label="Detections per day" a={a.totals.per_day} b={b.totals.per_day} d={1} pct={d.per_day?.pct} />}
            <PairCard label="Total FRP (MW)" a={a.totals.total_frp} b={b.totals.total_frp} pct={d.total_frp?.pct} />
            <PairCard label={a.totals.intensity_sensor === b.totals.intensity_sensor ? `Average FRP (MW, ${a.totals.intensity_sensor})` : 'Average FRP (MW; A and B from different sensors)'} a={a.totals.mean_frp} b={b.totals.mean_frp} d={1} pct={a.totals.intensity_sensor === b.totals.intensity_sensor ? d.mean_frp?.pct : null} />
            <PairCard label="Maximum FRP (MW)" a={a.totals.max_frp} b={b.totals.max_frp} d={1} pct={d.max_frp?.pct} />
            {a.days > 1 && <PairCard label="Active days per 100" a={a.totals.active_days_per_100} b={b.totals.active_days_per_100} d={1} pct={d.active_days_per_100?.pct} />}
            <PairCard label="High-intensity fire cell-days (VIIRS scale)" a={a.totals.high_cell_days} b={b.totals.high_cell_days} pct={d.high_cell_days?.pct} />
            {a.whole_history && <PairCard label="Peak fire year" a={a.peak_year} b={b.peak_year} />}
            {!a.whole_history && a.days > 1 && (
              <div className="kpi">
                <span className="kpi-label">Peak fire day</span>
                <div className="kpi-pair">
                  <div><small>A</small><strong>{a.totals.peak_day ? fmtDay(a.totals.peak_day.date).replace(/ \d{4}$/, '') : '—'}</strong></div>
                  <div><small>B</small><strong>{b.totals.peak_day ? fmtDay(b.totals.peak_day.date).replace(/ \d{4}$/, '') : '—'}</strong></div>
                </div>
              </div>
            )}
            <PairCard label="Recurring hotspots" a={a.recurring_hotspots} b={b.recurring_hotspots} />
          </div>
        )}
      </Section>

      <FireTypes sides={sides} rules={fireTypeRules} check={fireTypeCheck} />

      {/* 2. Fire patterns (charts chosen per case) */}
      <Section title="Fire patterns">
        <div className="stats-cols">
          {/* Long-term views: cases 1 and 5 */}
          {a.yearly && (
            <Panel title={cmp ? `Fire cell-days per year, per 1,000 km²${harm ? ' (harmonised)' : ''}` : harm ? 'Fire activity by year (harmonised, VIIRS scale)' : 'Fire activity by year'} wide
              note={`${harm ? 'Before Feb 2012: MODIS converted to the VIIRS scale (shaded: 80% band); from Feb 2012: VIIRS observed. The grey dashed line is the straight splice of raw MODIS + VIIRS cell-days, with its false jump in 2012.' : 'Fire cell-days count each ~5 km cell once per day, so years before and after the 2012 VIIRS start stay comparable.'}${a.trend ? ` Trend ${a.trend.years}: ${a.trend.pct_per_year >= 0 ? '+' : ''}${fmt(a.trend.pct_per_year, 1)}% per year${b?.trend ? ` (A) vs ${b.trend.pct_per_year >= 0 ? '+' : ''}${fmt(b.trend.pct_per_year, 1)}% (B)` : ''}.` : ''} The last year is partial.`}>
              <LineChart
                labels={yrs(a).map((r) => r.year)}
                markers={yrs(a).some((r) => r.year === 2012) ? [{ index: yrs(a).findIndex((r) => r.year === 2012), label: harm ? 'VIIRS observed →' : 'VIIRS starts' }] : []}
                band={harm && !cmp ? { lo: yrs(a).map((r) => r.lo ?? r.cell_days), hi: yrs(a).map((r) => r.hi ?? r.cell_days), name: '80% band (converted)', color: 'rgba(234, 88, 12, 0.18)' } : undefined}
                series={cmp
                  ? sides.map(([k, s]) => ({ name: k, color: sideColor(k), values: yrs(s).map((r) => (1000 * r.cell_days) / s.area_km2) }))
                  : harm
                    ? [
                        { name: 'Harmonised fire cell-days', color: COLOR_A, values: yrs(a).map((r) => r.cell_days) },
                        { name: 'Straight splice (raw)', color: '#94a3b8', dashed: true, values: yrs(a).map((r) => r.raw_cell_days ?? r.cell_days) },
                      ]
                    : [
                        { name: 'Fire cell-days', color: COLOR_A, values: a.yearly.map((r) => r.cell_days) },
                        { name: 'Detections', color: '#64748b', dashed: true, values: a.yearly.map((r) => r.detections) },
                      ]}
              />
            </Panel>
          )}
          {!cmp && harm && a.yearly?.[0]?.hi_cell_days !== undefined && (
            <Panel title="High-intensity fire cell-days per year (≥ 100 MW, VIIRS scale)" wide>
              <LineChart
                labels={yrs(a).map((r) => r.year)}
                markers={yrs(a).some((r) => r.year === 2012) ? [{ index: yrs(a).findIndex((r) => r.year === 2012), label: 'VIIRS observed →' }] : []}
                series={[
                  { name: 'Harmonised', color: '#dc2626', values: yrs(a).map((r) => r.hi_cell_days) },
                  { name: 'MODIS only (one sensor)', color: '#0d9488', dashed: true, values: yrs(a).map((r) => r.hi_modis) },
                  { name: 'Straight splice (raw)', color: '#94a3b8', dashed: true, values: yrs(a).map((r) => r.hi_raw) },
                ]}
              />
            </Panel>
          )}
          {!cmp && harm && a.yearly?.[0]?.frp_modis !== undefined && (
            <Panel title="Total fire radiative power per year (MW, VIIRS scale)" wide>
              <LineChart
                labels={yrs(a).map((r) => r.year)}
                markers={yrs(a).some((r) => r.year === 2012) ? [{ index: yrs(a).findIndex((r) => r.year === 2012), label: 'VIIRS observed →' }] : []}
                series={[
                  { name: 'Harmonised', color: '#ea580c', values: yrs(a).map((r) => r.total_frp) },
                  { name: 'MODIS only (scaled)', color: '#0d9488', dashed: true, values: yrs(a).map((r) => r.frp_modis) },
                  { name: 'Straight splice (raw)', color: '#94a3b8', dashed: true, values: yrs(a).map((r) => r.frp_raw) },
                ]}
              />
            </Panel>
          )}
          {longView && (
            <Panel title={cmp ? 'Seasonal pattern, per 1,000 km²' : 'Seasonal pattern'} note={a.seasonal_unit ? `Average ${a.seasonal_unit} per calendar month over the full years.` : 'Average detections per calendar month over the years.'}>
              <BarChart labels={MONTHS} series={sides.map(([k, s]) => ({ name: k || 'Average year', color: sideColor(k), values: cmp ? s.seasonal.map((v) => (1000 * v) / s.area_km2) : s.seasonal }))} />
            </Panel>
          )}
          {!cmp && a.month_matrix && (
            <Panel title={a.month_matrix.converted ? 'Calendar: fire activity by year and month (harmonised)' : 'Calendar: detections by year and month'}>
              <MonthMatrix years={a.month_matrix.years} values={a.month_matrix.values} converted={a.month_matrix.converted} unit={a.month_matrix.unit} partial={a.month_matrix.partial} />
            </Panel>
          )}

          {/* Daily views for ranges */}
          {!longView && a.days > 1 && a.daily && (
            <Panel title={cmp ? `Daily detections${sameDates ? '' : ', aligned by day number'}` : 'Daily fire activity'} wide
              note={cmp && !sameDates ? 'Different dates are aligned from the first day of each period.' : null}>
              <LineChart labels={dayLabels(a)} area={!cmp} series={sides.map(([k, s]) => ({ name: k || 'Detections', color: sideColor(k), values: s.daily ?? [] }))} />
            </Panel>
          )}
          {cmp && !longView && a.days > 1 && a.daily && b.daily && (
            <Panel title="Cumulative detections" note={comparison.daily_correlation != null ? `Day-by-day correlation between A and B: ${fmt(comparison.daily_correlation, 2)}.` : null}>
              <LineChart labels={dayLabels(a)} series={sides.map(([k, s]) => ({ name: k, color: sideColor(k), values: cumsum(s.daily) }))} />
            </Panel>
          )}
          {!longView && a.days > 31 && (
            <Panel title={cmp ? 'Monthly distribution' : 'Detections by month'}>
              <BarChart
                labels={a.monthly.map((m, i) => (cmp && !sameDates ? `Month ${i + 1}` : `${MONTHS[+m.month.slice(5) - 1]} ${m.month.slice(2, 4)}`))}
                series={sides.map(([k, s]) => ({ name: k || 'Detections', color: sideColor(k), values: s.monthly.map((m) => m.detections) }))}
                showValues={a.monthly.length <= 6}
              />
            </Panel>
          )}
          {!longView && a.days > 1 && a.daily && (caseId === 2 || caseId === 4 || caseId === 9) && (
            <Panel title="Calendar" wide={!cmp}>
              {sides.map(([k, s]) => (
                <div key={k} className="cal-block"><CalendarDaily start={s.start} values={s.daily} color={sideColor(k)} label={k} /></div>
              ))}
            </Panel>
          )}

          {/* Single days: 7-day context + intensity */}
          {oneDay && a.context7 && (
            <Panel title="Seven days around the date">
              <BarChart labels={a.context7.map((c, i) => (cmp && !sameDates ? `${i - 3 >= 0 ? '+' : ''}${i - 3}` : fmtDay(c.date).slice(0, -5)))} highlight={3}
                series={sides.map(([k, s]) => ({ name: k || 'Detections', color: sideColor(k), values: (s.context7 ?? []).map((c) => c.detections) }))} showValues />
            </Panel>
          )}
          {(oneDay || caseId === 2) && (
            <Panel title={`Fire intensity (FRP per ${cmp ? '' : `${a.totals.intensity_sensor} `}detection, MW)`} note={`${cmp ? '' : `${fmt(a.totals.high_intensity)} detections of 50 MW or more. `}Per-pixel FRP depends on the sensor, so each period uses one: VIIRS from Feb 2012, MODIS before.`}>
              <BarChart labels={a.frp_bins.labels} series={sides.map(([k, s]) => ({ name: k || 'Detections', color: sideColor(k), values: s.frp_bins.counts }))} showValues />
            </Panel>
          )}

          {/* Where: rankings and top locations */}
          {caseId === 2 && (
            <Panel title="Top regions by detections" note="Each detection is assigned to the region of its nearest main city.">
              <RankBars items={a.regions.slice(0, 10).map((r) => ({ name: r.name, value: r.detections }))} />
            </Panel>
          )}
          <Panel title="Most affected locations" wide={cmp}>
            <div className={cmp ? 'two-lists' : ''}>
              {sides.map(([k, s]) => (
                <ol key={k} className="top-days">
                  {k && <li className="list-head">{k}</li>}
                  {s.top_cells.length ? s.top_cells.slice(0, 6).map((c) => (
                    <li key={`${c.lat},${c.lon}`}><span>{c.name}</span><strong>{fmt(c.detections)}</strong></li>
                  )) : <li className="muted">No detections</li>}
                </ol>
              ))}
            </div>
          </Panel>
        </div>
      </Section>

      <EnvDrivers query={driversQuery} token={token} />

      {/* 3. Compared with past years: each side against its own history */}
      <PastAnalysis sides={sides} cmp={cmp} oneDay={oneDay} />

      {/* 4. Comparison: fairness and differences (cases 5–11) */}
      {cmp && (
        <Section title="Comparison">
          {comparison.warnings.length > 0 && (
            <ul className="fair-warnings">{comparison.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
          )}
          <div className="stats-cols">
            <Panel title="Fairness check">
              <table className="dist-table">
                <thead><tr><th /><th>A</th><th>B</th></tr></thead>
                <tbody>
                  <tr><th scope="row">Area (km²)</th><td>{fmt(a.area_km2)}</td><td>{fmt(b.area_km2)}</td></tr>
                  <tr><th scope="row">Days</th><td>{fmt(a.days)}</td><td>{fmt(b.days)}</td></tr>
                  <tr><th scope="row">VIIRS share</th><td>{fmt(a.sensors.viirs_share, 1)}%</td><td>{fmt(b.sensors.viirs_share, 1)}%</td></tr>
                  <tr><th scope="row">High confidence</th><td>{fmt(a.sensors.high_confidence_share, 1)}%</td><td>{fmt(b.sensors.high_confidence_share, 1)}%</td></tr>
                  <tr><th scope="row">Sensor era</th><td>{a.sensors.sensor_era}</td><td>{b.sensors.sensor_era}</td></tr>
                  <tr><th scope="row">Confidence filter</th><td colSpan={2}>Low-confidence detections removed on both sides</td></tr>
                </tbody>
              </table>
            </Panel>
            <Panel title="Differences (B vs A)" wide>
              <table className="dist-table">
                <thead><tr><th /><th>A</th><th>B</th><th>Difference</th><th>Change</th></tr></thead>
                <tbody>
                  {[
                    ['per_1000km2_per_day', 'Per 1,000 km² per day', 3],
                    ['per_day', 'Detections per day', 1],
                    ['per_1000km2', 'Per 1,000 km²', 2],
                    ['detections', 'Detections (raw)', 0],
                    ['cell_days', 'Fire cell-days', 0],
                    ['total_frp', 'Total FRP (MW)', 0],
                    ['mean_frp', 'Average FRP (MW)', 1],
                    ['active_days_per_100', 'Active days per 100', 1],
                    ['high_intensity_share', 'High-intensity share (%)', 1],
                  ].map(([k, label, dd]) => (
                    <tr key={k}>
                      <th scope="row">{label}</th>
                      <td>{fmt(d[k].a, dd)}</td>
                      <td>{fmt(d[k].b, dd)}</td>
                      <td>{d[k].diff > 0 ? '+' : ''}{fmt(d[k].diff, dd)}</td>
                      <td className={`chg ${d[k].pct > 0 ? 'up' : d[k].pct < 0 ? 'down' : ''}`}>{pctText(d[k].pct)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Panel>
          </div>
        </Section>
      )}

      {/* Level 3: full analysis, collapsed by default */}
      <Section title="Full analysis" defaultOpen={false}>
        <div className="stats-cols">
          <Panel title="Detections per day (distribution)">
            <table className="dist-table">
              <thead><tr><th />{sides.map(([k]) => <th key={k} colSpan={2}>{k ? `${k}: ` : ''}All / fire days</th>)}</tr></thead>
              <tbody>
                {['mean', 'median', 'std', 'p90', 'max'].map((m) => (
                  <tr key={m}>
                    <th scope="row">{{ mean: 'Mean', median: 'Median', std: 'Std. deviation', p90: '90th percentile', max: 'Maximum' }[m]}</th>
                    {sides.map(([k, s]) => [<td key={`${k}a`}>{fmt(s.per_day_stats[m], 1)}</td>, <td key={`${k}f`}>{fmt(s.per_fire_day_stats[m], 1)}</td>])}
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
          <Panel title="FRP per detection (MW)">
            <table className="dist-table">
              <thead><tr><th />{sides.map(([k]) => <th key={k}>{k || 'Value'}</th>)}</tr></thead>
              <tbody>
                {['mean', 'median', 'std', 'p90', 'max'].map((m) => (
                  <tr key={m}><th scope="row">{{ mean: 'Mean', median: 'Median', std: 'Std. deviation', p90: '90th percentile', max: 'Maximum' }[m]}</th>{sides.map(([k, s]) => <td key={k}>{fmt(s.frp_stats[m], 1)}</td>)}</tr>
                ))}
              </tbody>
            </table>
            {!(oneDay || caseId === 2) && <BarChart height={120} labels={a.frp_bins.labels} series={sides.map(([k, s]) => ({ name: k || 'Detections', color: sideColor(k), values: s.frp_bins.counts }))} />}
          </Panel>
          <Panel title="Detection time and day/night" note="Satellite overpass times, in UTC.">
            {sides.map(([k, s]) => (
              <div key={k} className="cal-block">
                <HourStrip hours={s.sensors.hours} color={sideColor(k)} label={k} />
                <p className="hint">Day {fmt(s.sensors.day)} · Night {fmt(s.sensors.night)} · MODIS {fmt(s.sensors.modis)} · VIIRS {fmt(s.sensors.viirs)}</p>
              </div>
            ))}
          </Panel>
          {!cmp && a.cities?.length > 0 && (
            <Panel title="Nearest main cities">
              <RankBars items={a.cities.slice(0, 8).map((c) => ({ name: c.name, value: c.detections }))} />
            </Panel>
          )}
          <Panel title="Data and caveats" wide>
            <ul className="caveats">
              <li>Detections are satellite hotspots (MODIS ~1 km, VIIRS ~375 m pixels), not individual fires or burned area.</li>
              <li>FRP (fire radiative power) is measured radiant energy, not a direct measure of fire severity.</li>
              <li>Low-confidence detections and static heat sources (volcanoes, industry) are excluded.</li>
              <li>Region and city areas are approximate; verdicts compare each side with the same dates in its own history.</li>
              <li>Data: NASA FIRMS, {fmtDay(data.data_start)} to {fmtDay(data.data_end)}.</li>
            </ul>
            <button className="btn" onClick={() => exportCsv(caseId, data, labels)}>Download CSV</button>
          </Panel>
        </div>
      </Section>

      {/* Last, and closed until opened: how MODIS and VIIRS were joined */}
      <Harmonisation sides={sides} />
    </section>
    </ScopeContext.Provider>
  )
}
