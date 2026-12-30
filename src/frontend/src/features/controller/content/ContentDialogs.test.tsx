/**
 * features/controller/content/ContentDialogs.test.tsx
 * ---------------------------------------------------------------------------
 * Each publish-flow dialog on its own against the in-memory server: the HAPPY PATH (what goes on
 * the wire) and its GUARD (what stops it). Publish: explicit options, alert / post, length guard,
 * server refusal shown inline. Schedule: scenario / wall pair, past-time guard, options persisted
 * with the schedule, an owns-delivery-options kind sends none. Retract: type-to-confirm. The
 * options block: link-card preview, the "no paired account" note, and no false "no account"
 * while the personas are still loading (Low 5). Restore and Delete are covered through the view.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderRunSheet } from '../runSheet/runSheetTestHarness'
import { PublishDialog } from './PublishDialog'
import { PublishOptionsFields } from './PublishOptionsFields'
import { RetractDialog } from './RetractDialog'
import { ScheduleDialog } from './ScheduleDialog'
import { staffAlertsMock } from '../alerts/staffAlertsService'
import { makeStaffAlert } from '../alerts/staffAlerts.testUtils'
import { contentMock, contentMockControls, resetContentMock } from './contentMock'
import { defaultPublishOptionsState } from './publishOptions'
import { ContentApiError } from './types'
import { DRAFT_ID, firstWithStatus, serverItem } from './contentTestKit'

beforeEach(() => { resetContentMock() })
afterEach(() => { vi.restoreAllMocks() })

const noop = (): void => undefined

describe('PublishDialog', () => {
  it('publishes with explicit empty options by default', async () => {
    const publish = vi.spyOn(contentMock, 'publish')
    const onDone = vi.fn()
    renderRunSheet(
      <PublishDialog
        item={serverItem(DRAFT_ID)}
        ownsDeliveryOptions={false}
        suggestedSeverity={null}
        outletHandle="newsline7"
        onClose={noop}
        onDone={onDone}
      />,
    )
    fireEvent.click(await screen.findByTestId('publish-dialog-confirm'))
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    expect(publish).toHaveBeenCalledWith(DRAFT_ID, { alert: null, pairedPost: null })
    expect(onDone.mock.calls[0]?.[0].item.status).toBe('published')
  })

  it('sends a checked alert (severity suggested, headline verbatim) and a paired post', async () => {
    const publish = vi.spyOn(contentMock, 'publish')
    renderRunSheet(
      <PublishDialog
        item={serverItem(DRAFT_ID)}
        ownsDeliveryOptions={false}
        suggestedSeverity="emergency"
        outletHandle="newsline7"
        onClose={noop}
        onDone={noop}
      />,
    )
    const raise = await screen.findByTestId('option-raise-alert') as HTMLInputElement
    expect(raise.checked).toBe(false) // never raised by a suggestion alone
    fireEvent.click(raise)
    expect((screen.getByTestId('option-alert-severity') as HTMLSelectElement).value).toBe('emergency')
    expect((screen.getByTestId('option-alert-headline') as HTMLInputElement).value)
      .toBe(serverItem(DRAFT_ID).headline)
    fireEvent.click(screen.getByTestId('option-post-from-outlet'))
    expect(screen.getByTestId('option-link-card-title').textContent).toBe(serverItem(DRAFT_ID).headline)
    fireEvent.click(screen.getByTestId('publish-dialog-confirm'))
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1))
    const options = publish.mock.calls[0]?.[1]
    expect(options?.alert).toEqual({ severity: 'emergency', headline: null, expiresScenarioTime: null })
    expect(options?.pairedPost).toEqual({ text: serverItem(DRAFT_ID).headline })
  })

  it('guard: an over-long alert headline disables Publish and says why', async () => {
    renderRunSheet(
      <PublishDialog
        item={serverItem(DRAFT_ID)}
        ownsDeliveryOptions={false}
        suggestedSeverity={null}
        outletHandle={null}
        onClose={noop}
        onDone={noop}
      />,
    )
    fireEvent.click(await screen.findByTestId('option-raise-alert'))
    fireEvent.change(screen.getByTestId('option-alert-headline'), { target: { value: 'x'.repeat(201) } })
    expect((screen.getByTestId('publish-dialog-confirm') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByTestId('publish-options-error').textContent).toMatch(/200 characters/)
  })

  it('a kind that owns its delivery options shows no generic block and sends no options', async () => {
    const publish = vi.spyOn(contentMock, 'publish')
    renderRunSheet(
      <PublishDialog
        item={serverItem(DRAFT_ID)}
        ownsDeliveryOptions
        suggestedSeverity={null}
        outletHandle={null}
        onClose={noop}
        onDone={noop}
      />,
    )
    expect(await screen.findByTestId('publish-owns-delivery')).toBeTruthy()
    expect(screen.queryByTestId('publish-options')).toBeNull()
    fireEvent.click(screen.getByTestId('publish-dialog-confirm'))
    await waitFor(() => expect(publish).toHaveBeenCalledWith(DRAFT_ID, null))
  })

  it('shows a server refusal inline and keeps the dialog open', async () => {
    contentMockControls.failNext(new ContentApiError('invalid', 400, ['Alert headline is too long.']))
    const onDone = vi.fn()
    renderRunSheet(
      <PublishDialog
        item={serverItem(DRAFT_ID)}
        ownsDeliveryOptions={false}
        suggestedSeverity={null}
        outletHandle={null}
        onClose={noop}
        onDone={onDone}
      />,
    )
    fireEvent.click(await screen.findByTestId('publish-dialog-confirm'))
    expect((await screen.findByTestId('publish-dialog-errors')).textContent).toMatch(/Alert headline is too long/)
    expect(onDone).not.toHaveBeenCalled()
  })

  it('says the staff session ended on a 401', async () => {
    contentMockControls.failNext(new ContentApiError('unauthorized', 401, []))
    renderRunSheet(
      <PublishDialog
        item={serverItem(DRAFT_ID)}
        ownsDeliveryOptions={false}
        suggestedSeverity={null}
        outletHandle={null}
        onClose={noop}
        onDone={noop}
      />,
    )
    fireEvent.click(await screen.findByTestId('publish-dialog-confirm'))
    expect((await screen.findByTestId('publish-dialog-errors')).textContent)
      .toBe('Your staff session has ended. Sign in again.')
  })
})

describe('ScheduleDialog', () => {
  const FUTURE = '2099-06-01T10:00'

  it('schedules at the chosen exercise-zone time, shows the scenario / wall pair, persists the options', async () => {
    const schedule = vi.spyOn(contentMock, 'schedule')
    const onDone = vi.fn()
    renderRunSheet(
      <ScheduleDialog
        item={serverItem(DRAFT_ID)}
        ownsDeliveryOptions={false}
        suggestedSeverity={null}
        outletHandle={null}
        onClose={noop}
        onDone={onDone}
      />,
    )
    fireEvent.change(await screen.findByTestId('schedule-time'), { target: { value: FUTURE } })
    expect(screen.getByTestId('schedule-pair').textContent).toMatch(/Scenario.*Wall/)
    fireEvent.click(screen.getByTestId('option-raise-alert'))
    fireEvent.click(screen.getByTestId('schedule-dialog-confirm'))
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    const body = schedule.mock.calls[0]?.[1]
    expect(new Date(body?.scenarioTime ?? '').getUTCFullYear()).toBe(2099)
    expect(body?.options?.alert?.severity).toBe('advisory')
    expect(serverItem(DRAFT_ID).status).toBe('scheduled')
  })

  it('guard: a time already past is refused before any call', async () => {
    const schedule = vi.spyOn(contentMock, 'schedule')
    renderRunSheet(
      <ScheduleDialog
        item={serverItem(DRAFT_ID)}
        ownsDeliveryOptions={false}
        suggestedSeverity={null}
        outletHandle={null}
        onClose={noop}
        onDone={noop}
      />,
    )
    fireEvent.change(await screen.findByTestId('schedule-time'), { target: { value: '2001-01-01T00:00' } })
    expect((screen.getByTestId('schedule-dialog-confirm') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/already passed/)).toBeTruthy()
    expect(screen.queryByTestId('schedule-pair')).toBeNull()
    expect(schedule).not.toHaveBeenCalled()
  })

  it('guard: an empty time is refused', async () => {
    renderRunSheet(
      <ScheduleDialog
        item={serverItem(DRAFT_ID)}
        ownsDeliveryOptions={false}
        suggestedSeverity={null}
        outletHandle={null}
        onClose={noop}
        onDone={noop}
      />,
    )
    fireEvent.change(await screen.findByTestId('schedule-time'), { target: { value: '' } })
    expect((screen.getByTestId('schedule-dialog-confirm') as HTMLButtonElement).disabled).toBe(true)
  })

  it('a kind that owns its delivery options sends no options with the schedule', async () => {
    const schedule = vi.spyOn(contentMock, 'schedule')
    renderRunSheet(
      <ScheduleDialog
        item={serverItem(DRAFT_ID)}
        ownsDeliveryOptions
        suggestedSeverity={null}
        outletHandle={null}
        onClose={noop}
        onDone={noop}
      />,
    )
    fireEvent.change(await screen.findByTestId('schedule-time'), { target: { value: FUTURE } })
    fireEvent.click(screen.getByTestId('schedule-dialog-confirm'))
    await waitFor(() => expect(schedule).toHaveBeenCalledTimes(1))
    expect(schedule.mock.calls[0]?.[1]).not.toHaveProperty('options')
  })
})

describe('RetractDialog (type-to-confirm)', () => {
  it('stays disabled until RETRACT is typed (any case), then retracts', async () => {
    const published = firstWithStatus('published')
    const onDone = vi.fn()
    renderRunSheet(<RetractDialog item={published} onClose={noop} onDone={onDone} />)
    const confirm = await screen.findByTestId('retract-dialog-confirm') as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    fireEvent.change(screen.getByTestId('retract-confirm-input'), { target: { value: 'retrac' } })
    expect(confirm.disabled).toBe(true)
    fireEvent.change(screen.getByTestId('retract-confirm-input'), { target: { value: 'Retract' } })
    expect(confirm.disabled).toBe(false)
    fireEvent.click(confirm)
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    expect(onDone.mock.calls[0]?.[0].status).toBe('retracted')
  })

  it('Enter in the box does not retract before it matches', async () => {
    const retract = vi.spyOn(contentMock, 'retract')
    renderRunSheet(<RetractDialog item={firstWithStatus('published')} onClose={noop} onDone={noop} />)
    const input = await screen.findByTestId('retract-confirm-input')
    fireEvent.submit(input.closest('form') as HTMLFormElement)
    expect(retract).not.toHaveBeenCalled()
  })
})

describe('RetractDialog and the alert the item raised (#1101)', () => {
  afterEach(() => staffAlertsMock.set([]))

  const retractWith = async (item: ReturnType<typeof firstWithStatus>) => {
    const retract = vi.spyOn(contentMock, 'retract')
    renderRunSheet(<RetractDialog item={item} onClose={noop} onDone={noop} />)
    fireEvent.change(await screen.findByTestId('retract-confirm-input'), { target: { value: 'RETRACT' } })
    return retract
  }

  it('asks about the alert, offers yes, and clears it with the item', async () => {
    const item = firstWithStatus('published')
    staffAlertsMock.set([makeStaffAlert({ contentId: item.id })])
    const retract = await retractWith(item)
    expect(await screen.findByRole('checkbox', { name: /also clear its alert/i })).toBeChecked()
    fireEvent.click(screen.getByTestId('retract-dialog-confirm'))
    await waitFor(() => expect(retract).toHaveBeenCalledWith(item.id, true))
  })

  it('leaves the alert up when the controller says so', async () => {
    const item = firstWithStatus('published')
    staffAlertsMock.set([makeStaffAlert({ contentId: item.id })])
    const retract = await retractWith(item)
    fireEvent.click(await screen.findByTestId('retract-clear-alert'))
    fireEvent.click(screen.getByTestId('retract-dialog-confirm'))
    await waitFor(() => expect(retract).toHaveBeenCalledWith(item.id, false))
  })

  it('does not ask when the only alert came from another item', async () => {
    staffAlertsMock.set([makeStaffAlert({ contentId: 'another' })])
    await retractWith(firstWithStatus('published'))
    expect(screen.queryByTestId('retract-clear-alert')).toBeNull()
  })
})

describe('PublishOptionsFields', () => {
  const state = defaultPublishOptionsState({ headline: 'H' })
  const props = {
    state, onChange: noop, headline: 'H', outletName: 'NewsLine 7', permalink: '/news/x/h',
    severitySuggested: false, error: null,
  }

  it('says there is no paired account when there is none', () => {
    renderRunSheet(<PublishOptionsFields {...props} outletHandle={null} />)
    return screen.findByText(/no paired Social account/).then(() => {
      expect((screen.getByTestId('option-post-from-outlet') as HTMLInputElement).disabled).toBe(true)
    })
  })

  it('does NOT claim there is no account while the personas are still loading', async () => {
    renderRunSheet(<PublishOptionsFields {...props} outletHandle={null} outletHandleLoading />)
    expect((await screen.findByTestId('option-no-handle')).textContent).toMatch(/Checking/)
    expect(screen.queryByText(/no paired Social account/)).toBeNull()
  })

  it('names the handle when there is one', async () => {
    renderRunSheet(<PublishOptionsFields {...props} outletHandle="newsline7" />)
    expect(await screen.findByText('Post from @newsline7')).toBeTruthy()
    expect((screen.getByTestId('option-post-from-outlet') as HTMLInputElement).disabled).toBe(false)
  })
})
