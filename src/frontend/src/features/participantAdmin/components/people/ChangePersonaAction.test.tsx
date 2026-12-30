/**
 * "Change persona" on a roster row (#1099), driven through the stateful roster mock: the choices,
 * the two consequences the dialog states, the row changing at once, a refusal that stays in the
 * dialog, and focus.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { configure, screen, waitFor, within } from '@testing-library/react'
import type { StaffPersona } from '@/features/personas'
import * as rosterService from '../../services/rosterService'
import { RosterError } from '../../services/rosterService'
import { useRoster } from '../../hooks/useRoster'
import { resetRosterMocks } from '../../mocks/rosterMocks'
import { renderWithProviders } from '../../test/renderWithProviders'
import { setupUser } from '../../test/userEvents'
import { PersonaCell } from './RosterBadges'
import type { RosterActionReport } from './rosterActions'
import { RosterRowActions } from './RosterRowActions'
import { selectionNote } from './personaChange'

vi.setConfig({ testTimeout: 30_000 })
configure({ asyncUtilTimeout: 10_000 })

vi.mock('../../services/rosterService', async importOriginal => {
  const actual = await importOriginal<typeof import('../../services/rosterService')>()
  return { ...actual, changePersona: vi.fn(actual.changePersona) }
})

const changePersona = vi.mocked(rosterService.changePersona)

/** Mock seed: DANA holds the FulcoEM organization persona; MARCUS an auto citizen persona. */
const DANA = 'mock-acct-001'
const MARCUS = 'mock-acct-002'
const JORDAN = 'mock-acct-006'

const onReport = vi.fn<(report: RosterActionReport) => void>()

function LiveRow({ id }: { id: string }) {
  const { data } = useRoster()
  const entry = data?.participants.find(p => p.id === id)
  if (entry === undefined) return null
  return (
    <>
      <div data-testid="persona-cell"><PersonaCell persona={entry.persona} /></div>
      <RosterRowActions entry={entry} onReport={onReport} />
    </>
  )
}

async function openDialog(id: string, name: string) {
  renderWithProviders(<LiveRow id={id} />)
  const user = setupUser()
  await user.click(await screen.findByRole('button', { name: `Change persona for ${name}` }))
  const dialog = await screen.findByRole('dialog', { name: `Change persona for ${name}` })
  const select = within(dialog).getByRole('combobox', { name: 'Post as' })
  await within(dialog).findByRole('option', { name: /@FairhavenWater\)/ })
  return { user, dialog, select }
}

beforeEach(() => {
  resetRosterMocks()
  changePersona.mockClear()
  onReport.mockClear()
})

describe('ChangePersonaAction', () => {
  it('moves a citizen to an organization persona, and the row shows it at once', async () => {
    const { user, dialog, select } = await openDialog(MARCUS, 'Marcus Oyelaran')
    expect(dialog).toHaveTextContent('Posts already made stay under @marcus_oyelaran.')
    expect(within(select).queryByRole('option', { name: /as themselves/ })).not.toBeInTheDocument()
    // Only organizations are offered, never a simulated resident.
    expect(within(select).queryByRole('option', { name: /mvega_fh/ })).not.toBeInTheDocument()

    await user.selectOptions(select, 'FairhavenWater')
    await user.click(within(dialog).getByRole('button', { name: 'Change persona' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(changePersona).toHaveBeenCalledExactlyOnceWith(MARCUS, { personaHandle: 'FairhavenWater' })
    expect(onReport).toHaveBeenCalledWith({
      tone: 'success', message: 'Marcus Oyelaran now posts as @FairhavenWater.',
    })
    const cell = screen.getByTestId('persona-cell')
    await waitFor(() => expect(cell).toHaveTextContent('@FairhavenWater'))
    expect(within(cell).getByTestId('persona-badge-org')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Change persona for Marcus Oyelaran' })).toHaveFocus())
  })

  it('moves an organization back to their own citizen persona', async () => {
    const { user, dialog, select } = await openDialog(DANA, 'Dana Whitfield')
    // What they already hold is not a choice.
    expect(within(select).queryByRole('option', { name: /@FulcoEM\)/ })).not.toBeInTheDocument()

    await user.selectOptions(select, 'Dana Whitfield, as themselves (citizen)')
    await user.click(within(dialog).getByRole('button', { name: 'Change persona' }))

    const cell = screen.getByTestId('persona-cell')
    await waitFor(() => expect(cell).toHaveTextContent('@dana_whitfield'))
    expect(cell).toHaveTextContent('Auto citizen')
    expect(changePersona).toHaveBeenCalledWith(DANA, { ownCitizen: true })
  })

  it('asks for a choice before sending anything', async () => {
    const { user, dialog, select } = await openDialog(MARCUS, 'Marcus Oyelaran')
    await user.click(within(dialog).getByRole('button', { name: 'Change persona' }))
    expect(select).toBeInvalid()
    expect(dialog).toHaveTextContent('Choose a persona.')
    expect(changePersona).not.toHaveBeenCalled()
  })

  it('keeps the dialog open with the server\'s reason when the change is refused', async () => {
    changePersona.mockRejectedValueOnce(
      new RosterError('x', { status: 400, serverMessage: '@FairhavenWater is archived.' }),
    )
    const { user, dialog, select } = await openDialog(MARCUS, 'Marcus Oyelaran')
    await user.selectOptions(select, 'FairhavenWater')
    await user.click(within(dialog).getByRole('button', { name: 'Change persona' }))

    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'The persona was not changed: @FairhavenWater is archived.',
    ))
    expect(screen.getByTestId('persona-cell')).toHaveTextContent('@marcus_oyelaran')
    expect(onReport).not.toHaveBeenCalled()
  })

  it('works on a disabled row, and says they stay disabled', async () => {
    const { user, dialog, select } = await openDialog(JORDAN, 'Jordan Pike')
    expect(dialog).toHaveTextContent('Jordan Pike stays disabled')

    await user.selectOptions(select, 'FairhavenWater')
    await user.click(within(dialog).getByRole('button', { name: 'Change persona' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(changePersona).toHaveBeenCalledExactlyOnceWith(JORDAN, { personaHandle: 'FairhavenWater' })
  })

  it('says when a persona is shared, and when it leaves the AI cast', () => {
    const persona = (over: Partial<StaffPersona>) => over as StaffPersona
    expect(selectionNote(persona({ castable: true }))).toBe(
      'This persona is in the AI cast. The AI stops posting as it.',
    )
    expect(selectionNote(persona({ castable: false, heldByParticipant: true })))
      .toMatch(/both can use it/i)
    expect(selectionNote(persona({ castable: false }))).toBeUndefined()
  })
})
