/**
 * features/exerciseLifecycleAdmin/components/ExerciseRowActions.test.tsx
 * ---------------------------------------------------------------------------
 * demo-feedback story 22 (DF-35): the org exercise table's row actions, driven
 * through the real `ExerciseManagementPage` with the SERVICE mocked (the real
 * error class kept via `importOriginal`), so each state can be dictated.
 *
 * Covered: Rename on every row and its COBRA dialog (submit, server 400 kept in
 * the dialog, the table re-reads on success); Archive only on a completed row,
 * behind a confirm, and on every other live state disabled with the VISIBLE
 * text "End the exercise first"; an archived row reads "Archived" in words,
 * has no Archive button and sorts last; after a successful archive, keyboard
 * focus lands on the row's surviving Rename button; archiving the ACTIVE
 * exercise re-resolves the scope (the header's status). The evaluator case (no
 * actions at all) lives with the route gate in `orgAdminSurfaceFamily.test.tsx`;
 * the real header and settings round trips live in
 * `activeExerciseRowActions.test.tsx`.
 */
import type { ReactNode } from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '@mui/material/styles'
import { toast } from 'react-toastify'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cobraTheme } from '@/theme/cobraTheme'
import { ExerciseManagementPage } from '../pages/ExerciseManagementPage'
import {
  OrgExerciseError,
  archiveOrgExercise,
  unarchiveOrgExercise,
  deleteOrgExercise,
  duplicateOrgExercise,
  previewOrgExerciseReset,
  resetOrgExercise,
  getOrgExercises,
  renameOrgExercise,
} from '../services/orgExercisesService'
import type { OrgExercise } from '../types'
import { sortArchivedLast } from './exerciseRowStatus'
import { resetStubSession, setStubSession } from '@/core/auth/rolePermissions.testUtils'
import { getStaffAssignments } from '@/features/staff/services/staffAssignmentsService'
import {
  changeStaffRole,
  getStaffRoster,
  grantStaffRole,
  StaffAssignmentError,
} from '@/features/planner/services/staffAssignmentService'

vi.mock('@/features/staff/services/staffAssignmentsService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/staff/services/staffAssignmentsService')>()),
  getStaffAssignments: vi.fn(),
}))
vi.mock('@/features/planner/services/staffAssignmentService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/planner/services/staffAssignmentService')>()),
  changeStaffRole: vi.fn(),
  getStaffRoster: vi.fn(),
  grantStaffRole: vi.fn(),
}))

// Story 17: role-gated controls read the session; stand in the session this suite signs in as.
vi.mock('@/core/auth/session', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/session')>()),
  useOptionalSession: (await import('@/core/auth/rolePermissions.testUtils')).stubbedSession,
}))

vi.mock('../services/orgExercisesService', async importOriginal => {
  const actual = await importOriginal<typeof import('../services/orgExercisesService')>()
  return {
    ...actual,
    getOrgExercises: vi.fn(),
    createOrgExercise: vi.fn(),
    renameOrgExercise: vi.fn(),
    archiveOrgExercise: vi.fn(),
    unarchiveOrgExercise: vi.fn(),
    deleteOrgExercise: vi.fn(),
    duplicateOrgExercise: vi.fn(),
    previewOrgExerciseReset: vi.fn(),
    resetOrgExercise: vi.fn(),
  }
})

// The real app mounts exactly one ExerciseContextProvider at the root; here the scope is
// dictated so the hooks' "is this the active exercise" branch can be driven. `active.id`
// is the active exercise (reset to LIVE before each test).
const { refreshScope, active } = vi.hoisted(() => ({
  refreshScope: vi.fn<() => Promise<unknown>>(),
  active: { id: 'ex-l' },
}))
vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  const { withExerciseScope } = await import('@/core/exerciseContext/mockScope.testUtils')
  return withExerciseScope({
    ...actual,
    useExerciseContext: () => ({
      exerciseId: active.id,
      exerciseName: 'Active Exercise',
      timeZone: 'UTC',
      status: 'live',
    }),
    useExerciseScopeRefresh: () => refreshScope,
  })
})

const mockList = vi.mocked(getOrgExercises)
const mockRename = vi.mocked(renameOrgExercise)
const mockArchive = vi.mocked(archiveOrgExercise)
const mockRestore = vi.mocked(unarchiveOrgExercise)
const mockDuplicate = vi.mocked(duplicateOrgExercise)
const mockDelete = vi.mocked(deleteOrgExercise)
const mockPreview = vi.mocked(previewOrgExerciseReset)
const mockReset = vi.mocked(resetOrgExercise)

const ARCHIVED: OrgExercise = { exerciseId: 'ex-a', name: 'Alpha Old Run', status: 'archived' }
const COMPLETED: OrgExercise = { exerciseId: 'ex-c', name: 'Coastal Surge', status: 'completed' }
const LIVE: OrgExercise = { exerciseId: 'ex-l', name: 'Harbor Live', status: 'live' }
const BUILD: OrgExercise = {
  exerciseId: 'ex-b', name: 'Zulu Build', status: 'build', hasRun: false,
}

/** Server order (by name): the archived row first, so "sorted last" is the client's doing. */
const PORTFOLIO: OrgExercise[] = [ARCHIVED, COMPLETED, LIVE, BUILD]

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  })
  lastQueryClient = queryClient
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={cobraTheme}>{children}</ThemeProvider>
      </QueryClientProvider>
    )
  }
  return render(<ExerciseManagementPage />, { wrapper: Wrapper })
}

let lastQueryClient: QueryClient | undefined

