/**
 * Story 15 (#751): hostile paste, client side (NFR-004). The corpus is pasted into the real
 * composer through the editor's own paste handler; nothing executable may reach the sheet, the
 * saved body or the release page, and a stored hostile body (a server-side gap) reaches the
 * page only through `SanitizedBody`. Stories 10 and 11: the same corpus on the approver's
 * review (body and diff), an earlier version's wording and the revise sheet. jsdom
 * runs no script: see the limit in `hostilePaste.ts`;
 * the second-session browser proof and the attachment download headers are Playwright's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { InternalAxiosRequestConfig } from 'axios'
import { api } from '@/core/services/api'
import { axiosError } from '@/features/channels/data/dataTestUtils'
import {
  MOCK_EMBARGOED_RELEASE_AUTHOR,
  MOCK_KESTREL_ORG,
  MOCK_PENDING_RELEASE_AUTHOR,
  MOCK_PUBLISHED_RELEASE_AUTHOR,
  MOCK_PUBLISHED_RELEASE_CONTENT,
  MOCK_RETURNED_RELEASE_AUTHOR,
} from '../../mocks'
import { fetchRelease } from '../../data'
import { attachedAltOf, fieldsFromRelease, toWriteRequest } from '../../composer/sheet/draftModel'
import { reviseRelease } from '../../composer/revise/reviseApi'
import { revisePath } from '../../composer/revise/revisePath'
import { registerMockPublicReleases } from '../../mocks/pressPublicMock'
import { PublishPanel } from '../../composer/publish/PublishPanel'
import { ReleaseComposer } from '../../composer/sheet/ReleaseComposer'
import { renderWithProviders } from '../../composer/sheet/testing/composerTestUtils'
import { installReadHarness, mountPress } from '../readHarness'
import { RUNNER_OFFSET_MINUTES } from './runnerZone'
import {
  HOSTILE_PASTE,
  PWNED,
  SURVIVOR,
  executableContent,
  executableMarkup,
  pasteHtml,
} from './hostilePaste'

describe('the runner zone', () => {
  it('differs from the exercise zone (America/Chicago)', () => {
    expect(new Date(Date.parse('2026-12-02T16:05:00Z')).getTimezoneOffset())
      .toBe(RUNNER_OFFSET_MINUTES)
  })
})

vi.mock('@/core/exerciseContext', () => {
  const scope = { exerciseId: 'ex-1', timeZone: 'America/Chicago' }
  return { useExerciseContext: () => scope, useOptionalExerciseContext: () => scope }
})
vi.mock('@/core/auth', async importOriginal => ({
  ...await importOriginal<typeof import('@/core/auth')>(),
  useSession: () => ({ accountId: 'acct-1', isReadOnly: false, role: 'participant' }),
}))
vi.mock('@/core/auth/session', async importOriginal => ({
  ...await importOriginal<typeof import('@/core/auth/session')>(),
  useOptionalSession: () => ({ accountId: 'acct-1', isReadOnly: false }),
  useSession: () => ({ accountId: 'acct-1', isReadOnly: false, role: 'participant' }),
}))

installReadHarness()

const pwned = () => (window as unknown as Record<string, unknown>)[PWNED]
const EVERYTHING = HOSTILE_PASTE.map(([, html]) => html).join('')

/** The letterhead logo is an app image from a media record, the one permitted `<img>`. */
const ownLogo = (image: Element) => (image.getAttribute('src') ?? '').startsWith('/media/')
const onPage = (root: Element) => executableContent(root, { allowImage: ownLogo })
const authored = (root: Element) => executableContent(root, { strict: true })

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

  it('strict mode refuses even an icon; a logo passes only where it is allowed', () => {
    const root = document.createElement('div')
    root.innerHTML = '<svg class="svg-inline--fa" aria-hidden="true"><path/></svg>'
      + '<img src="/media/logo">'
    expect(onPage(root)).toEqual([])
    expect(authored(root)).toEqual(['<svg>', '<img>'])
    root.innerHTML = '<img src="x"><img src="/media/a" onerror="y">'
    expect(onPage(root)).toEqual(['<img>', 'img[onerror]'])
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
    expect(authored(editor)).toEqual([])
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
    expect(authored(body)).toEqual([])
    expect(onPage(paper)).toEqual([])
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

  const HOSTILE_TEXT = '<img src=x onerror="window.__pwned=1">'
  const hostileRelease = {
    ...MOCK_PUBLISHED_RELEASE_CONTENT,
    id: 'hostile-row',
    slug: 'hostile-row',
    permalink: '/press/kestrel-county-em/hostile-row',
    outlet: { ...MOCK_PUBLISHED_RELEASE_CONTENT.outlet, name: `Org ${HOSTILE_TEXT}` },
    headline: `Headline ${HOSTILE_TEXT}`,
    dek: 'Dek <script>window.__pwned=1</script>',
    bodyHtml: EVERYTHING,
    publishedScenarioTime: '2026-12-02T15:00:00-06:00',
  }

  it.each([
    ['wire', '/press'],
    ['newsroom', '/press/kestrel-county-em'],
  ])('a stored hostile release in the %s row is text only', async (_name, path) => {
    const unregister = registerMockPublicReleases([hostileRelease])
    try {
      mountPress(path)
      const link = await screen.findByRole('link', { name: hostileRelease.headline })
      const row = link.closest('[data-testid="release-row"]')
      if (row === null) throw new Error('no row for the hostile release')
      expect(row.textContent).toContain(hostileRelease.dek)
      expect(row.textContent).toContain(hostileRelease.outlet.name)
      expect(onPage(row)).toEqual([])
      expect(pwned()).toBeUndefined()
    } finally {
      unregister()
    }
  })

  it('a stored hostile release withdrawn to its tombstone leaves nothing behind', async () => {
    const unregister = registerMockPublicReleases([hostileRelease])
    try {
      const { push } = mountPress(hostileRelease.permalink)
      await screen.findByTestId('release-paper')
      const { id, permalink } = hostileRelease
      push('ContentRetracted', {
        id, permalink, channelId: 'press', retractedScenarioTime: '2026-12-02T17:00:00-06:00',
      })
      const tombstone = await screen.findByTestId('release-tombstone')
      expect(onPage(tombstone)).toEqual([])
      expect(tombstone.textContent).not.toContain('Headline')
      expect(tombstone.textContent).not.toContain(SURVIVOR)
      expect(pwned()).toBeUndefined()
    } finally {
      unregister()
    }
  })

  it('a stored hostile body on the author\'s embargoed preview', async () => {
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation((url, config) => url === '/press/releases'
      ? Promise.resolve({
        data: [{ ...MOCK_EMBARGOED_RELEASE_AUTHOR, bodyHtml: EVERYTHING }],
        status: 200, statusText: 'OK', headers: {}, config: {} as InternalAxiosRequestConfig,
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
    expect(onPage(prompt)).toEqual([])
    await userEvent.click(within(prompt).getByRole('button', { name: 'Load their version' }))
    const editor = screen.getByTestId('release-body-editable')
    await waitFor(() => expect(editor.textContent).toContain(SURVIVOR))
    expect(authored(editor)).toEqual([])
    expect(pwned()).toBeUndefined()
  })
})

describe('stories 10 and 11: hostile content on the approval and revision surfaces', () => {
  const HOSTILE_TEXT = '<img src=x onerror="window.__pwned=1">'

  const ejects: (() => void)[] = []
  afterEach(() => ejects.splice(0).forEach(eject => eject()))

  /** Rewrites the answer of one GET, whatever it is. */
  function answerWith<T>(path: string, change: (data: T) => T) {
    const interceptor = api.interceptors.response.use(response => (
      response.config.url === path
        ? { ...response, data: change(response.data as T) }
        : response
    ))
    ejects.push(() => api.interceptors.response.eject(interceptor))
  }

  it('a stored hostile body and diff on the approver\'s review', async () => {
    const id = MOCK_PENDING_RELEASE_AUTHOR.id
    answerWith<{ release: object, diff: object | null }>(`/press/approvals/${id}`, data => ({
      ...data,
      release: { ...data.release, headline: HOSTILE_TEXT, bodyHtml: EVERYTHING },
      diff: {
        baseline: { approvalId: 'a', outcome: 'returned', scenarioTime: '2026-12-02T15:00:00Z' },
        headline: { before: HOSTILE_TEXT, after: HOSTILE_TEXT },
        dateline: null,
        contact: [],
        document: null,
        bodyChanged: true,
        body: [{ op: 'removed', text: HOSTILE_TEXT }, { op: 'added', text: HOSTILE_TEXT }],
      },
    }))
    mountPress(`/press/approvals/${id}`)
    const paper = await screen.findByTestId('review-paper')
    const body = within(paper).getByTestId('sanitized-body')
    await waitFor(() => expect(body.textContent).toContain(SURVIVOR))
    expect(authored(body)).toEqual([])
    expect(onPage(paper)).toEqual([])
    const diff = screen.getByTestId('draft-diff')
    expect(diff.textContent).toContain('<img src=x')
    expect(onPage(diff)).toEqual([])
    expect(pwned()).toBeUndefined()
  })

  it('a stored hostile body in an earlier version', async () => {
    const id = MOCK_PUBLISHED_RELEASE_AUTHOR.id
    const current = await fetchRelease(id)
    await reviseRelease(id, {
      note: HOSTILE_TEXT,
      fields: toWriteRequest(
        { ...fieldsFromRelease(current, MOCK_KESTREL_ORG), headline: 'Updated' },
        MOCK_KESTREL_ORG, current.version, attachedAltOf(current),
      ),
    })
    answerWith<object>(`/press/releases/${id}/revisions/1`, data => ({
      ...data, headline: HOSTILE_TEXT, bodyHtml: EVERYTHING,
    }))
    mountPress(MOCK_PUBLISHED_RELEASE_CONTENT.permalink)
    await userEvent.click(await screen.findByRole('button', { name: 'Previous versions' }))
    const entry = await screen.findByTestId('release-version')
    await userEvent.click(within(entry).getByRole('button', { name: /^Before the update of/ }))
    const wording = await screen.findByTestId('version-wording')
    const body = within(wording).getByTestId('sanitized-body')
    await waitFor(() => expect(body.textContent).toContain(SURVIVOR))
    expect(authored(body)).toEqual([])
    expect(onPage(wording)).toEqual([])
    expect(onPage(entry)).toEqual([])
    expect(pwned()).toBeUndefined()
  })

  it('the corpus pasted into the revise sheet leaves nothing executable in the update', async () => {
    const id = MOCK_PUBLISHED_RELEASE_AUTHOR.id
    const post = vi.spyOn(api, 'post')
    mountPress(revisePath(id))
    await screen.findByTestId('revise-panel')
    const editor = screen.getByTestId('release-body-editable')
    pasteHtml(editor, EVERYTHING)
    await waitFor(() => expect(editor.textContent).toContain(SURVIVOR))
    expect(authored(editor)).toEqual([])
    await userEvent.click(screen.getByRole('button', { name: 'Update release' }))
    await userEvent.click(within(await screen.findByRole('dialog'))
      .getByRole('button', { name: 'Post update' }))
    await waitFor(() => expect(post.mock.calls.some(c => c[0].endsWith('/revise'))).toBe(true))
    const call = post.mock.calls.find(c => c[0].endsWith('/revise'))
    const sent = (call?.[1] as { fields?: { bodyHtml?: string } } | undefined)?.fields?.bodyHtml
    expect(sent).toContain(SURVIVOR)
    expect(executableMarkup(sent ?? '')).toEqual([])
    expect(sent).not.toMatch(/javascript:|vbscript:|data:|expression\(|\son\w+=|style=/i)
    expect(pwned()).toBeUndefined()
  })
})
