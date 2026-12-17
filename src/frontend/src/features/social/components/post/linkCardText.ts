/**
 * features/social/components/post/linkCardText.ts
 * ---------------------------------------------------------------------------
 * A shared post's text without the permalink line its card already shows
 * (channels-foundation story 18, Gate-1 M-2). An outlet's paired post is written
 * as `{lead}\n{permalink}`; once the card is drawn, the raw path would only be
 * dead text under it. So when the post carries a card with a permalink and the
 * text's LAST line is exactly that permalink, that line is dropped. Anything
 * else (no card, a card without a permalink, a different last line) leaves the
 * text exactly as written.
 *
 * Participant world - pure function, no UI.
 */

import type { PostLinkPreview } from '../../types/post'

/** `text` without a trailing line equal to the card's permalink (see the module header). */
export function textWithoutCardPermalink(
  text: string,
  linkPreview: PostLinkPreview | undefined,
): string {
  const permalink = linkPreview?.permalink
  if (permalink === undefined || permalink.length === 0) return text
  const lines = text.split('\n')
  const last = lines[lines.length - 1]
  if (lines.length < 2 || last === undefined || last.trim() !== permalink) return text
  return lines.slice(0, -1).join('\n').replace(/\s+$/, '')
}
