import { IsotipoMark } from './IsotipoMark'
import { usePwaInstall } from '../usePwaInstall'

/**
 * Progressive-enhancement PWA install control.
 * Stays hidden unless Navigator.prototype.install() or a captured beforeinstallprompt event is available.
 */
export function PwaInstallButton() {
  const { canInstall, isInstalling, statusMessage, triggerInstall } = usePwaInstall()

  return (
    <>
      <button
        type="button"
        hidden={!canInstall}
        aria-disabled={isInstalling}
        aria-label="Instalar AGI-Sera como aplicación"
        onClick={() => void triggerInstall()}
        className="pointer-events-auto inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-full border border-white/12 bg-white/[0.05] px-3.5 py-2 text-xs font-medium tracking-wide text-[#F4F6FA] backdrop-blur-md transition hover:border-white/25 hover:bg-white/[0.1] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80 aria-disabled:opacity-60"
      >
        <IsotipoMark
          aria-hidden="true"
          className={`h-3.5 w-auto text-white/90 ${isInstalling ? 'sera-hourglass-spin' : ''}`}
        />
        <span>{isInstalling ? 'Instalando…' : 'Instalar'}</span>
      </button>
      <span className="sr-only" role="status">
        {statusMessage}
      </span>
    </>
  )
}
