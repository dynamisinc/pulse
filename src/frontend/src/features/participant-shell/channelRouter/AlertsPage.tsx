/**
 * features/participant-shell/channelRouter/AlertsPage.tsx
 * ---------------------------------------------------------------------------
 * The shell's `/alerts` page (PRT-012): a Back control over `AlertsHistory`.
 * `ChannelRouter` renders it under the exercise brand, outside every channel,
 * so it works whichever channels are enabled.
 *
 * BACK returns to where the participant came from. On a cold load (nothing in
 * this app's history) it goes to the first enabled channel's home, the portal
 * (the landing) before the others, so an installed app with no browser chrome
 * and a hidden channel nav is never a dead end.
 *
 * SCROLL. Arriving by a link (PUSH) starts at the top: the window would otherwise
 * keep the previous page's offset. Back / Forward (POP) is left to the browser.
 *
 * The column is white under any brand: `AlertsHistory`'s colours are written
 * for a light surface (NFR-001).
 *
 * World: participant. No COBRA, no MUI.
 */

import { useLayoutEffect, type CSSProperties } from 'react'
import { faArrowLeft } from '@fortawesome/free-solid-svg-icons'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom'
import { CHANNEL_IDS } from '@/features/channels/contract'
import {
  channelNavPath,
  useChannelTitle,
  useEnabledChannels,
  useRegisteredChannels,
} from '@/features/channels/routing'
import { AlertsHistory } from '../components/AlertBar/AlertsHistory'
import { touchTargetCss } from '../components/touchTarget'

const pageStyle: CSSProperties = {
  boxSizing: 'border-box',
  maxWidth: '720px',
  margin: '0 auto',
  background: '#ffffff',
}

const backStyle: CSSProperties = {
  margin: '12px 16px 0',
  padding: '6px 10px',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '8px',
  background: 'none',
  border: '1px solid #c4c9cf',
  borderRadius: '8px',
  color: '#1f2328',
  font: "600 14px 'Figtree', system-ui, sans-serif",
  cursor: 'pointer',
}

/** The landing channel first (PRT-001), then catalog order. */
const HOME_ORDER: readonly string[] = ['portal', ...CHANNEL_IDS.filter(id => id !== 'portal')]

/** The home of the first enabled, registered channel; the landing entry while unknown. */
function useFallbackHome(): string {
  const registered = useRegisteredChannels()
  const { isEnabled } = useEnabledChannels()
  for (const id of HOME_ORDER) {
    const channel = registered.find(candidate => candidate.id === id)
    if (channel !== undefined && isEnabled(channel.id)) return channelNavPath(channel)
  }
  return '/'
}

const BACK_CLASS = 'pulse-alerts-page-back'
const BACK_TOUCH_STYLES = touchTargetCss(`.${BACK_CLASS}`)

export function AlertsPage() {
  useChannelTitle('Alerts')
  const navigate = useNavigate()
  const { key } = useLocation()
  const navigationType = useNavigationType()
  const fallbackHome = useFallbackHome()

  // On mount only: what brought the participant here decides it.
  useLayoutEffect(() => {
    if (navigationType === 'PUSH') window.scrollTo(0, 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const back = () => {
    if (key === 'default') void navigate(fallbackHome, { replace: true })
    else void navigate(-1)
  }

  return (
    <div style={pageStyle} data-testid="pulse-alerts-page">
      <style>{BACK_TOUCH_STYLES}</style>
      <button type="button" className={BACK_CLASS} style={backStyle} onClick={back}>
        <FontAwesomeIcon icon={faArrowLeft} aria-hidden="true" />
        Back
      </button>
      <AlertsHistory />
    </div>
  )
}
