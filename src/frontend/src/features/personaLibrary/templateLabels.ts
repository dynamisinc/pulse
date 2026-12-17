/**
 * features/personaLibrary/templateLabels.ts
 * Display labels for a template's type and audience band (staff world, pure data). The type
 * labels are the persona dialogs' own (`PERSONA_TYPE_OPTIONS`); the band label is the short word
 * ("Mid") of the dialogs' longer option text ("Mid (tens of thousands)").
 */

import {
  AUDIENCE_BAND_OPTIONS,
  PERSONA_TYPE_OPTIONS,
} from '@/features/controller/personaEdit/personaCreateForm'

export const TYPE_LABEL: Readonly<Record<string, string>> = Object.fromEntries(
  PERSONA_TYPE_OPTIONS.map(option => [option.value, option.label]),
)
export const BAND_LABEL: Readonly<Record<string, string>> = Object.fromEntries(
  AUDIENCE_BAND_OPTIONS.map(option => [option.value, option.label.split(' (')[0] ?? option.label]),
)
