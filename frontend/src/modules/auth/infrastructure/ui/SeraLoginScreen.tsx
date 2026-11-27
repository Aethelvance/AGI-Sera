import { useEffect, useId, useRef, useState } from 'react'
import { IsotipoMark } from '../../../pwa/infrastructure/ui/IsotipoMark'
import { AuthRequestError, useAuthStore } from '../state/useAuthStore'

type Locale = 'es' | 'en'
type Step = 'email' | 'code'

const COPY = {
  es: {
    brandSub: 'Presencia',
    titleEmail: 'Inicia sesión',
    subtitleEmail: 'Ingresa tu correo autorizado.',
    emailLabel: 'Correo electrónico',
    emailPlaceholder: 'tu@correo.com',
    continueBtn: 'Continuar',
    sendingBtn: 'Enviando código…',
    titleCode: 'Verifica tu código',
    subtitleCode: (email: string) => `Enviamos un código de 6 dígitos a ${email}.`,
    codeLabel: 'Código de verificación',
    codeHint: 'Ingresa los 6 dígitos que llegaron a tu correo.',
    codePlaceholder: '000000',
    verifyBtn: 'Iniciar sesión',
    verifyingBtn: 'Verificando…',
    changeEmail: 'Cambiar correo',
    resendReady: 'Reenviar código',
    resendWait: (sec: number) => `Reenviar en ${sec}s`,
    codeResent: 'Te enviamos un código nuevo.',
    secureAccess: 'Acceso seguro',
    invalidEmail: 'Ingresa un correo electrónico válido.',
    invalidCode: 'Ingresa el código completo de 6 dígitos.',
    helpTitle: 'Acceso privado a AGI-Sera',
    helpBody:
      'Solo los correos autorizados reciben un código temporal de 6 dígitos por correo para despertar a Sera.',
    toggleLangLabel: 'EN',
  },
  en: {
    brandSub: 'Presence',
    titleEmail: 'Sign in',
    subtitleEmail: 'Enter your authorized email.',
    emailLabel: 'Email address',
    emailPlaceholder: 'you@example.com',
    continueBtn: 'Continue',
    sendingBtn: 'Sending code…',
    titleCode: 'Verify your code',
    subtitleCode: (email: string) => `We sent a 6-digit code to ${email}.`,
    codeLabel: 'Verification code',
    codeHint: 'Enter the 6 digits sent to your email.',
    codePlaceholder: '000000',
    verifyBtn: 'Sign in',
    verifyingBtn: 'Verifying…',
    changeEmail: 'Change email',
    resendReady: 'Resend code',
    resendWait: (sec: number) => `Resend in ${sec}s`,
    codeResent: 'A fresh code has been sent.',
    secureAccess: 'Secure access',
    invalidEmail: 'Please enter a valid email address.',
    invalidCode: 'Enter the full 6-digit code.',
    helpTitle: 'Private access to AGI-Sera',
    helpBody:
      'Only authorized emails receive a temporary 6-digit code by email to wake Sera.',
    toggleLangLabel: 'ES',
  },
} as const

