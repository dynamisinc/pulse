/**
 * Story 07 AC "Rich-text body is the primary input": the editor emits only the rich-tables
 * allowlist, Word paste is first-class and what the sheet shows is the cleaned result, a pasted
 * script / handler / javascript: link is inert, and the toolbar is a labelled, keyboard-operable
 * control. The schema gate itself is pinned in `body/bodySchema.test.ts`.
 */
import { describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/react'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { LINK_ERROR, RichBody } from './RichBody'
import { installProseMirrorPolyfills } from './testing/proseMirrorPolyfills'

installProseMirrorPolyfills()

function mount(initialHtml = '', editable = true) {
  const onChange = vi.fn<(html: string) => void>()
  const onBlur = vi.fn()
  const onAnnounce = vi.fn<(text: string) => void>()
  const view = render(
    <RichBody
      initialHtml={initialHtml}
      editable={editable}
      onChange={onChange}
      onBlur={onBlur}
      onAnnounce={onAnnounce}
    />,
  )
  const dom = screen.getByTestId('release-body-editable') as HTMLElement & { editor: Editor }
  return { ...view, onChange, onBlur, onAnnounce, editor: dom.editor, dom }
}

const WORD = [
  '<html><body><!--StartFragment-->',
  '<h1>Boil water advisory</h1>',
  '<p class="MsoNormal"><b>Effective now</b><o:p></o:p></p>',
  '<p class="MsoListParagraphCxSpFirst" style="mso-list:l0 level1 lfo1">'
  + '<span style="mso-list:Ignore">\u00b7<span>&nbsp;</span></span>Boil water for one minute</p>',
  '<p class="MsoListParagraphCxSpLast" style="mso-list:l0 level1 lfo1">'
  + '<span style="mso-list:Ignore">\u00b7<span>&nbsp;</span></span>Use bottled water</p>',
  '<table><tr><th>Site</th><th>Hours</th></tr><tr><td>Rec Center</td><td>8-8</td></tr></table>',
  '<!--EndFragment--></body></html>',
].join('')

describe('Word paste is first-class', () => {
  it('keeps what is in the allowlist (heading, bold, a real list, a table) and drops the rest', () => {
    const { editor, onChange } = mount()
    act(() => { editor.view.pasteHTML(WORD) })
    const html = onChange.mock.lastCall?.[0] ?? ''
    expect(html).toContain('<h2>Boil water advisory</h2>')
    expect(html).toContain('<strong>Effective now</strong>')
    expect(html).toContain('<ul><li><p>Boil water for one minute</p></li><li><p>Use bottled water</p></li></ul>')
    expect(html).toContain('<th><p>Site</p></th>')
    expect(html).not.toMatch(/mso|Mso|style=|class=|colgroup|o:p|\u00b7/)
    // The sheet shows the cleaned result: the editor's own DOM holds the same structure.
    expect(screen.getByTestId('release-body-editable').querySelector('table')).not.toBeNull()
    expect(screen.getByTestId('release-body-editable').querySelector('ul > li')).not.toBeNull()
  })

  it('a pasted script, handler or javascript: link is inert', () => {
    const { editor, onChange } = mount()
    act(() => {
      editor.view.pasteHTML(
        '<p onclick="window.__pwned=1">hi <a href="javascript:window.__pwned=2">click</a></p>'
        + '<script>window.__pwned = 3</script><img src=x onerror="window.__pwned=4">',
      )
    })
    const html = onChange.mock.lastCall?.[0] ?? ''
    expect(html).toBe('<p>hi click</p>')
    expect(document.querySelector('script')).toBeNull()
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined()
  })
})

describe('the toolbar', () => {
  it('is a labelled toolbar of named buttons, one tab stop, with roving arrow keys', async () => {
    mount()
    const toolbar = screen.getByRole('toolbar', { name: 'Release body formatting' })
    const buttons = Array.from(toolbar.querySelectorAll('button'))
    expect(buttons.length).toBeGreaterThanOrEqual(10)
    for (const button of buttons) expect(button.getAttribute('aria-label')).toBeTruthy()
    expect(buttons.filter(b => b.tabIndex === 0)).toHaveLength(1)
    buttons[0]?.focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(document.activeElement).toBe(buttons[1])
    await userEvent.keyboard('{End}')
    expect(document.activeElement).toBe(buttons[buttons.length - 1])
    await userEvent.keyboard('{Home}')
    expect(document.activeElement).toBe(buttons[0])
  })

  it('toggles bold with a pressed state and emits strong', async () => {
    const { onChange } = mount('<p>plain</p>')
    const editable = screen.getByTestId('release-body-editable')
    await userEvent.click(editable)
    await userEvent.keyboard('{Control>}a{/Control}')
    await userEvent.click(screen.getByRole('button', { name: 'Bold' }))
    expect(onChange.mock.lastCall?.[0]).toBe('<p><strong>plain</strong></p>')
    expect(screen.getByRole('button', { name: 'Bold' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('inserts a table and shows the table tools only inside it', async () => {
    const { onChange } = mount()
    expect(screen.queryByRole('button', { name: 'Add a row below' })).toBeNull()
    await userEvent.click(screen.getByTestId('release-body-editable'))
    await userEvent.click(screen.getByRole('button', { name: 'Insert table' }))
    expect(onChange.mock.lastCall?.[0]).toMatch(/^<table>.*<th>.*<td>/)
    expect(await screen.findByRole('button', { name: 'Add a row below' })).toBeTruthy()
  })

  it('refuses an unsafe link address with text, and accepts a safe one', async () => {
    const { onChange, onAnnounce } = mount('<p>word</p>')
    await userEvent.click(screen.getByTestId('release-body-editable'))
    await userEvent.keyboard('{Control>}a{/Control}{Control>}k{/Control}')
    const field = screen.getByLabelText('Link address')
    await userEvent.type(field, 'javascript:alert(1){Enter}')
    // Shown beside the field, and said through the page's region (not one of its own).
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText(LINK_ERROR)).toBeTruthy()
    expect(onAnnounce).toHaveBeenCalledWith(LINK_ERROR)
    expect(screen.queryByRole('alert')).toBeNull()
    await userEvent.clear(field)
    await userEvent.type(field, 'https://example.com/a{Enter}')
    expect(onChange.mock.lastCall?.[0]).toBe('<p><a href="https://example.com/a">word</a></p>')
  })

  it('is absent, and the text read-only, when not editable', () => {
    const { dom } = mount('<p>locked</p>', false)
    expect(screen.queryByRole('toolbar')).toBeNull()
    expect(dom.getAttribute('aria-readonly')).toBe('true')
  })

  it('opening a body does not report a change; leaving the body reports blur once', async () => {
    const { onChange, onBlur } = mount('<p>kept</p>')
    expect(onChange).not.toHaveBeenCalled()
    await userEvent.click(screen.getByTestId('release-body-editable'))
    // Moving to the toolbar (still inside the body) is not leaving it.
    await userEvent.tab({ shift: true })
    expect(onBlur).not.toHaveBeenCalled()
    await userEvent.tab()
    await userEvent.tab()
    expect(onBlur).toHaveBeenCalledTimes(1)
  })

  it('has no serious axe findings', async () => {
    const { container } = mount('<h2>H</h2><p>Body</p>')
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('has no serious axe findings with the table tools showing (visible text is in each name)', async () => {
    const { container } = mount()
    await userEvent.click(screen.getByTestId('release-body-editable'))
    await userEvent.click(screen.getByRole('button', { name: 'Insert table' }))
    expect(await screen.findByRole('button', { name: 'Delete table' })).toBeTruthy()
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})