function actionsOf(exerciseId: string): HTMLElement {
  return screen.getByTestId(`org-exercise-actions-${exerciseId}`)
}

beforeEach(() => {
  resetStubSession()
  setStubSession({ role: 'orgAdmin', isLead: false })
  vi.resetAllMocks()
  mockList.mockResolvedValue(PORTFOLIO)
  vi.mocked(getStaffAssignments).mockResolvedValue([])
  refreshScope.mockResolvedValue({})
  active.id = LIVE.exerciseId
})

describe('row actions follow the per-row canManage (WR-005)', () => {
  const MINE: OrgExercise = { exerciseId: 'ex-m', name: 'Mine Build', status: 'build', canManage: true }
  const THEIRS: OrgExercise = {
    exerciseId: 'ex-t',
    name: 'Theirs Build',
    status: 'build',
    canManage: false,
  }
  const UNKNOWN: OrgExercise = { exerciseId: 'ex-u', name: 'Old Backend', status: 'build' }

  it('a planner sees Rename on a canManage:true row and nothing on a false row', async () => {
    setStubSession({ role: 'planner', isLead: false })
    mockList.mockResolvedValue([MINE, THEIRS])
    renderPage()
    await screen.findByTestId('org-exercise-table')
    expect(within(actionsOf('ex-m')).getByRole('button', { name: 'Rename Mine Build' })).toBeEnabled()
    expect(within(actionsOf('ex-t')).queryByRole('button', { name: /Rename|Archive/ }))
      .not.toBeInTheDocument()
  })

  it('an org admin sees the actions on a canManage:true row', async () => {
    mockList.mockResolvedValue([MINE])
    renderPage()
    await screen.findByTestId('org-exercise-table')
    expect(within(actionsOf('ex-m')).getByRole('button', { name: 'Rename Mine Build' })).toBeEnabled()
  })

  it('a row missing the field: org admin yes, planner no', async () => {
    mockList.mockResolvedValue([UNKNOWN])
    const { unmount } = renderPage()
    await screen.findByTestId('org-exercise-table')
    expect(within(actionsOf('ex-u')).getByRole('button', { name: 'Rename Old Backend' })).toBeEnabled()
    unmount()

    setStubSession({ role: 'planner', isLead: false })
    renderPage()
    await screen.findByTestId('org-exercise-table')
    expect(within(actionsOf('ex-u')).queryByRole('button', { name: /Rename|Archive/ }))
      .not.toBeInTheDocument()
  })
})

describe('row actions per state', () => {
  it('every row offers Rename; the table has an Actions column', async () => {
    renderPage()
    const table = await screen.findByTestId('org-exercise-table')

    expect(within(table).getByRole('columnheader', { name: 'Actions' })).toBeInTheDocument()
    for (const exercise of PORTFOLIO) {
      expect(within(actionsOf(exercise.exerciseId)).getByRole('button', { name: `Rename ${exercise.name}` }))
        .toBeEnabled()
    }
  })

  it('Archive is enabled only on a completed row', async () => {
    renderPage()
    await screen.findByTestId('org-exercise-table')

    expect(within(actionsOf(COMPLETED.exerciseId)).getByRole('button', { name: `Archive ${COMPLETED.name}` }))
      .toBeEnabled()
    expect(screen.queryByTestId(`org-exercise-archive-reason-${COMPLETED.exerciseId}`)).not.toBeInTheDocument()
  })

  it('other states show Archive disabled WITH the visible text "End the exercise first"', async () => {
    renderPage()
    await screen.findByTestId('org-exercise-table')

    for (const exercise of [LIVE, BUILD]) {
      const button = within(actionsOf(exercise.exerciseId)).getByRole('button', { name: `Archive ${exercise.name}` })
      expect(button).toBeDisabled()
      // Visible text, not a tooltip, and tied to the button for a screen reader.
      const reason = screen.getByTestId(`org-exercise-archive-reason-${exercise.exerciseId}`)
      expect(reason).toHaveTextContent('End the exercise first')
      expect(reason).toBeVisible()
      expect(button).toHaveAttribute('aria-describedby', reason.id)
    }
  })

  it('an archived row reads "Archived" in words, has no Archive action, and sorts last', async () => {
    renderPage()
    const table = await screen.findByTestId('org-exercise-table')

    const archivedRow = screen.getByTestId(`org-exercise-row-${ARCHIVED.exerciseId}`)
    expect(within(archivedRow).getByText('Archived')).toBeInTheDocument()
    expect(within(actionsOf(ARCHIVED.exerciseId)).queryByRole('button', { name: /Archive/ }))
      .not.toBeInTheDocument()

    const bodyRows = within(table).getAllByRole('row').slice(1)
    expect(bodyRows.at(-1)).toBe(archivedRow)
    expect(bodyRows.map(row => row.getAttribute('data-testid'))).toEqual([
      `org-exercise-row-${COMPLETED.exerciseId}`,
      `org-exercise-row-${LIVE.exerciseId}`,
      `org-exercise-row-${BUILD.exerciseId}`,
      `org-exercise-row-${ARCHIVED.exerciseId}`,
    ])
  })

  it('sortArchivedLast is a stable partition', () => {
    const second: OrgExercise = { exerciseId: 'ex-a2', name: 'Beta Old', status: 'archived' }
    expect(sortArchivedLast([ARCHIVED, LIVE, second, BUILD]).map(e => e.exerciseId))
      .toEqual(['ex-l', 'ex-b', 'ex-a', 'ex-a2'])
  })
})

