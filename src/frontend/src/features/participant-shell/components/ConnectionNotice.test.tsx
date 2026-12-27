/**
 * A participant is told when live updates stop arriving, and when they are back.
 */
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HubConnectionState } from '@/core/realtime/connection'
import type { RealtimeStateListener } from '@/core/realtime/connection'

const listeners = vi.hoisted(() => new Set<RealtimeStateListener>())
const hub = vi.hoisted(() => ({ state: 'Connected' }))

vi.mock('@/core/realtime/connection', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/realtime/connection')>()),
  realtimeConnection: {
    get state() {
      return hub.state
    },
    onStateChange: (listener: RealtimeStateListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  },
}))

const { ConnectionNotice, BACK_ONLINE_MS } = await import('./ConnectionNotice')
const { CONNECTION_LOST_AFTER_MS } = await import('./useConnectionLost')

const emit = (...args: Parameters<RealtimeStateListener>) =>
  act(() => listeners.forEach(listener => listener(...args)))
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms))

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  hub.state = 'Connected'
})

describe('ConnectionNotice', () => {
  it('says nothing while connected, or during a drop that heals quickly', () => {
    render(<ConnectionNotice />)
    emit(HubConnectionState.Reconnecting)
    pass(CONNECTION_LOST_AFTER_MS - 1)
    emit(HubConnectionState.Connected)
    pass(60_000)
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  it('tells the person of a lasting loss, then that they are back, then clears', () => {
    render(<ConnectionNotice />)
    emit(HubConnectionState.Reconnecting)
    pass(CONNECTION_LOST_AFTER_MS)
    expect(screen.getByRole('status')).toHaveTextContent('Connection lost. Reconnecting…')
    expect(screen.getByRole('status').querySelector('svg')).not.toBeNull()

    emit(HubConnectionState.Disconnected)
    expect(screen.getByRole('status')).toHaveTextContent('Connection lost. Reconnecting…')

    emit(HubConnectionState.Connected)
    expect(screen.getByRole('status')).toHaveTextContent('You’re back online.')
    pass(BACK_ONLINE_MS)
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  it('tells a person who arrives while the connection is already being restored', () => {
    hub.state = HubConnectionState.Reconnecting
    render(<ConnectionNotice />)
    pass(CONNECTION_LOST_AFTER_MS)
    expect(screen.getByRole('status')).toHaveTextContent('Connection lost. Reconnecting…')
  })

  it('ignores a connection stopped on purpose (sign-out)', () => {
    render(<ConnectionNotice />)
    emit(HubConnectionState.Disconnected, 'stopped')
    pass(60_000)
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  it('believes the browser when it says the device is offline', () => {
    render(<ConnectionNotice />)
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    pass(CONNECTION_LOST_AFTER_MS)
    expect(screen.getByRole('status')).toHaveTextContent('Connection lost. Reconnecting…')
    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    expect(screen.getByRole('status')).toHaveTextContent('You’re back online.')
  })
})
