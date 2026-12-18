/**
 * Sibling keys on the article page root: every injected slot's boundary is keyed per item, and
 * two boundaries that are direct siblings (breaking and the view-telemetry host) must not share
 * a key (React: "two children with the same key"). Rendered under <StrictMode> with every slot
 * and a telemetry hook supplied; `console.error` is spied, and swaps (item -> item, item ->
 * tombstone) are re-rendered. The hook's mount count per item is pinned too: a key change must
 * not add a remount.
 */
import { StrictMode, useEffect } from 'react'
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NEUTRAL_SKIN_TOKENS, SkinScope } from '@/features/channels'
import { installScenarioClock } from './articleTestSetup'
import {
  ALL_SLOTS,
  FULL_ARTICLE,
  MOCK_RETRACTED_RELEASE,
  OUTLET,
  tombstoneStub,
} from './articleTestUtils'
import { ArticlePage } from '.'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

installScenarioClock()

afterEach(() => {
  vi.restoreAllMocks()
})

const SECOND = { ...FULL_ARTICLE, id: 'second-item', slug: 'second', headline: 'Second headline' }

function setup() {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const mounts: string[] = []
  const useViewTelemetry = (item: { id: string }) => {
    useEffect(() => {
      mounts.push(item.id)
    }, [item.id])
  }
  const page = (item: Parameters<typeof ArticlePage>[0]['item']) => (
    <StrictMode>
      <MemoryRouter>
        <SkinScope scopeId="outlet-keys" tokens={NEUTRAL_SKIN_TOKENS}>
          <ArticlePage
            outlet={OUTLET}
            item={item}
            {...ALL_SLOTS}
            tombstone={tombstoneStub}
            useViewTelemetry={useViewTelemetry}
          />
        </SkinScope>
      </MemoryRouter>
    </StrictMode>
  )
  const view = render(page(FULL_ARTICLE))
  return { errors, mounts, view, page }
}

const keyComplaints = (errors: ReturnType<typeof setup>['errors']) =>
  errors.mock.calls.filter(call => /same key|unique "key"/i.test(call.map(String).join(' ')))

describe('article page sibling keys', () => {
  it('no duplicate-key error with every slot and telemetry supplied', () => {
    const { errors, mounts } = setup()
    expect(keyComplaints(errors)).toEqual([])
    // StrictMode runs the mount effect twice for the one mounted host.
    expect(mounts).toEqual([FULL_ARTICLE.id, FULL_ARTICLE.id])
  })

  it('a swap to another item re-renders cleanly and remounts the host exactly once', () => {
    const { errors, mounts, view, page } = setup()
    view.rerender(page(SECOND))
    expect(keyComplaints(errors)).toEqual([])
    expect(mounts).toEqual([FULL_ARTICLE.id, FULL_ARTICLE.id, SECOND.id, SECOND.id])
    expect(view.container.querySelector('[data-testid="slot-breaking"]'))
      .toHaveAttribute('data-item', SECOND.id)
  })

  it('a swap to a tombstone drops both boundaries cleanly, then back', () => {
    const { errors, mounts, view, page } = setup()
    view.rerender(page(MOCK_RETRACTED_RELEASE))
    expect(keyComplaints(errors)).toEqual([])
    expect(view.container.querySelector('[data-testid="slot-breaking"]')).toBeNull()
    expect(mounts).toHaveLength(2)
    view.rerender(page(FULL_ARTICLE))
    expect(keyComplaints(errors)).toEqual([])
    expect(mounts).toHaveLength(4)
  })
})