describe('the Delete dialog (#581)', () => {
  async function openDelete(user: ReturnType<typeof userEvent.setup>) {
    renderPage()
    await screen.findByTestId('org-exercise-table')
    await user.click(screen.getByRole('button', { name: `Delete ${BUILD.name}` }))
    return screen.findByTestId('delete-exercise-dialog')
  }

  it('is offered on a Build row only, to an org admin and a planner who manages it', async () => {
    const mine: OrgExercise = { ...BUILD, canManage: true }
    const theirs: OrgExercise = { ...BUILD, exerciseId: 'ex-t', name: 'Theirs', canManage: false }
    mockList.mockResolvedValue([ARCHIVED, COMPLETED, LIVE, mine, theirs])
    setStubSession({ role: 'planner', isLead: false })
    renderPage()
    await screen.findByTestId('org-exercise-table')

    expect(screen.getAllByRole('button', { name: /^Delete / }).map(b => b.getAttribute('aria-label')))
      .toEqual([`Delete ${BUILD.name}`])
  })

  it('is absent for a controller', async () => {
    mockList.mockResolvedValue([{ ...BUILD, canManage: true }])
    setStubSession({ role: 'controller', isLead: true })
    renderPage()
    await screen.findByTestId('org-exercise-table')
    expect(screen.queryByRole('button', { name: /^Delete / })).not.toBeInTheDocument()
  })

  it('needs the exact name, then deletes, drops the row and moves focus to the table', async () => {
    const user = userEvent.setup()
    mockDelete.mockResolvedValue(undefined)
    const dialog = await openDelete(user)
    const confirm = within(dialog).getByTestId('delete-exercise-confirm')
    const input = within(dialog).getByTestId('delete-exercise-input')

    expect(confirm).toBeDisabled()
    await user.type(input, 'zulu build')
    expect(confirm).toBeDisabled()
    await user.clear(input)
    await user.type(input, BUILD.name)

    mockList.mockResolvedValue([ARCHIVED, COMPLETED, LIVE])
    await user.click(confirm)

    await waitFor(() => {
      expect(screen.queryByTestId('delete-exercise-dialog')).not.toBeInTheDocument()
    })
    expect(mockDelete).toHaveBeenCalledWith(BUILD.exerciseId, BUILD.name)
    expect(screen.queryByTestId(`org-exercise-row-${BUILD.exerciseId}`)).not.toBeInTheDocument()
    await waitFor(() => {
      expect(screen.getByRole('group', { name: 'Exercises table' })).toHaveFocus()
    })
  })

  it('deleting the only exercise, by keyboard, moves focus to the list heading', async () => {
    const user = userEvent.setup()
    mockDelete.mockResolvedValue(undefined)
    mockList.mockResolvedValue([BUILD])
    renderPage()
    await screen.findByTestId('org-exercise-table')
    screen.getByRole('button', { name: `Delete ${BUILD.name}` }).focus()
    await user.keyboard('{Enter}')
    await screen.findByTestId('delete-exercise-dialog')
    mockList.mockResolvedValue([])
    await user.keyboard(`${BUILD.name}{Enter}`)

    expect(await screen.findByTestId('org-exercises-empty')).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /exercises$/, level: 2 })).toHaveFocus()
    })
  })

  it('says so on the page when someone else deleted it first', async () => {
    const user = userEvent.setup()
    const toastError = vi.spyOn(toast, 'error')
    mockDelete.mockRejectedValue(new OrgExerciseError('Not found', { status: 404 }))
    const dialog = await openDelete(user)
    await user.type(within(dialog).getByTestId('delete-exercise-input'), BUILD.name)
    mockList.mockResolvedValue([LIVE])
    await user.click(within(dialog).getByTestId('delete-exercise-confirm'))

    await waitFor(() => {
      expect(screen.queryByTestId('delete-exercise-dialog')).not.toBeInTheDocument()
    })
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining('It is already gone, or you are no longer its planner'))
    await waitFor(() => {
      expect(screen.getByRole('group', { name: 'Exercises table' })).toHaveFocus()
    })
  })

  it('keeps focus in the row when a refusal takes the Delete button away', async () => {
    const user = userEvent.setup()
    mockDelete.mockRejectedValue(
      new OrgExerciseError('Conflict', { status: 409, reason: 'not-deletable' }),
    )
    const dialog = await openDelete(user)
    await user.type(within(dialog).getByTestId('delete-exercise-input'), BUILD.name)
    mockList.mockResolvedValue([{ ...BUILD, status: 'staged' }])
    await user.click(within(dialog).getByTestId('delete-exercise-confirm'))
    await within(dialog).findByRole('alert')
    await user.keyboard('{Escape}')

    await waitFor(() => {
      expect(screen.getByRole('button', { name: `Rename ${BUILD.name}` })).toHaveFocus()
    })
  })

  it('is not offered when an older server does not say whether it ran', async () => {
    mockList.mockResolvedValue([{ exerciseId: 'ex-o', name: 'Older', status: 'build' }])
    renderPage()
    await screen.findByTestId('org-exercise-table')
    expect(screen.queryByRole('button', { name: /^Delete / })).not.toBeInTheDocument()
  })

  it('a Build exercise that has run is archived, not deleted', async () => {
    mockList.mockResolvedValue([{ ...BUILD, hasRun: true }])
    renderPage()
    await screen.findByTestId('org-exercise-table')
    expect(screen.queryByRole('button', { name: /^Delete / })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: `Archive ${BUILD.name}` })).toBeEnabled()
  })

  it.each([
    ['not-deletable', 'archive it instead'],
    ['signed-in-to-it', 'Switch to another exercise first'],
  ])('a 409 %s keeps the dialog open and says what to do', async (reason, words) => {
    const user = userEvent.setup()
    mockDelete.mockRejectedValue(new OrgExerciseError('Conflict', { status: 409, reason }))
    const dialog = await openDelete(user)
    await user.type(within(dialog).getByTestId('delete-exercise-input'), BUILD.name)
    await user.click(within(dialog).getByTestId('delete-exercise-confirm'))

    const alert = await within(dialog).findByRole('alert')
    expect(alert).toHaveTextContent('The exercise was not deleted.')
    expect(alert).toHaveTextContent(words)
  })
})

