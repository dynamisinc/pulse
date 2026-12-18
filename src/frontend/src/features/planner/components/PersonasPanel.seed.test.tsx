/**
 * features/planner/components/PersonasPanel.seed.test.tsx
 * "Seed from cast" in the REAL Personas panel (persona-management story 02, #54), through the
 * real dialog, hook, providers and mock adapters: unavailable outside build / staged with the
 * reason shown; the preview (will create vs will skip, in words) from the cast detail and the
 * exercise persona list; the AI cast checkbox OFF by default and sent when ticked; the result in
 * words; the persona list refreshes; ONE `persona_cast_seed` steering event (counts, not names)
 * on success and none on a refusal; a refusal shown verbatim; an archived cast is not offered.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  resetMockExerciseStatus,
  setMockExerciseStatus,
} from '@/core/exerciseContext/exerciseContextResolver'
import { api } from '@/core/services/api'
import { getEmittedTelemetryEvents, resetTelemetryBuffer } from '@/core/telemetry'
import { resetStubSession, setStubSession } from '@/core/auth/rolePermissions.testUtils'
import { renderInConsole } from '@/features/controller/personaEdit/PersonaCreateHarness.testUtils'
import { resetMockPersonaEdits } from '@/features/controller/personaEdit/personaEditMock'
import { setMockEnrolledPersonaIds } from '@/features/controller/personaEdit/personaLifecycleMock'
import { CAST_MESSAGES, resetMockCasts } from '@/features/personaLibrary/services/castMock'
import { archiveCast, createCast } from '@/features/personaLibrary/services/castService'
import { archiveTemplate, createTemplate } from '@/features/personaLibrary/services/templateService'
import { resetMockTemplates } from '@/features/personaLibrary/services/templateMock'
import { PersonasPanel } from './PersonasPanel'

vi.mock('@/core/auth/session', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/session')>()),
  useOptionalSession: (await import('@/core/auth/rolePermissions.testUtils')).stubbedSession,
}))

beforeEach(() => {
  resetStubSession()
  setStubSession({ role: 'planner', isLead: false })
  resetMockPersonaEdits()
  resetMockTemplates()
  resetMockCasts()
  setMockEnrolledPersonaIds([])
  resetTelemetryBuffer()
  setMockExerciseStatus('build')
})
afterEach(() => {
  vi.restoreAllMocks()
  resetMockExerciseStatus()
  resetMockPersonaEdits()
  resetMockTemplates()
  resetMockCasts()
})

const steering = () =>
  getEmittedTelemetryEvents().filter(event => event.eventType === 'steering_action')

const newTemplate = (handle: string) => createTemplate({
  displayName: `Seed ${handle}`, handle, personaType: 'citizen', voiceNotes: 'Plain spoken.',
})

/** A cast of: one fresh template, one archived template, one whose handle the exercise has. */
async function mixedCast() {
  const fresh = await newTemplate('seedfresh')
  const gone = await newTemplate('seedgone')
  await archiveTemplate(gone.id)
  const cast = await createCast({
    name: 'Mixed', templateIds: [fresh.id, gone.id, 'tmpl-fairhavenwater'],
  })
  return { cast, fresh, gone }
}

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await renderInConsole(<PersonasPanel />)
  await user.click(await screen.findByTestId('personas-seed-from-cast'))
  return screen.findByRole('dialog', { name: 'Seed from cast' })
}

describe('availability', () => {
  it.each(['live', 'paused', 'completed', 'archived'] as const)(
    'is unavailable in %s, with the reason in words', async status => {
      setMockExerciseStatus(status)
      await renderInConsole(<PersonasPanel />)
      const button = await screen.findByTestId('personas-seed-from-cast')
      expect(button).toBeDisabled()
      expect(screen.getByTestId('personas-seed-unavailable'))
        .toHaveTextContent(`available while the exercise is in build or staged; this exercise is ${status}`)
      expect(button).toHaveAccessibleDescription(/in build or staged/)
    },
  )

  it('is available in staged', async () => {
    setMockExerciseStatus('staged')
    await renderInConsole(<PersonasPanel />)
    expect(await screen.findByTestId('personas-seed-from-cast')).toBeEnabled()
    expect(screen.queryByTestId('personas-seed-unavailable')).not.toBeInTheDocument()
  })

  it('is absent for a session that cannot author content', async () => {
    setStubSession({ role: 'evaluator', isLead: false })
    await renderInConsole(<PersonasPanel />)
    await screen.findByTestId('personas-panel')
    expect(screen.queryByTestId('personas-seed-from-cast')).not.toBeInTheDocument()
  })
})

