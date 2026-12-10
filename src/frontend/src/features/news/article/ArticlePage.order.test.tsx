/**
 * Story 04 AC "Slot order is fixed" and AC "Invisible telemetry (NWS-030)".
 * Rendered under two REAL skins (Newsline 7, Courier-Ledger) and three FAKE token files
 * (National Wire, The Scoop, a fifth outlet), since the other real token files are not on main.
 */
import { render, screen } from '@testing-library/react'
import { useEffect, useRef } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { NEUTRAL_SKIN_TOKENS, SkinScope } from '@/features/channels'
import { installScenarioClock } from './articleTestSetup'
import { ArticlePage } from '.'
import {
  ALL_SLOTS,
  FULL_ARTICLE,
  MOCK_RETRACTED_RELEASE,
  OUTLET,
  SKINS,
  renderArticle,
} from './articleTestUtils'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

installScenarioClock()

/** The page's landmark elements in DOM order. */
function landmarkSequence(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('header, nav, main, article, footer'))
    .map(el => el.tagName.toLowerCase())
}

/** Each slot's marker, in the order D3-P1 requires. */
const ORDERED_SELECTORS: readonly (readonly [string, string])[] = [
  ['masthead', '[data-masthead]'],
  ['breaking', '[data-testid="slot-breaking"]'],
  ['kicker', '[data-article-kicker]'],
  ['headline', 'h1'],
  ['dek', '[data-article-dek]'],
  ['byline', '[data-article-byline]'],
  ['dateline', '[data-testid="scenario-dateline"]'],
  ['share', '[data-testid="slot-share"]'],
  ['hero', '[data-testid="slot-hero"]'],
  ['body', '[data-testid="sanitized-body"]'],
  ['correction', '[data-testid="slot-correction"]'],
  ['footer', '[data-testid="slot-footer"]'],
]

