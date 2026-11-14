import { useAuth } from '../auth.jsx'

export default function TopBar({ children }) {
  const { session, logout } = useAuth()
  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark">🔥</span>
        <span>Ignis</span>
      </div>
      <div className="topbar-right">
        {children}
        <span className="chip">{session?.name}</span>
        <button className="btn ghost" onClick={logout}>Sign out</button>
      </div>
    </header>
  )
}
