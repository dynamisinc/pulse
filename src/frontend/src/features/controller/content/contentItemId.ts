/**
 * features/controller/content/contentItemId.ts
 * ---------------------------------------------------------------------------
 * Reads story 16's `contentItemId` off a run-sheet inject row WITHOUT widening the frozen inject
 * wire type (see `ContentInjectLine.tsx`). Its own file so the line component
 * exports only a component.
 */

/**
 * The inject row's content item id, when the row is a `content` inject
 * (story 16); else `undefined`.
 */
export function contentItemIdOf(item: { readonly kind: string }): string | undefined {
  const candidate: { kind: string; contentItemId?: unknown } = item
  return candidate.kind === 'content' && typeof candidate.contentItemId === 'string' && candidate.contentItemId !== ''
    ? candidate.contentItemId
    : undefined
}
