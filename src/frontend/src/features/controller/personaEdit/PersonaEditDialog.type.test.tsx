/** Persona type and audience size on Edit (#1122): editable until the persona is first used. */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPersona } from './personaCreateService'
import { renderPersonaEdit } from './PersonaEditHarness.testUtils'
import { resetMockPersonaEdits } from './personaEditMock'
import { getPersonaUsed, patchPersona } from './personaEditService'

vi.mock('./personaEditService', async importOriginal => {
  const actual = await importOriginal<typeof import('./personaEditService')>()
  return { ...actual, patchPersona: vi.fn(actual.patchPersona), getPersonaUsed: vi.fn() }
})

async function open() {
  const user = userEvent.setup()
  await renderPersonaEdit(await createPersona({
    displayName: 'Dana Reyes',
    handle: 'dana_reyes',
    personaType: 'citizen',
    audienceBand: 'nano',
    verified: false,
  }))
  await user.click(screen.getByTestId('persona-edit-button'))
  await screen.findByRole('dialog', { name: 'Edit persona' })
  return user
}

beforeEach(() => resetMockPersonaEdits())
afterEach(() => {
  resetMockPersonaEdits()
  vi.clearAllMocks()
})

describe('persona type and audience size on Edit', () => {
  it('can be corrected while the persona is unused, and only what changed is sent', async () => {
    vi.mocked(getPersonaUsed).mockResolvedValue(false)
    const user = await open()
    const type = screen.getByRole('combobox', { name: /Persona type/ })
    await waitFor(() => expect(type).toBeEnabled())

    await user.selectOptions(type, 'News outlet')
    await user.selectOptions(screen.getByRole('combobox', { name: /Audience size/ }), 'large')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(patchPersona).toHaveBeenCalledWith(
      expect.any(String), { personaType: 'news-outlet', audienceBand: 'large' },
    ))
    await expect(vi.mocked(patchPersona).mock.results[0]?.value)
      .resolves.toMatchObject({ personaType: 'news-outlet', kind: 'org', audienceBand: 'large' })
  })

  it('are read-only with the reason once the persona was used', async () => {
    vi.mocked(getPersonaUsed).mockResolvedValue(true)
    await open()

    const type = await screen.findByRole('textbox', { name: 'Persona type' })
    expect(type).toHaveAttribute('readonly')
    expect(type).toHaveValue('Citizen')
    expect(type).toHaveAccessibleDescription('Read-only: this persona has already been used.')
    expect(screen.getByRole('textbox', { name: 'Audience size' })).toHaveAttribute('readonly')
  })

  it('stay editable when the check fails: the server still decides', async () => {
    vi.mocked(getPersonaUsed).mockRejectedValue(new Error('offline'))
    await open()

    await waitFor(() => expect(screen.getByRole('combobox', { name: /Persona type/ })).toBeEnabled())
  })
})
