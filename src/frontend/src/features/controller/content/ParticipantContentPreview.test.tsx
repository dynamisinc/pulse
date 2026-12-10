/**
 * features/controller/content/ParticipantContentPreview.test.tsx
 * ---------------------------------------------------------------------------
 * "Preview as participant" (story 17, COR-041) as DOM, beside the source scan in
 * `previewTwoWorlds.test.ts`: the render sits INSIDE the outlet's skin scope (its own
 * `data-skin-scope`, not the staff frame), the body goes through the sanitizer (no script, no event
 * handler, no javascript: link survives), links inside it cannot navigate the staff page, the
 * dateline is scenario time with no wall-clock stamp, and a retracted item previews as the bare
 * tombstone participants read (no headline, no body).
 */
import { describe, expect, it } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { ChannelContentDto } from '@/features/channels/contract'
import { renderRunSheet } from '../runSheet/runSheetTestHarness'
import { contentMock } from './contentMock'
import { ParticipantContentPreview } from './ParticipantContentPreview'
import { firstWithStatus } from './contentTestKit'

const HOSTILE = '<p>Safe words</p><script>window.__pwned = 1</script>'
  + '<img src="x" onerror="window.__pwned = 2"><a href="javascript:window.__pwned=3">bad link</a>'
  + '<a href="https://example.org/ok">good link</a>'

async function publishedPreview(): Promise<ChannelContentDto> {
  const preview = await contentMock.preview(firstWithStatus('published').id)
  if (preview.state === 'retracted') throw new Error('expected a published preview')
  return { ...preview, bodyHtml: HOSTILE }
}

async function mount(preview: Parameters<typeof ParticipantContentPreview>[0]['preview']) {
  const result =
    renderRunSheet(<MemoryRouter><ParticipantContentPreview preview={preview} /></MemoryRouter>)
  await screen.findByTestId('participant-preview-root')
  return result
}

describe('ParticipantContentPreview', () => {
  it('renders inside the outlet\'s own skin scope', async () => {
    const preview = await publishedPreview()
    const { container } = await mount(preview)
    const scope = container.querySelector('[data-skin-scope]')
    expect(scope?.getAttribute('data-skin-scope')).toBe(`outlet-${preview.outlet.slug}`)
    expect(scope?.contains(screen.getByTestId('participant-preview-article'))).toBe(true)
    expect(screen.getByText(preview.headline)).toBeTruthy()
  })

  it('sanitizes the body: no script, no handler, no javascript: link', async () => {
    const { container } = await mount(await publishedPreview())
    expect(screen.getByText('Safe words')).toBeTruthy()
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('[onerror]')).toBeNull()
    for (const anchor of Array.from(container.querySelectorAll('a'))) {
      expect(anchor.getAttribute('href') ?? '').not.toMatch(/^javascript:/i)
    }
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined()
  })

  it('cancels a click on a body link so the staff page never navigates', async () => {
    const { container } = await mount(await publishedPreview())
    const link = Array.from(container.querySelectorAll('a')).find(anchor => anchor.textContent?.startsWith('good link') === true)
    expect(link).toBeTruthy()
    // fireEvent returns false when the event's default was prevented.
    expect(fireEvent.click(link as HTMLAnchorElement)).toBe(false)
  })

  it('shows scenario time only: no wall-clock stamp reaches the render', async () => {
    const preview = await publishedPreview()
    const { container } = await mount(preview)
    expect(container.querySelector('time')).toBeTruthy()
    expect(container.innerHTML).not.toContain('publishedWallClock')
    expect(Object.keys(preview)).not.toContain('publishedWallClock')
  })

  it('previews a retracted item as the bare tombstone', async () => {
    const preview = await contentMock.preview(firstWithStatus('retracted').id)
    await mount(preview)
    expect(screen.getByTestId('participant-preview-tombstone').textContent).toMatch(/no longer available/)
    expect(screen.queryByTestId('participant-preview-article')).toBeNull()
  })
})
