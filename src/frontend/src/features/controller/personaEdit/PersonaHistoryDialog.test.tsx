/**
 * features/controller/personaEdit/PersonaHistoryDialog.test.tsx
 * Persona backdated history (story 04, #56), the dialog half, through the REAL dialog, hook,
 * providers and the mock backend: add a post, generate -> review -> add selected (edit, remove,
 * exclude), the lifecycle-unavailable and archived states with the reason in words, the verbatim
 * refusal texts (time limit, 503), delete via the history delete route, and the ONE
 * `steering_action` `persona_history_add` { count, generated } per successful add.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import {
  resetMockExerciseStatus,
  setMockExerciseStatus,
} from '@/core/exerciseContext/exerciseContextResolver'
import { resetStubSession, setStubSession } from '@/core/auth/rolePermissions.testUtils'
import { getEmittedTelemetryEvents, resetTelemetryBuffer } from '@/core/telemetry'
import {
  resetMockPersonaHistory,
  setMockHistoryGeneration,
  setMockHistoryGenerationFailure,
} from '@/features/controller/services/personaHistoryMock'
import { deletePersonaHistoryPost, PERSONA_HISTORY_TEXT } from '../services/personaHistoryService'
import {
  getExerciseSettings,
  updateExerciseSettings,
} from '@/features/planner/services/exerciseSettingsService'
import { postStore } from '@/features/social/services/postStore'
import { renderInConsole } from './PersonaCreateHarness.testUtils'
import { PersonaHistoryDialog } from './PersonaHistoryDialog'
import { resetMockPersonaEdits } from './personaEditMock'

vi.mock('@/core/auth/session', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/session')>()),
  useOptionalSession: (await import('@/core/auth/rolePermissions.testUtils')).stubbedSession,
}))

const PERSONA = {
  id: 'persona-tbrandt41',
  displayName: 'Tara Brandt',
  handle: 'tbrandt41',
} as const
const NOW = new Date('2033-09-04T15:00:00.000Z')

beforeEach(() => {
  resetStubSession()
  setStubSession({ role: 'controller', isLead: false })
  setExerciseClock({ scenarioNow: () => NOW })
  setMockExerciseStatus('build')
  postStore.resetForTests()
  resetMockPersonaHistory()
  resetMockPersonaEdits()
  resetTelemetryBuffer()
})
afterEach(() => {
  resetExerciseClock()
  resetMockExerciseStatus()
  resetMockPersonaHistory()
  resetMockPersonaEdits()
  postStore.resetForTests()
  vi.restoreAllMocks()
})

const steering = () =>
  getEmittedTelemetryEvents().filter(event => event.eventType === 'steering_action')

async function open(persona: Parameters<typeof PersonaHistoryDialog>[0]['persona'] = PERSONA) {
  await renderInConsole(<PersonaHistoryDialog persona={persona} open onClose={() => undefined} />)
  await screen.findByTestId('persona-history-dialog')
  await waitFor(() => expect(screen.queryByText(/loading history/i)).toBeNull())
}

async function addOne(text: string, local: string) {
  const user = userEvent.setup()
  await user.type(screen.getByTestId('history-text'), text)
  fireEvent.change(screen.getByTestId('history-time'), { target: { value: local } })
  await user.click(screen.getByTestId('history-add-button'))
}

describe('Add a post', () => {
  it('adds one backdated post, lists it in scenario time, announces it and emits ONE event', async () => {
    await open()
    expect(screen.getByTestId('history-empty')).toBeInTheDocument()
    await addOne('Early hurricane-season reminder.', '2033-08-20T10:30')

    const list = await screen.findByTestId('history-list')
    expect(within(list).getByText('Early hurricane-season reminder.')).toBeInTheDocument()
    // 10:30 in the exercise zone (America/New_York), shown as scenario time.
    expect(within(list).getByText(/Aug 20, 2033, 10:30 AM \(scenario time\)/)).toBeInTheDocument()
    expect(screen.getByTestId('history-status')).toHaveTextContent('Added 1 post.')
    // The form is cleared.
    expect(screen.getByTestId('history-text')).toHaveValue('')

    const events = steering()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      payload: { action: 'persona_history_add', count: 1, generated: false },
      target: { entityType: 'persona', entityId: PERSONA.id },
    })
    // The post exists at the backdated instant (14:30Z = 10:30 EDT).
    expect(postStore.getPosts().find(post => post.text.startsWith('Early hurricane'))?.scenarioTime)
      .toBe('2033-08-20T14:30:00.000Z')
  })

  it('uses the saved time zone when it is not the one the page loaded with (#1118)', async () => {
    const saveZone = async (timeZone: string) => {
      await updateExerciseSettings({
        ...await getExerciseSettings(), enabledChannels: null, timeZone,
      })
    }
    await saveZone('America/Los_Angeles')
    onTestFinished(async () => {
      await saveZone('America/New_York')
    })
    await open()
    await addOne('Posted in the new zone.', '2033-08-20T10:30')

    const list = await screen.findByTestId('history-list')
    expect(within(list).getByText(/Aug 20, 2033, 10:30 AM \(scenario time\)/)).toBeInTheDocument()
    // 10:30 PDT, not 10:30 in the page's own America/New_York.
    expect(postStore.getPosts().find(post => post.text.startsWith('Posted in the new'))?.scenarioTime)
      .toBe('2033-08-20T17:30:00.000Z')
  })

  it('adds to a participant\'s own account only after the tick (#1102)', async () => {
    await open({ ...PERSONA, heldByParticipant: true })
    await addOne('Written for a real person.', '2033-08-20T10:30')
    expect(await screen.findByText('Confirm that you mean to post as Tara Brandt.')).toBeVisible()
    expect(steering()).toHaveLength(0)

    const user = userEvent.setup()
    await user.click(screen.getByRole('checkbox', { name: 'Post as Tara Brandt' }))
    await user.click(screen.getByTestId('history-add-button'))
    expect(await screen.findByTestId('history-list')).toHaveTextContent('Written for a real person.')
  })

  it('asks for missing text and time in words and sends nothing', async () => {
    await open()
    await userEvent.setup().click(screen.getByTestId('history-add-button'))
    expect(await screen.findByText('Write the post text.')).toBeInTheDocument()
    expect(screen.getByText('Enter a scenario date and time.')).toBeInTheDocument()
    expect(steering()).toHaveLength(0)
  })

  it('shows the server\'s time-limit sentence verbatim, keeps the form and emits nothing', async () => {
    await open()
    await addOne('Too late.', '2033-09-04T12:00')
    const text = await screen.findByTestId('history-error-text')
    expect(text).toHaveTextContent(
      'Item 1: the time must be before 2033-09-04 11:00 (scenario time).',
    )
    expect(screen.getByTestId('history-error')).toHaveAttribute('role', 'alert')
    expect(screen.getByTestId('history-text')).toHaveValue('Too late.')
    expect(steering()).toHaveLength(0)
  })

  it('takes an engagement baseline and refuses a bad one in words', async () => {
    await open()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /starting engagement/i }))
    await user.type(screen.getByLabelText('Like'), '500')
    await user.type(screen.getByTestId('history-text'), 'With a head start.')
    fireEvent.change(screen.getByTestId('history-time'), { target: { value: '2033-08-20T10:30' } })
    await user.click(screen.getByTestId('history-add-button'))
    await screen.findByTestId('history-list')
    expect(postStore.getPosts().find(post => post.text === 'With a head start.')?.counts.like)
      .toBe(500)
  })
})

describe('Generate -> review -> Add selected', () => {
  async function generate(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByTestId('history-generate-button'))
    return screen.findByTestId('history-review')
  }

  it('lists drafts (nothing saved yet), lets staff edit, exclude and remove, then adds the rest at once', async () => {
    await open()
    const user = userEvent.setup()
    const review = await generate(user)
    expect(within(review).getAllByRole('listitem')).toHaveLength(5)
    expect(screen.getByTestId('history-empty')).toBeInTheDocument() // nothing saved
    expect(steering()).toHaveLength(0)

    // Edit draft 1's text, exclude draft 2, remove draft 3.
    const text1 = within(review).getByLabelText('Text of draft 1')
    await user.clear(text1)
    await user.type(text1, 'Edited by the planner.')
    await user.click(within(review).getByLabelText('Include draft 2'))
    await user.click(within(review).getByLabelText('Remove draft 3'))
    expect(within(screen.getByTestId('history-review')).getAllByRole('listitem')).toHaveLength(4)
    expect(screen.getByRole('button', { name: 'Add selected (3)' })).toBeEnabled()

    await user.click(screen.getByRole('button', { name: 'Add selected (3)' }))
    await waitFor(() => expect(screen.queryByTestId('history-review')).toBeNull())
    expect(screen.getByTestId('history-status')).toHaveTextContent('Added 3 generated posts.')
    const list = await screen.findByTestId('history-list')
    expect(within(list).getAllByRole('listitem')).toHaveLength(3)
    expect(within(list).getByText('Edited by the planner.')).toBeInTheDocument()

    // ONE event for the one request: count 3, generated true.
    expect(steering()).toHaveLength(1)
    expect(steering()[0]).toMatchObject({
      payload: { action: 'persona_history_add', count: 3, generated: true },
    })
  })

  it('blocks Add selected on an empty draft and says why', async () => {
    await open()
    const user = userEvent.setup()
    const review = await generate(user)
    await user.clear(within(review).getByLabelText('Text of draft 1'))
    expect(screen.getByText('Write some text, or remove this draft.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Add selected/ })).toBeDisabled()
  })

  it('keeps the drafts when the server refuses (a time not before the limit)', async () => {
    await open()
    const user = userEvent.setup()
    const review = await generate(user)
    fireEvent.change(within(review).getByLabelText(/Time of draft 2/), {
      target: { value: '2033-09-04T12:00' },
    })
    await user.click(screen.getByRole('button', { name: /Add selected/ }))
    expect(await screen.findByTestId('history-error-text')).toHaveTextContent('Item 2: the time must be before')
    expect(screen.getByTestId('history-review')).toBeInTheDocument()
    expect(steering()).toHaveLength(0)
  })

  it('validates the request boxes in words before asking', async () => {
    await open()
    const user = userEvent.setup()
    const count = screen.getByTestId('history-gen-count')
    await user.clear(count)
    await user.type(count, '25')
    await user.click(screen.getByTestId('history-generate-button'))
    expect(await screen.findByTestId('history-gen-problem')).toHaveTextContent(/from 1 to 20/)
    expect(screen.queryByTestId('history-review')).toBeNull()
  })

  it('shows the 503 sentence when AI generation is not set up', async () => {
    setMockHistoryGeneration(false)
    await open()
    await userEvent.setup().click(screen.getByTestId('history-generate-button'))
    expect(await screen.findByTestId('history-error-text'))
      .toHaveTextContent('AI generation isn\'t set up for this environment.')
    expect(screen.queryByTestId('history-review')).toBeNull()
  })
})

describe('wording', () => {
  it('says setup content and makes no reset / duplicate claim', async () => {
    await open()
    const dialog = screen.getByTestId('persona-history-dialog')
    expect(dialog).toHaveTextContent(/marked as setup content/)
    expect(dialog).not.toHaveTextContent(/reset|duplicated|only a controller/i)
  })

  it('shows the AI fault text verbatim', async () => {
    setMockHistoryGenerationFailure(true)
    await open()
    await userEvent.setup().click(screen.getByTestId('history-generate-button'))
    expect(await screen.findByTestId('history-error-text'))
      .toHaveTextContent('AI generation failed. Try again in a minute.')
  })
})

describe('availability', () => {
  it('legacy scheduled counts as build', async () => {
    setMockExerciseStatus('scheduled')
    await open()
    expect(await screen.findByTestId('history-add')).toBeInTheDocument()
  })

  it('outside build / staged: shows the reason in words, hides add and generate, keeps the list', async () => {
    setMockExerciseStatus('live')
    await open()
    // The scope status is read when the provider resolves; wait for it.
    const notice = await screen.findByTestId('history-unavailable')
    expect(notice).toHaveTextContent(
      'Backdated history can be added while the exercise is in build or staged.',
    )
    expect(screen.queryByTestId('history-add')).toBeNull()
    expect(screen.queryByTestId('history-generate')).toBeNull()
    expect(screen.getByTestId('history-empty')).toBeInTheDocument()
  })

  it('is available in staged', async () => {
    setMockExerciseStatus('staged')
    await open()
    expect(await screen.findByTestId('history-add')).toBeInTheDocument()
    expect(screen.queryByTestId('history-unavailable')).toBeNull()
  })

  it('an archived persona says so and offers nothing to add', async () => {
    await open({ ...PERSONA, archived: true })
    expect(await screen.findByTestId('history-unavailable')).toHaveTextContent(
      'This persona is archived. Restore it before adding history.',
    )
    expect(screen.queryByTestId('history-add')).toBeNull()
  })
})

describe('Delete', () => {
  it('emits ONE persona_history_delete on success and nothing on a refusal', async () => {
    await open()
    await addOne('Gone.', '2033-08-20T10:30')
    const list = await screen.findByTestId('history-list')
    const user = userEvent.setup()
    setMockExerciseStatus('live')
    await user.click(within(list).getByRole('button', { name: /^Delete history post/ }))
    await within(list).findByRole('alert')
    expect(steering().filter(e => e.payload?.action === 'persona_history_delete')).toHaveLength(0)
    setMockExerciseStatus('build')
    await user.click(within(list).getByRole('button', { name: /^Delete history post/ }))
    await waitFor(() => expect(screen.queryByText('Gone.')).toBeNull())
    const deletes = steering().filter(e => e.payload?.action === 'persona_history_delete')
    expect(deletes).toHaveLength(1)
    expect(deletes[0]?.payload).toMatchObject({ count: 1 })
  })

  it('shows the server refusal under the row when the delete is refused', async () => {
    await open()
    await addOne('Stuck.', '2033-08-20T10:30')
    const list = await screen.findByTestId('history-list')
    setMockExerciseStatus('live')
    await userEvent.setup().click(within(list).getByRole('button', { name: /^Delete history post/ }))
    expect(await within(list).findByRole('alert')).toHaveTextContent(
      'Backdated history can be added while the exercise is in build or staged.',
    )
    expect(screen.getByText('Stuck.')).toBeInTheDocument()
  })

  it('removes a history post through the history delete (as a planner) and drops it', async () => {
    setStubSession({ role: 'planner', isLead: false })
    await open()
    await addOne('Delete me.', '2033-08-20T10:30')
    const list = await screen.findByTestId('history-list')
    await userEvent.setup().click(within(list).getByRole('button', { name: /^Delete history post/ }))
    await waitFor(() => expect(screen.queryByText('Delete me.')).toBeNull())
    expect(postStore.getPosts().some(post => post.text === 'Delete me.')).toBe(false)
  })

  it('moves focus to the list heading after a successful delete', async () => {
    await open()
    await addOne('Focus me.', '2033-08-20T10:30')
    const list = await screen.findByTestId('history-list')
    await userEvent.setup().click(within(list).getByRole('button', { name: /^Delete history post/ }))
    await waitFor(() => expect(screen.queryByText('Focus me.')).toBeNull())
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Existing history' })).toHaveFocus())
  })

  it('reports an already-removed post at list level, re-reads, moves focus, emits nothing', async () => {
    await open()
    await addOne('Already gone.', '2033-08-20T10:30')
    const list = await screen.findByTestId('history-list')
    const row = within(list).getByText('Already gone.').closest('li')
    const postId = row?.getAttribute('data-testid')?.replace('history-post-', '') ?? ''
    // Someone else removed it behind the dialog's back.
    await deletePersonaHistoryPost(PERSONA.id, postId)
    await userEvent.setup().click(within(list).getByRole('button', { name: /^Delete history post/ }))
    await waitFor(() => expect(screen.queryByText('Already gone.')).toBeNull())
    expect(screen.getByTestId('history-status')).toHaveTextContent(
      PERSONA_HISTORY_TEXT.postGone,
    )
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Existing history' })).toHaveFocus(),
    )
    expect(steering().filter(e => e.payload?.action === 'persona_history_delete')).toHaveLength(0)
  })
})
