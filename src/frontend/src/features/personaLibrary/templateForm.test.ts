/**
 * features/personaLibrary/templateForm.test.ts
 * Template editor form logic: voice notes REQUIRED (COR-020), the handle rule mirrored, the type
 * drives band + verified defaults until touched, and the patch carries only what changed.
 */
import { describe, expect, it } from 'vitest'
import type { PersonaLibraryTemplate } from '@/features/personas'
import {
  VOICE_NOTES_REQUIRED,
  buildCreateBody,
  buildPatchBody,
  draftFromTemplate,
  effectiveBand,
  effectiveVerified,
  emptyTemplateDraft,
  validateTemplateDraft,
} from './templateForm'

const template: PersonaLibraryTemplate = {
  id: 't1', displayName: 'Fairhaven Water', handle: 'FairhavenWater', kind: 'org',
  personaType: 'agency', verified: true, audienceBand: 'mid', voiceNotes: 'Measured.',
  bio: 'Official.', archived: false,
}

describe('validateTemplateDraft', () => {
  it('requires display name, handle, type and voice notes', () => {
    expect(Object.keys(validateTemplateDraft(emptyTemplateDraft())).sort())
      .toEqual(['displayName', 'handle', 'personaType', 'voiceNotes'])
  })

  it('blank voice notes get the required message; over-long ones the limit', () => {
    const base = { ...draftFromTemplate(template) }
    expect(validateTemplateDraft({ ...base, voiceNotes: '  \n ' }).voiceNotes).toBe(VOICE_NOTES_REQUIRED)
    expect(validateTemplateDraft({ ...base, voiceNotes: 'x'.repeat(4001) }).voiceNotes)
      .toMatch(/at most 4000/)
    expect(validateTemplateDraft(base)).toEqual({})
  })

  it('mirrors the handle rule', () => {
    const base = draftFromTemplate(template)
    expect(validateTemplateDraft({ ...base, handle: 'has space' }).handle).toBeDefined()
    expect(validateTemplateDraft({ ...base, handle: '@ok_1' }).handle).toBeUndefined()
  })
})

describe('legacy handles', () => {
  it('a stored handle that breaks the rule does not block an unrelated edit, but a changed one is judged', () => {
    const legacy = { ...template, handle: 'legacy handle!' }
    const draft = { ...draftFromTemplate(legacy), displayName: 'Renamed' }
    expect(validateTemplateDraft(draft, legacy.handle).handle).toBeUndefined()
    expect(validateTemplateDraft(draft).handle).toBeDefined()
    expect(validateTemplateDraft({ ...draft, handle: 'still bad!' }, legacy.handle).handle)
      .toBeDefined()
  })
})

describe('defaults', () => {
  it('type drives band and verified until the user touches them', () => {
    const agency = { ...emptyTemplateDraft(), personaType: 'agency' as const }
    expect(effectiveBand(agency)).toBe('large')
    expect(effectiveVerified(agency)).toBe(true)
    const citizen = { ...emptyTemplateDraft(), personaType: 'citizen' as const }
    expect(effectiveBand(citizen)).toBe('nano')
    expect(effectiveVerified(citizen)).toBe(false)
    expect(effectiveVerified({ ...agency, verified: false })).toBe(false)
  })
})

describe('bodies', () => {
  it('create body trims, strips @, omits empty optional text', () => {
    const body = buildCreateBody({
      ...emptyTemplateDraft(), displayName: ' N ', handle: '@h', personaType: 'citizen',
      voiceNotes: ' v ', bio: ' ', backstory: '',
    })
    expect(body).toEqual({
      displayName: 'N', handle: 'h', personaType: 'citizen', audienceBand: 'nano',
      verified: false, voiceNotes: 'v',
    })
  })

  it('patch is empty for an untouched draft and carries only changes (null clears, never "")', () => {
    expect(buildPatchBody(template, draftFromTemplate(template))).toEqual({})
    const draft = { ...draftFromTemplate(template), bio: '', voiceNotes: 'New voice', backstory: 'Hist' }
    expect(buildPatchBody(template, draft)).toEqual({ bio: null, voiceNotes: 'New voice', backstory: 'Hist' })
  })
})
