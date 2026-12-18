/**
 * features/controller/content/sideEffectWarnings.ts
 * ---------------------------------------------------------------------------
 * Side-effect warnings on the staff actions other than publish (weather story 04, fresh-review
 * CR-B). When a retract, restore, revise, schedule, unschedule or delete commits but a follow-up
 * step could not finish (for example the weather alert lifecycle), or the server ignored options
 * the kind owns, the server adds a top-level `sideEffectWarnings` array: on the returned item for
 * retract / restore / revise / schedule / unschedule, and as a 200 body
 * `{ sideEffectWarnings }` instead of the usual 204 for delete. With nothing to report the
 * responses are exactly as before, so these readers return an empty list.
 */

/** The readable warnings carried by a response body (an item or a delete body); [] when none. */
export function sideEffectWarningsOf(body: unknown): readonly string[] {
  if (typeof body !== 'object' || body === null || !('sideEffectWarnings' in body)) return []
  const raw: unknown = body.sideEffectWarnings
  return Array.isArray(raw) ? raw.filter((warning): warning is string => typeof warning === 'string') : []
}

/** The action's notice, followed by any warnings (the same shape as the publish notice). */
export function noticeWithWarnings(notice: string, warnings: readonly string[]): string {
  return warnings.length > 0 ? `${notice} ${warnings.join(' ')}` : notice
}
