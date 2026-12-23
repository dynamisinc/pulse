/**
 * The Home composer's kept draft (exercise-portal story 14 fold): its text survives a visit to
 * the shell's `/alerts`, through the real `ChannelRouter` and Social channel.
 */
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionProvider } from '@/core/auth'
import { runSessionResets } from '@/core/auth/sessionReset'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { BrandThemeProvider } from '@/features/participant-shell/BrandThemeProvider'
import { ChannelRouter } from '@/features/participant-shell/channelRouter'
import { ShellContextProvider } from '@/features/participant-shell/mountContract'
import { useComposePost } from '../hooks/useComposePost'
import '../registerSocialChannel'

const identity = vi.hoisted(() => ({
  exerciseId: 'ex-a',
  personaId: 'persona-a',
  accountId: 'acct-a',
  actingHumanId: 'human-a',
  mocked: false,
}))

vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  return {
    ...actual,
    useExerciseContext: () => (identity.mocked
      ? { exerciseId: identity.exerciseId, timeZone: 'UTC' }
      : actual.useExerciseContext()),
  }
})
vi.mock('@/core/auth', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/auth')>()
  return {
    ...actual,
    useSession: () => (identity.mocked
      ? {
          personaId: identity.personaId,
          accountId: identity.accountId,
          actingHumanId: identity.actingHumanId,
          isReadOnly: false,
        }
      : actual.useSession()),
  }
})

const NOW = new Date('2033-09-04T14:30:00.000Z')

beforeEach(() => {
  identity.mocked = false
  setExerciseClock({ scenarioNow: () => NOW })
})

afterEach(() => {
  runSessionResets()
  resetExerciseClock()
})

function GoToAlerts() {
  const navigate = useNavigate()
  return <button type="button" onClick={() => void navigate('/alerts')}>to alerts</button>
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/home']}>
        <ExerciseContextProvider>
          <SessionProvider>
            <ShellContextProvider value={{ variant: 'full', scenarioNow: NOW }}>
              <BrandThemeProvider><ChannelRouter /></BrandThemeProvider>
              <GoToAlerts />
            </ShellContextProvider>
          </SessionProvider>
        </ExerciseContextProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const box = () => screen.findByRole('textbox', { name: 'Post text' })

async function leave(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'to alerts' }))
  await screen.findByTestId('pulse-alerts-page')
  expect(screen.queryByRole('textbox', { name: 'Post text' })).not.toBeInTheDocument()
}

async function comeBack(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Back' }))
  return box()
}

describe('the Home draft across /alerts', () => {
  it('is still there after Back, and a successful post clears it', async () => {
    const user = userEvent.setup()
    mount()
    await user.type(await box(), 'Water is over the road')

    await leave(user)
    expect(await comeBack(user)).toHaveValue('Water is over the road')

    await user.click(within(screen.getByTestId('composer')).getByRole('button', { name: 'Post' }))
    await waitFor(async () => expect(await box()).toHaveValue(''))
    await leave(user)
    expect(await comeBack(user)).toHaveValue('')
  })

  it('is cleared by a session reset', async () => {
    const user = userEvent.setup()
    mount()
    await user.type(await box(), 'Not for the next person')
    await leave(user)
    expect(await comeBack(user)).toHaveValue('Not for the next person')

    await leave(user)
    act(() => runSessionResets())
    expect(await comeBack(user)).toHaveValue('')
  })
})

describe('the kept draft\'s owner', () => {
  beforeEach(() => {
    identity.mocked = true
    identity.exerciseId = 'ex-a'
    identity.personaId = 'persona-a'
    identity.accountId = 'acct-a'
    identity.actingHumanId = 'human-a'
  })

  const compose = () => renderHook(() => useComposePost({ keepDraft: true }))

  function typeAndLeave(text: string) {
    const view = compose()
    act(() => view.result.current.setText(text))
    view.unmount()
  }

  it.each([
    ['another persona', 'ex-a', 'persona-b'],
    ['another exercise', 'ex-b', 'persona-a'],
  ])('%s does not see it; its owner still does', (_label, exerciseId, personaId) => {
    typeAndLeave('mine')

    identity.exerciseId = exerciseId
    identity.personaId = personaId
    expect(compose().result.current.text).toBe('')

    identity.exerciseId = 'ex-a'
    identity.personaId = 'persona-a'
    expect(compose().result.current.text).toBe('mine')
  })

  it.each([
    ['another account on the same org persona', 'accountId'],
    ['another human on the same account', 'actingHumanId'],
  ] as const)('%s does not see it', (_label, field) => {
    typeAndLeave('mine')

    identity[field] = 'someone-else'
    expect(compose().result.current.text).toBe('')
  })

  it('a publish started before the remount clears the restored text, unless edited since', async () => {
    const { homeDraftStore } = await import('./homeDraftStore')
    typeAndLeave('sent')
    const view = compose()
    expect(view.result.current.text).toBe('sent')

    const owner = {
      exerciseId: 'ex-a', personaId: 'persona-a', accountId: 'acct-a', actingHumanId: 'human-a',
    }
    act(() => homeDraftStore.clearPosted(owner, 'something else'))
    expect(view.result.current.text).toBe('sent')
    act(() => homeDraftStore.clearPosted(owner, 'sent'))
    expect(view.result.current.text).toBe('')
  })
})
