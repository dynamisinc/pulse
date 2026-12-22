/**
 * Weather story 11, AC "Follow-up actions": which follow-ups EXIST for a product (an invalid one is
 * absent), and the pre-filled draft the mock helper builds (story 05's rules).
 */
import { describe, expect, it } from 'vitest'
import type { ChannelContentStaffDto, JsonObject } from '@/features/channels/contract'
import { WEATHER_WARNING_FIXTURE, WEATHER_WATCH_FIXTURE } from '@/features/weather/contract'
import { availableFollowUps, buildFollowUpDraft, noFollowUpReason } from './followUp'
import { readProductForm } from './productModel'

const NOW = new Date('2026-12-02T14:00:00Z')

function staff(
  source: typeof WEATHER_WATCH_FIXTURE,
  over: Partial<ChannelContentStaffDto> = {},
  payload: Record<string, unknown> = {},
): ChannelContentStaffDto {
  return {
    ...source,
    status: 'published',
    origin: 'staff',
    actingHumanId: 'human',
    scheduledScenarioTime: null,
    publishedWallClock: null,
    background: false,
    featuredRank: null,
    injectId: null,
    externalSource: null,
    externalRef: null,
    revisionCount: 0,
    revisionLog: [],
    version: 3,
    ...over,
    payload: {
      ...(source.payload as unknown as JsonObject),
      supersedesContentId: null,
      delivery: { raiseAlert: true, post: { enabled: true, text: null } },
      ...payload,
    } as JsonObject,
  } as ChannelContentStaffDto
}

const actionsOf = (item: ChannelContentStaffDto, now = NOW) =>
  availableFollowUps(item, now).map(option => option.action)

describe('availableFollowUps', () => {
  it('a published watch offers update, upgrade and cancel', () => {
    expect(actionsOf(staff(WEATHER_WATCH_FIXTURE))).toEqual(['update', 'upgrade', 'cancel'])
  })

  it('a published warning offers update and cancel, but no upgrade (it is already one)', () => {
    expect(actionsOf(staff(WEATHER_WARNING_FIXTURE))).toEqual(['update', 'cancel'])
  })

  it('offers nothing for an unpublished, retracted or non-product item', () => {
    expect(actionsOf(staff(WEATHER_WATCH_FIXTURE, { status: 'draft', state: null }))).toEqual([])
    expect(actionsOf(staff(WEATHER_WATCH_FIXTURE, { status: 'retracted', state: 'retracted' }))).toEqual([])
    expect(actionsOf(staff(WEATHER_WATCH_FIXTURE, { kind: 'forecast' }))).toEqual([])
  })

  it('offers nothing once the product has expired', () => {
    expect(actionsOf(staff(WEATHER_WATCH_FIXTURE), new Date('2026-12-02T19:00:00Z'))).toEqual([])
  })

  it('offers nothing after a cancellation (it ends the line)', () => {
    expect(actionsOf(staff(WEATHER_WATCH_FIXTURE, {}, { action: 'cancel' }))).toEqual([])
  })

  it('says why none applies', () => {
    expect(noFollowUpReason(staff(WEATHER_WATCH_FIXTURE, { status: 'draft', state: null }), NOW)).toMatch(/published/)
    expect(noFollowUpReason(staff(WEATHER_WATCH_FIXTURE), new Date('2026-12-02T19:00:00Z'))).toMatch(/expired/)
    expect(noFollowUpReason(staff(WEATHER_WATCH_FIXTURE, {}, { action: 'cancel' }), NOW)).toMatch(/cancellation/)
  })
})

describe('buildFollowUpDraft (the mock of story 05\'s helper)', () => {
  const original = staff(WEATHER_WATCH_FIXTURE)
  const form = (draft: ReturnType<typeof buildFollowUpDraft>) => readProductForm(draft.payload, 'UTC')

  it('update: copies zones, hazard and text, names the original, stays a draft at version 0', () => {
    const draft = buildFollowUpDraft(original, 'update', NOW)
    expect(form(draft)).toMatchObject({
      action: 'update',
      supersedesContentId: original.id,
      productType: 'watch',
      hazard: 'tornado',
      zoneSlugs: ['kestrel-county-north', 'kestrel-county-south'],
    })
    expect(draft.version).toBe(0)
    expect(draft.scheduledScenarioTime).toBeNull()
    expect(draft.headline).toBe(original.headline)
  })

  it('upgrade: sets the type to warning and its alert on, to be completed with an IBW', () => {
    const draft = buildFollowUpDraft(original, 'upgrade', NOW)
    expect(form(draft)).toMatchObject({ productType: 'warning', action: 'upgrade', raiseAlert: true })
  })

  it('cancel: clears the IBW of a watch and seeds a "has been cancelled" body, raising no alert', () => {
    const draft = buildFollowUpDraft(staff(WEATHER_WATCH_FIXTURE, {}, {
      ibw: { what: 'a', where: 'b', when: 'c', impacts: 'd' },
    }), 'cancel', NOW)
    expect(draft.bodyHtml).toContain('has been cancelled')
    expect(draft.payload.ibw).toBeNull()
    expect(form(draft).raiseAlert).toBe(false)
  })

  it('cancel of a warning keeps its IBW (the contract requires the block on every warning)', () => {
    const draft = buildFollowUpDraft(staff(WEATHER_WARNING_FIXTURE), 'cancel', NOW)
    expect(draft.payload.ibw).not.toBeNull()
  })

  it('starts the new window at the scenario now and expires after it', () => {
    const draft = buildFollowUpDraft(original, 'update', NOW)
    expect(draft.payload.effectiveScenarioTime).toBe(NOW.toISOString())
    expect(Date.parse(String(draft.payload.expiresScenarioTime))).toBeGreaterThan(NOW.getTime())
  })

  it('an update or upgrade of a pending product keeps its later start; a cancel starts now', () => {
    const pending = staff(WEATHER_WATCH_FIXTURE, {}, {
      effectiveScenarioTime: '2026-12-02T16:00:00Z',
      expiresScenarioTime: '2026-12-02T20:00:00Z',
    })
    const start = (action: 'update' | 'upgrade' | 'cancel') =>
      Date.parse(String(buildFollowUpDraft(pending, action, NOW).payload.effectiveScenarioTime))
    expect(start('update')).toBe(Date.parse('2026-12-02T16:00:00Z'))
    expect(start('upgrade')).toBe(Date.parse('2026-12-02T16:00:00Z'))
    expect(start('cancel')).toBe(NOW.getTime())
  })
})
