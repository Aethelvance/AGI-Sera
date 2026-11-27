export interface AuthSession {
  readonly authEnabled: boolean
  readonly authenticated: boolean
  readonly email: string
  readonly expiresAt?: string
}

export interface RequestCodeResult {
  readonly ok: boolean
  readonly cooldownSec: number
  readonly ttlMinutes: number
}

export interface VerifyCodeResult {
  readonly ok: boolean
  readonly authenticated: boolean
  readonly email: string
  readonly expiresAt?: string
}

export interface AuthGatewayPort {
  getSession(): Promise<AuthSession>
  requestCode(email: string): Promise<RequestCodeResult>
  verifyCode(email: string, code: string): Promise<VerifyCodeResult>
  logout(): Promise<void>
}
