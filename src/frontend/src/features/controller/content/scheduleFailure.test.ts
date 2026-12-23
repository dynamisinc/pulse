/**
 * features/controller/content/scheduleFailure.test.ts
 * ---------------------------------------------------------------------------
 * Reading the server's `lastError` (#1008). The strings are the server's own: the prefix from
 * `ContentPublishService.RecordScheduleFailureAsync`, the reasons from the publish re-check, the
 * weather gates and the runner's repeated-fault message.
 */
import { describe, expect, it } from 'vitest'
import {
  INVALID_DETAILS_REASON,
  OUTLET_GONE_REASON,
  SUPERSEDED_GONE_REASON,
  UNEXPECTED_REASON,
  UNKNOWN_REASON,
  scheduleFailureOf,
} from './scheduleFailure'

const PREFIX = 'Scheduled publish for 2026-12-02T18:00:00Z was refused: '
const OUTLET = 'The item\'s outlet no longer exists in this exercise; choose another news outlet.'
const reasonOf = (reason: string): string | undefined =>
  scheduleFailureOf({ status: 'draft', lastError: PREFIX + reason })?.reason

describe('scheduleFailureOf', () => {
  it('is null for a normal draft and for any item that is not a draft', () => {
    expect(scheduleFailureOf({ status: 'draft', lastError: null })).toBeNull()
    expect(scheduleFailureOf({ status: 'draft', lastError: ' ' })).toBeNull()
    for (const status of ['scheduled', 'published', 'retracted'] as const) {
      expect(scheduleFailureOf({ status, lastError: PREFIX + OUTLET })).toBeNull()
    }
  })

  it('reads the scenario time it was due from the server\'s prefix', () => {
    expect(scheduleFailureOf({ status: 'draft', lastError: PREFIX + OUTLET })).toEqual({
      scheduledFor: '2026-12-02T18:00:00Z',
      reason: OUTLET_GONE_REASON,
    })
  })

  it('still gives a reason when the time is missing or unreadable', () => {
    expect(scheduleFailureOf({ status: 'draft', lastError: 'Awaiting approval.' }))
      .toEqual({ scheduledFor: null, reason: 'Awaiting approval.' })
    expect(scheduleFailureOf({ status: 'draft', lastError: 'Scheduled publish for soon was refused: Awaiting approval.' }))
      .toEqual({ scheduledFor: null, reason: 'Awaiting approval.' })
  })

  it.each([
    'This forecast names a zone that no longer exists: McAllen_North (mcallen-north). Choose a live zone before publishing it.',
    'This weather product names zones that no longer exist: A (a), B (b). Choose live zones before publishing it.',
    'A warning needs its impact statement (what, where, when and impacts) before it can be published.',
    'This weather product\'s stored data can\'t be read, so it can\'t go out. Create a new product instead.',
    'Approval is due by 8 a.m. in McAllen.',
    'Held by policy, with one exception: life-safety notices.',
  ])('shows a sentence written for staff as it is: %s', reason => {
    expect(reasonOf(reason)).toBe(reason)
  })

  it.each([
    'The item\'s stored payload is not valid JSON.',
    'payload.slugCode must be 1 to 40 characters (was 41).',
    'payload.zoneSlug: unknown_zone \'x\' is not a zone in this exercise',
    'headline: must be at most 200 characters for a weather product (its alert carries it verbatim)',
    'payload.action: cannot change after the product is published; issue a new product',
  ])('replaces a validator message with plain words: %s', reason => {
    expect(reasonOf(reason)).toBe(INVALID_DETAILS_REASON)
  })

  it('says when the weather product it replaces is no longer published', () => {
    const superseded = 'payload.supersedesContentId: must name a published weather product in this exercise'
    expect(reasonOf(superseded)).toBe(SUPERSEDED_GONE_REASON)
    expect(reasonOf(`${superseded}; payload.headline: required`))
      .toBe(`${SUPERSEDED_GONE_REASON} ${INVALID_DETAILS_REASON}`)
  })

  it('names both causes when the outlet is gone and the details are invalid', () => {
    expect(reasonOf(`${OUTLET}; payload.storyType must be one of a, b.`))
      .toBe(`${OUTLET_GONE_REASON} ${INVALID_DETAILS_REASON}`)
  })

  it('puts the runner\'s repeated-fault message in plain words', () => {
    expect(reasonOf('The scheduled publish failed 8 times in a row with an unexpected error. Check the item and schedule it again.'))
      .toBe(UNEXPECTED_REASON)
  })

  it.each([
    '',
    'The scheduled publish was refused.',
    'The publish is held.',
    'System.InvalidOperationException: Sequence contains no elements',
    'bylinePersonaId does not name a persona in this exercise.',
    'zone_catalog_unavailable',
  ])('never shows a blank, bare or technical reason: "%s"', reason => {
    expect(reasonOf(reason)).toBe(UNKNOWN_REASON)
  })
})
