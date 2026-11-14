import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import { api, loadSession, saveSession } from './api.js'

const AuthContext = createContext(null)

export const ROLE_PATHS = {
  scientist: '/scientist',
  farmer: '/farmer',
  land_manager: '/land-manager',
  fire_responder: '/fire-responder',
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(loadSession)

  const login = useCallback(async (role) => {
    const s = await api('/auth/login', { method: 'POST', body: { role } })
    saveSession(s)
    setSession(s)
    return s
  }, [])

  const logout = useCallback(() => {
    if (session?.token) api('/auth/logout', { method: 'POST', token: session.token }).catch(() => {})
    saveSession(null)
    setSession(null)
  }, [session])

  const value = useMemo(() => ({ session, login, logout }), [session, login, logout])
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  return useContext(AuthContext)
}
