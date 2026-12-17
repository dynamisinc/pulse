/**
 * features/controller/services/personaVoice.ts
 * ---------------------------------------------------------------------------
 * Pure-read helpers for `<PersonaContextPanel>` (feature: persona-operation,
 * story 03 "Composer shows persona context while writing"; CTL-003, COR-020,
 * SOC-054, D5-014/2.4). Staff world (COBRA) — no UI here, just data reads.
 *
 * WHERE VOICE NOTES COME FROM (COR-020). Since persona-management story 01 (#53) a staff
 * persona carries its OWN copy of `voiceNotes` / `backstory` (copied from its template at
 * create time, editable afterwards; STAFF-ONLY, never on the participant `Persona`).
 * `resolveVoiceNotes` reads that first and only falls back to the org-library seed template
 * lookup (`templateId`) for a persona that has none (the seeded demo cast before the cast
 * seeder writes the catalog notes), so the panel never reads either source directly.
 *
 * `categoryChipLabel` derives the D5-014/2.4 "POSTING AS {category}"
 * wrong-persona-defense label from `PersonaType` — text-only, never
 * color-only (NFR-001), and exhaustive over every `PersonaType` so a future
 * archetype fails the build here rather than silently rendering blank.
 *
 * TWO-WORLDS NOTE (SOC-052/D1-008): `personaType` exists ONLY on the staff
 * projection (`StaffPersona`); the participant `Persona` structurally omits
 * it. `categoryChipLabel` therefore takes a `PersonaType` VALUE, which only a
 * staff caller can produce — its `never` exhaustiveness guard is reachable
 * solely by adding an 8th archetype, never by an `undefined` from a
 * participant-shaped payload (the staff read seam,
 * `personaService.resolveStaffPersonas`, rejects such a body outright).
 * `resolveVoiceNotes` reads only `templateId`, a field COMMON to both worlds,
 * so it keeps the narrower `Persona` parameter — a `StaffPersona` is
 * assignable to it.
 */

import { personaTemplateById, type Persona, type PersonaType, type AudienceBand } from '@/features/personas'

/**
 * Resolves a persona's voice/personality notes (COR-020): the persona's OWN notes when
 * non-blank, else its seed template's. Returns `undefined` if neither exists (e.g. a
 * stale/unknown `templateId`) rather than throwing — the panel renders a clear "not
 * available" state instead of crashing the composer. Takes a participant-shaped `Persona`
 * (or a `StaffPersona`, whose own `voiceNotes` is read).
 */
export function resolveVoiceNotes(
  persona: Persona & { readonly voiceNotes?: string },
): string | undefined {
  const own = persona.voiceNotes
  if (typeof own === 'string' && own.trim() !== '') return own
  return personaTemplateById(persona.templateId)?.voiceNotes
}

/** The persona's own backstory (STAFF-ONLY), or `undefined` when none is set. */
export function resolveBackstory(persona: { readonly backstory?: string }): string | undefined {
  const own = persona.backstory
  return typeof own === 'string' && own.trim() !== '' ? own : undefined
}

/**
 * The D5-014/2.4 "POSTING AS {category}" chip label — a wrong-persona defense
 * that must be unmissable and distinct per category. The label TEXT itself
 * carries the signal (NFR-001); callers must not rely on color alone.
 *
 * Mapping (per the story's grounding + D5 mockup vocabulary):
 * `citizen` -> "CITIZEN VOICE"; `agency` / `weather-scientific` ->
 * "OFFICIAL ACCOUNT"; `news-outlet` -> "NEWS / MEDIA". The remaining
 * archetypes (`influencer`, `business`, `bad-actor`) are not in the D5
 * mockup's three-way split but still need a distinct, unmissable label so no
 * `PersonaType` ever falls through unlabeled.
 */
export function categoryChipLabel(personaType: PersonaType): string {
  switch (personaType) {
    case 'citizen':
      return 'CITIZEN VOICE'
    case 'agency':
    case 'weather-scientific':
      return 'OFFICIAL ACCOUNT'
    case 'news-outlet':
      return 'NEWS / MEDIA'
    case 'influencer':
      return 'INFLUENCER / CREATOR'
    case 'business':
      return 'BUSINESS ACCOUNT'
    case 'bad-actor':
      return 'UNOFFICIAL / BAD ACTOR'
    default: {
      // Exhaustiveness guard: a future 8th PersonaType fails the build here
      // rather than silently rendering an unlabeled chip.
      const exhaustiveCheck: never = personaType
      return exhaustiveCheck
    }
  }
}

/** Human-readable label for the SOC-054 audience-magnitude band. Read-only
 * vocabulary — never recomputes the band itself (that is E2's concern). */
export function audienceBandLabel(band: AudienceBand): string {
  switch (band) {
    case 'nano':
      return 'Nano audience'
    case 'micro':
      return 'Micro audience'
    case 'mid':
      return 'Mid-size audience'
    case 'large':
      return 'Large audience'
    case 'mega':
      return 'Mega audience'
    default: {
      const exhaustiveCheck: never = band
      return exhaustiveCheck
    }
  }
}
