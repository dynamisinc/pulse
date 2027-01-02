/**
 * The release body editor (press-room story 13, browser B13-1): the `rich-tables` toolbar and
 * schema through the shared `BodyEditor`, and the article's own toolbar left as it was.
 */
import { describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
import { act, fireEvent, render as rtlRender, screen, waitFor } from '@testing-library/react'
import { ThemeProvider } from '@mui/material/styles'
import { cobraTheme } from '@/theme/cobraTheme'
import type { Editor } from '@tiptap/react'
import { BodyEditor, type BodyProfile } from '../../article/BodyEditor'
import { installProseMirrorPolyfills } from '../../article/articleTestSetup'
import { releaseExtensions } from './releaseBodySchema'
import { seriousAxeViolations } from '@/test/axe'

installProseMirrorPolyfills()

const render = (ui: ReactElement) => rtlRender(
  <ThemeProvider theme={cobraTheme}>{ui}</ThemeProvider>,
)

const RELEASE: BodyProfile = {
  extensions: releaseExtensions,
  toolbarLabel: 'Release body formatting',
  tools: ['bold', 'h2', 'h3', 'h4', 'blockquote', 'link', 'table', 'addRow', 'deleteTable', 'undo'],
}

describe('release body toolbar', () => {
  it('has no Cite or Pull quote, and has H4 and a Table control', () => {
    render(<BodyEditor profile={RELEASE} html="" readOnly={false} onHtmlChange={() => undefined} />)
    const toolbar = screen.getByRole('toolbar', { name: 'Release body formatting' })
    expect(toolbar.querySelector('[aria-label^="Cite"]')).toBeNull()
    expect(toolbar.querySelector('[aria-label="Pull quote"]')).toBeNull()
    expect(screen.getByRole('button', { name: 'H4 Heading' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Insert table' })).toBeTruthy()
    // Row and column edits appear only inside a table.
    expect(screen.queryByRole('button', { name: 'Add row below' })).toBeNull()
  })

  it('inserts a table, then offers row edits', async () => {
    const onHtmlChange = vi.fn()
    render(<BodyEditor profile={RELEASE} html="" readOnly={false} onHtmlChange={onHtmlChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Insert table' }))
    expect(await screen.findByRole('button', { name: 'Add row below' })).toBeTruthy()
    expect(onHtmlChange.mock.calls.at(-1)?.[0]).toContain('<table')
  })

  it('keeps a table in the document HTML, and sets no Cite markup', () => {
    let live: Editor | null = null
    const onHtmlChange = vi.fn()
    render(
      <BodyEditor
        profile={RELEASE}
        html="<table><tr><th>Area</th></tr><tr><td>North</td></tr></table><blockquote><p>Q</p></blockquote>"
        readOnly={false}
        onHtmlChange={onHtmlChange}
        onEditorReady={editor => { live = editor }}
      />,
    )
    const html = (live as Editor | null)?.getHTML() ?? ''
    expect(html).toContain('<table')
    expect(html).toContain('North')
    expect(html).toContain('<blockquote>')
    act(() => { (live as Editor | null)?.commands.insertContent('<p>x</p>') })
    expect(onHtmlChange).toHaveBeenCalled()
    expect(onHtmlChange.mock.calls.at(-1)?.[0]).toContain('<table')
  })
})

describe('accessibility', () => {
  it('is axe clean with every table tool showing (visible text is in each name, WCAG 2.5.3)', async () => {
    const allTableTools: BodyProfile = {
      ...RELEASE,
      tools: ['bold', 'h2', 'table', 'addRow', 'addColumn', 'deleteRow', 'deleteColumn', 'deleteTable'],
    }
    const { container } = render(
      <BodyEditor profile={allTableTools} html="" readOnly={false} onHtmlChange={() => undefined} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Insert table' }))
    expect(await screen.findByRole('button', { name: 'Delete column' })).toBeTruthy()
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})

describe('toolbar tab stop', () => {
  it('keeps exactly one tab stop after the focused table tool is deleted with the table', async () => {
    render(<BodyEditor profile={RELEASE} html="" readOnly={false} onHtmlChange={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Insert table' }))
    const del = await screen.findByRole('button', { name: 'Delete table' })
    act(() => { del.focus() })
    fireEvent.click(del)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete table' })).toBeNull())
    await waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('textbox'))
    const stops = screen.getByRole('toolbar').querySelectorAll('button[tabindex="0"]')
    expect(stops).toHaveLength(1)
  })
})

describe('article body toolbar (unchanged default)', () => {
  it('still offers Cite and Pull quote, and no Table or H4', () => {
    render(<BodyEditor html="" readOnly={false} onHtmlChange={() => undefined} />)
    expect(screen.getByRole('button', { name: /Cite/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Pull quote' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Insert table' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'H4 Heading' })).toBeNull()
  })
})
