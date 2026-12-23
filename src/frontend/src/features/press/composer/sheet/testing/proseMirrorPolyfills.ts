/**
 * features/press/composer/sheet/testing/proseMirrorPolyfills.ts
 * ---------------------------------------------------------------------------
 * TEST-ONLY (never imported by product code). ProseMirror measures layout with DOM APIs jsdom
 * does not implement. Calling `installProseMirrorPolyfills()` once per test file adds inert
 * versions; it touches only what is missing. A participant-world copy of the news-17 helper
 * (that one lives in a staff file tree).
 */

function emptyRects(): DOMRectList {
  const none = { length: 0, item: () => null, [Symbol.iterator]: function* () { /* none */ } }
  return none as unknown as DOMRectList
}

function emptyRect(): DOMRect {
  const zero = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }
  return { ...zero, toJSON: () => ({}) }
}

export function installProseMirrorPolyfills(): void {
  if (typeof Range !== 'undefined') {
    if (typeof Range.prototype.getClientRects !== 'function') Range.prototype.getClientRects = emptyRects
    if (typeof Range.prototype.getBoundingClientRect !== 'function') {
      Range.prototype.getBoundingClientRect = emptyRect
    }
  }
  if (typeof Element !== 'undefined' && typeof Element.prototype.getClientRects !== 'function') {
    Element.prototype.getClientRects = emptyRects
  }
  if (typeof globalThis.ClipboardEvent === 'undefined') {
    // `EditorView.pasteHTML` builds one; the schema, not the event, is what the suites exercise.
    class TestClipboardEvent extends Event {
      readonly clipboardData: DataTransfer | null = null
    }
    Object.defineProperty(globalThis, 'ClipboardEvent', { value: TestClipboardEvent, configurable: true })
  }
  if (typeof document.elementFromPoint !== 'function') document.elementFromPoint = () => null
  if (typeof document.elementsFromPoint !== 'function') document.elementsFromPoint = () => []
}
