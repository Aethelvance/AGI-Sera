import type {
  AuthGatewayPort,
  AuthSession,
  RequestCodeResult,
  VerifyCodeResult,
} from '../../domain/AuthState'

export class AuthRequestError extends Error {
  readonly status: number
  readonly cooldownSec?: number

  constructor(message: string, status: number, cooldownSec?: number) {
    super(message)
    this.name = 'AuthRequestError'
    this.status = status
    this.cooldownSec = cooldownSec
  }
}

export class HttpAuthGateway implements AuthGatewayPort {
  async getSession(): Promise<AuthSession> {
    const resp = await fetch('/api/v1/auth/session', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    })
    if (!resp.ok) {
      throw new AuthRequestError('No se pudo verificar la sesión.', resp.status)
    }
    return (await resp.json()) as AuthSession
  }

  async requestCode(email: string): Promise<RequestCodeResult> {
    const resp = await fetch('/api/v1/auth/request-code', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    })
    const payload = (await resp.json().catch(() => ({}))) as {
      ok?: boolean
      error?: string
      cooldownSec?: number
      ttlMinutes?: number
    }
    if (!resp.ok || !payload.ok) {
      throw new AuthRequestError(
        payload.error || 'No se pudo enviar el código de verificación.',
        resp.status,
        payload.cooldownSec,
      )
    }
    return {
      ok: true,
      cooldownSec: payload.cooldownSec ?? 30,
      ttlMinutes: payload.ttlMinutes ?? 10,
    }
  }

  async verifyCode(email: string, code: string): Promise<VerifyCodeResult> {
    const resp = await fetch('/api/v1/auth/verify-code', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code }),
    })
    const payload = (await resp.json().catch(() => ({}))) as {
      ok?: boolean
      authenticated?: boolean
      email?: string
      expiresAt?: string
      error?: string
    }
    if (!resp.ok || !payload.ok) {
      throw new AuthRequestError(
        payload.error || 'Código incorrecto o expirado.',
        resp.status,
      )
    }
    return {
      ok: true,
      authenticated: Boolean(payload.authenticated),
      email: payload.email ?? email,
      expiresAt: payload.expiresAt,
    }
  }

  async logout(): Promise<void> {
    await fetch('/api/v1/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
    })
  }
}