describe('the Reset dialog (#580)', () => {
  const REMOVED = {
    posts: 40, messages: 1, stories: 2, files: 5, repliesToFix: 1, participantsKept: 12,
    evaluatorNotes: 3,
  }

  async function openReset(user: ReturnType<typeof userEvent.setup>) {
    renderPage()
    await screen.findByTestId('org-exercise-table')
    await user.click(screen.getByRole('button', { name: `Reset ${COMPLETED.name}` }))
    return screen.findByTestId('reset-exercise-dialog')
  }

  beforeEach(() => {
    mockPreview.mockResolvedValue({ exercise: COMPLETED, removed: REMOVED })
  })

  it('is offered on staged and completed rows, to an org admin and a planner of it', async () => {
    const staged: OrgExercise = { exerciseId: 'ex-s', name: 'Staged', status: 'staged', canManage: true }
    mockList.mockResolvedValue([ARCHIVED, COMPLETED, LIVE, BUILD, staged]
      .map(row => ({ ...row, canManage: row !== COMPLETED })))
    setStubSession({ role: 'planner', isLead: false })
    renderPage()
    await screen.findByTestId('org-exercise-table')
    expect(screen.getAllByRole('button', { name: /^Reset / }).map(b => b.getAttribute('aria-label')))
      .toEqual(['Reset Staged'])
  })

  it('is absent for a controller', async () => {
    mockList.mockResolvedValue([{ ...COMPLETED, canManage: true }])
    setStubSession({ role: 'controller', isLead: true })
    renderPage()
    await screen.findByTestId('org-exercise-table')
    expect(screen.queryByRole('button', { name: /^Reset / })).not.toBeInTheDocument()
  })

  it('counts first, needs the exact name, then says what went and hands focus back', async () => {
    const user = userEvent.setup()
    const after: OrgExercise = { ...COMPLETED, status: 'build', hasRun: true }
    mockReset.mockResolvedValue({ exercise: after, removed: REMOVED })
    const dialog = await openReset(user)
    await waitFor(() => {
      expect(within(dialog).getByTestId('reset-exercise-preview'))
        .toHaveTextContent('40 posts, 1 direct message, 2 stories, 5 participant uploads and 3 evaluator notes.')
    })
    expect(dialog).toHaveTextContent('To keep this run, cancel and select Duplicate instead.')

    const confirm = within(dialog).getByTestId('reset-exercise-confirm')
    await user.type(within(dialog).getByTestId('reset-exercise-input'), 'coastal surge')
    expect(confirm).toBeDisabled()
    await user.clear(within(dialog).getByTestId('reset-exercise-input'))
    await user.type(within(dialog).getByTestId('reset-exercise-input'), COMPLETED.name)
    mockList.mockResolvedValue([ARCHIVED, after, LIVE, BUILD])
    await user.click(confirm)

    expect(await within(dialog).findByTestId('reset-exercise-done')).toHaveTextContent('is back in Build')
    expect(dialog).toHaveTextContent('1 run sheet reply answered')
    expect(mockReset).toHaveBeenCalledWith(COMPLETED.exerciseId, COMPLETED.name)
    await user.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: `Rename ${COMPLETED.name}` })).toHaveFocus()
    })
    expect(screen.queryByRole('button', { name: `Reset ${COMPLETED.name}` })).not.toBeInTheDocument()
  })

  it('re-resolves the scope when the exercise is the active one', async () => {
    const user = userEvent.setup()
    active.id = COMPLETED.exerciseId
    mockReset.mockResolvedValue({ exercise: { ...COMPLETED, status: 'build' }, removed: REMOVED })
    const dialog = await openReset(user)
    await user.type(within(dialog).getByTestId('reset-exercise-input'), COMPLETED.name)
    await user.click(within(dialog).getByTestId('reset-exercise-confirm'))
    await within(dialog).findByTestId('reset-exercise-done')
    expect(refreshScope).toHaveBeenCalledTimes(1)
  })

  it('still works when the count fails, and a refusal stays in the dialog', async () => {
    const user = userEvent.setup()
    mockPreview.mockRejectedValue(new OrgExerciseError('Failed'))
    mockReset.mockRejectedValue(
      new OrgExerciseError('Conflict', { status: 409, reason: 'not-resettable' }),
    )
    const dialog = await openReset(user)
    await waitFor(() => {
      expect(within(dialog).getByTestId('reset-exercise-preview')).toHaveTextContent('could not be counted')
    })
    await user.type(within(dialog).getByTestId('reset-exercise-input'), COMPLETED.name)
    await user.click(within(dialog).getByTestId('reset-exercise-confirm'))
    expect(await within(dialog).findByRole('alert'))
      .toHaveTextContent('The exercise was not reset. Only an exercise that is staged or has ended')
    expect(within(dialog).getByTestId('reset-exercise-input')).toHaveAccessibleDescription(
      /Type the exercise’s name to confirm.*The exercise was not reset/,
    )
  })

  it.each([
    [{ status: 409, reason: 'busy' }, 'Nothing was removed. Try again in a minute.'],
    [{}, 'The server did not confirm the reset. The exercise may or may not have been reset.'],
    [{ status: 504 }, 'The server did not confirm the reset.'],
  ])('says what is known after a failure (%o)', async (details, text) => {
    const user = userEvent.setup()
    mockPreview.mockResolvedValue({ exercise: COMPLETED, removed: REMOVED })
    mockReset.mockRejectedValue(new OrgExerciseError('Failed', details))
    const dialog = await openReset(user)
    await user.type(within(dialog).getByTestId('reset-exercise-input'), COMPLETED.name)
    await user.click(within(dialog).getByTestId('reset-exercise-confirm'))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(text)
  })
})

