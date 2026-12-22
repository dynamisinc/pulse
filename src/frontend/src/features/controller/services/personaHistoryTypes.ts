/**
 * features/controller/services/personaHistoryTypes.ts
 * ---------------------------------------------------------------------------
 * Types, bounds and the server's refusal texts for the persona backdated-history seam (story 04,
 * #56). Split from the service so the mock and the service share them without importing each
 * other. STAFF world, no React.
 */

import type { EngagementBaseline } from '@/features/social'

/** The server's refusal texts, shown verbatim. */
export const PERSONA_HISTORY_TEXT = {
  lifecycle: 'Backdated history can be added while the exercise is in build or staged.',
  archived: 'This persona is archived. Restore it before adding history.',
  noProvider: 'AI generation isn\'t set up for this environment.',
  generationFailed: 'AI generation failed. Try again in a minute.',
  /** 400: `{n}` is the 1-based item number, `{limit}` the limit in scenario time. */
  timeNotBefore: (n: number, limit: string) =>
    `Item ${n}: the time must be before ${limit} (scenario time).`,
  forbidden: 'You\'re not allowed to change this persona\'s history.',
  /** 404 on delete: the post is gone already, or is not this persona's setup post. */
  postGone: 'This history post was already removed or isn\'t this persona\'s.',
  /** Shown when the dialog cannot add for lack of exercise/session context. */
  noContext: 'History cannot be added right now: the exercise or your session is not ready. Reload and try again.',
  rateLimited: 'Too many requests. Wait a moment, then try again.',
  malformed: 'The server answered, but this console could not read the reply.',
} as const

/** Bounds the server enforces (and the dialog applies before it sends). */
export const PERSONA_HISTORY_LIMITS = {
  maxItems: 50,
  maxGenerateCount: 20,
  maxWindowDays: 730,
  maxBrief: 500,
} as const

/** One history post as the staff list shows it. */
export interface HistoryPost {
  readonly id: string
  readonly text: string
  /** The backdated instant (ISO, scenario time). */
  readonly scenarioTime: string
}

/** One post to add. `scenarioTime` is an ISO instant. */
export interface HistoryItemInput {
  readonly text: string
  readonly scenarioTime: string
  readonly engagementBaseline?: EngagementBaseline
}

/** What the mock needs to stamp a post; the live path ignores it (the server owns all three). */
export interface HistoryContext {
  readonly exerciseId: string
  readonly timeZone: string
  readonly actingHumanId: string
}

export interface GenerateHistoryRequest {
  readonly count: number
  /** Window start, in days before the limit (> toDaysAgo, <= 730). */
  readonly fromDaysAgo: number
  /** Window end, in days before the limit (> 0). */
  readonly toDaysAgo: number
  readonly brief?: string
}

/** One AI draft: nothing is saved until the staff add it. */
export interface HistoryDraft {
  readonly text: string
  readonly scenarioTime: string
}

export interface GenerateHistoryResult {
  readonly drafts: readonly HistoryDraft[]
  /** In words, when the guard dropped some or all drafts. */
  readonly note?: string
}
