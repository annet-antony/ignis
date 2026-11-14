import { useAuth } from '../auth.jsx'
import { ROLES } from '../roles.js'
import TopBar from '../components/TopBar.jsx'
import Footer from '../components/Footer.jsx'

export default function ComingSoon() {
  const { session } = useAuth()
  const role = ROLES.find((r) => r.id === session.role)
  return (
    <div className="app-shell page">
      <TopBar />
      <main className="coming-soon">
        <span className="role-icon xl" aria-hidden>{role.icon}</span>
        <h1>{role.title} workspace</h1>
        <p className="muted">{role.blurb}</p>
        <p className="muted">This view is coming next.</p>
      </main>
      <Footer />
    </div>
  )
}
