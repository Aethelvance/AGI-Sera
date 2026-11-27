import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { useMusicStore } from '../../../music/infrastructure/state/useMusicStore'
import { IsotipoMark } from '../../../pwa/infrastructure/ui/IsotipoMark'
import type { TurnVerdictEvent } from '../../../voice/domain/VoiceSessionState'
import { useVoiceStore } from '../../../voice/infrastructure/state/useVoiceStore'
import { useAvatarStore } from '../state/useAvatarStore'

function formatVerdictChip(verdict: TurnVerdictEvent): string {
  const ms = verdict.judgment?.latencyMs ? ` · ${verdict.judgment.latencyMs}ms` : ''
  const src = verdict.judgment?.source === 'jev' ? 'JEV' : 'Gate'
  switch (verdict.action) {
    case 'respond':
      return `${src}: enviando${ms}`
    case 'interrupt_and_respond':
      return `${src}: corte confirmado${ms}`
    case 'wait_more':
      return `${src}: esperando cierre…${ms}`
    case 'ignore':
      return `${src}: ignorado (${verdict.reason.replace(/_/g, ' ')})${ms}`
  }
}

export function SeraChatBar() {
  const mode = useAvatarStore((state) => state.mode)
  const isRequesting = useAvatarStore((state) => state.isRequesting)
  const stream = useAvatarStore((state) => state.stream)
  const previewSubtitle = useAvatarStore((state) => state.previewSubtitle)
  const errorMessage = useAvatarStore((state) => state.errorMessage)
  const askSera = useAvatarStore((state) => state.askSera)
  const stopConversation = useAvatarStore((state) => state.stopConversation)

  const micStatus = useVoiceStore((state) => state.micStatus)
  const wsConnected = useVoiceStore((state) => state.wsConnected)
  const isHearingSpeech = useVoiceStore((state) => state.isHearingSpeech)
  const isRecordingImitation = useVoiceStore((state) => state.isRecordingImitation)
  const waitingMore = useVoiceStore((state) => state.waitingMore)
  const liveTranscript = useVoiceStore((state) => state.liveTranscript)
  const lastSentTranscript = useVoiceStore((state) => state.lastSentTranscript)
  const lastVerdict = useVoiceStore((state) => state.lastVerdict)
  const voiceError = useVoiceStore((state) => state.errorMessage)
  const toggleMic = useVoiceStore((state) => state.toggleMic)
  const stopMic = useVoiceStore((state) => state.stopMic)
  const musicMode = useMusicStore((state) => state.mode)
  const djBoothPhase = useMusicStore((state) => state.djBoothPhase)
  const wakeFromMusicMode = useMusicStore((state) => state.wakeFromMusicMode)

  const handleMicClick = () => {
    if (musicMode === 'music_mode') {
      void wakeFromMusicMode(true)
      return
    }
    void toggleMic()
  }

  const [input, setInput] = useState('')
  const [showHud, setShowHud] = useState(false)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }
      if (event.key.toLowerCase() === 'c' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        setShowHud((prev) => !prev)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    return () => {
      stopConversation()
      stopMic()
    }
  }, [stopConversation, stopMic])

  const isSpeaking = mode === 'speaking' || stream.status === 'playing'
  const isThinking = !isSpeaking && (mode === 'thinking' || isRequesting)
  const isBusy = isSpeaking || isThinking
  const isMicActive = micStatus === 'active'
  const isMicRequesting = micStatus === 'requesting'

  const subtitle = stream.currentSentence ?? previewSubtitle
  const activeError = errorMessage ?? voiceError

  const isBoothListening = musicMode === 'music_mode' && djBoothPhase === 'listening'
  const isActivelyHearing =
    !isRecordingImitation &&
    ((isMicActive && (isHearingSpeech || waitingMore || liveTranscript.trim().length > 0)) ||
      isBoothListening)
  const showVoiceFeedbackPill =
    !isRecordingImitation && (isActivelyHearing || lastSentTranscript.length > 0)
  const voiceFeedbackText = liveTranscript.trim()
    ? liveTranscript.trim()
    : isBoothListening
      ? 'Escuchándote…'
      : isActivelyHearing
        ? 'Escuchando…'
        : lastSentTranscript
  const isSentConfirmation = !isActivelyHearing && lastSentTranscript.length > 0

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmed = input.trim()
    if (!trimmed) return
    setInput('')
    void askSera(trimmed)
  }

  const lightLabel =
    musicMode === 'music_mode'
      ? 'Modo Fiesta activo (toca para despertar a Sera)'
      : isSpeaking
        ? 'Sera hablando'
        : isThinking
          ? 'Sera pensando'
          : isMicActive
            ? isHearingSpeech
              ? 'Sera te está escuchando'
              : wsConnected
                ? 'Micrófono activo · Sera lista para oírte'
                : 'Conectando voz con Sera…'
            : isMicRequesting
              ? 'Activando micrófono…'
              : 'Micrófono apagado (toca para activar)'

  const lightColorClass =
    musicMode === 'music_mode'
      ? 'bg-fuchsia-400/75 shadow-[0_0_10px_rgba(232,121,249,0.65)]'
      : isSpeaking
        ? 'bg-[#ff1f4b] shadow-[0_0_14px_rgba(255,31,75,0.95)]'
        : isThinking
          ? 'animate-pulse bg-white/90 shadow-[0_0_12px_rgba(255,255,255,0.8)]'
          : isMicActive
            ? wsConnected
              ? isHearingSpeech
                ? 'bg-emerald-400 shadow-[0_0_16px_rgba(52,211,153,1)]'
                : 'bg-emerald-400/75 shadow-[0_0_9px_rgba(52,211,153,0.55)]'
              : 'animate-pulse bg-amber-300 shadow-[0_0_10px_rgba(252,211,77,0.75)]'
            : isMicRequesting
              ? 'animate-pulse bg-white/70'
              : 'bg-white/20'

  return (
    <>
      {/* Discreet corner ambient listening light (bottom-right) */}
      <button
        type="button"
        onClick={handleMicClick}
        title={lightLabel}
        aria-label={lightLabel}
        style={{
          bottom: 'max(1.15rem, env(safe-area-inset-bottom, 0px))',
          right: 'max(1.15rem, env(safe-area-inset-right, 0px))',
        }}
        className="fixed z-30 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
      >
        {isMicActive && isHearingSpeech && !isSpeaking && musicMode !== 'music_mode' && (
          <span
            aria-hidden="true"
            className="absolute h-4 w-4 animate-ping rounded-full bg-emerald-400/50"
          />
        )}
        <span
          aria-hidden="true"
          className={`relative h-2.5 w-2.5 rounded-full transition-all duration-300 ${lightColorClass}`}
        />
      </button>

      <aside
        aria-label="Conversación con Sera"
        style={{
          paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom, 0px))',
          paddingLeft: 'max(0.75rem, env(safe-area-inset-left, 0px))',
          paddingRight: 'max(0.75rem, env(safe-area-inset-right, 0px))',
        }}
        className="pointer-events-none fixed inset-x-0 bottom-0 z-10 flex flex-col items-center gap-2.5"
      >
        {activeError && (
          <p
            role="alert"
            className="pointer-events-auto max-w-lg rounded-full border border-[#ff1f4b]/35 bg-[#ff1f4b]/10 px-4 py-1.5 text-center text-xs text-white/90 backdrop-blur-md"
          >
            {activeError}
          </p>
        )}

        {/* Unified green live-voice feedback pill (above Sera's subtitles, never overlaps them!) */}
        {showVoiceFeedbackPill && (
          <div
            role="status"
            aria-live="polite"
            className="flex max-w-[min(32rem,calc(100vw-2rem))] items-center gap-2 rounded-full border border-emerald-400/20 bg-black/58 px-3.5 py-1.5 text-xs text-[#F4F6FA]/92 shadow-[0_6px_24px_rgba(0,0,0,0.65)] backdrop-blur-md transition-opacity duration-300"
          >
            {isSentConfirmation ? (
              <span aria-hidden="true" className="text-[11px] font-semibold text-emerald-400">
                ✓
              </span>
            ) : (
              <span className="relative flex h-2 w-2 shrink-0 items-center justify-center" aria-hidden="true">
                {isHearingSpeech && (
                  <span className="absolute h-3 w-3 animate-ping rounded-full bg-emerald-400/60" />
                )}
                <span className="relative h-2 w-2 rounded-full bg-emerald-400" />
              </span>
            )}
            <span className="truncate">{voiceFeedbackText}</span>
            {waitingMore && !isSentConfirmation && (
              <span className="shrink-0 text-[10px] text-white/50">(esperando…)</span>
            )}
          </div>
        )}

        {/* Sera's floating spoken subtitles (always clean & borderless, responsive for mobile portrait & projectors) */}
        {subtitle && (
          <p className="max-w-[min(36rem,calc(100vw-2.5rem))] px-3 text-center text-[13.5px] leading-relaxed text-[#f4f6fa]/90 drop-shadow-[0_2px_12px_rgba(0,0,0,0.95)] sm:px-4 sm:text-sm">
            {subtitle}
          </p>
        )}

        {/* Optional debug HUD (toggle with C) */}
        {showHud && (
          <>
            {isMicActive && lastVerdict && (
              <span
                aria-live="off"
                className="rounded-full border border-white/8 bg-black/55 px-3 py-0.5 text-[10px] tracking-wide text-[#8A94A6] backdrop-blur-sm tabular-nums"
              >
                {formatVerdictChip(lastVerdict)}
              </span>
            )}

            <div className="pointer-events-auto flex w-full max-w-xl flex-wrap items-center justify-center gap-2 sm:flex-nowrap">
              {/* Primary Voice-First Mic Toggle */}
              <button
                type="button"
                aria-pressed={isMicActive}
                aria-label={
                  musicMode === 'music_mode'
                    ? 'Despertar a Sera del Modo Música'
                    : isMicActive
                      ? 'Silenciar micrófono'
                      : 'Activar micrófono para hablar con Sera'
                }
                onClick={handleMicClick}
                className={`inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-2 rounded-full border px-3.5 text-xs font-medium tracking-wide backdrop-blur-md transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80 sm:px-4 ${
                  isMicActive
                    ? isHearingSpeech
                      ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-100 shadow-[0_0_24px_rgba(52,211,153,0.3)]'
                      : 'border-white/25 bg-white/10 text-[#F4F6FA]'
                    : 'border-white/10 bg-white/[0.04] text-[#F4F6FA] hover:border-white/20 hover:bg-white/[0.08]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`h-2 w-2 rounded-full transition-colors ${
                    isMicActive
                      ? wsConnected
                        ? isHearingSpeech
                          ? 'animate-pulse bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
                          : 'bg-emerald-400'
                        : 'animate-pulse bg-amber-300'
                      : isMicRequesting
                        ? 'animate-pulse bg-white'
                        : 'bg-white/35'
                  }`}
                />
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  className="h-4 w-4"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z"
                  />
                </svg>
                <span>
                  {isMicRequesting ? 'Permiso…' : isMicActive ? 'Voz ON' : 'Hablar'}
                </span>
              </button>

              {/* Optional text input bar (hidden by default; toggle HUD with C) */}
              <form
                onSubmit={handleSubmit}
                className="flex min-w-[220px] flex-1 items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] p-1.5 pl-3.5 backdrop-blur-md transition-colors focus-within:border-white/25 focus-within:bg-white/[0.06] sm:pl-4"
              >
                {isThinking ? (
                  <IsotipoMark
                    aria-hidden="true"
                    className="sera-hourglass-spin h-3.5 w-auto shrink-0 text-white/90"
                  />
                ) : (
                  <span
                    aria-hidden="true"
                    className={`h-2 w-2 shrink-0 rounded-full transition-all duration-300 ${
                      isSpeaking
                        ? 'scale-125 bg-[#ff1f4b] shadow-[0_0_12px_rgba(255,31,75,0.95)]'
                        : 'bg-white/30'
                    }`}
                  />
                )}

                <input
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={
                    isThinking
                      ? 'Sera está pensando…'
                      : isMicActive
                        ? 'Habla o escribe a Sera…'
                        : 'Pregúntale algo a Sera…'
                  }
                  aria-label="Pregunta para Sera"
                  autoComplete="off"
                  className="min-w-0 flex-1 bg-transparent py-2 text-sm text-[#f4f6fa] placeholder:text-[#8a94a6] focus:outline-none"
                />

                {isBusy && (
                  <button
                    type="button"
                    onClick={stopConversation}
                    className="inline-flex min-h-9 shrink-0 cursor-pointer items-center rounded-full border border-white/10 bg-white/[0.06] px-3.5 text-xs font-medium text-white/85 transition-colors hover:bg-white/[0.14] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80"
                  >
                    Detener
                  </button>
                )}

                <button
                  type="submit"
                  aria-disabled={input.trim().length === 0}
                  className="inline-flex min-h-9 shrink-0 cursor-pointer items-center rounded-full border border-[#ff1f4b]/35 bg-[#ff1f4b]/20 px-4 text-xs font-medium text-white transition-colors hover:bg-[#ff1f4b]/30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80"
                >
                  Enviar
                </button>
              </form>
            </div>
          </>
        )}
      </aside>
    </>
  )
}
