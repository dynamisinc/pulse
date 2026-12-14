import { describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/react'
import { articleExtensions } from './bodySchema'
import { insertFigure } from './figureInsert'
import { installProseMirrorPolyfills } from './articleTestSetup'

installProseMirrorPolyfills()

const fig = (id: string, caption = '') =>
  `<figure data-media-id="${id}"><figcaption>${caption}</figcaption></figure>`

function insertAt(html: string, position: number | null, id = 'new'): string {
  const editor = new Editor({ extensions: articleExtensions(), content: html })
  try {
    if (position !== null) editor.commands.setTextSelection(position)
    expect(insertFigure(editor, id)).toBe(true)
    return editor.getHTML()
  } finally {
    editor.destroy()
  }
}

describe('insertFigure puts the figure at a block boundary', () => {
  it('cursor inside a figcaption: after that figure, never splitting it into two with one id', () => {
    const out = insertAt(fig('a', 'caption'), 5)
    expect(out).toBe(`${fig('a', 'caption')}${fig('new')}`)
    expect(out.match(/data-media-id="a"/g)).toHaveLength(1)
  })

  it('cursor mid-paragraph: after the paragraph, which stays whole', () => {
    expect(insertAt('<p>hello world</p><p>next</p>', 6)).toBe(`<p>hello world</p>${fig('new')}<p>next</p>`)
  })

  it('cursor in a list item: after the whole list, never inside it', () => {
    expect(insertAt('<ul><li><p>one</p></li><li><p>two</p></li></ul><p>end</p>', 5))
      .toBe(`<ul><li><p>one</p></li><li><p>two</p></li></ul>${fig('new')}<p>end</p>`)
  })

  it('cursor in a heading or a quote: after that block', () => {
    expect(insertAt('<h2>Title</h2>', 3)).toBe(`<h2>Title</h2>${fig('new')}`)
    expect(insertAt('<blockquote class="pull-quote"><p>Q</p></blockquote>', 3))
      .toBe(`<blockquote class="pull-quote"><p>Q</p></blockquote>${fig('new')}`)
  })

  it('an empty document: the figure replaces the lone empty paragraph', () => {
    expect(insertAt('', null)).toBe(fig('new'))
  })

  it('refuses a destroyed editor instead of throwing', () => {
    const editor = new Editor({ extensions: articleExtensions(), content: '<p>x</p>' })
    editor.destroy()
    expect(insertFigure(editor, 'x')).toBe(false)
  })
})
