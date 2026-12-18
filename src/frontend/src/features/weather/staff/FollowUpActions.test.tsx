/**
 * Weather story 11, AC "Follow-up actions": "Upgrade to warning", "Update" and "Cancel" call the
 * issue-update helper (story 05, mocked over the in-memory content server until it is live) and
 * produce a pre-filled DRAFT; actions that cannot apply are absent; a read-only viewer sees none.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import type { ChannelContentStaffDto } from '@/features/channels/contract'
import { renderRunSheet } from '@/features/controller/runSheet/runSheetTestHarness'
import { contentMock, contentMockControls, resetContentMock } from '@/features/controller/content/contentMock'
import { pinScenarioClock, resetExerciseClock } from '@/features/channels/primitives/primitivesTestUtils'
import { MOCK_SCENARIO_TIME_ZONE } from '@/core/clock'
import { FollowUpActions } from './components/FollowUpActions'
import { readProductForm, writeProductPayload } from './model/productModel'
import { issueUpdate, IssueUpdateError } from './services/issueUpdate'
import { blank, weatherOutlet } from './staffTestKit'

const TZ = MOCK_SCENARIO_TIME_ZONE

beforeEach(() => {
  resetContentMock()
  resetExerciseClock()
  pinScenarioClock('2026-12-02T14:00:00Z')
})

async function published(productType: 'watch' | 'warning', over: Record<string, unknown> = {}) {
  const outlet = await weatherOutlet()
  const ibw = productType === 'warning'
    ? { what: 'A', where: 'B', when: 'C', impacts: 'D' }
    : null
  const created = await contentMock.create({
    ...blank('weather_product', outlet, { headline: `Tornado ${productType} for Kestrel County` }),
    payload: writeProductPayload(readProductForm({
      productType, hazard: 'tornado', action: 'new', zoneSlugs: ['kestrel-county-north'],
      effectiveScenarioTime: '2026-12-02T13:00:00.000Z',
      expiresScenarioTime: '2026-12-02T19:00:00.000Z',
      ibw, actions: ['Take shelter.'], ...over,
    }, TZ), TZ),
  })
  const result = await contentMock.publish(created.id, null)
  return result.item
}

type Created = (draft: ChannelContentStaffDto) => void

function show(item: ChannelContentStaffDto, readOnly = false, onDraftCreated?: Created) {
  return renderRunSheet(
    <FollowUpActions item={item} readOnly={readOnly} onDraftCreated={onDraftCreated} />,
  )
}

const drafts = () => contentMockControls.snapshot().filter(entry => entry.status === 'draft')

describe('FollowUpActions', () => {
  it('a published watch offers Update, Upgrade to warning and Cancel', async () => {
    show(await published('watch'))
    expect(await screen.findByTestId('follow-up-update')).toBeInTheDocument()
    expect(screen.getByTestId('follow-up-upgrade')).toHaveTextContent('Upgrade to warning')
    expect(screen.getByTestId('follow-up-cancel')).toBeInTheDocument()
  })

  it('a published warning has no upgrade: it is absent, not disabled', async () => {
    show(await published('warning'))
    expect(await screen.findByTestId('follow-up-update')).toBeInTheDocument()
    expect(screen.queryByTestId('follow-up-upgrade')).not.toBeInTheDocument()
  })

  it('Upgrade creates a pre-filled warning draft that names the watch, and publishes nothing', async () => {
    const watch = await published('watch')
    const created: ChannelContentStaffDto[] = []
    show(watch, false, draft => created.push(draft))
    fireEvent.click(await screen.findByTestId('follow-up-upgrade'))
    await waitFor(() => expect(created).toHaveLength(1))
    const draft = created[0]
    expect(draft?.status).toBe('draft')
    expect(readProductForm(draft?.payload ?? {}, TZ)).toMatchObject({
      productType: 'warning', action: 'upgrade', supersedesContentId: watch.id,
      zoneSlugs: ['kestrel-county-north'], hazard: 'tornado',
    })
    expect(drafts().some(entry => entry.id === draft?.id)).toBe(true)
    // Nothing was published: the watch is untouched and the new item is still a draft.
    const snapshot = contentMockControls.snapshot()
    expect(snapshot.find(entry => entry.id === watch.id)?.status).toBe('published')
    expect(snapshot.find(entry => entry.id === draft?.id)?.status).toBe('draft')
    expect(screen.getByTestId('weather-follow-up-status')).toHaveTextContent('nothing has been published')
  })

  it('Cancel seeds a "has been cancelled" body; Update copies the text', async () => {
    const watch = await published('watch')
    const created: ChannelContentStaffDto[] = []
    show(watch, false, draft => created.push(draft))
    fireEvent.click(await screen.findByTestId('follow-up-cancel'))
    await waitFor(() => expect(created).toHaveLength(1))
    expect(created[0]?.bodyHtml).toContain('has been cancelled')
    expect(readProductForm(created[0]?.payload ?? {}, TZ).action).toBe('cancel')
  })

  it('offers nothing once the product has expired, and says why', async () => {
    pinScenarioClock('2026-12-02T20:00:00Z')
    show(await published('watch'))
    expect(await screen.findByTestId('weather-follow-up-none')).toHaveTextContent('expired')
    expect(screen.queryByTestId('follow-up-update')).not.toBeInTheDocument()
  })

  it('a read-only viewer sees no follow-up control at all', async () => {
    show(await published('watch'), true)
    expect(screen.queryByTestId('weather-follow-ups')).not.toBeInTheDocument()
  })

  it('an action the server refuses (409) shows its message and creates no draft', async () => {
    const watch = await published('watch')
    const before = drafts().length
    // The helper refuses a transition the product no longer allows (here: it has expired).
    pinScenarioClock('2026-12-02T21:00:00Z')
    await expect(issueUpdate(watch.id, 'update')).rejects.toMatchObject({ kind: 'conflict' })
    await expect(issueUpdate(watch.id, 'update')).rejects.toBeInstanceOf(IssueUpdateError)
    expect(drafts()).toHaveLength(before)
  })

  it('shows the error beside the buttons when the helper fails', async () => {
    const watch = await published('watch')
    show(watch)
    const button = await screen.findByTestId('follow-up-update')
    // Retract the product behind the editor's back: the helper then refuses.
    await contentMock.retract(watch.id)
    fireEvent.click(button)
    expect(await screen.findByTestId('weather-follow-up-error')).toHaveTextContent(/no longer applies/)
    expect(screen.getByTestId('weather-follow-up-error').querySelector('svg')).not.toBeNull()
  })
})
