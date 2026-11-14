// "Compared with past years": each side against the same calendar window in
// every other year of the record (its own history, same sensor era).
import { COLOR_A, COLOR_B, BarChart, LineChart, MONTHS, fmt } from './charts.jsx'
import { Panel, Section } from './Panel.jsx'

const GREY = '#64748b'
const BAND = '#5eb5ab'
const PAST = '#94a3b8'

const fmtDay = (iso, year = true) => {
  const [y, m, d] = iso.split('-').map(Number)
  return `${d} ${MONTHS[m - 1]}${year ? ` ${y}` : ''}`
}
const addDay = (iso, n) => new Date(Date.parse(iso) + n * 864e5).toISOString().slice(0, 10)
const pctText = (p) => (p == null ? '—' : `${p > 0 ? '+' : ''}${fmt(p, 1)}%`)
const ordinal = (n) => {
  const v = Math.round(n)
  const t = v % 100
  return `${v}${t >= 11 && t <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][v % 10] || 'th'}`
}
// Centred 7-day average, so long daily series show the shape, not the noise.
const smooth = (a) => a.map((_, i) => {
  const w = a.slice(Math.max(0, i - 3), i + 4)
  return w.reduce((s, v) => s + v, 0) / w.length
})
const toneOf = (pct) => (pct == null ? '' : pct >= 90 ? 'hot' : pct >= 75 ? 'warm' : pct > 25 ? 'normal' : 'cool')
const levelWord = (pct) => (pct == null ? '' : pct >= 90 ? 'Much higher than usual' : pct >= 75 ? 'Higher than usual' : pct > 25 ? 'Within the usual range' : pct > 10 ? 'Lower than usual' : 'Much lower than usual')

function RankCard({ k, side }) {
  const p = side.past
  const m = Object.fromEntries(p.metrics.map((x) => [x.key, x]))
  const cd = m.cell_days
  const det = m.detections
  const period = p.window ?? (side.days === 1 ? fmtDay(side.start) : `${fmtDay(side.start)} – ${fmtDay(side.end)}`)
  return (
    <div className="past-card">
      <div className="past-card-head">
        {k && <span className={`tag ${k.toLowerCase()}`}>{k}</span>}
        <span>{period}</span>
      </div>
      <strong className="past-rank">{p.headline.rank_text}</strong>
      <span className={`verdict ${toneOf(cd.percentile)}`}>{levelWord(cd.percentile)} · {ordinal(cd.percentile)} percentile</span>
      {p.headline.since && <span className="past-since">{p.headline.since}</span>}
      <dl className="past-facts">
        <div><dt>Detections</dt><dd>{fmt(det.current)} <small>vs usual {fmt(det.median)} ({pctText(det.pct_vs_median)})</small></dd></div>
        <div><dt>Fire cell-days</dt><dd>{fmt(cd.current)} <small>vs usual {fmt(cd.median)} ({pctText(cd.pct_vs_median)})</small></dd></div>
        <div><dt>Usual range</dt><dd>{fmt(cd.p10)}–{fmt(cd.p90)} <small>fire cell-days (10th–90th percentile)</small></dd></div>
      </dl>
      <p className="hint">Compared with {p.headline.baseline}; ranked by fire cell-days, which stay comparable across the 2012 sensor change.</p>
    </div>
  )
}

