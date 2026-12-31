/**
 * A `note` row on the timeline (evaluator-tools story 02, F4 and F5) and the service mapping
 * behind it.
 */
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { api } from '@/core/services/api'
import { page, row } from '../../timeline.testKit'
import { fetchTimeline, type TimelineRow } from '../../services/timelineService'
import { TimelineRowItem } from './TimelineRowItem'

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/services/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }))

const note = (overrides: Partial<TimelineRow> = {}) => row('note:1', 7, {
  kind: 'note',
  channel: 'system',
  origin: 'evaluator',
  actorName: 'E. Vale',
  text: 'Line one\nLine two',
  mediaCount: null,
  target: { type: 'note', id: 'note:1' },
  note: {
    category: 'improvement',
    anchor: {
      kind: 'post',
      postId: 'p1',
      authorHandle: 'FulcoEM',
      excerpt: 'The plant is fine.',
      scenarioTime: '2031-03-05T10:01:00.0000000-05:00',
    },
  },
  ...overrides,
})

const show = (item: TimelineRow) =>
  render(<ul><TimelineRowItem row={item} timeZone="America/New_York" /></ul>)

describe('note row', () => {
  it('shows category word, author, scenario and Wall times and anchor', () => {
    show(note())
    expect(screen.getByText('NOTE')).toBeInTheDocument()
    expect(screen.getByText('IMPROVEMENT')).toBeInTheDocument()
    expect(screen.getByText('E. Vale')).toBeInTheDocument()
    expect(screen.getByTestId('timeline-scenario-time')).toHaveTextContent('10:07')
    expect(screen.getByTestId('timeline-wall-time')).toHaveTextContent(/^Wall /)
    expect(screen.getByText(/^About: @FulcoEM · .*10:01/)).toBeInTheDocument()
    expect(screen.getByText(/Line one/).textContent).toBe('Line one\nLine two')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('has no About line for a moment, and no category word it does not know', () => {
    show(note({ note: { anchor: { kind: 'moment' } } }))
    expect(screen.getByText('NOTE')).toBeInTheDocument()
    expect(screen.queryByText(/About:|STRENGTH|IMPROVEMENT|OBSERVATION/)).not.toBeInTheDocument()
  })

  it('names an unknown author, and a post anchor with no handle, without blanks', () => {
    show(note({
      actorName: null,
      note: {
        category: 'strength',
        anchor: { kind: 'post', scenarioTime: '2031-03-05T10:01:00.0000000-05:00' },
      },
    }))
    expect(screen.getByText('Unknown evaluator')).toBeInTheDocument()
    expect(screen.getByText(/^About: Unknown account · .*10:01/)).toBeInTheDocument()
    expect(screen.queryByText('EVALUATOR')).not.toBeInTheDocument()
  })

  it('renders HTML in the body as text', () => {
    const body = '<b>bold</b><img src=x onerror="alert(1)">'
    const { container } = show(note({ text: body }))
    expect(screen.getByText(body)).toBeInTheDocument()
    expect(container.querySelector('b, img')).toBeNull()
  })
})

describe('note wire mapping', () => {
  const read = async (wire: unknown) => {
    vi.mocked(api.get).mockResolvedValue({ data: page([wire as TimelineRow]) })
    const { items } = await fetchTimeline({ channel: [], origin: [], includeNoise: false })
    return items[0]
  }

  const anchorWire = {
    kind: 'post',
    scenarioTime: '2031-03-05T10:01:00.0000000-05:00',
    postId: '7f0c7f0e-1111-4222-8333-944455556666',
    postAuthorHandle: 'FulcoEM',
    postExcerpt: 'The plant is fine.',
  }

  it('maps the note object of a note row', async () => {
    const wire = { ...note(), note: { category: 'improvement', anchor: anchorWire } }
    expect(await read(wire)).toStrictEqual(note({
      note: {
        category: 'improvement',
        anchor: {
          kind: 'post',
          scenarioTime: anchorWire.scenarioTime,
          postId: anchorWire.postId,
          authorHandle: 'FulcoEM',
          excerpt: 'The plant is fine.',
        },
      },
    }))
  })

  it('leaves out null anchor fields', async () => {
    const mapped = await read({
      ...note(),
      note: {
        category: 'strength',
        anchor: { ...anchorWire, postId: null, postAuthorHandle: null, postExcerpt: null },
      },
    })
    expect(mapped?.note?.anchor).toStrictEqual({
      kind: 'post', scenarioTime: anchorWire.scenarioTime,
    })
  })

  it('drops an unknown category, anchor kind and non-string fields', async () => {
    const mapped = await read({
      ...note(),
      note: { category: 'praise', anchor: { kind: 'article', postId: 'x' } },
    })
    expect(mapped?.note).toStrictEqual({})
    const odd = await read({
      ...note(),
      note: { category: 'strength', anchor: { kind: 'moment', postAuthorHandle: 7, postExcerpt: null } },
    })
    expect(odd?.note).toStrictEqual({ category: 'strength', anchor: { kind: 'moment' } })
  })

  it('ignores a note object on any other row', async () => {
    expect((await read({ ...row('p', 1), note: { category: 'strength' } }))?.note).toBeUndefined()
  })
})
