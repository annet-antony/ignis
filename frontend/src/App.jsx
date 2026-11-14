import { Navigate, Route, Routes } from 'react-router-dom'
import { ROLE_PATHS, useAuth } from './auth.jsx'
import Login from './pages/Login.jsx'
import ComingSoon from './pages/ComingSoon.jsx'

function RequireRole({ role, children }) {
  const { session } = useAuth()
  if (!session) return <Navigate to="/login" replace />
  if (session.role !== role) return <Navigate to={ROLE_PATHS[session.role]} replace />
  return children
}

export default function App() {
  const { session } = useAuth()
  const home = session ? ROLE_PATHS[session.role] : '/login'
  return (
    <Routes>
      <Route path="/login" element={session ? <Navigate to={home} replace /> : <Login />} />
      <Route path="/scientist" element={<RequireRole role="scientist"><ComingSoon /></RequireRole>} />
      <Route path="/farmer" element={<RequireRole role="farmer"><ComingSoon /></RequireRole>} />
      <Route path="/land-manager" element={<RequireRole role="land_manager"><ComingSoon /></RequireRole>} />
      <Route path="/fire-responder" element={<RequireRole role="fire_responder"><ComingSoon /></RequireRole>} />
      <Route path="*" element={<Navigate to={home} replace />} />
    </Routes>
  )
}
