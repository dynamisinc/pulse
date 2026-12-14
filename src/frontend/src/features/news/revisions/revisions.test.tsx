/**
 * Story 08, component level: the correction slot and the tombstone on the real article page,
 * in both REAL skins. Mount-level (route, live stream, cache) tests are in
 * `../NewsChannel.revisions.test.tsx`.
 *
 * The two-worlds gate reads this file as text: no import statement of a banned module is ever
 * written here (none is needed).
 */
import { StrictMode, useLayoutEffect, type ReactNode } from 'react'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import {
  SkinScope,
  type ChannelContentDto,
  type ChannelContentTombstoneDto,
  type ContentRevisionDto,
  type OutletSkinTokens,
} from '@/features/channels'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { ArticlePage } from '../article'
import { installScenarioClock } from '../article/articleTestSetup'
import { FULL_ARTICLE, OUTLET, SKINS, renderArticle } from '../article/articleTestUtils'
import { NewsPageContext } from '../containers/newsPageContext'
import { CorrectionSlot, RetractedTombstone } from '.'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

installScenarioClock()

const REAL_SKINS = SKINS.filter(([name]) => name.includes('(real)'))

const correction = (
  number: number,
  scenarioTime: string,
  note: string | null,
): ContentRevisionDto => ({ number, kind: 'correction', scenarioTime, note })

const withRevisions = (revisions: ContentRevisionDto[], over: Partial<ChannelContentDto> = {}) => ({
  ...FULL_ARTICLE,
  revisions,
  ...over,
})

const TOMBSTONE: ChannelContentTombstoneDto = {
  id: FULL_ARTICLE.id,
  channelId: FULL_ARTICLE.channelId,
  kind: FULL_ARTICLE.kind,
  outlet: FULL_ARTICLE.outlet,
  slug: FULL_ARTICLE.slug,
  permalink: FULL_ARTICLE.permalink,
  state: 'retracted',
  retractedScenarioTime: '2026-12-02T15:40:00Z',
}