describe('the Duplicate dialog (#76)', () => {
  const COPY: OrgExercise = { exerciseId: 'ex-n', name: 'Spring run', status: 'build' }
  const COPIED = {
    personas: 12, posts: 1, stories: 3, runSheetItems: 20, runSheetItemsLeftOut: 0, repliesToFix: 0, filesMissing: 0,
  }

  async function openDuplicate(user: ReturnType<typeof userEvent.setup>) {
    renderPage()
    await screen.findByTestId('org-exercise-table')
    await user.click(screen.getByRole('button', { name: `Duplicate ${COMPLETED.name}` }))
    return screen.findByTestId('duplicate-exercise-dialog')
  }

  it('is offered in every state, and not to a controller', async () => {
    const { unmount } = renderPage()
    await screen.findByTestId('org-exercise-table')
    expect(screen.getAllByRole('button', { name: /^Duplicate / })).toHaveLength(PORTFOLIO.length)
    unmount()

    mockList.mockResolvedValue(PORTFOLIO.map(row => ({ ...row, canManage: true })))
    setStubSession({ role: 'controller', isLead: true })
    renderPage()
    await screen.findByTestId('org-exercise-table')
    expect(screen.queryByRole('button', { name: /^Duplicate / })).not.toBeInTheDocument()
  })

  it('suggests a name, copies, lists the new row and says what the copy holds', async () => {
    const user = userEvent.setup()
    mockDuplicate.mockResolvedValue({ exercise: COPY, copied: COPIED })
    const dialog = await openDuplicate(user)
    const input = within(dialog).getByRole('textbox', { name: /Name of the new exercise/ })
    expect(input).toHaveValue(`Copy of ${COMPLETED.name}`)
    await user.clear(input)
    expect(within(dialog).getByTestId('duplicate-exercise-confirm')).toBeDisabled()
    await user.type(input, ' Spring run ')

    mockList.mockResolvedValue([...PORTFOLIO, COPY])
    await user.click(within(dialog).getByTestId('duplicate-exercise-confirm'))

    const done = await within(dialog).findByTestId('duplicate-exercise-done')
    expect(mockDuplicate).toHaveBeenCalledWith(COMPLETED.exerciseId, 'Spring run')
    expect(done).toHaveTextContent('12 personas, 1 opening post, 3 stories and 20 run sheet items')
    expect(within(dialog).queryByRole('list')).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus()
    expect(await screen.findByTestId('org-exercise-row-ex-n')).toBeInTheDocument()
  })

  it('lists what has to be checked in the copy', async () => {
    const user = userEvent.setup()
    mockDuplicate.mockResolvedValue({
      exercise: COPY,
      copied: { ...COPIED, runSheetItemsLeftOut: 1, repliesToFix: 2, filesMissing: 3 },
    })
    const dialog = await openDuplicate(user)
    await user.click(within(dialog).getByTestId('duplicate-exercise-confirm'))

    const lines = (await within(dialog).findAllByRole('listitem')).map(line => line.textContent)
    expect(lines).toEqual([
      expect.stringContaining('1 run sheet item was left out'),
      expect.stringContaining('2 run sheet replies'),
      expect.stringContaining('3 pictures or files could not be copied'),
    ])
  })

  it('keeps the name and says so when the copy is refused, and re-reads the list', async () => {
    const user = userEvent.setup()
    mockDuplicate.mockRejectedValue(new OrgExerciseError('Failed'))
    const dialog = await openDuplicate(user)
    const reads = mockList.mock.calls.length
    await user.click(within(dialog).getByTestId('duplicate-exercise-confirm'))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The exercise was not duplicated.')
    expect(within(dialog).getByTestId('duplicate-exercise-input')).toHaveValue(`Copy of ${COMPLETED.name}`)
    expect(mockList.mock.calls.length).toBeGreaterThan(reads)
  })
})

