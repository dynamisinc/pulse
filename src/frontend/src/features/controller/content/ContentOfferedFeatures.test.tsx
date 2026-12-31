/**
 * features/controller/content/ContentOfferedFeatures.test.tsx
 * ---------------------------------------------------------------------------
 * #936: Channel content with channels or Schedule switched out (`core/config/offeredFeatures`),
 * driven through the real shell and editor view over the in-memory content mock, which holds News,
 * Press and Weather items and outlets. Each test sets the switches it needs; none depends on the
 * values in `offeredFeatures.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import { renderRunSheet } from '../runSheet/runSheetTestHarness'
import { ContentAuthoringShell } from './ContentAuthoringShell'
import { contentMockControls, resetContentMock } from './contentMock'
import { DRAFT_ID, SCHEDULED_ID, TestEditor, renderEditorView, serverItem } from './contentTestKit'
import { registerContentKindEditor, resetContentKindEditorsForTests } from './kindEditors'
import { contentAuthoringDescription } from './routeMeta'
import { CONTENT_KINDS } from '@/features/channels/contract'
import { hideChannels, resetOfferedFeatures, setScheduledPublishOffered } from '@/test/offeredFeatures'

vi.mock('@/core/config/offeredFeatures', async () =>
  (await import('@/test/offeredFeatures')).offeredFeaturesMock())

vi.mock('@/features/controller/access/useCanControl', async importOriginal => ({
  ...(await importOriginal<object>()),
  useCanControl: () => true,
  useCanWriteChannelContent: () => true,
  useCanEditContent: () => true,
  useCanStaffPost: () => true,
  useCanStaffPin: () => true,
}))

beforeEach(() => {
  resetOfferedFeatures()
  resetContentMock()
  resetContentKindEditorsForTests()
  for (const kind of CONTENT_KINDS) registerContentKindEditor(kind, TestEditor)
})

afterEach(() => {
  resetOfferedFeatures()
  resetContentKindEditorsForTests()
})

/** The visible text of every option in a native filter select. */
function optionsOf(testId: string): string[] {
  const select = screen.getByTestId(testId) as HTMLSelectElement
  return Array.from(select.options).map(option => option.textContent ?? '')
}

/** The seeded headlines of one channel. */
function headlinesOf(channelId: string): string[] {
  return contentMockControls.snapshot()
    .filter(item => item.channelId === channelId)
    .map(item => item.headline)
}

describe('Channel content with Press and Weather switched out', () => {
  beforeEach(() => {
    hideChannels('press', 'weather')
  })

  it('offers only the News kind to create, and no "No editor" button for the others', async () => {
    // Press release has no editor in the app: prove it stays hidden rather than "No editor".
    resetContentKindEditorsForTests()
    registerContentKindEditor('article', TestEditor)
    renderRunSheet(<ContentAuthoringShell />)
    await screen.findAllByTestId('content-row')

    const group = screen.getByTestId('new-group')
    expect(within(group).getByTestId('new-kind-article')).toBeTruthy()
    for (const kind of ['release', 'weather_product', 'forecast']) {
      expect(within(group).queryByTestId(`new-kind-${kind}`)).toBeNull()
    }
    expect(group.textContent).not.toMatch(/No editor/)
  })

  it('lists no Press or Weather rows, and offers none of their filters or outlets', async () => {
    renderRunSheet(<ContentAuthoringShell />)
    const rows = await screen.findAllByTestId('content-row')
    const text = rows.map(row => row.textContent ?? '').join('\n')

    expect(headlinesOf('news').length).toBeGreaterThan(0)
    for (const headline of headlinesOf('news')) expect(text).toContain(headline)
    const hiddenHeadlines = [...headlinesOf('press'), ...headlinesOf('weather')]
    expect(hiddenHeadlines.length).toBeGreaterThan(0)
    for (const headline of hiddenHeadlines) expect(text).not.toContain(headline)

    expect(optionsOf('filter-channel')).toEqual(['All channels', 'News'])
    expect(optionsOf('filter-kind')).toEqual(['All kinds', 'Article'])
    expect(optionsOf('filter-outlet')).toEqual(['All outlets', 'Newsline 7'])
  })
})

describe('Channel content with everything offered', () => {
  it('offers every kind, row, filter and outlet', async () => {
    renderRunSheet(<ContentAuthoringShell />)
    const rows = await screen.findAllByTestId('content-row')
    const text = rows.map(row => row.textContent ?? '').join('\n')

    for (const kind of CONTENT_KINDS) expect(screen.getByTestId(`new-kind-${kind}`)).toBeTruthy()
    for (const headline of headlinesOf('weather')) expect(text).toContain(headline)
    expect(optionsOf('filter-channel')).toEqual(['All channels', 'News', 'Press', 'Weather'])
    // The filter lists every outlet, children included: the mock gives four org personas a
    // newsroom (a child of The Wire Room, as the live server does, press-room story 13), so those
    // are real outlets here too.
    expect(optionsOf('filter-outlet')).toEqual([
      'All outlets', 'Newsline 7', 'The Wire Room', 'The Weather Desk',
      'Fairhaven Water Utility Newsroom', 'Fairhaven Water Update Newsroom',
      'Fulton County EM Newsroom', 'Newsline 7 Newsroom',
    ])
  })
})

describe('the Schedule switch', () => {
  it('hides Schedule on a new item and a draft, but keeps Unschedule for a scheduled item', async () => {
    setScheduledPublishOffered(false)

    const fresh = await renderEditorView({ item: null })
    expect(screen.queryByTestId('action-schedule')).toBeNull()
    expect(screen.getByTestId('action-publish')).toBeTruthy()
    fresh.unmount()

    const draft = await renderEditorView({ item: serverItem(DRAFT_ID) })
    expect(screen.queryByTestId('action-schedule')).toBeNull()
    draft.unmount()

    await renderEditorView({ item: serverItem(SCHEDULED_ID) })
    expect(screen.queryByTestId('action-schedule')).toBeNull()
    expect(screen.getByTestId('action-unschedule')).toBeTruthy()
  })

  it('shows Schedule when it is offered', async () => {
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    expect(screen.getByTestId('action-schedule')).toBeTruthy()
  })
})

describe('the launcher line', () => {
  it('names everything when everything is offered', () => {
    expect(contentAuthoringDescription())
      .toBe('Write, schedule, publish and correct news, press and weather content.')
  })

  it('names only what is offered', () => {
    hideChannels('press', 'weather')
    setScheduledPublishOffered(false)
    expect(contentAuthoringDescription()).toBe('Write, publish and correct news content.')

    hideChannels('news')
    expect(contentAuthoringDescription()).toBe('Write, publish and correct channel content.')
  })
})
