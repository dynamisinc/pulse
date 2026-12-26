/**
 * features/channels/routing/ChannelLoadFailed.tsx
 * ---------------------------------------------------------------------------
 * What a participant sees when a channel's code did not load, for example with no connection.
 *
 * World: participant. Plain CSS on the exercise brand tokens (`--pulse-brand-*`), like
 * `ChannelNotFound`; no COBRA, no MUI component.
 */

import { useChannelTitle } from './useChannelTitle'

const wrapperStyle = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: '12px',
  padding: '48px 16px',
  textAlign: 'center',
  color: 'var(--pulse-brand-on-surface, #1c1c1c)',
} as const

const buttonStyle = {
  minHeight: '44px',
  padding: '0 20px',
  border: '1px solid currentColor',
  borderRadius: '22px',
  background: 'transparent',
  color: 'var(--pulse-brand-primary, #2b5f75)',
  font: 'inherit',
  fontWeight: 600,
  cursor: 'pointer',
} as const

export function ChannelLoadFailed({ onRetry }: { readonly onRetry: () => void }) {
  useChannelTitle('Page not loaded')
  return (
    <section style={wrapperStyle} role="alert">
      <h1 style={{ margin: 0, fontSize: '1.5rem' }}>This page didn&apos;t load</h1>
      <p style={{ margin: 0 }}>Check your connection, then try again.</p>
      <button type="button" style={buttonStyle} onClick={onRetry}>
        Try again
      </button>
    </section>
  )
}
