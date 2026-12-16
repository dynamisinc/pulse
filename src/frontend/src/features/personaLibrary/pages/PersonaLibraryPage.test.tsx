/**
 * features/personaLibrary/pages/PersonaLibraryPage.test.tsx
 * The REAL Persona library page, hook, dialog and mock adapter (persona-management story 01, #53):
 *   - list: name / @handle / type / verified (words) / band / voice-notes excerpt; filter;
 *     "Show archived" (off by default; archived rows say "Archived" in words);
 *   - editor: VOICE NOTES REQUIRED (inline problem, focus to the field, nothing sent); a handle
 *     clash shows the contract's 409 sentence verbatim on the Handle field;
 *   - clone, archive (confirmation first, says what happens) and restore;
 *   - read-only view: an evaluator gets the list and NO write control, plus a note.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeProvider } from '@mui/material/styles'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cobraTheme } from '@/theme/cobraTheme'
import { resetStubSession, setStubSession } from '@/core/auth/rolePermissions.testUtils'
import { invalidateTemplates } from '../hooks/usePersonaLibrary'
import * as templateService from '../services/templateService'
import { resetMockTemplates } from '../services/templateMock'
import { PersonaLibraryPage } from './PersonaLibraryPage'

vi.mock('@/core/auth/session', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/session')>()),
  useOptionalSession: (await import('@/core/auth/rolePermissions.testUtils')).stubbedSession,
}))

beforeEach(() => {
  resetStubSession()
  setStubSession({ role: 'planner', isLead: false })
  resetMockTemplates()
})
afterEach(() => resetMockTemplates())

async function renderPage() {
  const utils = render(
    <ThemeProvider theme={cobraTheme}>
      <PersonaLibraryPage />
    </ThemeProvider>,
  )
  await screen.findByTestId('template-row-tmpl-fairhavenwater')
  return utils
}

describe('a failed refresh', () => {
  it('keeps the rows and says "Couldn\'t refresh the library" without blocking', async () => {
    await renderPage()
    expect(screen.queryByText(/Couldn't refresh the library/)).not.toBeInTheDocument()
    vi.spyOn(templateService, 'listTemplates').mockRejectedValueOnce(new Error('offline'))
    act(() => invalidateTemplates())
    expect(await screen.findByText(/Couldn't refresh the library/)).toBeInTheDocument()
    expect(screen.getByTestId('template-row-tmpl-fairhavenwater')).toBeInTheDocument()
    vi.restoreAllMocks()
  })
})

describe('the list', () => {
  it('shows name, @handle, type, verified in words, band and a voice-notes excerpt under an h1', async () => {
    await renderPage()
    expect(screen.getByRole('heading', { level: 1, name: 'Persona library' })).toBeInTheDocument()
    const row = screen.getByTestId('template-row-tmpl-fairhavenwater')
    expect(within(row).getByText('Fairhaven Water Utility')).toBeInTheDocument()
    expect(within(row).getByText('@FairhavenWater')).toBeInTheDocument()
    expect(within(row).getByText('Agency')).toBeInTheDocument()
    expect(within(row).getByText('Verified')).toBeInTheDocument()
    expect(within(row).getByText('Mid')).toBeInTheDocument()
    expect(screen.getByTestId('template-voice-tmpl-fairhavenwater').textContent)
      .toContain('Measured, factual, procedural.')
    expect(within(screen.getByTestId('template-row-tmpl-fairhavenwaterupd')).getByText('Not verified'))
      .toBeInTheDocument()
  })

  it('filters by name, handle, type or voice notes', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.type(screen.getByLabelText('Filter templates'), 'procedural')
    expect(screen.getByTestId('template-row-tmpl-fairhavenwater')).toBeInTheDocument()
    expect(screen.queryByTestId('template-row-tmpl-tbrandt41')).not.toBeInTheDocument()
    await user.clear(screen.getByLabelText('Filter templates'))
    await user.type(screen.getByLabelText('Filter templates'), 'zzzz-none')
    expect(screen.getByTestId('library-empty')).toHaveTextContent('No templates match this filter.')
  })
})

describe('archive and restore', () => {
  it('asks first (says what happens), archives, hides the row, and Show archived brings it back to Restore', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(screen.getByTestId('template-archive-tmpl-fairhavenwater'))
    const dialog = await screen.findByRole('dialog', { name: /Archive Fairhaven Water Utility\?/ })
    expect(dialog).toHaveTextContent('hidden from the template picker')
    expect(dialog).toHaveTextContent('not affected')
    expect(dialog).toHaveTextContent('restore it')
    await user.click(within(dialog).getByRole('button', { name: 'Archive template' }))

    await waitFor(() =>
      expect(screen.queryByTestId('template-row-tmpl-fairhavenwater')).not.toBeInTheDocument())
    expect(screen.getByTestId('library-status')).toHaveTextContent('Archived Fairhaven Water Utility.')

    await user.click(screen.getByTestId('library-show-archived'))
    const row = await screen.findByTestId('template-row-tmpl-fairhavenwater')
    expect(within(row).getByText('Archived')).toBeInTheDocument()
    await user.click(screen.getByTestId('template-restore-tmpl-fairhavenwater'))
    await waitFor(() =>
      expect(screen.getByTestId('library-status')).toHaveTextContent('Restored Fairhaven Water Utility.'))
    await waitFor(() =>
      expect(screen.queryByTestId('template-archived-tmpl-fairhavenwater')).not.toBeInTheDocument())
  })

  it('Cancel leaves the template active', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(screen.getByTestId('template-archive-tmpl-fairhavenwater'))
    await user.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('template-row-tmpl-fairhavenwater')).toBeInTheDocument()
  })
})

describe('clone', () => {
  it('clones with _copy, announces it and lists the copy', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(screen.getByTestId('template-clone-tmpl-fairhavenwater'))
    await waitFor(() =>
      expect(screen.getByTestId('library-status'))
        .toHaveTextContent('Cloned Fairhaven Water Utility as @FairhavenWater_copy.'))
    expect(await screen.findByText('@FairhavenWater_copy')).toBeInTheDocument()
  })
})

describe('the editor', () => {
  async function openNew(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByTestId('library-new'))
    return screen.findByRole('dialog', { name: 'New template' })
  }

  it('voice notes are required: pressing Save shows the problem in words, focuses the field and creates nothing', async () => {
    const user = userEvent.setup()
    await renderPage()
    await openNew(user)
    await user.type(screen.getByLabelText(/display name/i), 'Kestrel Water')
    await user.type(screen.getByLabelText(/^handle/i), 'KestrelWater')
    await user.selectOptions(screen.getByLabelText(/persona type/i), 'agency')
    await user.click(screen.getByRole('button', { name: 'Create template' }))
    expect(await screen.findByText(/Voice notes are required\./)).toBeInTheDocument()
    expect(screen.getByTestId('template-voice-notes')).toHaveFocus()
    expect(screen.getByRole('dialog', { name: 'New template' })).toBeInTheDocument()
    expect(screen.queryByText('@KestrelWater')).not.toBeInTheDocument()
  })

  it('creates a template that shows in the list and is announced', async () => {
    const user = userEvent.setup()
    await renderPage()
    await openNew(user)
    await user.type(screen.getByLabelText(/display name/i), 'Kestrel Water')
    await user.type(screen.getByLabelText(/^handle/i), 'KestrelWater')
    await user.selectOptions(screen.getByLabelText(/persona type/i), 'agency')
    await user.type(screen.getByTestId('template-voice-notes'), 'Calm and plain-spoken.')
    await user.click(screen.getByRole('button', { name: 'Create template' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await screen.findByText('@KestrelWater')).toBeInTheDocument()
    expect(screen.getByTestId('library-status'))
      .toHaveTextContent('Created the template Kestrel Water (@KestrelWater).')
  })

  it('a handle clash (any case) shows the 409 sentence verbatim on the Handle field and focuses it', async () => {
    const user = userEvent.setup()
    await renderPage()
    await openNew(user)
    await user.type(screen.getByLabelText(/display name/i), 'Dupe')
    await user.type(screen.getByLabelText(/^handle/i), 'fairhavenwater')
    await user.selectOptions(screen.getByLabelText(/persona type/i), 'citizen')
    await user.type(screen.getByTestId('template-voice-notes'), 'x')
    await user.click(screen.getByRole('button', { name: 'Create template' }))
    await waitFor(() =>
      expect(screen.getByTestId('template-error-text'))
        .toHaveTextContent('@fairhavenwater is already used in this organization\'s library.'))
    expect(screen.getByTestId('template-handle')).toHaveFocus()
    expect(screen.getByRole('dialog', { name: 'New template' })).toBeInTheDocument()
  })

  it('Edit pre-fills the template and saves only the change', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(screen.getByTestId('template-edit-tmpl-fairhavenwater'))
    await screen.findByRole('dialog', { name: /Edit template/ })
    expect((screen.getByTestId('template-voice-notes') as HTMLTextAreaElement).value)
      .toContain('Measured, factual, procedural.')
    await user.clear(screen.getByLabelText(/display name/i))
    await user.type(screen.getByLabelText(/display name/i), 'Fairhaven Water Dept')
    await user.click(screen.getByRole('button', { name: 'Save template' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await screen.findByText('Fairhaven Water Dept')).toBeInTheDocument()
    expect(screen.getByTestId('library-status')).toHaveTextContent('Saved changes to Fairhaven Water Dept.')
  })
})

describe('the read-only view', () => {
  it('an evaluator sees the list and NO write control, with a note saying why', async () => {
    setStubSession({ role: 'evaluator', isLead: false })
    await renderPage()
    expect(screen.getByTestId('library-readonly-note'))
      .toHaveTextContent('Only an organization admin or a planner')
    for (const testId of [
      'library-new', 'template-edit-tmpl-fairhavenwater', 'template-clone-tmpl-fairhavenwater',
      'template-archive-tmpl-fairhavenwater',
    ]) {
      expect(screen.queryByTestId(testId)).not.toBeInTheDocument()
    }
    expect(screen.queryByRole('columnheader', { name: 'Actions' })).not.toBeInTheDocument()
  })

  it('an org admin and a planner get the write controls', async () => {
    setStubSession({ role: 'orgAdmin', isLead: false })
    await renderPage()
    expect(screen.getByTestId('library-new')).toBeInTheDocument()
    expect(screen.queryByTestId('library-readonly-note')).not.toBeInTheDocument()
  })
})
