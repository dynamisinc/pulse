/** Story 10 AC "Draft-diff review": <ins>/<del> with visible labels, called-out changes. */
import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import type { ReleaseDiffDto } from './approvalContract'
import { DraftDiff } from './DraftDiff'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

const file = (mediaId: string, fileName: string, sizeBytes: number) =>
  ({ mediaId, fileName, sizeBytes })

const DIFF: ReleaseDiffDto = {
  baseline: { outcome: 'returned', scenarioTime: '2026-12-02T15:12:00-06:00' },
  headline: { before: 'Old headline', after: 'New headline' },
  dateline: null,
  contact: [{ field: 'phone', before: null, after: '404-555-0100' }],
  document: {
    before: file('a', 'map-v1.pdf', 184320),
    after: file('b', 'map-v2.pdf', 2_500_000),
  },
  bodyChanged: true,
  body: [
    { op: 'equal', text: 'Crews are ' },
    { op: 'removed', text: 'on scene. ' },
    { op: 'added', text: '<b>leaving</b>.' },
  ],
}

describe('DraftDiff', () => {
  it('marks runs with <del> / <ins> and visible labels, not colour alone', () => {
    render(<DraftDiff diff={DIFF} />)
    const body = screen.getByTestId('diff-body')
    expect(body.querySelector('del')?.textContent).toBe('\u2212 Removed on scene. ')
    expect(body.querySelector('ins')?.textContent).toBe('+ Added <b>leaving</b>.')
    // Run text is text, never markup (NFR-004).
    expect(body.querySelector('b')).toBeNull()
  })

  it('calls out headline, contact and a replaced attachment with name and size', () => {
    render(<DraftDiff diff={DIFF} />)
    expect(screen.getByText('Headline changed')).toBeTruthy()
    expect(screen.getByText('Contact phone changed')).toBeTruthy()
    const attachment = within(screen.getByTestId('diff-attachment'))
    expect(attachment.getByText('Attachment replaced')).toBeTruthy()
    expect(attachment.getByText('map-v1.pdf (184 KB)')).toBeTruthy()
    expect(attachment.getByText('map-v2.pdf (2.5 MB)')).toBeTruthy()
    const since = /Compared with the version returned, Dec 2, 2026, 4:12 PM EST/
    expect(screen.getByText(since)).toBeTruthy()
  })

  it('says when nothing changed', () => {
    const same = { ...DIFF, headline: null, contact: [], document: null, bodyChanged: false }
    render(<DraftDiff diff={same} />)
    expect(screen.getByText(/No change to the headline, dateline, contact, document or text/))
      .toBeTruthy()
    expect(screen.getByText(/Check any images and their descriptions below/)).toBeTruthy()
    expect(screen.queryByTestId('diff-body')).toBeNull()
  })

  it('has no serious axe violations', async () => {
    const { container } = render(<main><h1>Review</h1><DraftDiff diff={DIFF} /></main>)
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})
