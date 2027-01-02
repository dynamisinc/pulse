/**
 * The refused-schedule notice in the composer: shown for a draft whose scheduled publish was
 * refused (`scheduleRefused`), in SCENARIO time in the exercise zone (COR-053), as static text
 * (no new live region, #1043); not shown for any other release, an older server's DTO, or once
 * the author schedules again. The real composer and press mock adapter run.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, screen, within } from '@testing-library/react'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import type { ReleaseAuthorDto } from '../../contract'
import {
  MOCK_EMBARGOED_RELEASE_AUTHOR,
  MOCK_HARBOR_ORG,
  MOCK_KESTREL_ORG,
  MOCK_REFUSED_RELEASE_AUTHOR,
  MOCK_RETURNED_RELEASE_AUTHOR,
} from '../../mocks'
import { ReleaseComposer, type ComposerSlotContext } from './ReleaseComposer'
import { SCHEDULE_REFUSED_TITLE, scheduleRefusedText } from './scheduleRefusedText'
import { installComposerHarness, renderWithProviders } from './testing/composerTestUtils'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

installComposerHarness()

afterEach(() => {
  vi.restoreAllMocks()
})

const BOTH = [MOCK_KESTREL_ORG, MOCK_HARBOR_ORG]
const REGIONS = '[aria-live], [role="status"], [role="alert"]'

type ComposerProps = Partial<Parameters<typeof ReleaseComposer>[0]>

function mount(release: ReleaseAuthorDto, props: ComposerProps = {}) {
  return renderWithProviders(
    <ReleaseComposer orgs={BOTH} initialRelease={release} debounceMs={15} {...props} />,
  )
}

describe('the refused-schedule notice', () => {
  it('shows when a refused draft was due (scenario time, exercise zone) and what to do', () => {
    mount(MOCK_REFUSED_RELEASE_AUTHOR)
    const notice = screen.getByTestId('schedule-refused-notice')
    expect(within(notice).getByRole('heading', { name: SCHEDULE_REFUSED_TITLE })).toBeTruthy()
    // 2026-12-02T14:00-06:00 is 3:00 PM in New York.
    expect(notice.textContent).toContain('This release was not published at Dec 2, 2026, 3:00 PM')
    expect(notice.textContent).toContain('EST')
    expect(notice.textContent).toContain(
      'It is back in your drafts; check it and publish or schedule it again.',
    )
    // The sheet stays editable: the notice asks the author to check it and send it again.
    expect(screen.queryByTestId('locked-note')).toBeNull()
    expect(screen.getByRole('region', { name: SCHEDULE_REFUSED_TITLE })).toBe(notice)
  })

  it('reads the scenario time it was due, never the wall clock', () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2031, 5, 1, 9, 30))
    mount(MOCK_REFUSED_RELEASE_AUTHOR)
    const text = screen.getByTestId('schedule-refused-notice').textContent ?? ''
    expect(text).toContain(scheduleRefusedText('2026-12-02T14:00:00-06:00', 'America/New_York'))
    expect(text).not.toMatch(/2031|Jun/)
    // The zone is the exercise's: the same instant reads 2:00 PM in Chicago.
    expect(scheduleRefusedText('2026-12-02T14:00:00-06:00', 'America/Chicago')).toContain('2:00 PM')
  })

  it('adds no live region: the composer keeps its two', () => {
    const { container } = mount(MOCK_REFUSED_RELEASE_AUTHOR)
    const notice = screen.getByTestId('schedule-refused-notice')
    expect(notice.matches(REGIONS)).toBe(false)
    expect(notice.querySelector(REGIONS)).toBeNull()
    expect(container.querySelectorAll(REGIONS)).toHaveLength(2)
  })

  it('has no serious axe violation', async () => {
    const { container } = mount(MOCK_REFUSED_RELEASE_AUTHOR)
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it.each([
    ['a draft with no refusal', { ...MOCK_REFUSED_RELEASE_AUTHOR, scheduleRefused: null }],
    ['an older server that omits the field', (() => {
      const { scheduleRefused: _omitted, ...rest } = MOCK_REFUSED_RELEASE_AUTHOR
      return rest
    })()],
    ['a scheduled release', MOCK_EMBARGOED_RELEASE_AUTHOR],
    ['a scheduled release carrying a stale flag', {
      ...MOCK_EMBARGOED_RELEASE_AUTHOR,
      scheduleRefused: { dueScenarioTime: '2026-12-02T14:00:00-06:00' },
    }],
    ['a returned release', MOCK_RETURNED_RELEASE_AUTHOR],
  ] as const)('is not shown for %s', (_, release) => {
    mount(release as ReleaseAuthorDto)
    expect(screen.queryByTestId('schedule-refused-notice')).toBeNull()
  })

  it('goes once the author schedules it again (the answered DTO no longer carries it)', () => {
    const slot: { context: ComposerSlotContext | null } = { context: null }
    const publishPanel = (c: ComposerSlotContext) => {
      slot.context = c
      return <p>panel</p>
    }
    mount(MOCK_REFUSED_RELEASE_AUTHOR, { publishPanel })
    expect(screen.getByTestId('schedule-refused-notice')).toBeTruthy()
    const context = slot.context
    if (context === null) throw new Error('the publish panel slot was not rendered')
    act(() => {
      context.adoptRelease({
        ...MOCK_REFUSED_RELEASE_AUTHOR,
        state: 'scheduled',
        scheduledScenarioTime: '2026-12-02T18:00:00-06:00',
        scheduleRefused: null,
        version: MOCK_REFUSED_RELEASE_AUTHOR.version + 1,
      })
    })
    expect(screen.queryByTestId('schedule-refused-notice')).toBeNull()
  })

  it('falls back to a timeless sentence when the due time does not read', () => {
    expect(scheduleRefusedText('not a time', 'America/New_York')).toBe(
      'This release was not published as scheduled. '
        + 'It is back in your drafts; check it and publish or schedule it again.',
    )
  })
})