describe.each(REAL_SKINS)('visible correction in %s', (_name, tokens) => {
  const item = withRevisions([
    correction(2, '2026-12-02T15:30:00Z', 'The second fix.'),
    correction(1, '2026-12-02T15:10:00Z', 'The first fix.'),
  ], { updatedScenarioTime: '2026-12-02T15:30:00Z' })

  it('is a named role=note section with a labelled note per correction, oldest first', () => {
    renderArticle({ item, correction: CorrectionSlot }, tokens)
    const section = screen.getByRole('note', { name: 'Corrections to this story' })
    expect(section.tagName).toBe('SECTION')
    const notes = within(section).getAllByRole('listitem')
    expect(notes).toHaveLength(2)
    expect(notes[0]).toHaveTextContent('The first fix.')
    expect(notes[1]).toHaveTextContent('The second fix.')
    const label = String(tokens.ext?.news?.correctionLabel)
    for (const note of notes) expect(note).toHaveTextContent(label)
  })

  it('shows each correction in SCENARIO time in the exercise zone (2031 wall clock is pinned)', () => {
    renderArticle({ item, correction: CorrectionSlot }, tokens)
    const section = screen.getByRole('note', { name: 'Corrections to this story' })
    const times = [...section.querySelectorAll('time')].map(node => node.getAttribute('datetime'))
    expect(times).toEqual(['2026-12-02T15:10:00Z', '2026-12-02T15:30:00Z'])
    expect(section.textContent).toContain('10:10 AM')
    expect(section.textContent).not.toContain('2031')
  })

  it('sits after the body and before the page footer', () => {
    const { container } = renderArticle({
      item,
      correction: CorrectionSlot,
      footer: () => <p>discussion</p>,
    }, tokens)
    const body = container.querySelector('[data-article-slot="body"]') as Element
    const slot = container.querySelector('[data-article-slot="correction"]') as Element
    const footer = container.querySelector('footer') as Element
    expect(body.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(slot.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('moves the head block stamp too, and the note carries text + icon, not colour alone', () => {
    const { container } = renderArticle({ item, correction: CorrectionSlot }, tokens)
    expect(screen.getByTestId('scenario-dateline-updated')).toHaveTextContent('Updated')
    const note = container.querySelector('[data-correction-note]') as Element
    expect(note.querySelector('svg[aria-hidden="true"]')).not.toBeNull()
    expect(note.textContent?.trim()).not.toBe('')
  })

  it('renders nothing at all for an article with no corrections', () => {
    const none = withRevisions([])
    const { container } = renderArticle({ item: none, correction: CorrectionSlot }, tokens)
    expect(container.querySelector('[data-correction-slot]')).toBeNull()
    expect(screen.queryByRole('note')).toBeNull()
    expect(container.querySelector('[data-article-slot="correction"]')?.childElementCount ?? 0).toBe(0)
  })

  it('an update-kind revision is the stamp only, never a note', () => {
    renderArticle({
      item: withRevisions([{ number: 1, kind: 'update', scenarioTime: '2026-12-02T15:10:00Z', note: 'x' }]),
      correction: CorrectionSlot,
    }, tokens)
    expect(screen.queryByRole('note')).toBeNull()
  })

  it('has no serious axe violations', async () => {
    const { container } = renderArticle({ item, correction: CorrectionSlot }, tokens)
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})

describe('markup in notes and labels is inert text', () => {
  const evil = '<img src=x onerror="alert(1)"> & <b>bold</b> <script>1</script>'
  const skin: OutletSkinTokens = {
    ...(REAL_SKINS[0]?.[1] as OutletSkinTokens),
    ext: { news: { correctionLabel: '<i>Fix</i>', tombstoneNotice: '<u>gone</u>' } },
  }

  it('shows a note and a skin label exactly as typed, with no element made from them', () => {
    const { container } = renderArticle({
      item: withRevisions([correction(1, '2026-12-02T15:10:00Z', evil)]),
      correction: CorrectionSlot,
    }, skin)
    const note = container.querySelector('[data-correction-note]') as HTMLElement
    expect(note.textContent).toContain(evil)
    expect(note.textContent).toContain('<i>Fix</i>')
    expect(note.querySelector('img, b, i, script')).toBeNull()
  })

  it('does the same for the tombstone notice', () => {
    const { container } = renderArticle({
      item: TOMBSTONE,
      tombstone: RetractedTombstone,
    }, skin)
    const notice = container.querySelector('[data-retraction-notice]') as HTMLElement
    expect(notice.textContent).toContain('<u>gone</u>')
    expect(notice.querySelector('u')).toBeNull()
  })
})

describe('silent rewrite', () => {
  it('differs from an identical never-revised page by the Updated stamp alone', () => {
    const body = '<p>The hydrant main failed on Elm Street.</p>'
    const plain = withRevisions([], { bodyHtml: body, updatedScenarioTime: null })
    const rewritten = withRevisions([], { bodyHtml: body, updatedScenarioTime: '2026-12-02T15:50:00Z' })

    const a = renderArticle({ item: plain, correction: CorrectionSlot }, REAL_SKINS[0]?.[1])
    const plainText = a.container.textContent
    const plainTags = a.container.querySelectorAll('*').length
    a.unmount()

    const b = renderArticle({ item: rewritten, correction: CorrectionSlot }, REAL_SKINS[0]?.[1])
    const stamp = screen.getByTestId('scenario-dateline-updated')
    expect(stamp).toHaveTextContent('Updated')
    stamp.remove()
    expect(b.container.textContent).toBe(plainText)
    // With the stamp subtree removed, the element count is identical: nothing else was added.
    expect(b.container.querySelectorAll('*').length).toBe(plainTags)
    expect(b.container.querySelector('[data-correction-slot], [data-correction-note], [role="note"]'))
      .toBeNull()
    expect(screen.getByText('The hydrant main failed on Elm Street.')).toBeInTheDocument()
  })
})

describe('retraction tombstone', () => {
  describe.each(REAL_SKINS)('in %s', (_name, tokens) => {
    it('shows the skin notice and the retraction scenario time under the page h1, with no link', () => {
      const { container } = renderArticle({
        item: TOMBSTONE,
        tombstone: RetractedTombstone,
        footer: () => <p>discussion</p>,
        correction: CorrectionSlot,
        share: () => <button type="button">share</button>,
      }, tokens)
      expect(container.querySelectorAll('h1')).toHaveLength(1)
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('This story is no longer available')
      const notice = container.querySelector('[data-retraction-notice]') as HTMLElement
      expect(notice).toHaveTextContent(String(tokens.ext?.news?.tombstoneNotice))
      expect(notice).toHaveTextContent(String(tokens.ext?.news?.tombstoneLabel))
      expect(notice.querySelector('time')?.getAttribute('datetime')).toBe('2026-12-02T15:40:00Z')
      expect(notice.textContent).toContain('10:40 AM')
      expect(notice.querySelector('a, button, [role="link"]')).toBeNull()
      expect(notice.querySelector('svg[aria-hidden="true"]')).not.toBeNull()
      // The page's footer, share, correction slot and article never render for a tombstone.
      expect(screen.queryByText('discussion')).toBeNull()
      expect(screen.queryByText('share')).toBeNull()
      expect(container.querySelector('footer, article')).toBeNull()
      // No link or button inside main at all.
      expect(container.querySelector('main a, main button')).toBeNull()
    })

    it('shows neither headline nor body', () => {
      const props = { item: TOMBSTONE, tombstone: RetractedTombstone }
      const { container } = renderArticle(props, tokens)
      expect(container.textContent).not.toContain(FULL_ARTICLE.headline)
      expect(container.textContent).not.toContain('Dispatch centers')
    })

    it('has no serious axe violations', async () => {
      const props = { item: TOMBSTONE, tombstone: RetractedTombstone }
      const { container } = renderArticle(props, tokens)
      expect(await seriousAxeViolations(container)).toEqual([])
    })
  })

  it('moves stranded focus to the page h1 and leaves focus the reader put elsewhere', () => {
    const { container } = renderArticle({ item: TOMBSTONE, tombstone: RetractedTombstone })
    expect(document.activeElement).toBe(container.querySelector('h1'))
  })

  it('does not take focus the reader holds elsewhere', () => {
    const Outside = ({ children }: { children: ReactNode }) => (
      <>
        <button type="button" ref={node => node?.focus()}>elsewhere</button>
        {children}
      </>
    )
    const props = { item: TOMBSTONE, tombstone: RetractedTombstone }
    renderArticle(props, undefined, node => <Outside>{node}</Outside>)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'elsewhere' }))
  })

  it('at EVERY commit of a published -> retracted swap the headline and body are gone', () => {
    const seen: string[] = []
    function Probe({ item }: { item: ChannelContentDto | ChannelContentTombstoneDto }) {
      useLayoutEffect(() => {
        seen.push(document.body.textContent ?? '')
      })
      return (
        <SkinScope scopeId="outlet-newsline-7" tokens={REAL_SKINS[0]?.[1] as OutletSkinTokens}>
          <ArticlePage
            outlet={OUTLET}
            item={item}
            correction={CorrectionSlot}
            tombstone={RetractedTombstone}
          />
        </SkinScope>
      )
    }
    const view = render(
      <StrictMode><MemoryRouter><Probe item={FULL_ARTICLE} /></MemoryRouter></StrictMode>,
    )
    expect(seen.at(-1)).toContain('Dispatch centers')
    const before = seen.length
    view.rerender(
      <StrictMode><MemoryRouter><Probe item={TOMBSTONE} /></MemoryRouter></StrictMode>,
    )
    const after = seen.slice(before)
    expect(after.length).toBeGreaterThan(0)
    for (const text of after) {
      expect(text).not.toContain('Dispatch centers')
      expect(text).not.toContain(FULL_ARTICLE.headline)
    }
  })
})

describe('announcement of a correction arriving while the page is open', () => {
  const announce = vi.fn()
  const tokens = REAL_SKINS[0]?.[1] as OutletSkinTokens
  const tree = (item: ChannelContentDto) => (
    <StrictMode>
      <NewsPageContext.Provider value={{ scopeRef: { current: null }, announce }}>
        <MemoryRouter>
          <SkinScope scopeId="outlet-newsline-7" tokens={tokens}>
            <CorrectionSlot item={item} skin={tokens} />
          </SkinScope>
        </MemoryRouter>
      </NewsPageContext.Provider>
    </StrictMode>
  )

  it('says nothing on first load, once for a new correction, nothing for a rewrite or a repeat', () => {
    announce.mockClear()
    const first = withRevisions([correction(1, '2026-12-02T15:10:00Z', 'one')])
    const view = render(tree(first))
    expect(announce).not.toHaveBeenCalled()

    // A silent rewrite: new body and stamp, the same revisions.
    view.rerender(tree({ ...first, bodyHtml: '<p>new</p>', updatedScenarioTime: '2026-12-02T15:20:00Z' }))
    expect(announce).not.toHaveBeenCalled()

    const second = withRevisions([
      correction(1, '2026-12-02T15:10:00Z', 'one'),
      correction(2, '2026-12-02T15:30:00Z', 'two'),
    ])
    view.rerender(tree(second))
    expect(announce).toHaveBeenCalledTimes(1)
    expect(announce).toHaveBeenCalledWith('Correction added to this story')

    // The same data refetched again, and an unrelated rewrite, stay quiet.
    view.rerender(tree({ ...second, updatedScenarioTime: '2026-12-02T15:40:00Z' }))
    view.rerender(tree({ ...second }))
    expect(announce).toHaveBeenCalledTimes(1)
  })

  it('speaks the FIRST correction on a story that had none (the slot stays mounted)', () => {
    announce.mockClear()
    const view = render(tree(withRevisions([])))
    expect(screen.queryByRole('note')).toBeNull()
    view.rerender(tree(withRevisions([correction(1, '2026-12-02T15:10:00Z', 'late')])))
    expect(announce).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('note', { name: 'Corrections to this story' })).toBeInTheDocument()
  })
})
