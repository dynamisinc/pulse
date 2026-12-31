/** The exercise's branding on its participant sign-in pages: what shows, and that it stays readable. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { contrastRatio } from '@/test/contrast'
import { readSrcFile } from '@/test/readSource'
import { seriousAxeViolations } from '@/test/axe'
import { NO_BRANDING, signInBrandStyle } from './signInBranding'

const { mockGet, standalone } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  standalone: { value: false },
}))
vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/services/api', () => ({ api: { get: mockGet, post: vi.fn() } }))
vi.mock('@/core/exerciseContext', () => ({
  resolveExerciseContext: () => Promise.resolve({ exerciseName: 'Harbor Drill' }),
}))
vi.mock('@/features/pwa/install/installEnv', async original => ({
  ...await original<typeof import('@/features/pwa/install/installEnv')>(),
  isStandalone: () => standalone.value,
}))

import { GuestJoinPage } from '@/features/login/pages/GuestJoinPage'
import { JoinPage } from '@/features/login/pages/JoinPage'
import { ParticipantSignInPage } from '@/features/login/pages/ParticipantSignInPage'
import { ParticipantForgotPasswordPage } from '@/features/participantPasswordReset/pages/ParticipantForgotPasswordPage'
import { ParticipantResetPasswordPage } from '@/features/participantPasswordReset/pages/ParticipantResetPasswordPage'

const LOGO = 'https://media.example.test/logo.png'

function serve(branding: unknown) {
  mockGet.mockImplementation((url: string) =>
    url !== '/auth/participant/branding' ? Promise.resolve({ data: null })
      : branding instanceof Error ? Promise.reject(branding) : Promise.resolve({ data: branding }))
}

function show(page = <ParticipantSignInPage />) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{page}</MemoryRouter>
    </QueryClientProvider>,
  )
}

const pageStyle = () => screen.getByRole('main').getAttribute('style')

describe('participant sign-in branding', () => {
  beforeEach(() => {
    mockGet.mockReset()
    standalone.value = false
  })

  it.each([
    ['sign in', <ParticipantSignInPage key="p" />],
    ['personal link', <JoinPage key="p" />],
    ['group link', <GuestJoinPage key="p" />],
    ['forgot password', <ParticipantForgotPasswordPage key="p" />],
    ['reset password', <ParticipantResetPasswordPage key="p" />],
  ])('%s: shows the logo, named after the brand, and the colors', async (_, page) => {
    serve({ name: 'Harbor City', logoUrl: LOGO, primary: '#123456', accent: null, surface: '#ffeedd' })
    show(page)
    expect(await screen.findByRole('img', { name: 'Harbor City' })).toHaveAttribute('src', LOGO)
    expect(screen.queryByText('Pulse')).not.toBeInTheDocument()
    expect(pageStyle()).toContain('--signin-fill: #123456')
    expect(pageStyle()).toContain('--signin-page: #ffeedd')
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('asks without a token, since nobody has signed in', async () => {
    serve(null)
    show()
    await waitFor(() => expect(mockGet).toHaveBeenCalledWith(
      '/auth/participant/branding', { _pulseSkipAuthAttach: true }))
  })

  it.each([
    ['nothing is set', { ...NO_BRANDING }],
    ['the answer cannot be read', new Error('offline')],
    ['the answer is not usable', { name: 7, logoUrl: '', primary: 'red;x', accent: 'url(x)' }],
  ])('keeps the standard look when %s', async (_, answer) => {
    serve(answer)
    show()
    expect(await screen.findByRole('heading', { name: 'Sign in to Harbor Drill' })).toBeInTheDocument()
    expect(screen.getByText('Pulse')).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(pageStyle() ?? '').toBe('')
  })

  it('shows the brand name when there is no logo, or it does not load', async () => {
    serve({ name: 'Harbor City', logoUrl: LOGO })
    show()
    fireEvent.error(await screen.findByRole('img', { name: 'Harbor City' }))
    expect(screen.getByText('Harbor City')).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })

  it('describes a logo without a brand name', async () => {
    serve({ logoUrl: LOGO })
    show()
    expect(await screen.findByRole('img', { name: 'Exercise logo' })).toBeInTheDocument()
  })

  it('the home-screen app shows the exercise brand, but still not the product label', async () => {
    standalone.value = true
    serve({ name: 'Harbor City' })
    show()
    expect(await screen.findByText('Harbor City')).toBeInTheDocument()
    expect(screen.queryByText('Pulse')).not.toBeInTheDocument()
  })
})

describe('any color stays readable', () => {
  const channel = ['00', '33', '66', '99', 'cc', 'ff']
  const colors = channel.flatMap(r => channel.flatMap(g => channel.map(b => `#${r}${g}${b}`)))

  it('text and edges reach 4.5:1 for every color a planner could pick', () => {
    for (const color of colors) {
      const style = signInBrandStyle({ ...NO_BRANDING, primary: color }) as Record<string, string>
      expect(contrastRatio(style['--signin-on-fill'] ?? '', style['--signin-fill'] ?? ''), color)
        .toBeGreaterThanOrEqual(4.5)
      for (const name of ['--signin-ink', '--signin-name']) {
        expect(contrastRatio(style[name] ?? '', '#ffffff'), `${name} for ${color}`)
          .toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('uses the accent for buttons and links, and the primary for the band and the name', () => {
    expect(signInBrandStyle({ ...NO_BRANDING, primary: '#123456', accent: '#7a1f1f' })).toMatchObject({
      '--signin-fill': '#7a1f1f',
      '--signin-ink': '#7a1f1f',
      '--signin-band': '#123456',
      '--signin-name': '#123456',
    })
  })

  it('the stylesheets use the raw color only as a fill or the band, never for text', () => {
    for (const file of ['ParticipantSignInPage', 'JoinPage', 'GuestJoinPage']) {
      const css = readSrcFile(`features/login/pages/${file}.module.css`)
      expect(css).toContain('var(--signin-ink')
      for (const line of css.split('\n').filter(l => /--signin-(fill|band|page)/.test(l))) {
        expect(line).toMatch(/^\s*(background|box-shadow):/)
      }
    }
  })
})