describe('slot order is fixed (every skin)', () => {
  it.each(SKINS)('%s: masthead, breaking, head, byline row, hero, body, correction, footer', (_name, tokens) => {
    const { container } = renderArticle(ALL_SLOTS, tokens)
    const found = ORDERED_SELECTORS.map(([name, selector]) => {
      const el = container.querySelector(selector)
      if (el === null) throw new Error(`slot "${name}" not rendered (${selector})`)
      return el
    })
    for (let i = 1; i < found.length; i += 1) {
      const before = found[i - 1] as Element
      const after = found[i] as Element
      expect(
        before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING,
        `${ORDERED_SELECTORS[i - 1]?.[0]} must precede ${ORDERED_SELECTORS[i]?.[0]}`,
      ).toBeTruthy()
    }
  })

  it('the landmark sequence is identical across all five skins', () => {
    const sequences = SKINS.map(([, tokens]) => {
      const { container, unmount } = renderArticle(ALL_SLOTS, tokens)
      const sequence = landmarkSequence(container)
      unmount()
      return sequence
    })
    expect(sequences[0]).toEqual(['header', 'nav', 'main', 'article', 'footer'])
    for (const sequence of sequences) expect(sequence).toEqual(sequences[0])
  })

  it('the rail follows the body and correction in the DOM, before the footer', () => {
    const { container } = renderArticle(ALL_SLOTS, SKINS[1]?.[1])
    const correction = container.querySelector('[data-testid="slot-correction"]') as Element
    const rail = container.querySelector('[data-testid="slot-rail"]') as Element
    const footer = container.querySelector('[data-testid="slot-footer"]') as Element
    expect(correction.compareDocumentPosition(rail) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(rail.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('absent slots render nothing and leave the rest in order', () => {
    const { container } = renderArticle({}, SKINS[0]?.[1])
    expect(container.querySelector('[data-article-slot="hero"]')).toBeNull()
    expect(container.querySelector('[data-article-slot="correction"]')).toBeNull()
    expect(container.querySelector('footer')).toBeNull()
    expect(container.querySelector('[data-testid="sanitized-body"]')).not.toBeNull()
  })

  it('the DOM order does not depend on the order props are passed', () => {
    const { container } = renderArticle(
      {
        footer: ALL_SLOTS.footer,
        correction: ALL_SLOTS.correction,
        hero: ALL_SLOTS.hero,
        breaking: ALL_SLOTS.breaking,
      },
      SKINS[0]?.[1],
    )
    const ids = Array.from(container.querySelectorAll('[data-testid^="slot-"]'))
      .map(el => el.getAttribute('data-testid'))
    expect(ids).toEqual(['slot-breaking', 'slot-hero', 'slot-correction', 'slot-footer'])
  })

  it('every slot receives the item and the finalized skin tokens', () => {
    const seen: { item: string; accent: string }[] = []
    function Spy({ item, skin }: { item: { id: string }; skin: { palette: { accent: string } } }) {
      seen.push({ item: item.id, accent: skin.palette.accent })
      return null
    }
    renderArticle({ hero: Spy, breaking: Spy, correction: Spy, footer: Spy }, SKINS[1]?.[1])
    expect(seen).toHaveLength(4)
    for (const entry of seen) {
      expect(entry.item).toBe(FULL_ARTICLE.id)
      expect(entry.accent).toBe('#7a2a25')
    }
  })
})

describe('invisible telemetry (NWS-030)', () => {
  it('mounts the injected view hook exactly once for a published item', () => {
    const hook = vi.fn()
    renderArticle({ useViewTelemetry: hook })
    expect(hook).toHaveBeenCalledTimes(1)
    expect(hook).toHaveBeenCalledWith(FULL_ARTICLE)
  })

  it.each([
    ['loading', { item: undefined, isLoading: true }],
    ['error', { item: undefined, isError: true }],
    ['retracted', { item: MOCK_RETRACTED_RELEASE }],
  ] as const)('does not mount the hook while %s', (_name, props) => {
    const hook = vi.fn()
    renderArticle({ ...props, useViewTelemetry: hook })
    expect(hook).not.toHaveBeenCalled()
  })

  it('swapping item A for item B remounts it: B fires, A\'s cleanup runs', () => {
    const events: string[] = []
    function useTrack(item: { id: string }) {
      // Mount-only, like a real view / dwell hook: only a remount can fire it for B.
      const id = useRef(item.id).current
      useEffect(() => {
        events.push(`view:${id}`)
        return () => { events.push(`cleanup:${id}`) }
      }, [id])
    }
    const other = { ...FULL_ARTICLE, id: 'other-article-id', slug: 'other' }
    const view = renderArticle({ item: FULL_ARTICLE, useViewTelemetry: useTrack })
    expect(events).toEqual([`view:${FULL_ARTICLE.id}`])
    view.rerender(
      <MemoryRouter>
        <SkinScope scopeId="outlet-newsline-7" tokens={NEUTRAL_SKIN_TOKENS}>
          <ArticlePage outlet={OUTLET} item={other} useViewTelemetry={useTrack} />
        </SkinScope>
      </MemoryRouter>,
    )
    expect(events).toEqual([
      `view:${FULL_ARTICLE.id}`,
      `cleanup:${FULL_ARTICLE.id}`,
      'view:other-article-id',
    ])
  })

  it('a changed hook identity on the same item does not change the hook list', () => {
    const first = vi.fn()
    const second = vi.fn(() => { useEffect(() => undefined, []) })
    const view = renderArticle({ useViewTelemetry: first })
    view.rerender(
      <MemoryRouter>
        <SkinScope scopeId="outlet-newsline-7" tokens={NEUTRAL_SKIN_TOKENS}>
          <ArticlePage outlet={OUTLET} item={FULL_ARTICLE} useViewTelemetry={second} />
        </SkinScope>
      </MemoryRouter>,
    )
    expect(second).not.toHaveBeenCalled()
    expect(first).toHaveBeenCalledTimes(2)
  })

  it.each(SKINS)('%s: no view count, dwell, trending or reader indicator', (_name, tokens) => {
    const { container } = renderArticle({ ...ALL_SLOTS, useViewTelemetry: vi.fn() }, tokens)
    const text = container.textContent ?? ''
    expect(text).not.toMatch(
      /\bviews?\b|\bviewed\b|trending|reading now|readers?\b|dwell|\d+\s*mins?\s+read/i,
    )
    expect(container.querySelector('[data-views], [data-trending], [data-readers]')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })
})

describe('a throwing slot (review L3)', () => {
  it.each(['breaking', 'hero', 'correction', 'rail', 'footer', 'share'] as const)(
    'a throwing %s slot renders nothing and the article stays up',
    slot => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      try {
        const Boom = () => { throw new Error('slot failed') }
        const { container } = renderArticle({ ...ALL_SLOTS, [slot]: Boom }, SKINS[0]?.[1])
        expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument()
        expect(container.querySelector('[data-testid="sanitized-body"]')).not.toBeNull()
        if (slot !== 'share') {
          expect(container.querySelector(`[data-testid="slot-${slot}"]`)).toBeNull()
        }
      } finally {
        spy.mockRestore()
      }
    },
  )
})

describe('slot failure isolation (review M1, M2)', () => {
  const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => undefined)

  it('a slot that threw on article A renders again for article B (reset per item)', () => {
    const spy = quiet()
    try {
      const B = { ...FULL_ARTICLE, id: 'article-b', slug: 'b' }
      function Flaky({ item }: { item: { id: string } }) {
        if (item.id === FULL_ARTICLE.id) throw new Error('A fails')
        return <div data-testid="flaky">ok</div>
      }
      const view = renderArticle({ item: FULL_ARTICLE, hero: Flaky })
      expect(screen.queryByTestId('flaky')).toBeNull()
      view.rerender(
        <MemoryRouter>
          <SkinScope scopeId="outlet-newsline-7" tokens={NEUTRAL_SKIN_TOKENS}>
            <ArticlePage outlet={OUTLET} item={B} hero={Flaky} />
          </SkinScope>
        </MemoryRouter>,
      )
      expect(screen.getByTestId('flaky')).toBeInTheDocument()
    } finally {
      spy.mockRestore()
    }
  })

  it('a throwing telemetry hook leaves the article standing', () => {
    const spy = quiet()
    try {
      const boom = () => { throw new Error('analytics down') }
      const { container } = renderArticle({ ...ALL_SLOTS, useViewTelemetry: boom })
      expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument()
      expect(container.querySelector('[data-testid="sanitized-body"]')).not.toBeNull()
      expect(container.querySelector('[data-testid="slot-footer"]')).not.toBeNull()
    } finally {
      spy.mockRestore()
    }
  })

  it('logs a slot failure in development only', async () => {
    const { SlotBoundary } = await import('./SlotBoundary')
    const spy = quiet()
    try {
      const Boom = () => { throw new Error('x') }
      vi.stubEnv('DEV', false)
      const prod = render(<SlotBoundary slot="s"><Boom /></SlotBoundary>)
      prod.unmount()
      const prodLogs = spy.mock.calls.filter(call => String(call[0]).includes('"s" slot')).length
      vi.stubEnv('DEV', true)
      render(<SlotBoundary slot="s"><Boom /></SlotBoundary>)
      const devLogs = spy.mock.calls.filter(call => String(call[0]).includes('"s" slot')).length
      expect(prodLogs).toBe(0)
      expect(devLogs).toBe(1)
    } finally {
      vi.unstubAllEnvs()
      spy.mockRestore()
    }
  })

  it('SlotBoundary renders its fallback when given one', async () => {
    const { SlotBoundary } = await import('./SlotBoundary')
    const spy = quiet()
    try {
      const Boom = () => { throw new Error('x') }
      render(<SlotBoundary slot="s" fallback={<p>fallback</p>}><Boom /></SlotBoundary>)
      expect(screen.getByText('fallback')).toBeInTheDocument()
    } finally {
      spy.mockRestore()
    }
  })
})