describe('the Rename dialog', () => {
  it('opens on the current name, submits the trimmed new one, closes, and the table re-reads', async () => {
    const user = userEvent.setup()
    mockRename.mockResolvedValue({ ...LIVE, name: 'Harbor Live Two' })
    renderPage()
    await screen.findByTestId('org-exercise-table')

    await user.click(screen.getByRole('button', { name: `Rename ${LIVE.name}` }))
    const dialog = await screen.findByTestId('rename-exercise-dialog')
    const input = within(dialog).getByTestId('rename-exercise-input')
    expect(input).toHaveValue(LIVE.name)
    expect(within(dialog).getByTestId('rename-exercise-which')).toHaveTextContent(`Live${LIVE.hostname ?? ''}`)
    expect(within(dialog).getByTestId('rename-exercise-confirm')).toBeDisabled()

    mockList.mockResolvedValue([ARCHIVED, COMPLETED, { ...LIVE, name: 'Harbor Live Two' }, BUILD])
    await user.clear(input)
    await user.type(input, '  Harbor Live Two ')
    await user.click(within(dialog).getByTestId('rename-exercise-confirm'))

    await waitFor(() => {
      expect(screen.queryByTestId('rename-exercise-dialog')).not.toBeInTheDocument()
    })
    expect(mockRename).toHaveBeenCalledWith(LIVE.exerciseId, 'Harbor Live Two')
    expect(await screen.findByText('Harbor Live Two')).toBeInTheDocument()
    expect(mockList).toHaveBeenCalledTimes(2)
    // LIVE is the ACTIVE exercise in this scope: the header's name re-resolves from the server.
    expect(refreshScope).toHaveBeenCalledTimes(1)
  })

  it('renaming a NON-active exercise re-reads the switcher list but leaves the scope alone', async () => {
    const user = userEvent.setup()
    mockRename.mockResolvedValue({ ...BUILD, name: 'Zulu Two' })
    renderPage()
    await screen.findByTestId('org-exercise-table')
    const client = lastQueryClient
    if (client === undefined) throw new Error('no query client')
    const invalidate = vi.spyOn(client, 'invalidateQueries')

    await user.click(screen.getByRole('button', { name: `Rename ${BUILD.name}` }))
    const dialog = await screen.findByTestId('rename-exercise-dialog')
    const input = within(dialog).getByTestId('rename-exercise-input')
    await user.clear(input)
    await user.type(input, 'Zulu Two')
    await user.click(within(dialog).getByTestId('rename-exercise-confirm'))

    await waitFor(() => {
      expect(screen.queryByTestId('rename-exercise-dialog')).not.toBeInTheDocument()
    })
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey)
    expect(keys).toContainEqual(['org', 'exercises'])
    expect(keys).toContainEqual(['staff', 'assignments'])
    // The settings block is always the ACTIVE exercise's: a non-active rename cannot stale it.
    expect(keys).not.toContainEqual(['staff', 'exercise-settings'])
    expect(refreshScope).not.toHaveBeenCalled()
  })

  it('a 404 keeps the dialog open AND re-reads the org list (the row was stale)', async () => {
    const user = userEvent.setup()
    mockRename.mockRejectedValue(new OrgExerciseError('Not Found', { status: 404 }))
    renderPage()
    await screen.findByTestId('org-exercise-table')

    await user.click(screen.getByRole('button', { name: `Rename ${BUILD.name}` }))
    const dialog = await screen.findByTestId('rename-exercise-dialog')
    const input = within(dialog).getByTestId('rename-exercise-input')
    await user.clear(input)
    await user.type(input, 'Gone')
    await user.click(within(dialog).getByTestId('rename-exercise-confirm'))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('no longer in your organization')
    await waitFor(() => {
      expect(mockList).toHaveBeenCalledTimes(2)
    })
  })

  it('keeps a server 400 inside the dialog as text, with the typed value kept', async () => {
    const user = userEvent.setup()
    mockRename.mockRejectedValue(new OrgExerciseError('Bad Request', {
      status: 400,
      serverMessage: 'name must be at most 200 characters.',
    }))
    renderPage()
    await screen.findByTestId('org-exercise-table')

    await user.click(screen.getByRole('button', { name: `Rename ${BUILD.name}` }))
    const dialog = await screen.findByTestId('rename-exercise-dialog')
    const input = within(dialog).getByTestId('rename-exercise-input')
    await user.clear(input)
    await user.type(input, 'Too long, says the server')
    await user.click(within(dialog).getByTestId('rename-exercise-confirm'))

    const alert = await within(dialog).findByRole('alert')
    expect(alert).toHaveTextContent('The exercise was not renamed.')
    expect(alert).toHaveTextContent('name must be at most 200 characters.')
    expect(input).toHaveValue('Too long, says the server')
  })

  it('Cancel closes without a request', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByTestId('org-exercise-table')

    await user.click(screen.getByRole('button', { name: `Rename ${BUILD.name}` }))
    const dialog = await screen.findByTestId('rename-exercise-dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    await waitFor(() => {
      expect(screen.queryByTestId('rename-exercise-dialog')).not.toBeInTheDocument()
    })
    expect(mockRename).not.toHaveBeenCalled()
  })
})

