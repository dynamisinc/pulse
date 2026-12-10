/**
 * features/controller/content/ContentEditorBoundary.test.tsx
 * ---------------------------------------------------------------------------
 * A kind editor that throws must fail ALONE: the message and Retry stand in its slot while the rest
 * of the real editor view (status, Retract and the other actions, back to list) stays mounted and
 * usable. Driven through the real `ContentEditorView` over the in-memory content server.
 */
import { useEffect, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { resetContentMock } from './contentMock'
import { DRAFT_ID, TestEditor, firstWithStatus, renderEditorView, serverItem } from './contentTestKit'
import { EDITOR_FAILED_MESSAGE } from './ContentEditorBoundary'
import {
  registerContentKindEditor,
  resetContentKindEditorsForTests,
  type ContentKindEditorProps,
} from './kindEditors'

vi.mock('@/features/controller/access/useCanControl', () => ({
  useCanControl: () => true,
  useCanEditContent: () => true,
  useCanStaffPost: () => true,
  useCanStaffPin: () => true,
}))

const control = { throwOnRender: true, throwInEffect: false }

function Throwing(props: ContentKindEditorProps) {
  if (control.throwOnRender) throw new Error('boom in render')
  return <TestEditor {...props} />
}

function ThrowsInEffect(props: ContentKindEditorProps) {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    if (control.throwInEffect) throw new Error('boom in effect')
    setReady(true)
  }, [])
  return <div data-testid="effect-ok" data-ready={String(ready)}><TestEditor {...props} /></div>
}

let errors: MockInstance<typeof console.error>

beforeEach(() => {
  resetContentMock()
  resetContentKindEditorsForTests()
  control.throwOnRender = true
  control.throwInEffect = false
  errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  errors.mockRestore()
  resetContentKindEditorsForTests()
})

describe('a kind editor that throws on render', () => {
  it('shows the message, logs once, keeps Retract usable, and Retry remounts the editor', async () => {
    registerContentKindEditor('article', Throwing)
    const published = firstWithStatus('published')
    await renderEditorView({ item: published })

    const failed = await screen.findByTestId('editor-failed')
    expect(failed.textContent).toContain(EDITOR_FAILED_MESSAGE)
    expect(failed.getAttribute('role')).toBe('alert')
    expect(failed.querySelector('svg')).not.toBeNull()
    const ours = errors.mock.calls.filter((call: unknown[]) => call[0] === 'The content editor failed to render.')
    expect(ours).toHaveLength(1)

    // The rest of the view is alive: Retract opens its dialog.
    expect(screen.getByTestId('editor-back')).toBeTruthy()
    fireEvent.click(screen.getByTestId('action-retract'))
    expect(await screen.findByTestId('retract-dialog-confirm')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Cancel/ }))
    await waitFor(() => expect(screen.queryByTestId('retract-dialog-confirm')).toBeNull())

    control.throwOnRender = false
    fireEvent.click(screen.getByTestId('editor-retry'))
    expect(await screen.findByTestId('test-editor')).toBeTruthy()
    expect(screen.queryByTestId('editor-failed')).toBeNull()
  })

  it('a failed editor sends nothing new to the server (it cannot edit) and does not block Publish', async () => {
    registerContentKindEditor('article', Throwing)
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    await screen.findByTestId('editor-failed')
    expect(screen.getByTestId('save-status').getAttribute('data-state')).not.toBe('dirty')
    expect((screen.getByTestId('action-publish') as HTMLButtonElement).disabled).toBe(false)
  })
})

describe('a kind editor that throws in an effect', () => {
  it('fails alone, with the same message and Retry', async () => {
    control.throwInEffect = true
    registerContentKindEditor('article', ThrowsInEffect)
    await renderEditorView({ item: firstWithStatus('published') })
    expect((await screen.findByTestId('editor-failed')).textContent).toContain(EDITOR_FAILED_MESSAGE)
    expect(screen.getByTestId('action-retract')).toBeTruthy()

    control.throwInEffect = false
    fireEvent.click(screen.getByTestId('editor-retry'))
    expect(await screen.findByTestId('effect-ok')).toBeTruthy()
  })
})

describe('a healthy editor', () => {
  it('is not disturbed by the boundary', async () => {
    control.throwOnRender = false
    registerContentKindEditor('article', Throwing)
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    expect(await screen.findByTestId('test-editor')).toBeTruthy()
    expect(screen.queryByTestId('editor-failed')).toBeNull()
  })
})