function MetricTable({ k, side }) {
  return (
    <div className="past-table">
      {k && <span className={`tag ${k.toLowerCase()}`}>{k}</span>}
      <table className="dist-table">
        <thead>
          <tr><th /><th>This period</th><th>Usual (median)</th><th>Usual range</th><th>vs usual</th><th>Percentile</th><th>Rank</th></tr>
        </thead>
        <tbody>
          {side.past.metrics.map((m) => (
            <tr key={m.key}>
              <th scope="row">{m.label}</th>
              <td><strong>{fmt(m.current, m.decimals)}</strong></td>
              <td>{fmt(m.median, m.decimals)}</td>
              <td>{fmt(m.p10, m.decimals)}–{fmt(m.p90, m.decimals)}</td>
              <td className={`chg ${m.pct_vs_median > 0 ? 'up' : m.pct_vs_median < 0 ? 'down' : ''}`}>{pctText(m.pct_vs_median)}</td>
              <td><span className={`pct-pill ${toneOf(m.percentile)}`}>{ordinal(m.percentile)}</span></td>
              <td>{m.rank} / {m.of}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function PastAnalysis({ sides, cmp, oneDay }) {
  const withPast = sides.filter(([, s]) => s.past?.metrics)
  const withEras = sides.filter(([, s]) => s.eras)
  if (!withPast.length && !withEras.length) {
    const why = sides.some(([, s]) => s.days > 366) ? 'Periods longer than a year are compared year by year in the charts above.' : 'Not enough comparable past years for this selection.'
    return (
      <Section title="Compared with past years">
        <p className="hint">{why}</p>
      </Section>
    )
  }
  const color = (k) => (k === 'B' ? COLOR_B : COLOR_A)
  const sideName = (k) => (k ? `${k}: ` : '')

  // Years shown in the "every year" chart: the union of both sides.
  const years = [...new Set(withPast.flatMap(([, s]) => s.past.years.map((y) => y.year)))].sort()
  const first = withPast[0]?.[1]
  const nDays = first ? first.days : 1

  return (
    <Section title="Compared with past years">
      {withPast.length > 0 && (
        <p className="past-intro">
          {first.past.window
            ? `No dates are selected, so ${first.past.window} is compared with the same dates in every earlier year.`
            : `The selected ${oneDay ? 'day is' : 'period is'} compared with the same calendar ${oneDay ? 'day' : 'dates'} in every other year of the record.`}
          {' '}“Usual” is the median of past years in the same sensor era; the usual range runs from the 10th to the 90th percentile.
        </p>
      )}

      {withPast.length > 0 && (
        <div className={`past-cards ${cmp ? 'two' : ''}`}>
          {withPast.map(([k, s]) => <RankCard key={k} k={k} side={s} />)}
        </div>
      )}

      <div className="stats-cols">
        {withPast.length > 0 && (
          <Panel
            title={`Every year, same ${oneDay ? 'date' : 'dates'}: fire cell-days per day`}
            wide
            note="The shaded column is the selected year; faded bars are outside the baseline (other sensor era). Dashed lines show the usual (median) level."
          >
            <BarChart
              labels={years.map((y) => `'${String(y).slice(2)}`)}
              highlight={years.indexOf(Number((first.past.window ?? first.start).slice(0, 4)))}
              series={withPast.map(([k, s]) => ({
                name: k || 'Fire cell-days per day',
                color: color(k),
                values: years.map((y) => {
                  const r = s.past.years.find((z) => z.year === y)
                  return r ? r.cell_days / nDays : 0
                }),
                faded: years.map((y) => {
                  const r = s.past.years.find((z) => z.year === y)
                  return !r || (!r.in_baseline && !r.selected)
                }),
              }))}
              refLines={withPast.map(([k, s]) => ({
                label: `${k ? `${k} ` : ''}usual`,
                value: s.past.metrics.find((m) => m.key === 'cell_days').median / nDays,
                color: cmp ? color(k) : GREY,
              }))}
            />
          </Panel>
        )}

        {withPast.map(([k, s]) => {
          const pr = s.past.profile
          const long = pr.current.length > 90
          const f = long ? smooth : (a) => a
          const labels = pr.current.map((_, i) => fmtDay(addDay(pr.start, i), false))
          return (
            <Panel
              key={`p${k}`}
              title={`${sideName(k)}${oneDay ? 'The week around the date' : 'Day by day'} against the usual range${long ? ' (7-day average)' : ''}`}
              wide={!cmp && !oneDay}
              note={oneDay
                ? 'Detections on each day of the week around the selected date (dashed line), with the usual range for those dates.'
                : `Detections per day compared with the same days in past years. ${s.past.unusual_day_count ? `${s.past.unusual_day_count} day${s.past.unusual_day_count === 1 ? ' was' : 's were'} above the usual range.` : 'No day was above the usual range.'}`}
            >
              <LineChart
                labels={labels}
                markers={oneDay ? [{ index: pr.pad, label: 'Selected day' }] : []}
                band={{ lo: f(pr.p10), hi: f(pr.p90), name: 'Usual range (10th–90th)', color: BAND }}
                series={[
                  { name: 'Usual (median)', color: GREY, dashed: true, values: f(pr.median) },
                  { name: k ? `${k}: this period` : 'This period', color: color(k), values: f(pr.current) },
                ]}
              />
            </Panel>
          )
        })}

        {withPast.filter(([, s]) => s.past.cumulative).map(([k, s]) => {
          const c = s.past.cumulative
          const labels = c.current.map((_, i) => fmtDay(addDay(s.past.profile.start, i + s.past.profile.pad), false))
          const end = c.current.length - 1
          return (
            <Panel
              key={`c${k}`}
              title={`${sideName(k)}Running total against every past year`}
              wide={!cmp}
              note={`By the last day: ${fmt(c.current[end])} detections, against a usual ${fmt(c.median[end])} (range ${fmt(c.p10[end])}–${fmt(c.p90[end])}). Grey lines are individual past years.`}
            >
              <LineChart
                labels={labels}
                band={{ lo: c.p10, hi: c.p90, name: 'Usual range', color: BAND }}
                series={[
                  ...c.years.map((y) => ({ name: String(y.year), group: 'Past years', color: PAST, faint: true, values: y.values })),
                  { name: 'Usual (median)', color: GREY, dashed: true, values: c.median },
                  { name: k ? `${k}: this period` : 'This period', color: color(k), values: c.current },
                ]}
              />
            </Panel>
          )
        })}

        {withPast.length > 0 && (
          <Panel title="Metric by metric against the usual" wide>
            {withPast.map(([k, s]) => <MetricTable key={k} k={k} side={s} />)}
            <p className="hint">Percentile: share of past years at or below this value. Rank 1 is the highest year in the record.</p>
          </Panel>
        )}

        {withPast.some(([, s]) => s.past.unusual_days?.length) && (
          <Panel title="Unusually active days" wide>
            <div className={cmp ? 'two-lists' : ''}>
              {withPast.map(([k, s]) => (
                <ol key={k} className="top-days unusual-days">
                  {k && <li className="list-head">{k}</li>}
                  {s.past.unusual_days?.length ? s.past.unusual_days.map((d) => (
                    <li key={d.date}>
                      <span>{fmtDay(d.date)}{d.record && <em className="record">record</em>}</span>
                      <span className="muted">usual {fmt(d.median, 1)}</span>
                      <strong>{fmt(d.detections)}</strong>
                    </li>
                  )) : <li className="muted">No unusual days</li>}
                </ol>
              ))}
            </div>
            <p className="hint">Days with more detections than in 90% of past years on the same date (at least 3). “Record” means higher than any past year.</p>
          </Panel>
        )}

        {withEras.map(([k, s]) => {
          const e = s.eras
          return (
            <Panel
              key={`e${k}`}
              title={`${sideName(k)}Recent years vs earlier years: detections per month`}
              wide={!cmp}
              note={`Average year in ${e.recent.years} against ${e.earlier.years}. Both periods use the same sensors (MODIS + VIIRS).`}
            >
              <BarChart
                labels={MONTHS}
                series={[
                  { name: e.earlier.years, color: PAST, values: e.earlier.monthly },
                  { name: e.recent.years, color: color(k), values: e.recent.monthly },
                ]}
              />
              <table className="dist-table">
                <thead><tr><th /><th>{e.earlier.years}</th><th>{e.recent.years}</th><th>Change</th></tr></thead>
                <tbody>
                  {[
                    ['per_year', 'Detections per year', 0],
                    ['cell_days_per_year', 'Fire cell-days per year', 0],
                    ['mean_frp', 'Average FRP (MW)', 1],
                    ['high_intensity_share', 'High-intensity share (%)', 1],
                  ].map(([key, label, d]) => (
                    <tr key={key}>
                      <th scope="row">{label}</th>
                      <td>{fmt(e.earlier[key], d)}</td>
                      <td>{fmt(e.recent[key], d)}</td>
                      <td className={`chg ${e.change[key] > 0 ? 'up' : e.change[key] < 0 ? 'down' : ''}`}>{pctText(e.change[key])}</td>
                    </tr>
                  ))}
                  <tr><th scope="row">Peak month</th><td>{e.earlier.peak_month ? MONTHS[e.earlier.peak_month - 1] : '—'}</td><td>{e.recent.peak_month ? MONTHS[e.recent.peak_month - 1] : '—'}</td><td /></tr>
                </tbody>
              </table>
            </Panel>
          )
        })}
      </div>
    </Section>
  )
}
