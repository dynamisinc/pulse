/**
 * Story 04 AC "States": skeleton with reserved height, error with retry in the outlet's voice,
 * retracted -> tombstone slot or the minimal fallback. Unknown item is the container's (02).
 */
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { readSrcFile } from '@/test/readSource'
import { installScenarioClock } from './articleTestSetup'
import {
  ALL_SLOTS,
  MOCK_RETRACTED_RELEASE,
  OUTLET,
  SKINS,
  renderArticle,
  tombstoneStub,
} from './articleTestUtils'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

installScenarioClock()

describe('loading', () => {
  it.each(SKINS)('%s: shows a skeleton, no article content, and keeps the masthead', (_n, tokens) => {
    const { container } = renderArticle({ ...ALL_SLOTS, item: undefined, isLoading: true }, tokens)
    expect(container.querySelector('[data-article-state="loading"]')).not.toBeNull()
    expect(container.querySelector('[data-masthead]')).not.toBeNull()
    expect(container.querySelectorAll('h1')).toHaveLength(1)
    expect(screen.getByRole('heading', { level: 1, name: 'Loading story' })).toBeInTheDocument()
    expect(container.querySelector('[data-testid="slot-hero"]')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('Loading the story')
  })

  it('reserves the head block height', () => {
    expect(readSrcFile('features/news/article/states/states.module.css')).toMatch(
      /\.skeleton\s*\{[^}]*min-height:\s*15rem/,
    )
  })
})

describe('error', () => {
  it('offers a retry in the outlet\'s voice', async () => {
    const onRetry = vi.fn()
    const { container } = renderArticle({ item: undefined, isError: true, onRetry })
    const state = container.querySelector('[data-article-state="error"]')
    expect(state?.textContent).toContain(OUTLET.name)
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  })
})

describe('retracted item', () => {
  it('renders the injected tombstone slot with the tombstone read', () => {
    renderArticle({ item: MOCK_RETRACTED_RELEASE, tombstone: tombstoneStub, ...ALL_SLOTS })
    expect(screen.getByTestId('tombstone')).toHaveAttribute('data-item', MOCK_RETRACTED_RELEASE.id)
    expect(screen.queryByTestId('slot-hero')).toBeNull()
    expect(screen.queryByTestId('slot-footer')).toBeNull()
    expect(screen.queryByTestId('slot-breaking')).toBeNull()
  })

  it('without a tombstone slot: a minimal "no longer available" and nothing else', () => {
    const { container } = renderArticle({ item: MOCK_RETRACTED_RELEASE, ...ALL_SLOTS })
    expect(screen.getByRole('heading', { level: 1, name: 'This story is no longer available' })).toBeInTheDocument()
    expect(container.querySelector('[data-testid="sanitized-body"]')).toBeNull()
    expect(container.querySelector('time')).toBeNull()
    expect(container.querySelector('[data-testid^="slot-"]')).toBeNull()
    expect(container.querySelector('main')?.textContent).toBe('This story is no longer available')
  })
})

describe('an item in hand wins (review M3)', () => {
  it('isError with an item keeps the article, no error state', () => {
    const { container } = renderArticle({ ...ALL_SLOTS, isError: true })
    expect(container.querySelector('[data-article-state]')).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: /Emergency call wait times/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('isLoading with an item keeps the article, no skeleton', () => {
    const { container } = renderArticle({ ...ALL_SLOTS, isLoading: true })
    expect(container.querySelector('[data-article-state]')).toBeNull()
    expect(container.querySelector('[data-testid="sanitized-body"]')).not.toBeNull()
  })
})

describe('no item, not loading, not an error (review L4)', () => {
  it('renders the minimal unavailable state: one h1, main never empty', () => {
    const { container } = renderArticle({ item: undefined })
    expect(container.querySelectorAll('h1')).toHaveLength(1)
    expect(container.querySelector('[data-article-state="unavailable"]')).not.toBeNull()
    expect(container.querySelector('main')?.textContent).not.toBe('')
  })

  it.each([
    ['loading', { item: undefined, isLoading: true }],
    ['error', { item: undefined, isError: true }],
    ['unavailable', { item: undefined }],
    ['retracted', { item: MOCK_RETRACTED_RELEASE }],
    ['published', {}],
  ] as const)('%s: exactly one h1 and a non-empty main', (_name, props) => {
    const { container } = renderArticle(props)
    expect(container.querySelectorAll('h1')).toHaveLength(1)
    expect(container.querySelector('main')?.textContent).not.toBe('')
  })
})

describe('retracted with a real tombstone slot (review H1)', () => {
  const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => undefined)

  it('the page owns the h1; a tombstone without an h1 renders beneath it', () => {
    const { container } = renderArticle({ item: MOCK_RETRACTED_RELEASE, tombstone: tombstoneStub })
    expect(container.querySelectorAll('h1')).toHaveLength(1)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('no longer available')
    const h1 = container.querySelector('h1') as Element
    const slot = screen.getByTestId('tombstone')
    expect(h1.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('a throwing tombstone leaves exactly one h1, a non-empty main and no article content', () => {
    const spy = quiet()
    try {
      const Boom = () => { throw new Error('tombstone failed') }
      const { container } = renderArticle({
        ...ALL_SLOTS,
        item: MOCK_RETRACTED_RELEASE,
        tombstone: Boom,
      })
      expect(container.querySelectorAll('h1')).toHaveLength(1)
      expect(container.querySelector('main')?.textContent).toBe('This story is no longer available')
      expect(container.querySelector('[data-testid="sanitized-body"]')).toBeNull()
      expect(container.querySelector('[data-testid^="slot-"]')).toBeNull()
    } finally {
      spy.mockRestore()
    }
  })
})
