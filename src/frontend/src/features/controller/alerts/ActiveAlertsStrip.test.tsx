import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderRunSheet } from '../runSheet/runSheetTestHarness'
import { ActiveAlertsStrip, OUTCOME_SHOWN_MS } from './ActiveAlertsStrip'
import * as service from './staffAlertsService'
import { isStaffAlert, staffAlertsMock } from './staffAlertsService'
import { makeStaffAlert } from './staffAlerts.testUtils'

const access = vi.hoisted(() => ({ canControl: true }))
vi.mock('../access', async importOriginal => ({
  ...(await importOriginal<typeof import('../access')>()),
  useCanControl: () => access.canControl,
}))

afterEach(() => {
  access.canControl = true
  staffAlertsMock.set([])
  vi.restoreAllMocks()
})

const renderStrip = () => renderRunSheet(<MemoryRouter><ActiveAlertsStrip /></MemoryRouter>)

describe('ActiveAlertsStrip', () => {
  it('shows nothing while nothing is on the alert bar', async () => {
    renderStrip()
    expect((await screen.findByRole('region', { name: 'Active alerts' })).textContent).toBe('')
  })

  it('says the severity in words, when it was raised, and links the item it came from', async () => {
    staffAlertsMock.set([makeStaffAlert()])
    renderStrip()
    const row = await screen.findByTestId('active-alert')
    expect(row).toHaveTextContent('Advisory')
    expect(row).toHaveTextContent('Bridge closed')
    expect(row).toHaveTextContent(/Raised .+ exercise time by a staff member/)
    expect(screen.getByRole('link', { name: 'Route 9 bridge closed' }))
      .toHaveAttribute('href', '/staff/content?item=item-1')
  })

  it('clears only after a confirmation, then says so', async () => {
    staffAlertsMock.set([makeStaffAlert()])
    const clear = vi.spyOn(service, 'clearStaffAlert')
    renderStrip()
    fireEvent.click(await screen.findByRole('button', { name: 'Clear alert: Bridge closed' }))
    expect(clear).not.toHaveBeenCalled()
    expect(screen.queryByTestId('clear-alert-weather-note')).toBeNull()
    fireEvent.click(await screen.findByTestId('clear-alert-dialog-confirm'))
    await waitFor(() => expect(screen.queryByTestId('active-alert')).toBeNull())
    expect(screen.getByTestId('active-alerts-outcome')).toHaveTextContent('Alert cleared.')
  })

  it('takes no space again a while after the last alert was cleared', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      staffAlertsMock.set([makeStaffAlert()])
      renderStrip()
      fireEvent.click(await screen.findByTestId('clear-alert'))
      fireEvent.click(await screen.findByTestId('clear-alert-dialog-confirm'))
      await waitFor(() =>
        expect(screen.getByTestId('active-alerts-outcome')).toHaveTextContent('Alert cleared.'))
      act(() => { vi.advanceTimersByTime(OUTCOME_SHOWN_MS) })
      expect(screen.getByTestId('active-alerts').textContent).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not call an alert that the weather product put back up a staff action', async () => {
    staffAlertsMock.set([
      makeStaffAlert({ sourceChannel: 'weather', actingHumanId: 'weather-lifecycle' }),
    ])
    renderStrip()
    expect(await screen.findByTestId('active-alert')).toHaveTextContent('by the weather forecast')
  })

  it('warns that a weather alert comes back while its product asks for one', async () => {
    staffAlertsMock.set([makeStaffAlert({ sourceChannel: 'weather' })])
    renderStrip()
    fireEvent.click(await screen.findByTestId('clear-alert'))
    expect(await screen.findByTestId('clear-alert-weather-note')).toHaveTextContent(/retract or cancel/)
  })

  it('keeps the dialog open and says participants still see it when the clear fails', async () => {
    staffAlertsMock.set([makeStaffAlert()])
    vi.spyOn(service, 'clearStaffAlert').mockRejectedValue(new Error('down'))
    renderStrip()
    fireEvent.click(await screen.findByTestId('clear-alert'))
    fireEvent.click(await screen.findByTestId('clear-alert-dialog-confirm'))
    expect(await screen.findByTestId('clear-alert-dialog-errors')).toHaveTextContent('participants still see it')
    expect(screen.getByTestId('active-alert')).toBeInTheDocument()
  })

  it('gives staff who cannot control the list without the button', async () => {
    access.canControl = false
    staffAlertsMock.set([makeStaffAlert()])
    renderStrip()
    await screen.findByTestId('active-alert')
    expect(screen.queryByTestId('clear-alert')).toBeNull()
  })

  it('says so when the alerts cannot be read, rather than showing none', async () => {
    vi.spyOn(service, 'fetchStaffAlerts').mockRejectedValue(new Error('down'))
    renderStrip()
    expect(await screen.findByTestId('active-alerts-failed')).toBeInTheDocument()
  })
})

describe('isStaffAlert', () => {
  it('takes the contract and nothing less', () => {
    expect(isStaffAlert(makeStaffAlert())).toBe(true)
    expect(isStaffAlert({ ...makeStaffAlert(), severity: 'severe' })).toBe(false)
    expect(isStaffAlert({ ...makeStaffAlert(), scenarioTime: 'soon' })).toBe(false)
    expect(isStaffAlert({ ...makeStaffAlert(), actingHumanId: undefined })).toBe(false)
  })
})
