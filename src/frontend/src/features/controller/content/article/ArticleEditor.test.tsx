/**
 * features/controller/content/article/ArticleEditor.test.tsx
 * ---------------------------------------------------------------------------
 * The article editor against the editor-slot CONTRACT (a host that passes real
 * `ContentKindEditorProps`): field mapping to the server's write body, `draftEpoch`, read-only,
 * the body's schema gate on paste, the toolbar, links, the revision help and axe.
 * The shell-level proofs (registration, engine draft, readiness through Publish) are in
 * `ArticleEditor.shell.test.tsx`; media is in `MediaInserter.test.tsx`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/react'
import type { ContentWriteRequest } from '@/features/channels/contract'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { firstWithStatus } from '../contentTestKit'
import { resetContentMock } from '../contentMock'
import type { StaffOutletDto } from '../types'
import {
  ArticleHost,
  articleDraft,
  editorOf,
  heldDraft,
  inEditor,
  newsOutlet,
  renderArticle } from './articleTestKit'
import { LINK_ERROR } from './BodyEditor'
import { REVISE_CHOICES } from '../contentVocabulary'

vi.mock('@/features/controller/access/useCanControl', async importOriginal => ({
  ...(await importOriginal<object>()),
  useCanControl: () => true,
  useCanWriteChannelContent: () => true,
  useCanEditContent: () => true,
  useCanStaffPost: () => true,
  useCanStaffPin: () => true,
}))

const ID = '3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b'

beforeEach(() => { resetContentMock() })

interface MountOptions {
  readonly draft?: (outlet: StaffOutletDto) => Partial<ContentWriteRequest>
  readonly replacement?: (outlet: StaffOutletDto) => Partial<ContentWriteRequest>
  readonly readOnly?: boolean
  readonly mode?: 'create' | 'edit' | 'revise'
  readonly validation?: readonly string[]
  readonly onChangeSpy?: (patch: unknown) => void
}

async function mount(options: MountOptions = {}) {
  const outlet = await newsOutlet()
  const view = renderArticle(
    <ArticleHost
      outlet={outlet}
      initial={articleDraft(outlet, options.draft?.(outlet))}
      replacement={options.replacement
        ? articleDraft(outlet, options.replacement(outlet))
        : undefined}
      readOnly={options.readOnly}
      mode={options.mode}
      validation={options.validation}
      onChangeSpy={options.onChangeSpy}
    />,
  )
  await screen.findByTestId('article-editor')
  const editor = await editorOf()
  return { ...view, outlet, editor }
}

const textbox = (name: RegExp | string) => screen.getByRole('textbox', { name })

describe('fields map 1:1 to the server write body', () => {
  it('writes kicker, headline, dek, byline, category and the payload with the server names', async () => {
    const { outlet } = await mount()
    expect(outlet.categories).toContain('Weather')

    fireEvent.change(textbox('Kicker'), { target: { value: 'STORM WATCH' } })
    fireEvent.change(textbox(/^Headline/), { target: { value: 'River crests overnight' } })
    fireEvent.change(textbox('Dek'), { target: { value: 'Crews sandbag the east bank.' } })
    fireEvent.change(textbox('Byline name'), { target: { value: 'Dana Reyes' } })
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'Weather' } })
    fireEvent.change(textbox('Dateline place'), { target: { value: 'Riverton' } })
    fireEvent.change(textbox('Dateline agency'), { target: { value: 'AP' } })
    fireEvent.change(textbox('Slug code'), { target: { value: 'FLOOD-1' } })
    fireEvent.change(textbox('Breaking banner text'), { target: { value: 'River at crest' } })

    const draft = heldDraft()
    expect(draft.kicker).toBe('STORM WATCH')
    expect(draft.headline).toBe('River crests overnight')
    expect(draft.dek).toBe('Crews sandbag the east bank.')
    expect(draft.bylineName).toBe('Dana Reyes')
    expect(draft.category).toBe('Weather')
    expect(draft.payload).toEqual({
      breaking: { text: 'River at crest' },
      dateline: { place: 'Riverton', agency: 'AP' },
      slugCode: 'FLOOD-1',
    })
  })

  it('shows what the draft already holds', async () => {
    await mount({
      draft: () => ({
        kicker: 'K',
        dek: 'D',
        bylineName: 'B',
        category: 'Local',
        payload: {
          breaking: { text: 'Banner' },
          dateline: { place: 'P', agency: 'A' },
          slugCode: 'S',
        },
      }),
    })
    expect((textbox('Kicker') as HTMLInputElement).value).toBe('K')
    expect((screen.getByLabelText('Category') as HTMLSelectElement).value).toBe('Local')
    expect((textbox('Breaking banner text') as HTMLInputElement).value).toBe('Banner')
    expect((textbox('Dateline place') as HTMLInputElement).value).toBe('P')
    expect((textbox('Dateline agency') as HTMLInputElement).value).toBe('A')
    expect((textbox('Slug code') as HTMLInputElement).value).toBe('S')
  })

  it('empty fields become null / absent; empty breaking text is no banner', async () => {
    await mount({
      draft: () => ({
        kicker: 'K',
        category: 'Local',
        payload: { breaking: { text: 'Banner' }, slugCode: 'S', storyType: 'follow_up' },
      }),
    })
    fireEvent.change(textbox('Kicker'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: '' } })
    fireEvent.change(textbox('Breaking banner text'), { target: { value: '' } })
    fireEvent.change(textbox('Slug code'), { target: { value: '' } })
    const draft = heldDraft()
    expect(draft.kicker).toBeNull()
    expect(draft.category).toBeNull()
    expect(draft.payload.breaking).toBeNull()
    expect(draft.payload.dateline).toBeNull()
    expect('slugCode' in draft.payload).toBe(false)
    // Not this editor's field (story 18): kept, never dropped.
    expect(draft.payload.storyType).toBe('follow_up')
  })

  it('strips what the server refuses from a payload field instead of sending it', async () => {
    await mount()
    fireEvent.change(textbox('Breaking banner text'), {
      target: { value: 'Fire <b>now</b>\u200b' },
    })
    expect(heldDraft().payload.breaking).toEqual({ text: 'Fire bnow/b' })
  })

  it('keeps an agency typed before its place locally, and says it is not saved alone', async () => {
    await mount()
    fireEvent.change(textbox('Dateline agency'), { target: { value: 'AP' } })
    expect(heldDraft().payload.dateline).toBeNull()
    expect(screen.getByText(/Add a place, or clear the agency/)).toBeTruthy()
    fireEvent.change(textbox('Dateline place'), { target: { value: 'Riverton' } })
    expect(heldDraft().payload.dateline).toEqual({ place: 'Riverton', agency: 'AP' })
  })

  it('offers only the outlet\'s categories, keeping a stray one visible and labelled', async () => {
    await mount({ draft: () => ({ category: 'Sports' }) })
    const select = screen.getByLabelText('Category') as HTMLSelectElement
    expect(Array.from(select.options).map(option => option.value)).toEqual(['', 'Sports', 'Local', 'Weather'])
    expect(screen.getByText(/not one of the outlet's categories/)).toBeTruthy()
  })

  it('shows the server\'s validation messages together, as text with an icon, in an alert', async () => {
    await mount({ validation: ['headline is required.', 'payload.breaking.text is too long.'] })
    const alert = screen.getByTestId('article-validation')
    expect(alert.getAttribute('role')).toBe('alert')
    expect(alert.textContent).toContain('headline is required.')
    expect(alert.textContent).toContain('payload.breaking.text is too long.')
    expect(alert.querySelector('svg')).not.toBeNull()
  })

  it('does not duplicate the shell\'s outlet select', async () => {
    await mount()
    expect(screen.queryByLabelText(/^Outlet/)).toBeNull()
  })

  it('keeps a persona-linked byline, and clears the link only on request', async () => {
    await mount({ draft: () => ({ bylineName: 'Dana', bylinePersonaId: 'persona-1' }) })
    expect(heldDraft().bylinePersonaId).toBe('persona-1')
    fireEvent.click(screen.getByRole('button', { name: 'Clear persona link' }))
    expect(heldDraft().bylinePersonaId).toBeNull()
    expect(heldDraft().bylineName).toBe('Dana')
  })
})

describe('draftEpoch (the editor-slot contract)', () => {
  it('the user\'s own typing never resets the body or remounts it', async () => {
    const { editor } = await mount({ draft: () => ({ bodyHtml: '<p>One</p>' }) })
    const before = screen.getByTestId('article-body-editable')
    inEditor(() => { editor.commands.insertContentAt(editor.state.doc.content.size, '<p>Two</p>') })
    inEditor(() => { editor.commands.insertContentAt(editor.state.doc.content.size, '<p>Three</p>') })
    expect(heldDraft().bodyHtml).toBe('<p>One</p><p>Two</p><p>Three</p>')
    expect(screen.getByTestId('article-body-editable')).toBe(before)
    expect(before.textContent).toBe('OneTwoThree')
  })

  it('a draft change without a new epoch is the echo of an edit and does not reset the editor', async () => {
    await mount({ draft: () => ({ bodyHtml: '<p>One</p>' }) })
    fireEvent.click(screen.getByTestId('host-quiet-body'))
    expect(heldDraft().bodyHtml).toBe('<p>Changed behind the editor</p>')
    expect(screen.getByTestId('article-body-editable').textContent).toBe('One')
  })

  it('a new epoch rebuilds the editor from the replacement draft, body and dateline included', async () => {
    const { editor } = await mount({
      draft: () => ({ bodyHtml: '<p>One</p>' }),
      replacement: () => ({
        bodyHtml: '<p>Replaced body</p>',
        payload: { dateline: { place: 'Elsewhere' } },
      }),
    })
    inEditor(() => { editor.commands.insertContentAt(editor.state.doc.content.size, '<p>typed</p>') })
    fireEvent.change(textbox('Dateline place'), { target: { value: 'Typed place' } })
    fireEvent.click(screen.getByTestId('host-replace'))
    expect((await editorOf()).getText()).toBe('Replaced body')
    expect((textbox('Dateline place') as HTMLInputElement).value).toBe('Elsewhere')
  })
})

describe('read-only', () => {
  it('renders every field read-only, the select disabled, and no toolbar or mutating control', async () => {
    const { editor } = await mount({
      readOnly: true,
      draft: () => ({
        bodyHtml: '<p>Body</p>',
        bylineName: 'Dana',
        bylinePersonaId: 'persona-1',
        heroMediaId: 'hero-1',
        media: [{ mediaId: 'hero-1', role: 'hero', alt: 'A flooded road' }],
      }),
    })
    for (const name of ['Kicker', 'Byline name', 'Dek', 'Dateline place', 'Dateline agency', 'Slug code',
      'Breaking banner text', /^Headline/]) {
      expect((textbox(name) as HTMLInputElement).readOnly).toBe(true)
    }
    expect((screen.getByLabelText('Category') as HTMLSelectElement).disabled).toBe(true)
    expect(editor.isEditable).toBe(false)
    expect(screen.getByTestId('article-body-editable').getAttribute('aria-readonly')).toBe('true')
    expect(screen.queryByRole('toolbar')).toBeNull()
    expect(screen.queryByRole('button', { name: /Upload|library|Remove|Clear persona/ })).toBeNull()
    expect((screen.getByRole('textbox', { name: /Alt text for hero/ }) as HTMLInputElement).readOnly)
      .toBe(true)
  })

  it('a real Tiptap command or transaction while read-only changes nothing and reports nothing', async () => {
    const spy = vi.fn()
    const { editor } = await mount({
      readOnly: true,
      draft: () => ({ bodyHtml: '<p>Body</p>' }),
      onChangeSpy: spy,
    })
    inEditor(() => { editor.commands.insertContentAt(1, 'INSERTED') })
    inEditor(() => { editor.commands.setContent('<p>Replaced</p>') })
    inEditor(() => { editor.view.pasteHTML('<p>pasted</p>') })
    inEditor(() => { editor.view.dispatch(editor.state.tr.insertText('RAW', 1)) })
    expect(editor.getHTML()).toBe('<p>Body</p>')
    expect(spy).not.toHaveBeenCalled()
    expect(heldDraft().bodyHtml).toBe('<p>Body</p>')
  })

  it('shows the toolbar and editing when not read-only', async () => {
    const { editor } = await mount()
    expect(editor.isEditable).toBe(true)
    expect(screen.getByRole('toolbar', { name: 'Article body formatting' })).toBeTruthy()
  })
})

describe('body: the schema gate on paste (NFR-004)', () => {
  const paste = async (html: string) => {
    const { editor } = await mount()
    inEditor(() => { editor.view.pasteHTML(html) })
    return heldDraft().bodyHtml
  }

  it('a pasted script never reaches the draft or the page', async () => {
    const out = await paste('<p>safe</p><script>window.__pwned = 1</script>')
    expect(out).toBe('<p>safe</p>')
    expect(document.querySelector('script')).toBeNull()
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined()
  })

  it('a pasted event handler is dropped', async () => {
    const out = await paste('<p onclick="x()">hi <img src="x" onerror="alert(1)"></p>')
    expect(out).toBe('<p>hi</p>')
    expect(out).not.toMatch(/onclick|onerror|<img/)
  })

  it('a pasted javascript: link keeps its text and loses the link', async () => {
    const out = await paste('<p><a href="javascript:alert(1)">click</a></p>')
    expect(out).toBe('<p>click</p>')
    expect(document.querySelector('a[href^="javascript"]')).toBeNull()
  })

  it('a pasted https link keeps only its href', async () => {
    const out = await paste('<p><a href="https://example.com" target="_blank" rel="x" style="c:r">go</a></p>')
    expect(out).toBe('<p><a href="https://example.com">go</a></p>')
  })

  it('a disallowed tag becomes allowed content, never a tag', async () => {
    const out = await paste('<h1>Title</h1><iframe src="https://evil.example"></iframe><div>x</div>')
    expect(out).not.toMatch(/<h1|<iframe|<div/)
    expect(out).toContain('Title')
  })

  it('a style attribute is dropped', async () => {
    const out = await paste('<p style="position:fixed">styled</p>')
    expect(out).toBe('<p>styled</p>')
  })
})

describe('body: loading and round trip', () => {
  const FULL = [
    '<h2>Heading</h2>',
    '<h3>Sub</h3>',
    '<p>Plain <strong>bold</strong> <em>italic</em> <a href="/news/x">link</a></p>',
    '<ul><li><p>one</p></li></ul>',
    '<ol><li><p>first</p></li></ol>',
    '<blockquote class="pull-quote"><p>Quoted</p><cite>Someone</cite></blockquote>',
    `<figure data-media-id="${ID}"><figcaption>Caption</figcaption></figure>`,
    `<pulse-post data-id="${ID}"></pulse-post>`,
  ].join('')

  it('an existing body with every allowed node loads and re-emits the same HTML on an edit', async () => {
    const { editor } = await mount({ draft: () => ({ bodyHtml: FULL }) })
    const dom = screen.getByTestId('article-body-editable')
    expect(dom.querySelector('h2')).not.toBeNull()
    expect(dom.querySelector('blockquote.pull-quote cite')).not.toBeNull()
    expect(dom.querySelector(`figure[data-media-id="${ID}"] figcaption`)).not.toBeNull()
    inEditor(() => { editor.commands.insertContentAt(editor.state.doc.content.size, '<p>end</p>') })
    expect(heldDraft().bodyHtml).toBe(`${FULL}<p>end</p>`)
  })

  it('a pulse-post survives edits made around it', async () => {
    const { editor } = await mount({
      draft: () => ({ bodyHtml: `<p>a</p><pulse-post data-id="${ID}"></pulse-post><p>b</p>` }),
    })
    inEditor(() => { editor.commands.insertContentAt(1, 'X') })
    expect(heldDraft().bodyHtml).toBe(`<p>Xa</p><pulse-post data-id="${ID}"></pulse-post><p>b</p>`)
  })

  it('an emptied body is the empty string, not <p></p>', async () => {
    const { editor } = await mount({ draft: () => ({ bodyHtml: '<p>x</p>' }) })
    inEditor(() => { editor.commands.clearContent(true) })
    expect(heldDraft().bodyHtml).toBe('')
  })
})

describe('body toolbar', () => {
  it('is one labelled toolbar of named buttons, with a single tab stop', async () => {
    await mount()
    const toolbar = screen.getByRole('toolbar', { name: 'Article body formatting' })
    const buttons = Array.from(toolbar.querySelectorAll('button'))
    expect(buttons.length).toBeGreaterThanOrEqual(10)
    for (const button of buttons) expect(button.getAttribute('aria-label')).toBeTruthy()
    expect(buttons.filter(button => button.tabIndex === 0)).toHaveLength(1)
  })

  it('arrow keys, Home and End move focus along it', async () => {
    const user = userEvent.setup()
    await mount()
    const toolbar = screen.getByRole('toolbar')
    const buttons = Array.from(toolbar.querySelectorAll('button'))
    buttons[0]?.focus()
    await user.keyboard('{ArrowRight}')
    expect(document.activeElement).toBe(buttons[1])
    expect(buttons[1]?.tabIndex).toBe(0)
    expect(buttons[0]?.tabIndex).toBe(-1)
    await user.keyboard('{End}')
    expect(document.activeElement).toBe(buttons[buttons.length - 1])
    await user.keyboard('{ArrowRight}')
    expect(document.activeElement).toBe(buttons[0])
    await user.keyboard('{ArrowLeft}')
    expect(document.activeElement).toBe(buttons[buttons.length - 1])
    await user.keyboard('{Home}')
    expect(document.activeElement).toBe(buttons[0])
  })

  it('a toggle works from the keyboard and shows its pressed state', async () => {
    const user = userEvent.setup()
    const { editor } = await mount({ draft: () => ({ bodyHtml: '<p>Hello</p>' }) })
    inEditor(() => { editor.commands.selectAll() })
    const bold = screen.getByRole('button', { name: 'Bold' })
    expect(bold.getAttribute('aria-pressed')).toBe('false')
    bold.focus()
    await user.keyboard('{Enter}')
    expect(heldDraft().bodyHtml).toBe('<p><strong>Hello</strong></p>')
    expect(screen.getByRole('button', { name: 'Bold' }).getAttribute('aria-pressed')).toBe('true')
    await user.keyboard(' ')
    expect(heldDraft().bodyHtml).toBe('<p>Hello</p>')
  })

  it('makes a heading and a pull quote with its attribution', async () => {
    const { editor } = await mount({ draft: () => ({ bodyHtml: '<p>Quote me</p>' }) })
    inEditor(() => { editor.commands.setTextSelection(2) })
    fireEvent.click(screen.getByRole('button', { name: 'H2 Heading' }))
    expect(heldDraft().bodyHtml).toBe('<h2>Quote me</h2>')
    fireEvent.click(screen.getByRole('button', { name: 'H2 Heading' }))
    expect(heldDraft().bodyHtml).toBe('<p>Quote me</p>')
    fireEvent.click(screen.getByRole('button', { name: 'Pull quote' }))
    expect(heldDraft().bodyHtml).toBe('<blockquote class="pull-quote"><p>Quote me</p></blockquote>')
    fireEvent.click(screen.getByRole('button', { name: 'Cite: add quote attribution' }))
    inEditor(() => { editor.commands.insertContent('Dana') })
    expect(heldDraft().bodyHtml)
      .toBe('<blockquote class="pull-quote"><p>Quote me</p><cite>Dana</cite></blockquote>')
  })
})

describe('body links', () => {
  it('refuses a javascript: address with an error that is text plus an icon', async () => {
    const { editor } = await mount({ draft: () => ({ bodyHtml: '<p>Hello</p>' }) })
    inEditor(() => { editor.commands.selectAll() })
    fireEvent.click(screen.getByRole('button', { name: 'Link' }))
    fireEvent.change(screen.getByLabelText('Link address'), { target: { value: 'javascript:alert(1)' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply link' }))
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toBe(LINK_ERROR)
    expect(alert.querySelector('svg')).not.toBeNull()
    expect(heldDraft().bodyHtml).toBe('<p>Hello</p>') // untouched: no link was made
    expect(document.querySelector('a')).toBeNull()
  })

  it('applies an https link with Enter, and removes it again with an empty address', async () => {
    const user = userEvent.setup()
    const { editor } = await mount({ draft: () => ({ bodyHtml: '<p>Hello</p>' }) })
    inEditor(() => { editor.commands.selectAll() })
    fireEvent.click(screen.getByRole('button', { name: 'Link' }))
    await user.type(screen.getByLabelText('Link address'), 'https://example.com/a{Enter}')
    expect(heldDraft().bodyHtml).toBe('<p><a href="https://example.com/a">Hello</a></p>')

    inEditor(() => { editor.commands.setTextSelection(2) })
    fireEvent.click(screen.getByRole('button', { name: 'Link' }))
    expect((screen.getByLabelText('Link address') as HTMLInputElement).value).toBe('https://example.com/a')
    await user.clear(screen.getByLabelText('Link address'))
    await user.type(screen.getByLabelText('Link address'), '{Enter}')
    expect(heldDraft().bodyHtml).toBe('<p>Hello</p>')
  })
})

describe('revision help (D3-P4)', () => {
  it('uses the Revise dialog\'s own labels, each with what participants see, on a published article only', async () => {
    const published = firstWithStatus('published')
    const outlet = await newsOutlet()
    const { unmount } = renderArticle(
      <ArticleHost outlet={outlet} initial={articleDraft(outlet)} mode="revise" item={published} />,
    )
    const help = await screen.findByTestId('article-revision-help')
    for (const choice of REVISE_CHOICES) {
      expect(help.textContent).toContain(`${choice.label}: ${choice.effect}`)
    }
    expect(help.textContent).toMatch(/credibility/)
    unmount()
    await mount()
    expect(screen.queryByTestId('article-revision-help')).toBeNull()
  })
})

describe('opening an article is not an edit (the shell treats every onChange as one)', () => {
  it.each([
    ['an already-normalized body', '<h2>Title</h2><p>hello <strong>world</strong></p>'],
    ['a body not in normalized form', '<p>hello <b>world</b></p><ul><li>bare</li></ul>'],
    ['an empty body', ''],
    ['a figure-only body', '<figure data-media-id="m1"><figcaption></figcaption></figure>'],
  ])('mounting %s reports no change', async (_name, bodyHtml) => {
    const spy = vi.fn()
    await mount({ draft: () => ({ bodyHtml }), onChangeSpy: spy })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(spy).not.toHaveBeenCalled()
    expect(heldDraft().bodyHtml).toBe(bodyHtml)
  })

  it('a read-only flip true, false, true reports nothing and loses no content', async () => {
    const spy = vi.fn()
    const { editor } = await mount({
      draft: () => ({ bodyHtml: '<p>hello <b>world</b></p>' }),
      onChangeSpy: spy,
    })
    fireEvent.click(screen.getByTestId('host-lock'))
    expect(editor.isEditable).toBe(false)
    fireEvent.click(screen.getByTestId('host-lock'))
    expect(editor.isEditable).toBe(true)
    fireEvent.click(screen.getByTestId('host-lock'))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(spy).not.toHaveBeenCalled()
    expect(editor.getText()).toBe('hello world')
  })

  it('the first real edit of a non-normalized body emits the whole normalized body', async () => {
    const { editor } = await mount({ draft: () => ({ bodyHtml: '<p>hello <b>world</b></p>' }) })
    inEditor(() => { editor.commands.insertContentAt(editor.state.doc.content.size, '<p>more</p>') })
    expect(heldDraft().bodyHtml).toBe('<p>hello <strong>world</strong></p><p>more</p>')
  })

  it('an edit that leaves the document as it was reports nothing more', async () => {
    const spy = vi.fn()
    const { editor } = await mount({ draft: () => ({ bodyHtml: '<p>x</p>' }), onChangeSpy: spy })
    inEditor(() => { editor.commands.insertContentAt(2, 'y') })
    expect(spy).toHaveBeenCalledTimes(1)
    inEditor(() => { editor.commands.setTextSelection(1) })
    expect(spy).toHaveBeenCalledTimes(1)
  })
})

describe('body: a figure-only body is a body (M-1)', () => {
  it('a document of only an empty-caption figure emits the figure, not the empty string', async () => {
    const { editor } = await mount()
    inEditor(() => { editor.commands.setContent('', { emitUpdate: false }) })
    inEditor(() => {
      editor.commands.insertContent({
        type: 'figure',
        attrs: { mediaId: 'm9' },
        content: [{ type: 'figcaption' }],
      })
    })
    expect(heldDraft().bodyHtml).toContain('<figure data-media-id="m9"><figcaption></figcaption></figure>')
  })
})

describe('captions and attributions keep bold, italic and links', () => {
  it('survives a round trip (the server allowlist is flat)', async () => {
    const body = '<figure data-media-id="m1"><figcaption>A <strong>bold</strong> '
      + '<a href="https://example.com">link</a></figcaption></figure>'
      + '<blockquote class="pull-quote"><p>Q</p><cite><em>Dana</em></cite></blockquote>'
    const { editor } = await mount({ draft: () => ({ bodyHtml: body }) })
    inEditor(() => { editor.commands.insertContentAt(editor.state.doc.content.size, '<p>e</p>') })
    expect(heldDraft().bodyHtml).toBe(`${body}<p>e</p>`)
  })
})

describe('toolbar names and shortcut hints (L-5)', () => {
  it('every button\'s accessible name contains its visible text', async () => {
    await mount()
    for (const button of screen.getByRole('toolbar').querySelectorAll('button')) {
      const visible = (button.textContent ?? '').trim()
      if (visible !== '') expect(button.getAttribute('aria-label')).toContain(visible)
    }
  })

  it('shows the shortcuts as text and ties them to the body field', async () => {
    await mount()
    const hint = screen.getByTestId('body-shortcuts')
    expect(hint.textContent).toMatch(/Ctrl\+B.*Ctrl\+K/)
    expect(screen.getByTestId('article-body-editable').getAttribute('aria-describedby')).toBe(hint.id)
  })

  it('closes the link panel when the editor turns read-only', async () => {
    const { editor } = await mount({ draft: () => ({ bodyHtml: '<p>Hello</p>' }) })
    inEditor(() => { editor.commands.selectAll() })
    fireEvent.click(screen.getByRole('button', { name: 'Link' }))
    expect(screen.getByTestId('body-link-panel')).toBeTruthy()
    fireEvent.click(screen.getByTestId('host-lock'))
    expect(screen.queryByTestId('body-link-panel')).toBeNull()
    fireEvent.click(screen.getByTestId('host-lock'))
    expect(screen.queryByTestId('body-link-panel')).toBeNull()
  })
})

describe('accessibility', () => {
  it('has no serious axe violations, empty or full', async () => {
    const { container, outlet } = await mount({
      draft: () => ({
        bodyHtml: '<h2>H</h2><p>Text</p>',
        heroMediaId: 'hero-1',
        media: [{ mediaId: 'hero-1', role: 'hero', alt: 'A flooded road' }],
        payload: { breaking: { text: 'b' }, dateline: { place: 'p' } },
      }),
      validation: ['headline is required.'],
    })
    void outlet
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('has no serious axe violations read-only', async () => {
    const { container } = await mount({ readOnly: true, draft: () => ({ bodyHtml: '<p>x</p>' }) })
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('every field has a programmatic label', async () => {
    const { container } = await mount()
    const unlabeled = Array.from(container.querySelectorAll('input:not([type=hidden]), select, textarea'))
      .filter(el => el.getAttribute('aria-hidden') !== 'true')
      .filter(el => !(el as HTMLInputElement).labels?.length && !el.getAttribute('aria-label'))
    expect(unlabeled).toEqual([])
    expect(screen.getByRole('textbox', { name: 'Body' })).toBeTruthy()
  })
})

describe('StrictMode (main.tsx mounts the app in it)', () => {
  it('a read-only flip under StrictMode touches only the live editor', async () => {
    await mount({ draft: () => ({ bodyHtml: '<p>x</p>' }) })
    fireEvent.click(screen.getByTestId('host-lock'))
    fireEvent.click(screen.getByTestId('host-lock'))
    expect((await editorOf()).isEditable).toBe(true)
  })
})

describe('no spurious change reports: the two mechanisms (M4)', () => {
  /**
   * Tiptap's `setEditable` announces an `update` although nothing changed (the cause of H-1). It is
   * the one way to produce an update event whose HTML equals what was last reported.
   */
  const announceUpdate = (editor: Editor): void => { editor.setEditable(editor.isEditable, true) }

  it('GUARD: an update whose HTML equals the last one reported is not reported again', async () => {
    const spy = vi.fn()
    const { editor } = await mount({ draft: () => ({ bodyHtml: '<p>hello</p>' }), onChangeSpy: spy })
    inEditor(() => { editor.commands.insertContentAt(editor.state.doc.content.size, '<p>a</p>') })
    expect(spy).toHaveBeenCalledTimes(1)
    inEditor(() => { announceUpdate(editor) })
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('SEED: before any edit, an update equal to the loaded body (normalized) is not reported', async () => {
    const spy = vi.fn()
    const { editor } = await mount({
      draft: () => ({ bodyHtml: '<p>hello <b>world</b></p>' }),
      onChangeSpy: spy,
    })
    inEditor(() => { announceUpdate(editor) })
    expect(spy).not.toHaveBeenCalled()
    // A genuinely different document is still reported, once.
    inEditor(() => { editor.commands.insertContentAt(editor.state.doc.content.size, '<p>b</p>') })
    expect(spy).toHaveBeenCalledTimes(1)
  })
})

describe('breaking banner counter counts code points like the cap', () => {
  it('shows 2/120 for two emoji', async () => {
    await mount({ draft: () => ({ payload: { breaking: { text: '\u{1F600}\u{1F600}' } } }) })
    expect(screen.getByText(/\b2\/120/)).toBeTruthy()
  })
})
