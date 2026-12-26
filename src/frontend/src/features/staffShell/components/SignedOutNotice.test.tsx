import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clearTokens, setTokens } from '@/core/auth/tokenStore'
import { ThemeProvider } from '@mui/material/styles'
import { cobraTheme } from '@/theme/cobraTheme'
import { SignedOutNotice } from './SignedOutNotice'

beforeEach(() => {
  clearTokens()
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  clearTokens()
})

const tick = () => act(() => { vi.advanceTimersByTime(3100) })

it('says so once the sign-in is gone, and can be closed to rescue typed text', () => {
  setTokens({ token: 'a', refreshToken: 'b' })
  render(<ThemeProvider theme={cobraTheme}><SignedOutNotice /></ThemeProvider>)
  tick()
  expect(screen.queryByRole('alertdialog')).toBeNull()

  clearTokens()
  tick()
  expect(screen.getByRole('alertdialog', { name: 'You are signed out' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /close and copy/i }))
  act(() => { vi.advanceTimersByTime(4000) })
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

it('stays silent on a page that never had a sign-in token (mock mode)', () => {
  render(<ThemeProvider theme={cobraTheme}><SignedOutNotice /></ThemeProvider>)
  tick()
  expect(screen.queryByRole('alertdialog')).toBeNull()
})
