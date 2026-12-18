/**
 * features/personaLibrary/pages/PersonaLibraryPage.casts.test.tsx
 * The Casts section of the REAL Persona library page (persona-management story 02, #54), through
 * the real hooks, dialog and mock adapter: list (name, description, member count), create with
 * picked + ordered templates, edit (archived member shown as archived), duplicate-name 409
 * verbatim, archive (asks first) and restore, and the read-only view (no write control).
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeProvider } from '@mui/material/styles'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cobraTheme } from '@/theme/cobraTheme'
import { PERSONA_TEMPLATES } from '@/features/personas'
import { resetStubSession, setStubSession } from '@/core/auth/rolePermissions.testUtils'
import { CAST_MESSAGES, resetMockCasts } from '../services/castMock'
import { createCast, listCasts } from '../services/castService'
import { archiveTemplate } from '../services/templateService'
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
  resetMockCasts()
})
afterEach(() => {
  resetMockTemplates()
  resetMockCasts()
})

async function renderPage() {
  render(
    <ThemeProvider theme={cobraTheme}>
      <PersonaLibraryPage />
    </ThemeProvider>,
  )
  return screen.findByTestId('cast-row-cast-mock-0001')
}

describe('the Casts list', () => {
  it('shows name, description and member count under an h2', async () => {
    const row = await renderPage()
    expect(screen.getByRole('heading', { level: 2, name: 'Casts' })).toBeInTheDocument()
    expect(within(row).getByText('Fairhaven baseline')).toBeInTheDocument()
    expect(within(row).getByText(/water-arc population/)).toBeInTheDocument()
    expect(screen.getByTestId('cast-count-cast-mock-0001')).toHaveTextContent(`${PERSONA_TEMPLATES.length} templates`)
  })

  it('says an archived cast is "Archived" in words and Restore brings it back', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(screen.getByTestId('cast-archive-cast-mock-0001'))
    const dialog = await screen.findByRole('dialog', { name: /Archive the cast Fairhaven baseline\?/ })
    expect(dialog).toHaveTextContent('cannot be used to seed')
    await user.click(within(dialog).getByRole('button', { name: 'Archive cast' }))
    expect(await screen.findByTestId('cast-archived-cast-mock-0001')).toHaveTextContent('Archived')
    expect(screen.getByTestId('casts-status')).toHaveTextContent('Archived the cast Fairhaven baseline.')

    await user.click(screen.getByTestId('cast-restore-cast-mock-0001'))
    await waitFor(() =>
      expect(screen.queryByTestId('cast-archived-cast-mock-0001')).not.toBeInTheDocument())
    expect(screen.getByTestId('casts-status')).toHaveTextContent('Restored the cast Fairhaven baseline.')
  })
})

describe('the cast editor', () => {
  it('creates a cast from picked templates in the chosen order', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(screen.getByTestId('cast-new'))
    const dialog = await screen.findByRole('dialog', { name: 'New cast' })
    await user.type(within(dialog).getByTestId('cast-name'), 'Press pool')
    await user.type(within(dialog).getByTestId('cast-description'), 'Outlets only')
    await user.click(await within(dialog).findByTestId('cast-add-tmpl-newsline7'))
    await user.click(within(dialog).getByTestId('cast-add-tmpl-thescoophq'))
    // Move the second one up: Scoop first.
    await user.click(within(dialog).getByRole('button', { name: 'Move The Scoop up' }))
    const order = within(dialog).getAllByTestId(/^cast-member-tmpl-/).map(item => item.textContent)
    expect(order[0]).toContain('The Scoop')
    expect(order[1]).toContain('Newsline')
    await user.click(within(dialog).getByTestId('cast-save'))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('casts-status')).toHaveTextContent('Created the cast Press pool.')
    const created = (await listCasts()).find(cast => cast.name === 'Press pool')
    expect(created?.memberCount).toBe(2)
    expect(await screen.findByText('Press pool')).toBeInTheDocument()
  })

  it('needs a name: shows the problem in words and sends nothing', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(screen.getByTestId('cast-new'))
    const dialog = await screen.findByRole('dialog', { name: 'New cast' })
    await user.click(within(dialog).getByTestId('cast-save'))
    expect(await within(dialog).findByText('Name the cast.')).toBeInTheDocument()
    expect(await listCasts()).toHaveLength(1)
  })

  it('shows the duplicate-name 409 sentence verbatim on the Name field', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(screen.getByTestId('cast-new'))
    const dialog = await screen.findByRole('dialog', { name: 'New cast' })
    await user.type(within(dialog).getByTestId('cast-name'), 'fairhaven BASELINE')
    await user.click(within(dialog).getByTestId('cast-save'))
    expect(await within(dialog).findByText(CAST_MESSAGES.nameTaken('fairhaven BASELINE')))
      .toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'New cast' })).toBeInTheDocument()
  })

  it('editing lists an ARCHIVED member as archived (in words) and can remove it', async () => {
    await archiveTemplate('tmpl-tbrandt41')
    const user = userEvent.setup()
    await renderPage()
    await user.click(screen.getByTestId('cast-edit-cast-mock-0001'))
    const dialog = await screen.findByRole('dialog', { name: /Edit cast: Fairhaven baseline/ })
    const archived = await within(dialog).findByTestId('cast-member-archived-tmpl-tbrandt41')
    expect(archived).toHaveTextContent('Archived (skipped when seeding)')
    await user.click(within(dialog).getByTestId('cast-remove-tmpl-tbrandt41'))
    await user.click(within(dialog).getByTestId('cast-save'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect((await listCasts())[0]?.memberCount).toBe(PERSONA_TEMPLATES.length - 1)
  })
})

describe('the read-only view', () => {
  it('an evaluator sees the casts and NO write control', async () => {
    setStubSession({ role: 'evaluator', isLead: false })
    await createCast({ name: 'Another' })
    await renderPage()
    expect(screen.getByText('Another')).toBeInTheDocument()
    for (const testId of ['cast-new', 'cast-edit-cast-mock-0001', 'cast-archive-cast-mock-0001']) {
      expect(screen.queryByTestId(testId)).not.toBeInTheDocument()
    }
  })
})
