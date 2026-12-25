/**
 * features/portal/kiosk/frame/KioskFrame.tsx
 * ---------------------------------------------------------------------------
 * The kiosk-lite display frame (story 18, #782; PRT-040/041, NFR-001/008, COR-053).
 *
 * It asks the enclosing shell for its `kiosk` variant (PP-2): no compliance banners, nav or
 * sign-out row; the alert bar stays; the SHELL draws the EXERCISE chip (so the frame draws none).
 * The frame adds a large scenario-time dateline, a clipped non-interactive box for `children`,
 * the keep-alive / wake lock an unattended screen needs, and the signed-out notice, which
 * replaces the dateline, the content, the alert bar and the pause / EndEx overlays (nothing on
 * screen may go stale). A break-fiction message is the exception: it may be live, so it stays.
 * No writes and no telemetry.
 *
 * World: participant (display). CSS Module over the frame's own tokens; no COBRA, no MUI.
 */
import { useRef, type CSSProperties, type MouseEvent } from 'react'
import { ScenarioDateline } from '@/features/channels'
import {
  useRequestShellKiosk,
  useShellContext,
} from '@/features/participant-shell/mountContract'
import { KioskExpired } from './KioskExpired'
import { useAlertBarFit } from './useAlertBarFit'
import { KIOSK_CSS_VARS } from './kioskTokens'
import { SHELL_KIOSK_OVER_STYLES, SHELL_KIOSK_STYLES } from './shellKioskStyles'
import type { KioskFrameProps } from './types'
import { useKioskDataRefresh } from './useKioskDataRefresh'
import { useKioskKeepAlive } from './useKioskKeepAlive'
import { useNonInteractive } from './useNonInteractive'
import { useWakeLock } from './useWakeLock'
import styles from './kiosk.module.css'

/** Belt and braces with `pointer-events: none`: no activation reaches the content. */
function swallow(event: MouseEvent) {
  event.preventDefault()
  event.stopPropagation()
}

export function KioskFrame({ children }: KioskFrameProps) {
  useRequestShellKiosk(true)
  const { scenarioNow } = useShellContext()
  const frameRef = useRef<HTMLDivElement>(null)
  const over = useKioskKeepAlive()
  useKioskDataRefresh(!over)
  useWakeLock()
  useNonInteractive(frameRef)
  useAlertBarFit(frameRef)

  return (
    <div
      ref={frameRef}
      className={styles.frame}
      style={KIOSK_CSS_VARS as CSSProperties}
      data-testid="kiosk-frame"
      data-over={over || undefined}
    >
      <style>{over ? SHELL_KIOSK_STYLES + SHELL_KIOSK_OVER_STYLES : SHELL_KIOSK_STYLES}</style>
      {over ? (
        <KioskExpired />
      ) : (
        <>
          <div className={styles.band} data-testid="kiosk-dateline">
            <ScenarioDateline
              className={styles.dateline}
              scenarioTime={scenarioNow.toISOString()}
            />
          </div>
          <div
            className={styles.body}
            data-testid="kiosk-body"
            onClickCapture={swallow}
            onAuxClickCapture={swallow}
          >
            {children}
          </div>
        </>
      )}
    </div>
  )
}
