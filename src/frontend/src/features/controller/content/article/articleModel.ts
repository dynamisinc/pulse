/**
 * features/controller/content/article/articleModel.ts
 * ---------------------------------------------------------------------------
 * Pure helpers for the article editor (news-network story 17, #734). STAFF world, no UI, no React.
 *
 * WHAT THE SERVER OWNS (src/Pulse.WebApi/Features/News/ArticlePayload*.cs): the article payload is
 * `{ breaking: { text } | null, dateline: { place, agency? } | null, slugCode?, storyType? }`, and
 * ONLY that. The kicker, dek, byline, category, hero and media are top-level write-body fields,
 * never
 * payload keys (a `kicker` payload key is refused). Payload strings are plain, single-line text: no
 * `<` / `>`, no control, line-separator, zero-width or bidi characters. The server REFUSES (never
 * repairs) a bad payload, so this file strips those characters as the controller types and caps the
 * lengths, so autosave does not bounce on a keystroke.
 *
 * `storyType` is staff-only and belongs to story 18 (templates): this editor never shows it but
 * keeps it when it is already in the payload (every write spreads the existing payload).
 *
 * Also here: `articleReadiness` (what `isReadyToPublish` asks) and small HTML probes. The HTML is
 * only ever parsed into an INERT `<template>` (scripts never run); it is never injected anywhere.
 */

import type { ContentWriteRequest, JsonObject } from '@/features/channels/contract'
import { effectiveAlt } from '@/features/controller/media/attachmentRules'

/** Server limits, in code points (`ArticlePayload.Max*`). */
export const BREAKING_MAX = 120
export const DATELINE_PLACE_MAX = 80
export const DATELINE_AGENCY_MAX = 40
export const SLUG_CODE_MAX = 48

/** The plain-text rule shown as helper text next to every payload field. */
export const PLAIN_TEXT_HINT = 'Plain text only; < and > are not allowed.'

// Mirrors the server's `ArticlePayloadReader.IsInvisibleOrControl` EXACTLY (plus `<` and `>`):
// controls (U+0000-001F, U+007F-009F), U+00AD, U+061C, U+2028, U+2029, U+FEFF, U+200B-200F,
// U+2060-2064, U+202A-202E, U+2066-2069. The server refuses (never repairs) a string with any of
// them.
// eslint-disable-next-line no-control-regex, @stylistic/max-len
export const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u2028\u2029\ufeff\u200b-\u200f\u2060-\u2064\u202a-\u202e\u2066-\u2069]/g

/** `INVISIBLE` plus `<` and `>`: what a payload string may not contain. */
export const FORBIDDEN = new RegExp(`[<>]|${INVISIBLE.source}`, 'g')

/** `value` with every forbidden character removed, cut to `max` code points. Not trimmed. */
export function plainText(value: string, max: number): string {
  return Array.from(value.replace(FORBIDDEN, '')).slice(0, max).join('')
}

/** The editable parts of the article payload, as the form shows them. */
export interface ArticlePayloadParts {
  readonly breaking: string
  readonly place: string
  readonly agency: string
  readonly slugCode: string
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** Reads the form's parts out of a payload (anything unreadable shows as empty). */
export function readPayload(payload: JsonObject): ArticlePayloadParts {
  const breaking = asRecord(payload.breaking)
  const dateline = asRecord(payload.dateline)
  return {
    breaking: asText(breaking?.text),
    place: asText(dateline?.place),
    agency: asText(dateline?.agency),
    slugCode: asText(payload.slugCode),
  }
}

/**
 * The payload for `parts`, spread over `base` so a key this editor does not own (`storyType`) is
 * kept. Normalized the way the server stores it: `breaking` and `dateline` always present (null
 * when unset), `slugCode` only when set. Blank text counts as unset.
 */
export function writePayload(base: JsonObject, parts: ArticlePayloadParts): JsonObject {
  const next: Record<string, unknown> = { ...base }
  next.breaking = parts.breaking.trim() === '' ? null : { text: parts.breaking }
  if (parts.place.trim() === '') {
    next.dateline = null
  } else {
    next.dateline = parts.agency.trim() === ''
      ? { place: parts.place }
      : { place: parts.place, agency: parts.agency }
  }
  if (parts.slugCode.trim() === '') delete next.slugCode
  else next.slugCode = parts.slugCode
  return next
}

/** Whether `html` has anything an author wrote: text, a figure or an embedded post. */
export function bodyHasContent(html: string): boolean {
  if (html.trim() === '') return false
  const probe = document.createElement('template')
  probe.innerHTML = html
  // Script and style text is never shown; invisible characters are not content either.
  probe.content.querySelectorAll('script, style').forEach(node => node.remove())
  const text = (probe.content.textContent ?? '').replace(INVISIBLE, '').trim()
  if (text !== '') return true
  return probe.content.querySelector('figure[data-media-id], pulse-post[data-id]') !== null
}

/** Every `figure[data-media-id]` id in `html`, in order. */
export function figureMediaIds(html: string): string[] {
  const probe = document.createElement('template')
  probe.innerHTML = html
  return Array.from(probe.content.querySelectorAll('figure[data-media-id]'))
    .map(figure => figure.getAttribute('data-media-id') ?? '')
    .filter(id => id !== '')
}

export const MESSAGES = {
  headline: 'Add a headline.',
  outlet: 'Choose an outlet.',
  body: 'Write the article body.',
  alt: 'Add alt text for every image or video (hero and inline).',
} as const

/**
 * The problems that stop Publish or Schedule, each in words a controller can act on (empty when
 * none). Alt text is required for every hero and inline item: an image's alt is its text
 * alternative and a video has no captions, so its alt is the only one.
 */
export function articleProblems(draft: ContentWriteRequest): string[] {
  const problems: string[] = []
  if (draft.headline.trim() === '') problems.push(MESSAGES.headline)
  if (draft.outletId === '') problems.push(MESSAGES.outlet)
  if (!bodyHasContent(draft.bodyHtml)) problems.push(MESSAGES.body)
  const needsAlt = draft.media.some(
    entry => (entry.role === 'hero' || entry.role === 'inline')
      && effectiveAlt(entry.alt ?? '') === '',
  )
  const heroUnlisted = draft.heroMediaId !== null && !draft.media.some(
    entry => entry.role === 'hero' && entry.mediaId === draft.heroMediaId,
  )
  if (needsAlt || heroUnlisted) problems.push(MESSAGES.alt)
  return problems
}

/** `isReadyToPublish` for the registry: ready, or the problems joined into one message. */
export function articleReadiness(
  draft: ContentWriteRequest,
): { readonly ready: boolean, readonly message?: string } {
  const problems = articleProblems(draft)
  return problems.length === 0 ? { ready: true } : { ready: false, message: problems.join(' ') }
}