export function SeraLoginScreen() {
  const emailInputId = useId()
  const otpInputId = useId()
  const otpHintId = useId()
  const errorId = useId()
  const headingRef = useRef<HTMLHeadingElement | null>(null)
  const emailInputRef = useRef<HTMLInputElement | null>(null)
  const otpInputRef = useRef<HTMLInputElement | null>(null)

  const requestCode = useAuthStore((s) => s.requestCode)
  const verifyCode = useAuthStore((s) => s.verifyCode)

  const [locale, setLocale] = useState<Locale>('es')
  const [step, setStep] = useState<Step>('email')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [cooldownSec, setCooldownSec] = useState(0)
  const [showHelp, setShowHelp] = useState(false)

  const t = COPY[locale]

  useEffect(() => {
    if (cooldownSec <= 0) return
    const timer = window.setInterval(() => {
      setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [cooldownSec])

  useEffect(() => {
    if (step === 'code') {
      otpInputRef.current?.focus()
    } else {
      emailInputRef.current?.focus()
    }
  }, [step])

  const handleRequestCode = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting) return
    const trimmed = email.trim()
    if (!trimmed || !emailInputRef.current?.checkValidity()) {
      setErrorMessage(t.invalidEmail)
      emailInputRef.current?.focus()
      return
    }

    setSubmitting(true)
    setErrorMessage(null)
    setStatusMessage(null)
    try {
      const res = await requestCode(trimmed)
      setEmail(trimmed)
      setCode('')
      setCooldownSec(res.cooldownSec)
      setStep('code')
    } catch (err) {
      if (err instanceof AuthRequestError && err.cooldownSec) {
        setCooldownSec(err.cooldownSec)
      }
      setErrorMessage(err instanceof Error ? err.message : t.invalidEmail)
      emailInputRef.current?.focus()
    } finally {
      setSubmitting(false)
    }
  }

  const submittingRef = useRef(false)

  const submitDigits = async (rawDigits: string) => {
    if (submittingRef.current) return
    const digits = rawDigits.replace(/\D/g, '').slice(0, 6)
    if (digits.length !== 6) {
      setErrorMessage(t.invalidCode)
      otpInputRef.current?.focus()
      return
    }

    submittingRef.current = true
    setSubmitting(true)
    setErrorMessage(null)
    setStatusMessage(null)
    try {
      await verifyCode(email.trim(), digits)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : t.invalidCode)
      otpInputRef.current?.focus()
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  const handleVerifyCode = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    await submitDigits(code)
  }

  const handleOtpInput = (rawValue: string, autoSubmitOnComplete = false) => {
    const digitsOnly = rawValue.replace(/\D/g, '').slice(0, 6)
    setCode(digitsOnly)
    if (errorMessage) setErrorMessage(null)
    if (autoSubmitOnComplete && digitsOnly.length === 6) {
      void submitDigits(digitsOnly)
    }
  }

  const handleResend = async () => {
    if (submitting || cooldownSec > 0) return
    setSubmitting(true)
    setErrorMessage(null)
    setStatusMessage(null)
    try {
      const res = await requestCode(email.trim())
      setCooldownSec(res.cooldownSec)
      setCode('')
      setStatusMessage(t.codeResent)
      otpInputRef.current?.focus()
    } catch (err) {
      if (err instanceof AuthRequestError && err.cooldownSec) {
        setCooldownSec(err.cooldownSec)
      }
      setErrorMessage(err instanceof Error ? err.message : t.invalidEmail)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="relative flex min-h-dvh w-screen items-center justify-center overflow-hidden bg-[#040508] px-4 py-8 text-white">
      {/* High-resolution generated deep-space wallpaper backdrop */}
      <img
        src="/images/sera-space-bg.jpg"
        alt=""
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 h-full w-full object-cover object-center opacity-85"
      />
      {/* Subtle atmospheric vignette keeping center card crisp */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-[radial-gradient(circle_at_center,rgba(5,6,10,0.42)_0%,rgba(4,5,8,0.82)_100%)]"
      />

      {/* Centered matte-obsidian card matching reference aesthetics */}
      <section
        aria-labelledby="sera-login-heading"
        className="relative z-10 w-[min(404px,calc(100vw-2rem))] rounded-[20px] border border-white/[0.08] bg-[#121317]/92 px-7 py-9 shadow-[0_28px_90px_rgba(0,0,0,0.88)] backdrop-blur-xl sm:px-9"
      >
        {/* Brand lockup: Sera isotipo + wordmark */}
        <div className="mb-7 flex items-center justify-center gap-3">
          <div className="relative flex items-center justify-center">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute h-9 w-9 rounded-full bg-[#ff1f4b]/20 blur-md"
            />
            <IsotipoMark
              aria-hidden="true"
              className="relative h-7 w-auto text-white drop-shadow-[0_0_12px_rgba(255,255,255,0.28)]"
            />
          </div>
          <span className="text-[19px] font-semibold tracking-[0.22em] text-white">SERA</span>
          <span aria-hidden="true" className="h-4 w-px bg-white/15" />
          <span className="text-[13px] font-normal tracking-wide text-white/65">{t.brandSub}</span>
        </div>

        {/* Heading */}
        <div className="mb-6 text-center">
          <h1
            id="sera-login-heading"
            ref={headingRef}
            tabIndex={-1}
            className="text-[22px] font-semibold tracking-[-0.015em] text-white focus:outline-none"
          >
            {step === 'email' ? t.titleEmail : t.titleCode}
          </h1>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-white/55">
            {step === 'email' ? t.subtitleEmail : t.subtitleCode(email)}
          </p>
        </div>

        {/* Step 1: Authorized Email */}
        {step === 'email' ? (
          <form
            action="/api/v1/auth/request-code"
            method="POST"
            noValidate
            onSubmit={handleRequestCode}
            className="flex flex-col gap-4"
          >
            <div className="flex flex-col gap-2">
              <label
                htmlFor={emailInputId}
                className="text-[12.5px] font-medium text-white/75"
              >
                {t.emailLabel}
              </label>
              <div className="relative flex items-center">
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  className="pointer-events-none absolute left-3.5 h-[17px] w-[17px] text-white/40"
                >
                  <rect x="3" y="5" width="18" height="14" rx="2.5" />
                  <path d="m4 7 8 6 8-6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <input
                  ref={emailInputRef}
                  id={emailInputId}
                  name="email"
                  type="email"
                  autoComplete="username"
                  spellCheck={false}
                  autoCapitalize="none"
                  enterKeyHint="next"
                  required
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value)
                    if (errorMessage) setErrorMessage(null)
                  }}
                  placeholder={t.emailPlaceholder}
                  aria-invalid={Boolean(errorMessage)}
                  aria-describedby={errorMessage ? errorId : undefined}
                  className="min-h-[48px] w-full rounded-[10px] border border-white/[0.12] bg-[#1a1c22]/90 py-3 pr-3.5 pl-10 text-[16px] text-white placeholder:text-white/32 transition-colors focus-visible:border-white/45 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-white/30"
                />
              </div>
            </div>

            {errorMessage && (
              <p
                id={errorId}
                role="alert"
                aria-live="assertive"
                className="rounded-lg border border-[#ff3b5c]/30 bg-[#ff1f4b]/10 px-3 py-2 text-[12.5px] leading-snug text-[#ff93a6]"
              >
                {errorMessage}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="mt-1 inline-flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-[10px] bg-white px-4 text-[14.5px] font-semibold text-[#0b0c10] transition hover:bg-white/92 active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-65"
            >
              <span>{submitting ? t.sendingBtn : t.continueBtn}</span>
              {!submitting && (
                <span aria-hidden="true" className="text-[15px] leading-none">
                  →
                </span>
              )}
            </button>
          </form>
        ) : (
          /* Step 2: Single accessible 6-digit OTP input per modern-web-guidance */
          <form
            action="/api/v1/auth/verify-code"
            method="POST"
            noValidate
            onSubmit={handleVerifyCode}
            className="flex flex-col gap-4"
          >
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor={otpInputId}
                className="text-[12.5px] font-medium text-white/75"
              >
                {t.codeLabel}
              </label>
              {/* Persistent format hint placed ABOVE input so mobile keyboard/autofill never hides it */}
              <p id={otpHintId} className="text-[12px] text-white/45">
                {t.codeHint}
              </p>
              <input
                ref={otpInputRef}
                id={otpInputId}
                name="otp"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                spellCheck={false}
                autoCapitalize="none"
                enterKeyHint="done"
                required
                value={code}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData('text')
                  if (!pasted) return
                  e.preventDefault()
                  handleOtpInput(pasted, true)
                }}
                onChange={(e) => {
                  const nextDigits = e.target.value.replace(/\D/g, '').slice(0, 6)
                  handleOtpInput(nextDigits, nextDigits.length === 6 && nextDigits !== code)
                }}
                placeholder={t.codePlaceholder}
                aria-invalid={Boolean(errorMessage)}
                aria-describedby={errorMessage ? `${otpHintId} ${errorId}` : otpHintId}
                className="mt-1 min-h-[54px] w-full rounded-[10px] border border-white/[0.14] bg-[#1a1c22]/90 px-4 py-3 text-center font-mono text-[22px] font-semibold tracking-[0.42em] text-white placeholder:text-white/20 transition-colors focus-visible:border-white/50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-white/30"
              />
            </div>

            {errorMessage && (
              <p
                id={errorId}
                role="alert"
                aria-live="assertive"
                className="rounded-lg border border-[#ff3b5c]/30 bg-[#ff1f4b]/10 px-3 py-2 text-[12.5px] leading-snug text-[#ff93a6]"
              >
                {errorMessage}
              </p>
            )}

            {statusMessage && !errorMessage && (
              <p
                role="status"
                aria-live="polite"
                className="rounded-lg border border-emerald-400/25 bg-emerald-500/10 px-3 py-2 text-[12.5px] leading-snug text-emerald-200"
              >
                {statusMessage}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="mt-1 inline-flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-[10px] bg-white px-4 text-[14.5px] font-semibold text-[#0b0c10] transition hover:bg-white/92 active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-65"
            >
              <span>{submitting ? t.verifyingBtn : t.verifyBtn}</span>
              {!submitting && (
                <span aria-hidden="true" className="text-[15px] leading-none">
                  →
                </span>
              )}
            </button>

            <div className="flex items-center justify-between pt-1 text-[12.5px]">
              <button
                type="button"
                onClick={() => {
                  setStep('email')
                  setCode('')
                  setErrorMessage(null)
                  setStatusMessage(null)
                }}
                className="cursor-pointer text-white/55 transition hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/50"
              >
                ← {t.changeEmail}
              </button>
              <button
                type="button"
                disabled={submitting || cooldownSec > 0}
                onClick={() => void handleResend()}
                className="cursor-pointer text-white/70 transition hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/50 disabled:cursor-default disabled:text-white/35"
              >
                {cooldownSec > 0 ? t.resendWait(cooldownSec) : t.resendReady}
              </button>
            </div>
          </form>
        )}

        {/* Card footer: Secure access + ES/EN toggle */}
        <div className="mt-7 flex items-center justify-center gap-4 text-[12px] text-white/45">
          <span className="inline-flex items-center gap-1.5">
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              className="h-3.5 w-3.5 text-white/45"
            >
              <rect x="5" y="11" width="14" height="10" rx="2" />
              <path d="M8 11V7a4 4 0 0 1 8 0v4" strokeLinecap="round" />
            </svg>
            {t.secureAccess}
          </span>
          <button
            type="button"
            onClick={() => setLocale((prev) => (prev === 'es' ? 'en' : 'es'))}
            className="cursor-pointer font-medium tracking-wider text-white/55 transition hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/40"
          >
            {t.toggleLangLabel}
          </button>
        </div>
      </section>

      {/* Minimal bottom-right help button matching reference screenshot */}
      <div className="fixed right-5 bottom-5 z-20 flex flex-col items-end gap-2">
        {showHelp && (
          <div
            role="status"
            className="w-[260px] rounded-xl border border-white/10 bg-[#121317]/95 p-3.5 text-[12px] leading-relaxed text-white/70 shadow-2xl backdrop-blur-md"
          >
            <p className="font-semibold text-white">{t.helpTitle}</p>
            <p className="mt-1 text-white/55">{t.helpBody}</p>
          </div>
        )}
        <button
          type="button"
          aria-expanded={showHelp}
          aria-label={t.helpTitle}
          onClick={() => setShowHelp((prev) => !prev)}
          className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-white/12 bg-black/55 text-[13px] font-medium text-white/65 backdrop-blur-md transition hover:border-white/30 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/50"
        >
          ?
        </button>
      </div>
    </div>
  )
}
