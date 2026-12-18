/**
 * features/controller/personaEdit/personaCreateForm.test.ts
 * Persona create (#55): the type -> kind / default-band table, band defaulting, validation and
 * the POST body.
 */
import { describe, expect, it } from 'vitest'
import {
  PERSONA_TYPE_OPTIONS,
  buildCreateBody,
  effectiveAudienceBand,
  emptyCreateDraft,
  validateCreateDraft,
} from './personaCreateForm'

describe('the type table (build decision)', () => {
  it('matches the contract: kind and default audience band per type', () => {
    expect(PERSONA_TYPE_OPTIONS.map(o => [o.value, o.kind, o.defaultBand])).toEqual([
      ['agency', 'org', 'large'],
      ['news-outlet', 'org', 'large'],
      ['weather-scientific', 'org', 'mid'],
      ['business', 'org', 'mid'],
      ['influencer', 'human', 'mid'],
      ['citizen', 'human', 'nano'],
      ['bad-actor', 'human', 'micro'],
    ])
  })
})

describe('audience band defaulting', () => {
  it('follows the type until the user picks one, then sticks', () => {
    const draft = emptyCreateDraft()
    expect(effectiveAudienceBand(draft)).toBe('')
    expect(effectiveAudienceBand({ ...draft, personaType: 'agency' })).toBe('large')
    expect(effectiveAudienceBand({ ...draft, personaType: 'citizen' })).toBe('nano')
    expect(effectiveAudienceBand({ ...draft, personaType: 'citizen', audienceBand: 'mega' })).toBe('mega')
  })
})

describe('validateCreateDraft / buildCreateBody', () => {
  it('reports every missing required field', () => {
    expect(Object.keys(validateCreateDraft(emptyCreateDraft())).sort())
      .toEqual(['displayName', 'handle', 'personaType'])
  })

  it('a complete draft is valid and builds the body (handle without @, trimmed name, derived band)', () => {
    const draft = {
      ...emptyCreateDraft(),
      displayName: '  Kestrel Water Authority ',
      handle: '@KestrelWater',
      personaType: 'agency' as const,
      verified: true,
      avatar: { mode: 'set' as const, mediaId: 'm-1' },
    }
    expect(validateCreateDraft(draft)).toEqual({})
    expect(buildCreateBody(draft)).toEqual({
      displayName: 'Kestrel Water Authority',
      handle: 'KestrelWater',
      personaType: 'agency',
      audienceBand: 'large',
      verified: true,
      avatarMediaId: 'm-1',
    })
  })

  it('an invalid handle or a blank name is a problem; no body without a type', () => {
    const base = { ...emptyCreateDraft(), personaType: 'citizen' as const }
    expect(validateCreateDraft({ ...base, displayName: '   ', handle: 'ok' }).displayName).toBeDefined()
    expect(validateCreateDraft({ ...base, displayName: 'N', handle: 'no good' }).handle).toBeDefined()
    expect(buildCreateBody(emptyCreateDraft())).toBeUndefined()
  })
})
