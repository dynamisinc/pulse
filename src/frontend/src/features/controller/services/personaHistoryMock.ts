/**
 * features/controller/services/personaHistoryMock.ts
 * ---------------------------------------------------------------------------
 * The MOCK backend of the persona backdated-history seam (story 04, #56). Dev/UAT on mock data and
 * tests ONLY: `personaHistoryService` routes here only when `USE_MOCK_DATA` is true.
 *
 * It implements the server's rules so the dialog behaves the same on mock data:
 *   - unknown persona                      -> 404, empty body
 *   - exercise not build / staged          -> 409 `PERSONA_HISTORY_TEXT.lifecycle`
 *   - archived persona                     -> 409 `PERSONA_HISTORY_TEXT.archived`
 *   - 0 or > 50 items / empty text         -> 400
 *   - a time not before the LIMIT          -> 400 "Item {n}: the time must be before {limit}
 *                                              (scenario time)." (1-based; all or nothing)
 *     The limit is the mock scenario clock's "now" (the mock has no stored StartEx).
 *   - a bad engagement baseline            -> 400 "Item {n}: ..."
 * An accepted request creates each post through the shipped `createPost` (sanitizing, one XC-004
 * `post` event, origin `controller-as-persona`) and appends it to the MOCK POST STORE, so the
 * participant profile timeline shows it. The ids are remembered as setup content (the list read).
 * Removing one is `mockDeleteHistoryPost` (planner or controller), which drops it from the same
 * store.
 *
 * `generate` is DETERMINISTIC: drafts are spread evenly across the window before the limit, oldest
 * first, with varied hours and minutes (never two within a minute).
 * `setMockHistoryGeneration(false)`
 * makes it answer 503 (no provider configured).
 */

import { AxiosError, AxiosHeaders } from 'axios'
import { scenarioNow } from '@/core/clock'
import { removedPosts } from '@/features/social/services/removedPosts'
import { getMockExerciseStatus } from '@/core/exerciseContext/exerciseContextResolver'
import { isBuildOrStaged } from '@/features/planner/seedFromCast'
import { mockDirectory } from '@/features/controller/personaEdit/personaEditMock'
import { postStore } from '@/features/social/services/postStore'
import { createPost } from '@/features/social'
import { validateEngagementBaseline } from './composeService'
import {
  PERSONA_HISTORY_LIMITS,
  PERSONA_HISTORY_TEXT,
  type GenerateHistoryRequest,
  type GenerateHistoryResult,
  type HistoryContext,
  type HistoryItemInput,
  type HistoryPost,
} from './personaHistoryTypes'

const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS

/** Ids of the posts added through this mock (the "setup content" the list read returns). */
const setupPostIds = new Set<string>()
let generationAvailable = true
let generationFails = false

/** Test/dev: whether the mock has an AI provider (`false` -> generate answers 503). */
export function setMockHistoryGeneration(available: boolean): void {
  generationAvailable = available
}

/** Test/dev: a provider fault while generating (`true` -> 503 "AI generation failed..."). */
export function setMockHistoryGenerationFailure(fails: boolean): void {
  generationFails = fails
}

/** Test isolation: forgets remembered setup posts and restores the provider flag. */
export function resetMockPersonaHistory(): void {
  setupPostIds.clear()
  generationAvailable = true
  generationFails = false
}

function refuse(status: number, data: string): AxiosError {
  const config = { headers: new AxiosHeaders() }
  return new AxiosError(
    `Request failed with status code ${status}`,
    AxiosError.ERR_BAD_REQUEST,
    config,
    null,
    {
      data,
      status,
      statusText: status === 404
        ? 'Not Found'
        : status === 409 ? 'Conflict' : status === 503 ? 'Service Unavailable' : 'Bad Request',
      headers: {},
      config,
    },
  )
}

/** The persona, or throws the gate's refusals in the server's order (404, lifecycle, archived). */
function gate(personaId: string) {
  const persona = mockDirectory().find(entry => entry.id === personaId)
  if (persona === undefined) throw refuse(404, '')
  const status = getMockExerciseStatus()
  if (!isBuildOrStaged(status)) {
    throw refuse(409, PERSONA_HISTORY_TEXT.lifecycle)
  }
  if (persona.archived === true) throw refuse(409, PERSONA_HISTORY_TEXT.archived)
  return persona
}

