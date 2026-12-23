/**
 * Story 15 (#751): hostile paste, client side (NFR-004). The corpus is pasted into the real
 * composer through the editor's own paste handler; nothing executable may reach the sheet, the
 * saved body or the release page, and a stored hostile body (a server-side gap) reaches the
 * page only through `SanitizedBody`. jsdom runs no script: see the limit in `hostilePaste.ts`;
 * the second-session browser proof and the attachment download headers are Playwright's.
 */
import { describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { api } from '@/core/services/api'
import { axiosError } from '@/features/channels/data/dataTestUtils'
import {
  MOCK_EMBARGOED_RELEASE_AUTHOR,
  MOCK_KESTREL_ORG,
  MOCK_PUBLISHED_RELEASE_CONTENT,
  MOCK_RETURNED_RELEASE_AUTHOR,
} from '../../mocks'
import { registerMockPublicReleases } from '../../mocks/pressPublicMock'
import { PublishPanel } from '../../composer/publish/PublishPanel'
import { ReleaseComposer } from '../../composer/sheet/ReleaseComposer'
import { renderWithProviders } from '../../composer/sheet/testing/composerTestUtils'
import { installReadHarness, mountPress } from '../readHarness'
import {
  HOSTILE_PASTE,
  PWNED,
  SURVIVOR,
  executableContent,
  executableMarkup,
  pasteHtml,
} from './hostilePaste'

vi.mock('@/core/exerciseContext', () => {
  const scope = { exerciseId: 'ex-1', timeZone: 'America/Chicago' }
  return { useExerciseContext: () => scope, useOptionalExerciseContext: () => scope }
})
vi.mock('@/core/auth/session', async importOriginal => ({
  ...await importOriginal<typeof import('@/core/auth/session')>(),
  useOptionalSession: () => ({ accountId: 'acct-1', isReadOnly: false }),
}))

installReadHarness()

const pwned = () => (window as unknown as Record<string, unknown>)[PWNED]
const EVERYTHING = HOSTILE_PASTE.map(([, html]) => html).join('')

function mountComposer() {
  renderWithProviders(
    <ReleaseComposer
      orgs={[MOCK_KESTREL_ORG]}
      initialRelease={null}
      debounceMs={15}
      publishPanel={context => <PublishPanel context={context} previewDebounceMs={20} />}
    />,
  )
  return screen.getByTestId('release-body-editable')
}

/** The `bodyHtml` of the last create / autosave the composer sent. */
function sentBodies() {
  const post = vi.spyOn(api, 'post')
  const put = vi.spyOn(api, 'put')
  return () => [...post.mock.calls, ...put.mock.calls]
    .map(call => (call[1] as { bodyHtml?: unknown } | undefined)?.bodyHtml)
    .filter((html): html is string => typeof html === 'string')
}

describe('the detector (non-vacuity)', () => {
  it('sees a script, a handler, a scripted link and a CSS expression', () => {
    expect(executableMarkup(
      '<p>x</p><script>1</script><p onclick="x">a</p><a href=" JAVA\tSCRIPT:x">b</a>'
      + '<p style="width: expression(x)">c</p><img src="x">',
    )).toEqual(['<script>', 'p[onclick]', 'a[href=javascript:x]', 'p[style]', '<img>'])
  })

  it('every payload of the corpus is executable before it is cleaned', () => {
    for (const [name, html] of HOSTILE_PASTE) {
      const doc = new DOMParser().parseFromString(html, 'text/html')
      expect(executableContent(doc.documentElement), name).not.toEqual([])
    }
  })
})

describe.each(HOSTILE_PASTE)('pasting %s', (_name, html) => {
  it('leaves nothing executable on the sheet or in the saved body', async () => {
    const bodies = sentBodies()
    const editor = mountComposer()
    pasteHtml(editor, html)
    expect(editor.textContent).toContain(SURVIVOR)
    expect(executableContent(editor)).toEqual([])
    await waitFor(() => expect(bodies().at(-1)).toContain(SURVIVOR))
    for (const sent of bodies()) {
      expect(executableMarkup(sent)).toEqual([])
      expect(sent).not.toMatch(/javascript:|vbscript:|data:|expression\(|\son\w+=|style=/i)
    }
    expect(pwned()).toBeUndefined()
  })
})

describe('the release body reaches the page only through SanitizedBody', () => {
  function expectOnlySanitized(marker: string) {
    const paper = screen.getByTestId('release-paper')
    const body = within(paper).getByTestId('sanitized-body')
    expect(body.textContent).toContain(marker)
    // The marker is nowhere on the paper outside the sanitized container.
    expect(paper.textContent?.split(marker).length)
      .toBe(body.textContent?.split(marker).length)
    expect(executableContent(body)).toEqual([])
    expect(pwned()).toBeUndefined()
  }

  it('a stored hostile body on the public release page', async () => {
    const unregister = registerMockPublicReleases([{
      ...MOCK_PUBLISHED_RELEASE_CONTENT,
      id: 'hostile',
      slug: 'hostile',
      permalink: '/press/kestrel-county-em/hostile',
      headline: '<img src=x onerror="window.__pwned=1">',
      bodyHtml: EVERYTHING,
      media: [],
      payload: {
        ...MOCK_PUBLISHED_RELEASE_CONTENT.payload,
        document: null,
        dateline: '<script>window.__pwned=1</script>',
      },
    }])
    try {
      mountPress('/press/kestrel-county-em/hostile')
      await screen.findByTestId('release-paper')
      await waitFor(() => expectOnlySanitized(SURVIVOR))
      // A hostile headline and dateline are text.
      expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('<img src=x')
      expect(screen.getByTestId('release-paper').querySelector('script, img[onerror]')).toBeNull()
    } finally {
      unregister()
    }
  })

  it('a stored hostile body on the author\'s embargoed preview', async () => {
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation((url, config) => url === '/press/releases'
      ? Promise.resolve({
        data: [{ ...MOCK_EMBARGOED_RELEASE_AUTHOR, bodyHtml: EVERYTHING }],
        status: 200, statusText: 'OK', headers: {}, config: {} as never,
      })
      : real(url, config))
    mountPress(MOCK_EMBARGOED_RELEASE_AUTHOR.permalink ?? '')
    await screen.findByTestId('scheduled-banner')
    await waitFor(() => expectOnlySanitized(SURVIVOR))
  })

  it('a hostile copy in the conflict prompt is shown as text only', async () => {
    const theirs = { ...MOCK_RETURNED_RELEASE_AUTHOR, bodyHtml: EVERYTHING, version: 9 }
    vi.spyOn(api, 'put').mockRejectedValueOnce(axiosError(409, theirs))
    renderWithProviders(
      <ReleaseComposer
        orgs={[{ ...MOCK_KESTREL_ORG, personaId: theirs.orgPersonaId }]}
        initialRelease={MOCK_RETURNED_RELEASE_AUTHOR}
        debounceMs={15}
      />,
    )
    await userEvent.type(screen.getByRole('textbox', { name: 'Headline' }), '!')
    const prompt = await screen.findByTestId('conflict-prompt')
    expect(prompt.textContent).toContain(SURVIVOR)
    expect(executableContent(prompt)).toEqual([])
    await userEvent.click(within(prompt).getByRole('button', { name: 'Load their version' }))
    const editor = screen.getByTestId('release-body-editable')
    await waitFor(() => expect(editor.textContent).toContain(SURVIVOR))
    expect(executableContent(editor)).toEqual([])
    expect(pwned()).toBeUndefined()
  })
})
