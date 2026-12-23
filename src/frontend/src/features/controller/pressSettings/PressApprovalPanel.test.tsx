/** Press-room story 14: the approval-gate settings panel, one group per acceptance criterion. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { api } from '@/core/services/api'
import { setMockExerciseStatus } from '@/core/exerciseContext/exerciseContextResolver'
import { renderRunSheet } from '@/features/controller/runSheet/runSheetTestHarness'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { hideChannels, resetOfferedFeatures } from '@/test/offeredFeatures'
import { PressApprovalPanel } from './PressApprovalPanel'
import {
  resetPressSettingsMock,
  setMockPressOrgs,
  writeMockPressSettings,
} from './pressSettingsMock'
import { getPressSettings } from './pressSettingsService'

vi.mock('@/core/config/offeredFeatures', async () =>
  (await import('@/test/offeredFeatures')).offeredFeaturesMock())

const control = vi.hoisted(() => ({ can: true }))
vi.mock('@/features/controller/access/useCanControl', () => ({
  useCanControl: () => control.can,
}))

const ORG_A = 'org-a'
const ORG_B = 'org-b'
const PIO = { role: 'pio', personaId: null } as const

beforeEach(() => {
  control.can = true
  resetOfferedFeatures()
  resetPressSettingsMock()
  setMockExerciseStatus('build')
  setMockPressOrgs([{ id: ORG_A, name: 'County EM' }, { id: ORG_B, name: 'Water Utility' }])
})
afterEach(() => vi.restoreAllMocks())

const STATE_OFF = 'Require approval before participant releases publish: Off'

async function open() {
  const view = renderRunSheet(<PressApprovalPanel />)
  await screen.findByTestId(control.can ? 'press-approval-form' : 'press-approval-readonly')
  return view
}

const gate = () =>
  screen.getByRole('checkbox', { name: /require approval before participant releases/i })
const saveButton = () => screen.getByRole('button', { name: /save approval settings/i })
const choose = (name: RegExp | string, value: string) =>
  fireEvent.change(screen.getByRole('combobox', { name }), { target: { value } })
const effective = (org: string) => screen.getByTestId(`press-org-${org}-effective`)
const saved = () => screen.findByText('Approval settings saved.')

describe('off by default', () => {
  it('shows Off and sends nothing when nothing changed', async () => {
    const put = vi.spyOn(api, 'put')
    await open()
    expect(screen.getByTestId('press-approval-state')).toHaveTextContent(STATE_OFF)
    expect(gate()).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: /approve own release/i })).not.toBeChecked()
    expect(saveButton()).toBeDisabled()
    fireEvent.submit(screen.getByTestId('press-approval-form'))
    expect(put).not.toHaveBeenCalled()
    expect((await getPressSettings()).enabled).toBe(false)
  })
})

describe('toggle and routing', () => {
  it('saves the switch and a role approver with the version it loaded', async () => {
    const put = vi.spyOn(api, 'put')
    await open()
    fireEvent.click(gate())
    choose('Default approver', 'role:pio')
    fireEvent.click(saveButton())
    await saved()
    expect(put.mock.calls[0]?.[1]).toEqual({
      enabled: true, defaultApprover: PIO, allowSelfApproval: false, orgs: [], version: 0,
    })
    expect((await getPressSettings()).version).toBe(1)
  })

  it('offers each persona of the exercise as an approver', async () => {
    await open()
    const select = screen.getByRole('combobox', { name: 'Default approver' })
    await waitFor(() =>
      expect(select.querySelectorAll('option[value^="persona:"]').length).toBeGreaterThan(0))
    const value = select.querySelector('option[value^="persona:"]')?.getAttribute('value') ?? ''
    fireEvent.click(gate())
    choose('Default approver', value)
    expect(effective(ORG_A)).toHaveTextContent(/Approver: persona .+ \(exercise default\)/)
    fireEvent.click(saveButton())
    await saved()
    expect((await getPressSettings()).defaultApprover?.personaId).toBe(value.slice(8))
  })

  it('needs a default approver whenever the gate is on, even if every org is covered', async () => {
    const put = vi.spyOn(api, 'put')
    await open()
    fireEvent.click(gate())
    choose('Routing for County EM', 'exempt')
    choose('Routing for Water Utility', 'own')
    choose('Approver for Water Utility', 'role:pio')
    fireEvent.click(saveButton())
    expect(screen.getByTestId('press-approval-invalid'))
      .toHaveTextContent('turning approval on needs one')
    const select = screen.getByRole('combobox', { name: 'Default approver' })
    expect(select).toHaveAttribute('aria-invalid', 'true')
    expect(select).toHaveAccessibleDescription(/turning approval on needs one/)
    expect(put).not.toHaveBeenCalled()
    expect(screen.getByText(/Turning approval on needs a default approver/)).toBeInTheDocument()
  })

  it('a reload that fails keeps the conflict and the edits, and says why', async () => {
    await open()
    fireEvent.click(gate())
    choose('Default approver', 'role:pio')
    const refuse = (status: number) => Object.assign(new Error('x'), {
      isAxiosError: true, response: { status, data: {} },
    })
    vi.spyOn(api, 'put').mockRejectedValue(refuse(409))
    fireEvent.click(saveButton())
    await screen.findByTestId('press-approval-conflict')
    vi.spyOn(api, 'get').mockRejectedValue(refuse(500))
    fireEvent.click(screen.getByRole('button', { name: 'Reload settings' }))
    expect(await screen.findByTestId('press-approval-reload-error'))
      .toHaveTextContent('could not be reloaded')
    expect(screen.getByTestId('press-approval-conflict')).toBeInTheDocument()
    expect(gate()).toBeChecked()
    expect(saveButton()).toBeDisabled()
  })

  it('shows the server refusal of an invalid write', async () => {
    setMockPressOrgs([])
    await open()
    vi.spyOn(api, 'put').mockRejectedValue(Object.assign(new Error('x'), {
      isAxiosError: true, response: { status: 400, data: { detail: 'Refused because.' } },
    }))
    fireEvent.click(gate())
    choose('Default approver', 'role:pio')
    fireEvent.click(saveButton())
    expect(await screen.findByTestId('press-approval-save-error'))
      .toHaveTextContent('Refused because.')
  })

  it('a 409 asks for a reload, and reloading shows the other write', async () => {
    await open()
    fireEvent.click(gate())
    choose('Default approver', 'role:pio')
    writeMockPressSettings({
      enabled: false,
      defaultApprover: { role: 'participant', personaId: null },
      allowSelfApproval: true,
      orgs: [],
    })
    fireEvent.click(saveButton())
    const alert = await screen.findByTestId('press-approval-conflict')
    expect(alert).toHaveTextContent('changed by someone else')
    expect(saveButton()).toBeDisabled()
    expect(gate()).toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: 'Reload settings' }))
    await waitFor(() => expect(screen.queryByTestId('press-approval-conflict')).toBeNull())
    expect(gate()).not.toBeChecked()
    expect(screen.getByRole('combobox', { name: 'Default approver' }))
      .toHaveValue('role:participant')
  })
})

describe('per-org overrides', () => {
  it('shows the effective routing as text for inherit, own and exempt, and saves it', async () => {
    const put = vi.spyOn(api, 'put')
    await open()
    expect(effective(ORG_A)).toHaveTextContent('No approval needed while the exercise gate is off')
    fireEvent.click(gate())
    expect(effective(ORG_A)).toHaveTextContent('no approver is set')
    choose('Default approver', 'role:pio')
    expect(effective(ORG_A))
      .toHaveTextContent('Approval required. Approver: PIO role (exercise default).')
    choose('Routing for County EM', 'own')
    choose('Approver for County EM', 'role:participant')
    expect(effective(ORG_A))
      .toHaveTextContent('Approval required. Approver: Participant role (own approver).')
    choose('Routing for Water Utility', 'exempt')
    expect(effective(ORG_B)).toHaveTextContent('Exempt. Releases publish without approval.')
    fireEvent.click(saveButton())
    await saved()
    expect(put.mock.calls[0]?.[1]).toMatchObject({
      orgs: [
        {
          orgPersonaId: ORG_A,
          required: null,
          approver: { role: 'participant', personaId: null },
        },
        { orgPersonaId: ORG_B, required: false, approver: null },
      ],
    })
  })

  it('asks for the approver of an org set to use its own', async () => {
    await open()
    choose('Routing for County EM', 'own')
    fireEvent.click(saveButton())
    expect(screen.getByTestId('press-approval-invalid'))
      .toHaveTextContent('Choose an approver for County EM.')
    const select = screen.getByRole('combobox', { name: 'Approver for County EM' })
    expect(select).toHaveAttribute('aria-invalid', 'true')
    expect(select).toHaveAccessibleDescription('Choose an approver for County EM.')
  })

  it('keeps a stored always-required override through an unrelated save', async () => {
    writeMockPressSettings({
      enabled: false,
      defaultApprover: PIO,
      allowSelfApproval: false,
      orgs: [{ orgPersonaId: ORG_A, required: true, approver: null }],
    })
    const put = vi.spyOn(api, 'put')
    await open()
    expect(effective(ORG_A)).toHaveTextContent('Approval required')
    const routing = screen.getByRole('combobox', { name: 'Routing for County EM' })
    expect(routing).toHaveDisplayValue('Always requires approval (set through the API)')
    expect(screen.getByRole('combobox', { name: 'Routing for Water Utility' }))
      .not.toHaveTextContent('set through the API')
    fireEvent.click(screen.getByRole('checkbox', { name: /approve own release/i }))
    fireEvent.click(saveButton())
    await saved()
    expect(put.mock.calls[0]?.[1]).toMatchObject({
      allowSelfApproval: true, orgs: [{ orgPersonaId: ORG_A, required: true, approver: null }],
    })
  })

  it('explains an empty organization list', async () => {
    setMockPressOrgs([])
    await open()
    expect(screen.getByTestId('press-approval-no-orgs'))
      .toHaveTextContent('once it has a press newsroom')
  })
})

describe('self-approval flag', () => {
  it('is described by one line on the evaluation impact', async () => {
    await open()
    expect(screen.getByRole('checkbox', { name: /approve own release/i }))
      .toHaveAccessibleDescription(/evaluation cannot show that a second person reviewed it/)
  })
})

describe('disclosure when turned on mid-exercise', () => {
  async function turnOn() {
    await open()
    fireEvent.click(gate())
    choose('Default approver', 'role:pio')
    fireEvent.click(saveButton())
  }

  it('confirms first, saying scheduled releases are affected too; cancel saves nothing', async () => {
    setMockExerciseStatus('live')
    const put = vi.spyOn(api, 'put')
    await turnOn()
    const dialog = await screen.findByTestId('press-approval-confirm')
    expect(dialog).toHaveTextContent('will be held until approved')
    expect(dialog).toHaveTextContent('will not publish at its embargo time')
    fireEvent.click(screen.getByTestId('press-approval-confirm-cancel'))
    expect(put).not.toHaveBeenCalled()
    fireEvent.click(saveButton())
    const confirm = await screen.findByTestId('press-approval-confirm-confirm')
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    await saved()
    expect(screen.queryByTestId('press-approval-confirm')).toBeNull()
    expect(put).toHaveBeenCalledTimes(1)
    expect((await getPressSettings()).version).toBe(1)
  })

  it('quotes the scheduled releases that will now be held', async () => {
    setMockPressOrgs([{ id: ORG_A, name: 'County EM', scheduledCount: 1 }])
    setMockExerciseStatus('live')
    await turnOn()
    expect(await screen.findByTestId('press-approval-confirm'))
      .toHaveTextContent('County EM: 1 scheduled release')
  })

  it.each([
    ['the gate is turned off', () => fireEvent.click(gate())],
    ['an org is exempted', () => choose('Routing for County EM', 'exempt')],
  ])('confirms, counting the requests it closes, when %s', async (_name, loosen) => {
    setMockPressOrgs([{ id: ORG_A, name: 'County EM', pendingCount: 2, scheduledCount: 1 }])
    writeMockPressSettings({
      enabled: true, defaultApprover: PIO, allowSelfApproval: false, orgs: [],
    })
    setMockExerciseStatus('live')
    const put = vi.spyOn(api, 'put')
    await open()
    expect(screen.getByTestId(`press-org-${ORG_A}-counts`))
      .toHaveTextContent('2 releases waiting for approval; 1 scheduled release, not approved.')
    loosen()
    fireEvent.click(saveButton())
    const dialog = await screen.findByTestId('press-approval-confirm')
    expect(dialog).toHaveTextContent('will be closed')
    expect(dialog).toHaveTextContent('County EM: 2 releases waiting for approval')
    expect(dialog).toHaveTextContent('without approval')
    expect(dialog).not.toHaveTextContent('will be held until approved')
    expect(put).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('press-approval-confirm-confirm'))
    await saved()
    expect(put).toHaveBeenCalledTimes(1)
  })

  it('confirms when only one org starts requiring approval', async () => {
    writeMockPressSettings({
      enabled: true,
      defaultApprover: PIO,
      allowSelfApproval: false,
      orgs: [{ orgPersonaId: ORG_A, required: false, approver: null }],
    })
    setMockExerciseStatus('paused')
    await open()
    choose('Routing for County EM', 'inherit')
    fireEvent.click(saveButton())
    expect(await screen.findByTestId('press-approval-confirm')).toBeInTheDocument()
  })

  it('does not confirm before the exercise is live', async () => {
    await turnOn()
    await saved()
    expect(screen.queryByTestId('press-approval-confirm')).toBeNull()
  })
})

describe('staff only', () => {
  it('a read-only role sees the values and no controls', async () => {
    writeMockPressSettings({
      enabled: true,
      defaultApprover: PIO,
      allowSelfApproval: false,
      orgs: [{ orgPersonaId: ORG_B, required: false, approver: null }],
    })
    control.can = false
    const { container } = await open()
    const view = screen.getByTestId('press-approval-readonly')
    expect(view).toHaveTextContent('publish: On')
    expect(view).toHaveTextContent('Default approver: PIO role')
    expect(within(view).getByTestId(`press-org-${ORG_B}`)).toHaveTextContent('Exempt')
    for (const role of ['button', 'checkbox', 'combobox']) {
      expect(screen.queryByRole(role)).toBeNull()
    }
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('says so when the server refuses the read', async () => {
    vi.spyOn(api, 'get').mockImplementation((url, config) =>
      url === '/press/settings'
        ? Promise.reject(Object.assign(new Error('x'), {
          isAxiosError: true, response: { status: 403, data: {} },
        }))
        : api.request({ ...config, url }))
    renderRunSheet(<PressApprovalPanel />)
    expect(await screen.findByTestId('press-approval-load-error'))
      .toHaveTextContent('Only a controller')
  })

  it('uses native, focusable controls', async () => {
    await open()
    choose('Routing for County EM', 'own')
    for (const element of [
      gate(), ...screen.getAllByRole('combobox'),
    ]) {
      expect(element.tagName).toMatch(/^(INPUT|SELECT)$/)
      element.focus()
      expect(element).toHaveFocus()
    }
  })

  it('has no serious axe violation, with the form and the confirm open', async () => {
    setMockExerciseStatus('live')
    const { container } = await open()
    fireEvent.click(gate())
    choose('Default approver', 'role:pio')
    choose('Routing for County EM', 'own')
    choose('Approver for County EM', 'role:pio')
    expect(await seriousAxeViolations(container)).toEqual([])
    fireEvent.click(saveButton())
    const dialog = await screen.findByTestId('press-approval-confirm')
    expect(await seriousAxeViolations(dialog)).toEqual([])
  })

  it('renders nothing while Press is switched out of the staff UI', async () => {
    hideChannels('press')
    const get = vi.spyOn(api, 'get')
    renderRunSheet(<PressApprovalPanel />)
    await waitFor(() => expect(get).toHaveBeenCalledWith('/exercise-context', expect.anything()))
    expect(screen.queryByText('Press release approval')).toBeNull()
    expect(get.mock.calls.map(call => call[0])).not.toContain('/press/settings')
  })
})
