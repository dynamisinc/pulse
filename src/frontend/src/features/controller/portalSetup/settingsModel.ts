/**
 * features/controller/portalSetup/settingsModel.ts
 * ---------------------------------------------------------------------------
 * The pure model of the masthead + modules form (exercise-portal story 16): the draft, the
 * full-replace PUT body, field checks, and the three-way "reapply" used after a 409. STAFF world,
 * no UI.
 *
 * `layoutKey` and `skinOverrides` are not editable here: they are echoed from the version the
 * draft is based on, so saving never erases them.
 */

import {
  PORTAL_LIMITS,
  PORTAL_MODULE_IDS,
  type PortalConfigStaffDto,
  type PortalConfigWriteRequest,
  type PortalModuleSettingDto,
} from '@/features/portal/contract'

/** `"{City} Today"` must fit the 60-character masthead limit (story 03). */
export const CITY_MAX = PORTAL_LIMITS.mastheadNameMaxLength - ' Today'.length
export const TAGLINE_MAX = 200

export interface SettingsDraft {
  readonly portalName: string
  readonly cityName: string
  readonly tagline: string
  readonly logoMediaId: string | null
  /** For the thumbnail only; never sent. */
  readonly logoUrl: string | null
  readonly modules: readonly PortalModuleSettingDto[]
}

/** Every module exactly once: the stored order, then any the payload does not name, off. */
function completeModules(modules: readonly PortalModuleSettingDto[]): PortalModuleSettingDto[] {
  const named = new Set(modules.map(m => m.id))
  return [
    ...modules,
    ...PORTAL_MODULE_IDS.filter(id => !named.has(id)).map(id => ({ id, enabled: false })),
  ]
}

export function draftFrom(config: PortalConfigStaffDto): SettingsDraft {
  return {
    portalName: config.portalName ?? '',
    cityName: config.cityName ?? '',
    tagline: config.tagline ?? '',
    logoMediaId: config.logoMediaId ?? config.logo?.id ?? null,
    logoUrl: config.logo?.url ?? null,
    modules: completeModules(config.modules),
  }
}

const textOrNull = (value: string): string | null => (value.trim() === '' ? null : value.trim())

export function toRequest(
  draft: SettingsDraft,
  base: PortalConfigStaffDto,
): PortalConfigWriteRequest {
  return {
    portalName: textOrNull(draft.portalName),
    cityName: textOrNull(draft.cityName),
    tagline: textOrNull(draft.tagline),
    logoMediaId: draft.logoMediaId,
    layoutKey: base.layoutKey,
    modules: draft.modules.map(({ id, enabled }) => ({ id, enabled })),
    skinOverrides: base.skinOverrides,
    version: base.version,
  }
}

const FIELDS = [
  { key: 'portalName', label: 'Portal name' },
  { key: 'cityName', label: 'City' },
  { key: 'tagline', label: 'Tagline' },
  { key: 'logoMediaId', label: 'Logo' },
  { key: 'modules', label: 'Modules' },
] as const

type FieldKey = (typeof FIELDS)[number]['key']

const same = (a: SettingsDraft, b: SettingsDraft, key: FieldKey): boolean =>
  JSON.stringify(a[key]) === JSON.stringify(b[key])

export function isDirty(draft: SettingsDraft, base: PortalConfigStaffDto): boolean {
  const clean = draftFrom(base)
  return FIELDS.some(({ key }) => !same(draft, clean, key))
}

/**
 * Lays the user's own changes (draft vs the version they started from) over a newer version.
 * A field they did not touch takes the new value; a field both changed keeps theirs and is named.
 */
export function reapply(
  draft: SettingsDraft,
  oldBase: PortalConfigStaffDto,
  newBase: PortalConfigStaffDto,
): { draft: SettingsDraft; overlapping: string[] } {
  const before = draftFrom(oldBase)
  let next = draftFrom(newBase)
  const overlapping: string[] = []
  for (const { key, label } of FIELDS) {
    if (same(draft, before, key)) continue
    if (!same(next, before, key) && !same(next, draft, key)) overlapping.push(label)
    next = { ...next, [key]: draft[key] }
    if (key === 'logoMediaId') next = { ...next, logoUrl: draft.logoUrl }
  }
  return { draft: next, overlapping }
}

export type SettingsFieldErrors = Partial<Record<'portalName' | 'cityName' | 'tagline', string>>

export function checkDraft(draft: SettingsDraft): SettingsFieldErrors {
  const errors: SettingsFieldErrors = {}
  const check = (key: keyof SettingsFieldErrors, max: number) => {
    const length = [...draft[key].trim()].length
    if (length > max) errors[key] = `${length} characters; the limit is ${max}.`
  }
  check('portalName', PORTAL_LIMITS.mastheadNameMaxLength)
  check('cityName', CITY_MAX)
  check('tagline', TAGLINE_MAX)
  return errors
}

/** What participants see on the masthead for this draft (story 03's resolution). */
export function resolvedName(draft: SettingsDraft): string {
  const name = draft.portalName.trim()
  if (name !== '') return name
  const city = draft.cityName.trim()
  return city === '' ? 'Local Today' : `${city} Today`
}

/** `list` with the item at `index` swapped with its neighbour; unchanged at an end. */
export function moved<T>(list: readonly T[], index: number, delta: -1 | 1): readonly T[] {
  const from = list[index]
  const to = list[index + delta]
  if (from === undefined || to === undefined) return list
  const next = [...list]
  next[index] = to
  next[index + delta] = from
  return next
}
