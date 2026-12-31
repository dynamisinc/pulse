/**
 * features/controller/content/ContentInjectLine.test.tsx
 * ---------------------------------------------------------------------------
 * Story 17 AC "Attach to inject": the run-sheet row for a `content` inject shows channel, outlet,
 * headline and a Preview link (`?preview={id}`), rendered by `RunSheetRow`. Story 16 does not
 * exist yet, so `contentItemIdOf` must stay inert for every inject kind that is
 * not a content inject
 * carrying a `contentItemId`, and the "Add to inject queue" control must be absent until story
 * 16 registers its handler.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { RunSheetRow, type RunSheetRowProps as RowProps } from '../runSheet/RunSheetRow'
import { makeItem, renderRunSheet } from '../runSheet/runSheetTestHarness'
import { contentItemIdOf } from './contentItemId'
import { resetContentMock } from './contentMock'
import { clearContentInjectAttachForTests, registerContentInjectAttach } from './contentInjectSeam'

vi.mock('@/features/controller/access/useCanControl', async importOriginal => ({
  ...(await importOriginal<object>()),
  useCanControl: () => true,
  useCanWriteChannelContent: () => true,
  useCanEditContent: () => true,
  useCanStaffPost: () => true,
  useCanStaffPin: () => true,
}))

const ITEM_ID = 'f5b1a3c2-6d7e-4f80-9a1b-2c3d4e5f6b01'

beforeEach(() => {
  resetContentMock()
  clearContentInjectAttachForTests()
})

describe('contentItemIdOf', () => {
  it('finds an id only on a content inject that carries one', () => {
    expect(contentItemIdOf({ kind: 'post' })).toBeUndefined()
    expect(contentItemIdOf({ kind: 'content' })).toBeUndefined()
    expect(contentItemIdOf({ kind: 'content', contentItemId: '' } as { kind: string })).toBeUndefined()
    expect(contentItemIdOf({ kind: 'content', contentItemId: ITEM_ID } as { kind: string })).toBe(ITEM_ID)
  })
})

describe('RunSheetRow content line', () => {
  const noop = (): void => undefined
  const rowProps = {
    selected: false,
    tabStop: true,
    timeZone: 'America/New_York',
    nameOf: () => undefined,
    personaOf: () => undefined,
    isMine: false,
  }

  const renderRow = (item: unknown): void => {
    const props = { ...rowProps, item, onSelect: noop } as unknown as RowProps
    renderRunSheet(<ul><RunSheetRow {...props} /></ul>)
  }

  it('renders nothing extra for an ordinary inject', async () => {
    renderRow(makeItem())
    expect(await screen.findByTestId('row-title')).toBeTruthy()
    expect(screen.queryByTestId('row-content-line')).toBeNull()
  })

  it('shows channel, outlet, headline and a Preview link for a content inject', async () => {
    const item = { ...makeItem(), kind: 'content', contentItemId: ITEM_ID }
    renderRow(item)
    expect(await screen.findByTestId('row-content-headline')).toHaveProperty(
      'textContent',
      'Shelter hours extended through the weekend',
    )
    expect(screen.getByTestId('row-content-channel').textContent).toBeTruthy()
    expect(screen.getByTestId('row-content-outlet').textContent).toBeTruthy()
    const link = screen.getByTestId('row-content-preview')
    expect(link.getAttribute('href')).toContain(`?preview=${ITEM_ID}`)
  })
})

describe('attach seam', () => {
  it('registerContentInjectAttach is callable once story 16 lands', () => {
    expect(() => registerContentInjectAttach(async () => undefined)).not.toThrow()
    clearContentInjectAttachForTests()
  })
})
