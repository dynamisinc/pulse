/**
 * The takedown category on a timeline row (evaluation-timeline story 07): words on `takedown`
 * rows only, and nothing at all when there is no category.
 */
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { row } from '../../timeline.testKit'
import type { TimelineRow } from '../../services/timelineService'
import { TimelineRowItem } from './TimelineRowItem'

const show = (item: TimelineRow) =>
  render(<ul><TimelineRowItem row={item} timeZone="America/New_York" /></ul>)

describe('takedown category', () => {
  it.each([
    ['inappropriate', 'Inappropriate'],
    ['pii', 'PII'],
    ['real-world-reference', 'Real-world reference'],
    ['other', 'Other'],
  ] as const)('shows %s as labelled text', (takedownCategory, label) => {
    show(row('t', 1, { kind: 'takedown', takedownCategory }))
    expect(screen.getByText(`Category: ${label}`)).toBeInTheDocument()
  })

  it('shows nothing extra on a takedown with no category', () => {
    show(row('t', 1, { kind: 'takedown' }))
    expect(screen.queryByText(/Category|Unknown/)).not.toBeInTheDocument()
  })

  it.each([
    'post', 'reply', 'content_published', 'content_revised', 'content_retracted',
    'alert_issued', 'alert_cleared', 'alert_expired', 'inject_fired',
  ] as const)('never shows it on a %s row', kind => {
    show(row('r', 1, { kind, takedownCategory: 'pii' }))
    expect(screen.queryByText(/Category/)).not.toBeInTheDocument()
  })
})