describe('Restore', () => {
  it('restores an archived row, and focus lands on Rename once the row reads its old state', async () => {
    const user = userEvent.setup()
    mockRestore.mockResolvedValue({ ...ARCHIVED, status: 'completed' })
    renderPage()
    await screen.findByTestId('org-exercise-table')

    await user.click(screen.getByRole('button', { name: `Restore ${ARCHIVED.name}` }))
    const dialog = await screen.findByTestId('restore-exercise-dialog')
    expect(dialog).toHaveTextContent('It does not start running.')
    mockList.mockResolvedValue([{ ...ARCHIVED, status: 'completed' }, COMPLETED, LIVE, BUILD])
    await user.click(within(dialog).getByTestId('restore-exercise-confirm'))

    await waitFor(() => {
      expect(screen.queryByTestId('restore-exercise-dialog')).not.toBeInTheDocument()
    })
    expect(mockRestore).toHaveBeenCalledWith(ARCHIVED.exerciseId)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: `Rename ${ARCHIVED.name}` })).toHaveFocus()
    })
    expect(screen.queryByRole('button', { name: `Restore ${ARCHIVED.name}` }))
      .not.toBeInTheDocument()
  })

  it('says why when somebody else already restored it, and the table re-reads', async () => {
    const user = userEvent.setup()
    mockRestore.mockRejectedValue(new OrgExerciseError('Conflict', { status: 409, reason: 'not-archived' }))
    renderPage()
    await screen.findByTestId('org-exercise-table')

    await user.click(screen.getByRole('button', { name: `Restore ${ARCHIVED.name}` }))
    mockList.mockResolvedValue([{ ...ARCHIVED, status: 'completed' }])
    await user.click(await screen.findByTestId('restore-exercise-confirm'))

    expect(await screen.findByRole('alert')).toHaveTextContent('It is not archived any more.')
    await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2))

    // The re-read takes the Restore button away, so closing hands focus to one that is still there.
    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(screen.getByRole('button', { name: `Rename ${ARCHIVED.name}` })).toHaveFocus()
    })
  })

  it('is offered only to an org admin, and only on an archived row', async () => {
    setStubSession({ role: 'planner', isLead: false })
    mockList.mockResolvedValue(PORTFOLIO.map(row => ({ ...row, canManage: true })))
    const { unmount } = renderPage()
    await screen.findByTestId('org-exercise-table')
    expect(screen.queryByRole('button', { name: /^Restore/ })).not.toBeInTheDocument()
    unmount()

    setStubSession({ role: 'orgAdmin', isLead: false })
    renderPage()
    await screen.findByTestId('org-exercise-table')
    expect(screen.getAllByRole('button', { name: /^Restore/ })).toHaveLength(1)
  })
})

describe('the Archive confirm', () => {
  it('names the exercise, archives on confirm, and the table re-reads', async () => {
    const user = userEvent.setup()
    mockArchive.mockResolvedValue({ ...COMPLETED, status: 'archived' })
    renderPage()
    await screen.findByTestId('org-exercise-table')

    await user.click(screen.getByRole('button', { name: `Archive ${COMPLETED.name}` }))
    const dialog = await screen.findByTestId('archive-exercise-dialog')
    expect(within(dialog).getByTestId('archive-exercise-name')).toHaveTextContent(COMPLETED.name)
    expect(within(dialog).getByText(/until an organization admin restores it/)).toBeInTheDocument()

    mockList.mockResolvedValue([ARCHIVED, { ...COMPLETED, status: 'archived' }, LIVE, BUILD])
    await user.click(within(dialog).getByTestId('archive-exercise-confirm'))

    await waitFor(() => {
      expect(screen.queryByTestId('archive-exercise-dialog')).not.toBeInTheDocument()
    })
    expect(mockArchive).toHaveBeenCalledWith(COMPLETED.exerciseId)
    await waitFor(() => {
      expect(within(screen.getByTestId(`org-exercise-row-${COMPLETED.exerciseId}`)).getByText('Archived'))
        .toBeInTheDocument()
    })
  })

  it('after a keyboard archive, focus lands on the row’s surviving Rename button', async () => {
    const user = userEvent.setup()
    mockArchive.mockResolvedValue({ ...COMPLETED, status: 'archived' })
    renderPage()
    await screen.findByTestId('org-exercise-table')

    // Keyboard only: focus Archive, open with Enter, Tab from Cancel to Archive, Enter.
    const archiveButton = screen.getByRole('button', { name: `Archive ${COMPLETED.name}` })
    archiveButton.focus()
    await user.keyboard('{Enter}')
    const dialog = await screen.findByTestId('archive-exercise-dialog')
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    })
    mockList.mockResolvedValue([ARCHIVED, { ...COMPLETED, status: 'archived' }, LIVE, BUILD])
    await user.tab()
    expect(within(dialog).getByTestId('archive-exercise-confirm')).toHaveFocus()
    await user.keyboard('{Enter}')

    await waitFor(() => {
      expect(screen.queryByTestId('archive-exercise-dialog')).not.toBeInTheDocument()
    })
    // The Archive button that opened the dialog is gone, and the row moved to the end.
    await waitFor(() => {
      expect(within(actionsOf(COMPLETED.exerciseId)).queryByRole('button', { name: /^Archive/ }))
        .not.toBeInTheDocument()
    })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: `Rename ${COMPLETED.name}` })).toHaveFocus()
    })
  })

  it('archiving a NON-active exercise re-reads the switcher list but leaves the scope alone', async () => {
    const user = userEvent.setup()
    mockArchive.mockResolvedValue({ ...COMPLETED, status: 'archived' })
    renderPage()
    await screen.findByTestId('org-exercise-table')
    const client = lastQueryClient
    if (client === undefined) throw new Error('no query client')
    const invalidate = vi.spyOn(client, 'invalidateQueries')

    await user.click(screen.getByRole('button', { name: `Archive ${COMPLETED.name}` }))
    const dialog = await screen.findByTestId('archive-exercise-dialog')
    await user.click(within(dialog).getByTestId('archive-exercise-confirm'))

    await waitFor(() => {
      expect(screen.queryByTestId('archive-exercise-dialog')).not.toBeInTheDocument()
    })
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey)
    expect(keys).toContainEqual(['org', 'exercises'])
    expect(keys).toContainEqual(['staff', 'assignments'])
    expect(refreshScope).not.toHaveBeenCalled()
  })

  it('archiving the ACTIVE exercise re-resolves the scope (the header’s status pill)', async () => {
    const user = userEvent.setup()
    active.id = COMPLETED.exerciseId
    mockArchive.mockResolvedValue({ ...COMPLETED, status: 'archived' })
    renderPage()
    await screen.findByTestId('org-exercise-table')
    const client = lastQueryClient
    if (client === undefined) throw new Error('no query client')
    const invalidate = vi.spyOn(client, 'invalidateQueries')

    await user.click(screen.getByRole('button', { name: `Archive ${COMPLETED.name}` }))
    const dialog = await screen.findByTestId('archive-exercise-dialog')
    await user.click(within(dialog).getByTestId('archive-exercise-confirm'))

    await waitFor(() => {
      expect(screen.queryByTestId('archive-exercise-dialog')).not.toBeInTheDocument()
    })
    expect(refreshScope).toHaveBeenCalledTimes(1)
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey)
    expect(keys).toContainEqual(['staff', 'assignments'])
  })

  it('Cancel archives nothing', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByTestId('org-exercise-table')

    await user.click(screen.getByRole('button', { name: `Archive ${COMPLETED.name}` }))
    const dialog = await screen.findByTestId('archive-exercise-dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    await waitFor(() => {
      expect(screen.queryByTestId('archive-exercise-dialog')).not.toBeInTheDocument()
    })
    expect(mockArchive).not.toHaveBeenCalled()
  })

  it('a 409 not-completed keeps the dialog open and says why in words', async () => {
    const user = userEvent.setup()
    mockArchive.mockRejectedValue(new OrgExerciseError('Conflict', { status: 409, reason: 'not-completed' }))
    renderPage()
    await screen.findByTestId('org-exercise-table')

    await user.click(screen.getByRole('button', { name: `Archive ${COMPLETED.name}` }))
    const dialog = await screen.findByTestId('archive-exercise-dialog')
    await user.click(within(dialog).getByTestId('archive-exercise-confirm'))

    const alert = await within(dialog).findByRole('alert')
    expect(alert).toHaveTextContent('The exercise was not archived.')
    expect(alert).toHaveTextContent('End the exercise first.')
    // The row said "completed" but the server disagrees: the list re-reads.
    await waitFor(() => {
      expect(mockList).toHaveBeenCalledTimes(2)
    })
  })
})

