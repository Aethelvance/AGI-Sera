import { create } from 'zustand'
import { AuthRequestError, HttpAuthGateway } from '../http/HttpAuthGateway'

const gateway = new HttpAuthGateway()

export type AuthStatus = 'checking' | 'unauthenticated' | 'authenticated'

interface AuthStoreState {
  status: AuthStatus
  authEnabled: boolean
  email: string
  checkSession: () => Promise<void>
  requestCode: (email: string) => Promise<{ cooldownSec: number; ttlMinutes: number }>
  verifyCode: (email: string, code: string) => Promise<void>
  logout: () => Promise<void>
  markUnauthenticated: () => void
}

export const useAuthStore = create<AuthStoreState>((set) => ({
  status: 'checking',
  authEnabled: true,
  email: '',

  checkSession: async () => {
    try {
      const session = await gateway.getSession()
      if (!session.authEnabled || session.authenticated) {
        set({
          status: 'authenticated',
          authEnabled: session.authEnabled,
          email: session.email,
        })
      } else {
        set({
          status: 'unauthenticated',
          authEnabled: true,
          email: '',
        })
      }
    } catch {
      // Fail closed on network error when auth is expected so unauthenticated users don't bypass the gate
      set({
        status: 'unauthenticated',
        authEnabled: true,
        email: '',
      })
    }
  },

  requestCode: async (email: string) => {
    return gateway.requestCode(email)
  },

  verifyCode: async (email: string, code: string) => {
    const res = await gateway.verifyCode(email, code)
    set({
      status: res.authenticated ? 'authenticated' : 'unauthenticated',
      authEnabled: true,
      email: res.email,
    })
  },

  logout: async () => {
    try {
      await gateway.logout()
    } catch {
      // Best-effort cookie clear
    }
    set({ status: 'unauthenticated', email: '' })
  },

  markUnauthenticated: () => {
    set((state) => (state.authEnabled ? { status: 'unauthenticated', email: '' } : state))
  },
}))

export { AuthRequestError }
