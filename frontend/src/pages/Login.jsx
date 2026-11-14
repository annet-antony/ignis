import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { api } from '../api.js'
import { ROLE_PATHS, useAuth } from '../auth.jsx'
import { ROLES } from '../roles.js'
import Slideshow from '../components/Slideshow.jsx'
import RoleIcon from '../components/RoleIcon.jsx'
import Footer from '../components/Footer.jsx'

const SLIDES = [
  { src: '/slides/forest.jpg', alt: 'Misty conifer forest', position: 'center 40%', tagline: '25 years of fire, one clear calendar' },
  { src: '/slides/field-burning.jpg', alt: 'Smoke rising from a burning crop field', position: 'center 45%', tagline: 'Spot the unusual before it spreads' },
  { src: '/slides/farmers.jpg', alt: 'Two farmers tending crops at sunrise', position: 'center 60%', tagline: 'Built for the people who act' },
  { src: '/slides/responder.jpg', alt: 'Fire crew member lighting a controlled burn', position: 'center 30%', tagline: 'From warning to action' },
  { src: '/slides/canopy.jpg', alt: 'Aerial view of forest canopy with a seedling symbol', position: 'center 50%', tagline: 'One record, 4 views' },
]

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 0 })

function CheckList({ items }) {
  return (
    <ul className="check-list">
      {items.map((t) => (
        <li key={t}>
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {t}
        </li>
      ))}
    </ul>
  )
}

export default function Login() {
  const { login } = useAuth()
  const navigate = useNavigate()
  const { hash } = useLocation()
  const [busy, setBusy] = useState(null)

  // Links such as /login#roles (from the How it works page) land on that section.
  useEffect(() => {
    if (!hash) return
    const id = hash.slice(1)
    requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }, [hash])
  const [error, setError] = useState(null)
  const [summary, setSummary] = useState(null)

  useEffect(() => {
    api('/public/summary').then(setSummary).catch(() => {})
  }, [])

  async function choose(role) {
    setBusy(role)
    setError(null)
    try {
      const s = await login(role)
      navigate(ROLE_PATHS[s.role], { replace: true })
    } catch {
      setError('Could not reach the server. Is the backend running?')
      setBusy(null)
    }
  }

  const stats = summary && [
    { value: summary.years, label: 'Years of records' },
    { value: compact.format(summary.raw_detections), label: 'Satellite detections' },
    { value: compact.format(summary.cell_days), label: 'Fire cell-days' },
    { value: `~${summary.grid_km} km`, label: 'Common grid' },
  ]

  return (
    <div className="landing" id="top">
      <Slideshow slides={SLIDES} title="Ignis" eyebrow="Fire intelligence for Italy">
        <div className="hero-actions">
          <a href="#roles" className="btn-cta lg">Choose your role</a>
          <Link to="/how-it-works" className="btn-cta lg btn-light">See how it works</Link>
        </div>
      </Slideshow>

      <section className="section split" id="about">
        <div className="split-media">
          <img src="/slides/responder.jpg" alt="Fire crew member working a controlled burn" />
          <div className="media-badge">
            <strong>{summary ? summary.years : 26}</strong>
            <span>years of fire history</span>
          </div>
        </div>
        <div className="split-text">
          <p className="eyebrow">About Ignis</p>
          <h2>One clear record of every fire since 2000</h2>
          <p>
            Ignis brings two decades of satellite fire detections into a single, consistent record, so the
            people who manage land, grow food and fight fires can see when and where burning happened,
            and how each season compares.
          </p>
          <CheckList
            items={[
              'MODIS and VIIRS merged into one dataset',
              'Every area of Italy, from 2000 to 2026',
              'A view made for your role',
            ]}
          />
          <Link to="/how-it-works" className="btn-cta">Get started</Link>
        </div>
      </section>

      <section className="section band" id="roles">
        <div className="band-inner">
          <h2 className="roles-title">Who are you?</h2>
          <div className="role-grid">
            {ROLES.filter((r) => r.id !== 'land_manager').map((r) => (
              <button
                key={r.id}
                className="role-square"
                onClick={() => choose(r.id)}
                disabled={busy !== null}
                aria-busy={busy === r.id}
              >
                <RoleIcon role={r.id} />
                <span>{busy === r.id ? 'Signing in…' : r.label}</span>
              </button>
            ))}
          </div>
          {error && <p className="error on-dark">{error}</p>}
        </div>
      </section>

      {stats && (
        <section className="stats-strip" aria-label="Dataset at a glance">
          {stats.map((s) => (
            <div key={s.label}>
              <strong>{s.value}</strong>
              <span>{s.label}</span>
            </div>
          ))}
        </section>
      )}

      <Footer />
    </div>
  )
}