/** The limit as the server words it: `yyyy-MM-dd HH:mm` in the exercise zone. */
function formatLimit(limit: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(limit)
  const part = (type: string) => parts.find(entry => entry.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`
}

/** The mock's limit for a backdated time: now on the scenario clock. */
function limitInstant(): Date {
  return scenarioNow()
}

export function mockAddHistory(
  personaId: string,
  items: readonly HistoryItemInput[],
  context: HistoryContext,
): readonly HistoryPost[] {
  gate(personaId)
  if (items.length < 1 || items.length > PERSONA_HISTORY_LIMITS.maxItems) {
    throw refuse(400, `Add between 1 and ${PERSONA_HISTORY_LIMITS.maxItems} posts at a time.`)
  }
  const limit = limitInstant()
  // Validate every item first: any refusal refuses the whole request and writes nothing.
  items.forEach((item, index) => {
    const n = index + 1
    if (item.text.trim() === '') throw refuse(400, `Item ${n}: the text is required.`)
    const time = new Date(item.scenarioTime)
    if (Number.isNaN(time.getTime()) || time.getTime() >= limit.getTime()) {
      throw refuse(
        400,
        PERSONA_HISTORY_TEXT.timeNotBefore(n, formatLimit(limit, context.timeZone)),
      )
    }
    const baselineProblem = validateEngagementBaseline(item.engagementBaseline)
    if (baselineProblem !== undefined) throw refuse(400, `Item ${n}: ${baselineProblem}`)
  })

  return items.map(item => {
    const post = createPost({
      exerciseId: context.exerciseId,
      timeZone: context.timeZone,
      scenarioTime: new Date(item.scenarioTime).toISOString(),
      authorPersonaId: personaId,
      actingHumanId: context.actingHumanId,
      text: item.text,
      ...(item.engagementBaseline !== undefined
        ? { engagementBaseline: item.engagementBaseline }
        : {}),
      origin: 'controller-as-persona',
    })
    postStore.appendPost(post)
    setupPostIds.add(post.id)
    return { id: post.id, text: post.text, scenarioTime: post.scenarioTime }
  })
}

export function mockListHistory(personaId: string): readonly HistoryPost[] {
  if (!mockDirectory().some(entry => entry.id === personaId)) throw refuse(404, '')
  return postStore
    .getPosts()
    .filter(post => post.authorPersonaId === personaId && setupPostIds.has(post.id))
    .map(post => ({ id: post.id, text: post.text, scenarioTime: post.scenarioTime }))
    .sort((a, b) => Date.parse(b.scenarioTime) - Date.parse(a.scenarioTime))
}

/**
 * DELETE one setup post of this persona: 404 and lifecycle rules only, so an ARCHIVED persona's
 * history can still be deleted (as the server allows); a post that is not this persona's setup
 * post is a bare 404. Soft delete, like the take-down.
 */
export function mockDeleteHistoryPost(personaId: string, postId: string): void {
  if (!mockDirectory().some(entry => entry.id === personaId)) throw refuse(404, '')
  if (!isBuildOrStaged(getMockExerciseStatus())) {
    throw refuse(409, PERSONA_HISTORY_TEXT.lifecycle)
  }
  const post = postStore.getPosts().find(entry => entry.id === postId)
  if (post === undefined || post.authorPersonaId !== personaId || !setupPostIds.has(postId)) {
    throw refuse(404, '')
  }
  postStore.removePost(postId)
  removedPosts.add(postId)
  setupPostIds.delete(postId)
}

const DRAFT_LINES: readonly string[] = [
  'Another early start. Checking the forecast before anything else.',
  'Good to see the neighbourhood out this morning. Thanks to everyone who helped.',
  'Reminder: sign up for the community alerts if you have not already.',
  'Quiet evening here. Keeping an eye on the river gauge as usual.',
  'Proud of this team. Long week, steady work.',
  'Sharing the latest from our office. Details to follow.',
  'Thank you for the kind words. We are here for you.',
  'Planning ahead is half the work. Check your kit this weekend.',
  'Traffic on the main road is slow. Allow extra time.',
  'Weekend volunteers needed at the depot. Message us if you can help.',
]

export function mockGenerateHistory(
  personaId: string,
  request: GenerateHistoryRequest,
  context: HistoryContext,
): GenerateHistoryResult {
  const persona = gate(personaId)
  if (!generationAvailable) throw refuse(503, PERSONA_HISTORY_TEXT.noProvider)
  if (generationFails) throw refuse(503, PERSONA_HISTORY_TEXT.generationFailed)
  const { count, fromDaysAgo, toDaysAgo } = request
  if (
    !Number.isInteger(count) || count < 1 || count > PERSONA_HISTORY_LIMITS.maxGenerateCount
    || !(toDaysAgo > 0) || !(fromDaysAgo > toDaysAgo)
    || fromDaysAgo > PERSONA_HISTORY_LIMITS.maxWindowDays
  ) {
    throw refuse(400, 'The count or the window is out of range.')
  }
  const limit = limitInstant().getTime()
  const span = (fromDaysAgo - toDaysAgo) * DAY_MS
  const start = limit - fromDaysAgo * DAY_MS
  const briefNote = request.brief !== undefined && request.brief.trim() !== ''
    ? ` (${request.brief.trim()})`
    : ''
  const drafts = Array.from({ length: count }, (_, index) => {
    // The middle of each equal slice, nudged by up to +-30% of the slice width so the times are not
    // a grid yet can never cross into a neighbour (two drafts are always well over a minute apart
    // for a window of a day or more).
    const width = span / count
    const nudge = ((((index * 5) % 9) - 4) / 13) * width
    const time = Math.min(start + width * (index + 0.5) + nudge, limit - MINUTE_MS)
    const line = DRAFT_LINES[index % DRAFT_LINES.length] ?? DRAFT_LINES[0] ?? ''
    return {
      text: `${line}${briefNote}${index >= DRAFT_LINES.length ? ` (${persona.displayName})` : ''}`,
      scenarioTime: new Date(time).toISOString(),
    }
  })
  void context
  return { drafts }
}