describe('add me as planner (#1130)', () => {
  const mockAssignments = vi.mocked(getStaffAssignments)
  const mockGrant = vi.mocked(grantStaffRole)
  const mockRoster = vi.mocked(getStaffRoster)
  const mockChange = vi.mocked(changeStaffRole)
  const NAME = 'Add me as planner to Zulu Build'
  const inBuild = (role: 'planner' | 'controller', isLead = false) => ({
    exerciseId: 'ex-b', exerciseName: 'Zulu Build', role, personId: 'person-stub', isLead,
  })

  async function openJoin() {
    renderPage()
    await userEvent.click(await screen.findByRole('button', { name: NAME }))
    return screen.getByRole('dialog', { name: 'Add yourself as a planner?' })
  }

  it('an org admin adds themselves, then can open the exercise', async () => {
    mockAssignments.mockResolvedValueOnce([])
    mockAssignments.mockResolvedValue([inBuild('planner')])
    const dialog = await openJoin()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add me as planner' }))

    expect(await screen.findByRole('button', { name: 'Open console for Zulu Build' })).toBeVisible()
    expect(mockGrant).toHaveBeenCalledWith('ex-b', 'person-stub', 'planner')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.queryByRole('button', { name: NAME })).not.toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Rename Zulu Build' })).toHaveFocus())
  })

  it('is not offered on an archived row, or on one they already plan', async () => {
    mockAssignments.mockResolvedValue([inBuild('planner')])
    renderPage()
    await screen.findByRole('button', { name: 'Add me as planner to Harbor Live' })

    expect(screen.queryByRole('button', { name: NAME })).not.toBeInTheDocument()
    expect(within(actionsOf('ex-a')).queryByRole('button', { name: /Add me/ }))
      .not.toBeInTheDocument()
  })

  it.each(['planner', 'controller'] as const)('a %s is never offered it', async role => {
    setStubSession({ role, isLead: false })
    mockAssignments.mockResolvedValue([inBuild('controller')])
    renderPage()
    await screen.findByRole('button', { name: 'Open console for Zulu Build' })

    expect(screen.queryByRole('button', { name: /Add me as planner/ })).not.toBeInTheDocument()
  })

  it('changes the role of an admin who already works there, and says what they give up', async () => {
    mockAssignments.mockResolvedValue([inBuild('controller', true)])
    mockGrant.mockRejectedValue(new StaffAssignmentError('no', 409, 'conflicting-enrollment'))
    mockRoster.mockResolvedValue({
      exerciseId: 'ex-b',
      enrollments: [{
        id: 'en-1', personId: 'person-stub', displayName: 'Ann', email: null,
        role: 'controller', isLead: true, invited: false,
      }],
      candidates: [],
    })
    const dialog = await openJoin()
    expect(dialog).toHaveTextContent('This replaces your controller role in it.')
    expect(dialog).toHaveTextContent('has no lead controller until a planner chooses one')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add me as planner' }))

    await waitFor(() => expect(mockChange).toHaveBeenCalledWith('en-1', 'planner'))
  })

  it('says why when it is refused, and keeps the dialog open', async () => {
    mockGrant.mockRejectedValue(new StaffAssignmentError('no', 409, 'conflicting-enrollment'))
    mockRoster.mockResolvedValue({ exerciseId: 'ex-b', enrollments: [], candidates: [] })
    const dialog = await openJoin()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add me as planner' }))

    expect(await within(dialog).findByRole('alert'))
      .toHaveTextContent('You were not added. You are a participant in this exercise')
  })
})