describe('the dialog', () => {
  it('previews will-create vs will-skip in words, with the AI cast checkbox off by default', async () => {
    const { cast, fresh, gone } = await mixedCast()
    const user = userEvent.setup()
    const dialog = await openDialog(user)
    expect(within(dialog).getByRole('checkbox', { name: 'Include these personas in the AI cast' }))
      .not.toBeChecked()
    await user.selectOptions(await within(dialog).findByTestId('seed-cast-select'), cast.id)
    expect(await within(dialog).findByTestId('seed-preview-summary'))
      .toHaveTextContent('Will create 1, will skip 2')
    expect(screen.getByTestId(`seed-preview-${fresh.id}`)).toHaveTextContent('will create')
    expect(screen.getByTestId(`seed-preview-${gone.id}`)).toHaveTextContent('will skip: template archived')
    expect(screen.getByTestId('seed-preview-tmpl-fairhavenwater'))
      .toHaveTextContent('will skip: already in this exercise')
  })

  it('does not offer an archived cast', async () => {
    const { cast } = await mixedCast()
    await archiveCast(cast.id)
    const user = userEvent.setup()
    const dialog = await openDialog(user)
    const select = await within(dialog).findByTestId('seed-cast-select')
    await waitFor(() => {
      expect(within(select).queryByText(/Fairhaven baseline/)).toBeInTheDocument()
    })
    expect(within(select).queryByText(/Mixed/)).not.toBeInTheDocument()
  })

  it('seeds once, lists created and skipped in words, refreshes the list, emits ONE event', async () => {
    const { cast, fresh } = await mixedCast()
    const post = vi.spyOn(api, 'request')
    const user = userEvent.setup()
    const dialog = await openDialog(user)
    await user.selectOptions(await within(dialog).findByTestId('seed-cast-select'), cast.id)
    await within(dialog).findByTestId('seed-preview-summary')
    await user.click(within(dialog).getByRole('checkbox', { name: 'Include these personas in the AI cast' }))
    await user.click(within(dialog).getByTestId('seed-submit'))

    expect(await within(dialog).findByTestId('seed-result-summary')).toHaveTextContent('Created 1, skipped 2.')
    expect(screen.getByTestId('seed-result-created')).toHaveTextContent(`Seed ${'seedfresh'} (@seedfresh)`)
    expect(screen.getByTestId('seed-result-skipped')).toHaveTextContent('@seedgone: template archived')
    expect(screen.getByTestId('seed-result-skipped')).toHaveTextContent('already in this exercise')
    expect(screen.getByTestId('seed-result-summary')).toHaveFocus()

    const seedCalls = post.mock.calls.filter(([config]) => config.url === '/staff/personas/seed-cast')
    expect(seedCalls).toHaveLength(1)
    expect(seedCalls[0]?.[0].data).toEqual({ castId: cast.id, includeInAiCast: true })

    expect(steering()).toHaveLength(1)
    expect(steering()[0]).toMatchObject({
      payload: { action: 'persona_cast_seed', castId: cast.id, created: 1, skipped: 2, includeInAiCast: true },
    })
    expect(JSON.stringify(steering()[0])).not.toContain('seedfresh')

    await user.click(within(dialog).getByTestId('seed-close'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('personas-status')).toHaveTextContent('created 1, skipped 2')
    expect(await screen.findByText('@seedfresh')).toBeInTheDocument()
    expect(fresh.handle).toBe('seedfresh')
  })

  it('with the checkbox off sends includeInAiCast false', async () => {
    const { cast } = await mixedCast()
    const post = vi.spyOn(api, 'request')
    const user = userEvent.setup()
    const dialog = await openDialog(user)
    await user.selectOptions(await within(dialog).findByTestId('seed-cast-select'), cast.id)
    await within(dialog).findByTestId('seed-preview-summary')
    await user.click(within(dialog).getByTestId('seed-submit'))
    await within(dialog).findByTestId('seed-result-summary')
    const seedCall = post.mock.calls.find(([config]) => config.url === '/staff/personas/seed-cast')
    expect(seedCall?.[0].data).toMatchObject({ includeInAiCast: false })
    expect(steering()[0]).toMatchObject({ payload: { includeInAiCast: false } })
  })

  it('shows a lifecycle refusal verbatim (the exercise moved meanwhile) and emits nothing', async () => {
    const { cast } = await mixedCast()
    const user = userEvent.setup()
    const dialog = await openDialog(user)
    await user.selectOptions(await within(dialog).findByTestId('seed-cast-select'), cast.id)
    await within(dialog).findByTestId('seed-preview-summary')
    setMockExerciseStatus('live')
    await user.click(within(dialog).getByTestId('seed-submit'))
    expect(await within(dialog).findByText(CAST_MESSAGES.seedLifecycle)).toBeInTheDocument()
    expect(within(dialog).queryByTestId('seed-result')).not.toBeInTheDocument()
    expect(steering()).toHaveLength(0)
    expect(within(dialog).getByTestId('seed-error')).toHaveFocus()
    expect(within(dialog).getByTestId('seed-submit')).toBeEnabled()
  })

  it('shows the archived-cast refusal verbatim when the cast was archived after it was picked', async () => {
    const { cast } = await mixedCast()
    const user = userEvent.setup()
    const dialog = await openDialog(user)
    await user.selectOptions(await within(dialog).findByTestId('seed-cast-select'), cast.id)
    await within(dialog).findByTestId('seed-preview-summary')
    await archiveCast(cast.id)
    await user.click(within(dialog).getByTestId('seed-submit'))
    expect(await within(dialog).findByText(CAST_MESSAGES.seedArchivedCast)).toBeInTheDocument()
    expect(steering()).toHaveLength(0)
  })
})
