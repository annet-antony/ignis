import { Link } from 'react-router-dom'
import Footer from '../components/Footer.jsx'

// How Ignis works: the problem, the harmonisation, who it serves, impact, data,
// what comes next and how it scales. Figures come from the technical dossier (v3.1)
// and the app's own held-out tests.

const SECTIONS = [
  ['problem', 'The problem'],
  ['method', 'Harmonisation'],
  ['results', 'Results'],
  ['audiences', 'Who it serves'],
  ['impact', 'Impact'],
  ['data', 'Data'],
  ['future', 'What’s next'],
  ['scale', 'Scalability'],
]

// Small line icons (24 x 24), drawn in the current text colour.
const ICONS = {
  satellite: 'M4 10l6-6 4 4-6 6zM14 8l2-2M10 14l4 4 6-6-4-4M6 18a4 4 0 0 1 0-8',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18',
  layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',
  cloud: 'M7 18h10a4 4 0 0 0 0-8 6 6 0 0 0-11.6 1.5A3.3 3.3 0 0 0 7 18z',
  phone: 'M8 2h8a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM11 19h2',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  flame: 'M12 3c1 4 5 5 5 10a5 5 0 0 1-10 0c0-3 2-4 2-7 1.5 1 3 2.5 3-3z',
  microscope: 'M9 3h4v8H9zM11 11v4M5 21h14M8 15h8a4 4 0 0 1-8 0M15 7h2',
  truck: 'M3 6h11v10H3zM14 10h4l3 3v3h-7zM7 19a2 2 0 1 0 0-.1M17 19a2 2 0 1 0 0-.1',
  sprout: 'M12 21v-9M12 12c0-4-3-6-7-6 0 4 3 6 7 6zM12 12c0-4 3-7 7-7 0 4-3 7-7 7z',
  euro: 'M17 6a7 7 0 1 0 0 12M4 10h9M4 14h9',
  people: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20a6 6 0 0 1 12 0M17 11a3 3 0 1 0 0-6M21 20a6 6 0 0 0-4-5.6',
  leaf: 'M5 19C5 9 11 4 20 4c0 9-5 15-15 15zM5 19l8-8',
  chart: 'M4 20V4M4 20h16M8 16v-5M12 16V8M16 16v-3',
  check: 'M5 12l4 4 10-10',
}
const Icon = ({ name, size = 24 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={ICONS[name]} />
  </svg>
)

// The harmonisation pipeline, drawn as a flow diagram.
function PipelineDiagram() {
  const box = (x, y, w, h, title, sub, tone) => (
    <g key={title}>
      <rect x={x} y={y} width={w} height={h} rx="10" className={`pd-box ${tone || ''}`} />
      <text x={x + w / 2} y={y + h / 2 - (sub ? 6 : -4)} textAnchor="middle" className="pd-title">{title}</text>
      {sub && <text x={x + w / 2} y={y + h / 2 + 13} textAnchor="middle" className="pd-sub">{sub}</text>}
    </g>
  )
  const arrow = (x1, y1, x2, y2) => <line key={`${x1}-${y1}-${x2}-${y2}`} x1={x1} y1={y1} x2={x2} y2={y2} className="pd-arrow" markerEnd="url(#pd-head)" />
  return (
    <svg viewBox="0 0 1040 336" className="pipeline" role="img" aria-label="Harmonisation pipeline: MODIS and VIIRS reduced to the same unit, model learned on the overlap years, MODIS before 2012 converted, VIIRS used as observed after, joined into one record that continues with NOAA-20">
      <defs>
        <marker id="pd-head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0L10 5L0 10z" className="pd-headfill" />
        </marker>
      </defs>
      {box(10, 30, 170, 64, 'MODIS 1 km', '2000 → today', 'modis')}
      {box(10, 196, 170, 64, 'VIIRS 375 m', 'Feb 2012 → today', 'viirs')}
      {box(220, 113, 200, 74, 'Same unit', '5 km cell-days, same filters')}
      {box(470, 20, 200, 74, 'Learn on 2012–2025', 'cell-days + intensity')}
      {box(470, 196, 200, 74, 'Convert MODIS', 'months before Feb 2012')}
      {box(800, 113, 230, 74, 'One record, 2003 → today', 'counts + FRP, VIIRS scale', 'out')}
      {arrow(180, 62, 218, 135)}
      {arrow(180, 228, 218, 165)}
      {arrow(420, 135, 468, 70)}
      {arrow(570, 94, 570, 194)}
      {arrow(670, 233, 798, 170)}
      <polyline points="420,172 445,172 445,296 915,296 915,191" className="pd-arrow" fill="none" markerEnd="url(#pd-head)" />
      <text x="580" y="140" className="pd-note">cell-days: region model + weather</text>
      <text x="580" y="158" className="pd-note">FRP: ratio + matched threshold</text>
      <text x="680" y="289" textAnchor="middle" className="pd-note">VIIRS from Feb 2012: used as observed</text>
      <text x="520" y="328" textAnchor="middle" className="pd-note">NOAA-20 × 0.953 continues the VIIRS record after S-NPP, updated every 3 hours</text>
    </svg>
  )
}

// The 2012 step test, as bars (1x = no jump at the sensor switch).
function StepBars() {
  const rows = [
    ['Straight splice (raw MODIS + VIIRS)', 1.85, '#94a3b8'],
    ['Ignis harmonised', 0.9, '#0f766e'],
    ['MODIS only (one sensor)', 0.82, '#5f9ea0'],
  ]
  const max = 2
  return (
    <div className="step-bars" role="img" aria-label="Fire activity 2013-17 divided by 2008-12: straight splice 1.85, harmonised 0.90, MODIS only 0.82">
      {rows.map(([label, v, c]) => (
        <div key={label} className="sb-row">
          <span>{label}</span>
          <div className="sb-track">
            <i style={{ width: `${(100 * v) / max}%`, background: c }} />
            <em style={{ left: '50%' }} aria-hidden="true" />
          </div>
          <b>×{v.toFixed(2)}</b>
        </div>
      ))}
      <p className="sb-note">Fire activity 2013–17 ÷ 2008–12. The line marks ×1, no change across the 2012 switch.</p>
    </div>
  )
}

const AUDIENCES = [
  {
    role: 'Scientist',
    icon: 'microscope',
    need: 'Trends and causes',
    items: ['Harmonised record 2003 → today', '3D fire map with timeline', 'Compare two areas or periods', 'Compare two map hexagons', 'Fire types, checked against EFFIS', 'Weather drivers and 2050 outlook', 'Download hotspots (CSV)'],
  },
  {
    role: 'Fire responder',
    icon: 'truck',
    need: 'What to do this week',
    lead: 2, // the first items are the headline features, shown in bold
    items: ['Notified of booked farm burns, so they aren’t false alarms', 'Alert when a planned burn may have escaped', 'Live fires from 4 satellites', '7-day AI fire risk', 'Landslide risk on burned slopes', 'People and fuel on the ground', 'What-if planning simulator', 'Fire spread and incident brief'],
  },
  {
    role: 'Farmer',
    icon: 'sprout',
    need: 'When it’s safe to burn',
    items: ['14-day safe burn window', 'Smoke plume and escape check', 'Rules and field safety', 'When the neighbours burn', 'Book a burn, so responders know it’s planned', 'Alternatives to burning'],
  },
]

const IMPACT = [
  ['euro', 'Economic', 'Fewer escaped field burns and earlier action mean lower suppression costs and fewer lost crops, forests and buildings; crews are placed where risk is highest.'],
  ['people', 'Social', 'Earlier warnings for people living next to woodland, smoke-aware burning for health, and landslide alerts on slopes burned in the last two years.'],
  ['leaf', 'Environmental', 'Alternatives to burning cut CO₂ and fine particles (PM2.5); protecting forests keeps carbon stored and soils in place.'],
  ['chart', 'Scientific', 'A consistent 25-year record lets researchers measure real change in fire activity instead of a sensor artefact.'],
]

const DATA = [
  ['NASA FIRMS: MODIS', 'Fire history since 2000'],
  ['NASA FIRMS: VIIRS S-NPP', 'Small fires, 375 m; the answer key'],
  ['NASA FIRMS: NOAA-20 / 21', 'Continuity after S-NPP; live fires'],
  ['NASA MCD64A1 + VNP64A1', 'Burned area to validate the method'],
  ['NASA POWER', 'Weather for the models'],
  ['EFFIS burnt areas', 'Checks the fire types'],
  ['ESA WorldCover', 'What burns: forest, crops, buildings'],
  ['WorldPop', 'Who lives nearby'],
  ['Copernicus DEM', 'Slope for landslide risk'],
  ['Open-Meteo', 'Wind and rain forecasts'],
]

const FUTURE = [
  ['satellite', 'NOAA-21', 'Calibrate it like NOAA-20'],
  ['bell', 'Alerts', 'Push warnings to responders and farmers'],
  ['shield', 'Civil protection', 'Feed regional and EFFIS workflows'],
  ['flame', 'Spread check', 'Validate fire spread on past fires'],
  ['layers', 'Finer regions', 'Province-level calibration'],
  ['cloud', 'Clouds and smoke', 'Correct fires hidden by cloud'],
  ['phone', 'Mobile', 'Offline field app'],
  ['globe', 'Mediterranean', 'Spain, Greece, Portugal …'],
]

const SCALE = [
  ['Method transfers', 'Coefficients are re-learned per country from its own overlap years (2012 → today); the code stays the same.'],
  ['Free global data', 'Every input is a free, global NASA or open product, so any country can be added without licences.'],
  ['Light to run', 'History is computed once; only a 3-hourly NOAA-20 update runs continuously. Models train in seconds on a laptop.'],
  ['One common unit', 'The 5 km fire cell-day grid works the same from a field to a whole country.'],
  ['Containerised', 'One Docker image (FastAPI + React) runs on any cloud or a free Hugging Face Space.'],
]

// The technical dossier (Google Docs, view only).
const DOSSIER_URL = 'https://docs.google.com/document/d/1DvHSW3di8asZDrUlssQpFKcfrLo1grx9q7AxX1w6k3c/edit?usp=sharing'

export default function HowItWorks() {
  return (
    <div className="landing how-page">
      <header className="how-top">
        <Link to="/login" className="how-brand">
          <span aria-hidden="true">🔥</span> Ignis
        </Link>
        <nav className="how-toc" aria-label="On this page">
          {SECTIONS.map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}
        </nav>
        <Link to="/login#roles" className="btn-cta">Choose your role</Link>
      </header>

      <section className="how-hero">
        <p className="eyebrow">How it works</p>
        <h1>One fire record from two satellites, for the people who act on it</h1>
      </section>

      {/* 1. Problem */}
      <section id="problem" className="how-sec">
        <h2>The problem</h2>
        <p className="how-lead">
          NASA has watched Italy’s fires with MODIS since 2000 and with the sharper VIIRS since 2012. VIIRS sees about
          3.4 times more fire than MODIS, so the two records don’t line up, and 25 years of fire history can’t be read as one.
        </p>
        <div className="how-cards three">
          <div className="how-card">
            <h3>Why not just merge them?</h3>
            <ul>
              <li>Fire seems to almost double in 2012 (×1.85).</li>
              <li>The jump is the new satellite, not more fire.</li>
              <li>Every trend across 2012 becomes wrong.</li>
            </ul>
          </div>
          <div className="how-card">
            <h3>Why not use MODIS only?</h3>
            <ul>
              <li>1 km pixels miss most small fires: it catches about 1% of weak fires.</li>
              <li>Terra and Aqua are drifting and near the end of their missions.</li>
              <li>No future: the record would stop.</li>
            </ul>
          </div>
          <div className="how-card">
            <h3>Why not use VIIRS only?</h3>
            <ul>
              <li>It starts in 2012: 12 years of history lost.</li>
              <li>Big fire years like 2007 disappear.</li>
              <li>Too short to tell a trend from a bad year.</li>
            </ul>
          </div>
        </div>
      </section>

      {/* 2. Method */}
      <section id="method" className="how-sec alt">
        <h2>See how harmonisation works</h2>
        <p className="how-doclink">
          <a href={DOSSIER_URL} target="_blank" rel="noreferrer">Click here for a more detailed description →</a>
        </p>
        <p className="how-lead">
          We keep VIIRS as it is and convert the older MODIS years to what VIIRS would have seen, learning the conversion
          from 2012–2025, when both satellites watched the same fires.
        </p>
        <PipelineDiagram />
        <div className="how-cards three">
          <div className="how-card">
            <h3>1. Same unit</h3>
            <p>Every detection snaps to a 5 km grid; one burning cell on one day is a “fire cell-day”. Same filters for both satellites.</p>
          </div>
          <div className="how-card">
            <h3>2. Learn the gap</h3>
            <p>The gap shrinks as activity grows and differs by region and season, so one multiplier fails (28.5% error).</p>
          </div>
          <div className="how-card">
            <h3>3. Convert and join</h3>
            <p>MODIS months before February 2012 are converted; VIIRS is used as observed after. NOAA-20 × 0.953 carries it on.</p>
          </div>
        </div>
        <div className="how-learn">
          <h3>How the model works</h3>
          <p className="how-model-name">Ensemble model (negative binomial + gradient boosting)</p>
          <ul>
            <li>From 2012 to 2025 both satellites watched the same fires, so the model learns from real pairs of MODIS and VIIRS counts in each region and month.</li>
            <li>A separate equation for each region (negative binomial) maps a MODIS count to a VIIRS count and adds a season term.</li>
            <li>The equation’s slope is below 1, because the gap between the two satellites shrinks in busy months.</li>
            <li>A gradient-boosting model adds NASA POWER weather (heat, humidity, wind and soil moisture) to catch what the counts alone miss.</li>
            <li>The two predictions are averaged, and the learned mapping converts every MODIS month before February 2012 into VIIRS-equivalent fire cell-days.</li>
            <li>Fire intensity (FRP) follows the same idea, because a 1 km MODIS pixel and a 375 m VIIRS pixel read the same fire differently.</li>
            <li>A per-region ratio for total power is learned on the same years, and the thresholds are matched so both satellites count the same strong fires (100 MW on VIIRS equals 130.5 MW on MODIS).</li>
            <li>Tested on the held-out years 2019 to 2025, the intensity conversion stays within about 10%.</li>
          </ul>
        </div>
        <div className="how-model">
          <h3>The model, and why</h3>
          <ul className="how-checks">
            <li><Icon name="check" size={18} /><span><b>One equation per region</b> (negative binomial): made for counts that vary a lot; safe beyond the training range.</span></li>
            <li><Icon name="check" size={18} /><span><b>Blended with gradient boosting + NASA POWER weather</b>: more accurate month to month (21% → 16% error).</span></li>
            <li><Icon name="check" size={18} /><span><b>Extrapolation guard</b>: for the busiest months only the equation is used, because trees can’t extrapolate.</span></li>
            <li><Icon name="check" size={18} /><span><b>Not deep learning</b>: 835 training months are far too few.</span></li>
          </ul>
        </div>
      </section>

      {/* 3. Results */}
      <section id="results" className="how-sec">
        <h2>Results and validation</h2>
        <p className="how-lead">Every number comes from years the model never saw.</p>
        <div className="how-results">
          <div className="how-stats">
            <div><strong>2.8%</strong><span>yearly error</span></div>
            <div><strong>15.7%</strong><span>monthly error, per region</span></div>
            <div><strong>86%</strong><span>of months inside the 80% band</span></div>
            <div><strong>2.0%</strong><span>NOAA-20 yearly error</span></div>
          </div>
          <StepBars />
        </div>
        <ul className="how-checks two">
          <li><Icon name="check" size={18} /><span>Whole years hidden one at a time; also trained forward and backward in time (2.4–6.2% yearly).</span></li>
          <li><Icon name="check" size={18} /><span>Beats a constant ratio (28.5%) and published-style methods (26.9–27.5%) on monthly error.</span></li>
          <li><Icon name="check" size={18} /><span>NASA burned area (MCD64A1, VNP64A1) confirms the 2012 jump is a sensor artefact.</span></li>
          <li><Icon name="check" size={18} /><span>Fire intensity on one scale too: a false 32% drop in high-intensity fires is removed (≈10% error).</span></li>
          <li><Icon name="check" size={18} /><span>Small areas get their own calibration: error 39% → 30% for ~600 km² areas.</span></li>
          <li><Icon name="check" size={18} /><span>Fire types agree with EU burnt-area records (EFFIS) 81.5% of the time.</span></li>
        </ul>
      </section>

      {/* 4. Audiences */}
      <section id="audiences" className="how-sec alt">
        <h2>Three people, one record</h2>
        <div className="aud-tree">
          <div className="aud-root">
            <Icon name="layers" />
            <span>Ignis harmonised fire record</span>
          </div>
          <div className="aud-branches">
            {AUDIENCES.map((a) => (
              <div key={a.role} className="aud-col">
                <div className="aud-head">
                  <Icon name={a.icon} />
                  <div><b>{a.role}</b><small>{a.need}</small></div>
                </div>
                <ul>{a.items.map((it, k) => <li key={it} className={k < (a.lead || 0) ? 'aud-lead' : ''}>{it}</li>)}</ul>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 5. Impact */}
      <section id="impact" className="how-sec">
        <h2>Impact</h2>
        <div className="how-cards four">
          {IMPACT.map(([icon, title, text]) => (
            <div key={title} className="how-card icon-card">
              <span className="ic"><Icon name={icon} /></span>
              <h3>{title}</h3>
              <p>{text}</p>
            </div>
          ))}
        </div>
      </section>

      {/* 6. Data */}
      <section id="data" className="how-sec alt">
        <h2>Data, and why</h2>
        <div className="data-grid">
          {DATA.map(([name, why]) => (
            <div key={name} className="data-item"><b>{name}</b><span>{why}</span></div>
          ))}
        </div>
      </section>

      {/* 7. Future */}
      <section id="future" className="how-sec">
        <h2>What’s next</h2>
        <ol className="roadmap">
          {FUTURE.map(([icon, title, text], i) => (
            <li key={title}>
              <span className="rm-dot"><Icon name={icon} /></span>
              <b>{title}</b>
              <small>{text}</small>
              {i < FUTURE.length - 1 && <i className="rm-line" aria-hidden="true" />}
            </li>
          ))}
        </ol>
      </section>

      {/* 8. Scalability */}
      <section id="scale" className="how-sec alt">
        <h2>Scalability</h2>
        <div className="how-cards five">
          {SCALE.map(([title, text]) => (
            <div key={title} className="how-card"><h3>{title}</h3><p>{text}</p></div>
          ))}
        </div>
      </section>

      <section className="how-end">
        <Link to="/login#roles" className="btn-cta lg">Choose your role</Link>
      </section>
      <Footer />
    </div>
  )
}
