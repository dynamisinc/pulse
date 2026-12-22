/**
 * features/weather/staff/model/productModel.ts
 * ---------------------------------------------------------------------------
 * The `weather_product` editor's model (weather-source story 11; payload contract: story 01).
 * STAFF world, pure, no React.
 *
 *  - `readProductForm(payload, timeZone)`: the form's strings and flags out of a stored payload
 *    (anything unreadable shows as empty; a payload with no `delivery` block, e.g. a staff read
 *    that returned the participant projection, gets the Q2 defaults).
 *  - `writeProductPayload(form, timeZone)`: the STAFF write payload, exactly the key list story 01
 *    pins (`WEATHER_PRODUCT_PAYLOAD_KEYS`) without `supersedesPermalink` (the server derives it),
 *    so an unknown or stale key is never sent. Effective / expires are exercise-zone
 *    `datetime-local` text in the form and SCENARIO-time ISO instants in the payload (COR-053).
 *  - `validateProduct(draft, options)`: client validation that MATCHES story 01's validators, rule
 *    for rule (same vocabularies, the same `WEATHER_LIMITS`, expires after effective, IBW required
 *    on a warning and all-or-nothing otherwise, supersedes required for update / upgrade /
 *    cancel, 1..12 zones, 0..8 actions). `productModel.test.ts` runs a table of payloads through
 *    BOTH this and the contract's `isWeatherProductProjection` guard and requires them to agree.
 *    Zone EXISTENCE is checked only when the caller passes the known slugs (the server checks it
 *    for every caller regardless).
 *  - `toProjection(...)`: the participant-safe view the preview renders. It carries NO `delivery`
 *    block and no content id (XC-002): the preview can never show a staff-only value.
 */

import type { ContentWriteRequest, JsonObject } from '@/features/channels/contract'
import { isIsoScenarioTime, isSlug } from '@/features/channels/contract'
import {
  WEATHER_HAZARDS,
  WEATHER_LIMITS,
  WEATHER_PRODUCT_ACTIONS,
  WEATHER_PRODUCT_TYPES,
  WEATHER_SUPERSEDING_ACTIONS,
  isWeatherHazard,
  isWeatherProductAction,
  isWeatherProductType,
  type WeatherDelivery,
  type WeatherHazard,
  type WeatherIbw,
  type WeatherProductAction,
  type WeatherProductProjection,
  type WeatherProductType,
} from '@/features/weather/contract'
import { instantToZonedLocal, zonedLocalToInstant } from '@/features/controller/content/zonedTime'
import { alertLocked, alertSkipped, defaultDelivery, POST_TEXT_MAX } from './deliveryModel'
import { HEADLINE_UNITS_MAX, codePoints, measured, units } from './text'

export interface ProductForm {
  readonly productType: WeatherProductType | ''
  readonly hazard: WeatherHazard | ''
  readonly action: WeatherProductAction
  /** The superseded product's content id; '' for none. */
  readonly supersedesContentId: string
  readonly zoneSlugs: readonly string[]
  /** `datetime-local` text in the EXERCISE zone ("2026-12-02T15:30"), '' when unset. */
  readonly effectiveLocal: string
  readonly expiresLocal: string
  readonly ibw: WeatherIbw
  /** One action per line; blank lines are kept while typing and dropped on write. */
  readonly actionsText: string
  readonly raiseAlert: boolean
  readonly postEnabled: boolean
  /** `null` = the headline verbatim. */
  readonly postText: string | null
}

export const BLANK_IBW: WeatherIbw = { what: '', where: '', when: '', impacts: '' }

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

const asText = (value: unknown): string => (typeof value === 'string' ? value : '')

function localOf(value: unknown, timeZone: string): string {
  if (typeof value !== 'string') return ''
  const instant = new Date(value)
  return Number.isNaN(instant.getTime()) ? '' : instantToZonedLocal(instant, timeZone)
}

/** The form for a stored payload. */
export function readProductForm(payload: JsonObject, timeZone: string): ProductForm {
  const productType = isWeatherProductType(payload.productType) ? payload.productType : ''
  const action = isWeatherProductAction(payload.action) ? payload.action : 'new'
  const ibw = asRecord(payload.ibw)
  const delivery = asRecord(payload.delivery)
  const post = asRecord(delivery?.post)
  const defaults = defaultDelivery(productType, action)
  return {
    productType,
    hazard: isWeatherHazard(payload.hazard) ? payload.hazard : '',
    action,
    supersedesContentId: asText(payload.supersedesContentId),
    zoneSlugs: Array.isArray(payload.zoneSlugs)
      ? payload.zoneSlugs.filter((slug): slug is string => typeof slug === 'string')
      : [],
    effectiveLocal: localOf(payload.effectiveScenarioTime, timeZone),
    expiresLocal: localOf(payload.expiresScenarioTime, timeZone),
    ibw: {
      what: asText(ibw?.what),
      where: asText(ibw?.where),
      when: asText(ibw?.when),
      impacts: asText(ibw?.impacts),
    },
    actionsText: Array.isArray(payload.actions)
      ? payload.actions.filter((a): a is string => typeof a === 'string').join('\n')
      : '',
    raiseAlert: typeof delivery?.raiseAlert === 'boolean' ? delivery.raiseAlert : defaults.raiseAlert,
    postEnabled: typeof post?.enabled === 'boolean' ? post.enabled : defaults.post.enabled,
    postText: typeof post?.text === 'string' ? post.text : null,
  }
}

/** The non-blank action lines, trimmed. */
export function actionLines(actionsText: string): string[] {
  return actionsText.split('\n').map(line => line.trim()).filter(line => line !== '')
}

const ibwBlank = (ibw: WeatherIbw): boolean =>
  [ibw.what, ibw.where, ibw.when, ibw.impacts].every(part => measured(part) === '')

function isoOf(local: string, timeZone: string): string {
  const instant = zonedLocalToInstant(local, timeZone)
  return instant === null ? '' : instant.toISOString()
}

/** The delivery block a form means (the locked / skipped alert rules applied). */
export function deliveryOf(form: ProductForm): WeatherDelivery {
  const raise = alertSkipped(form.action)
    ? false
    : alertLocked(form.productType, form.action) ? true : form.raiseAlert
  // A disabled post sends no text (the server checks the length either way, and a hidden field
  // cannot be fixed); the typed text stays in the form, so ticking the post again restores it.
  const text = form.postEnabled ? form.postText : null
  return { raiseAlert: raise, post: { enabled: form.postEnabled, text } }
}

/** The staff payload for a form (see the header: exactly story 01's key list). */
export function writeProductPayload(form: ProductForm, timeZone: string): JsonObject {
  const superseding = form.action !== 'new'
  const delivery = deliveryOf(form)
  return {
    productType: form.productType,
    hazard: form.hazard,
    action: form.action,
    supersedesContentId: superseding && form.supersedesContentId !== '' ? form.supersedesContentId : null,
    zoneSlugs: [...form.zoneSlugs],
    effectiveScenarioTime: isoOf(form.effectiveLocal, timeZone),
    expiresScenarioTime: isoOf(form.expiresLocal, timeZone),
    ibw: ibwBlank(form.ibw)
      ? null
      : {
        what: form.ibw.what.trim(),
        where: form.ibw.where.trim(),
        when: form.ibw.when.trim(),
        impacts: form.ibw.impacts.trim(),
      },
    actions: actionLines(form.actionsText),
    delivery: {
      raiseAlert: delivery.raiseAlert,
      post: { enabled: delivery.post.enabled, text: delivery.post.text },
    },
  }
}

/** A problem the controller can act on, tied to a field key the form maps to an input. */
export interface Problem {
  readonly field: string
  readonly message: string
}

export interface ProductDraftSubject {
  readonly headline: string
  readonly outletId: string
  readonly bodyHtml: string
  readonly heroMediaId: string | null
  readonly media: ContentWriteRequest['media']
  readonly payload: JsonObject
}

export interface ValidateProductOptions {
  /** The exercise's zone slugs, when known; an entry outside it is a problem. */
  readonly knownZoneSlugs?: readonly string[]
}

export const PRODUCT_MESSAGES = {
  headline: 'Add a headline.',
  headlineTooLong: `The headline is over ${WEATHER_LIMITS.headlineMaxLength} characters.`,
  outlet: 'Choose an outlet.',
  productType: 'Choose a product type.',
  hazard: 'Choose a hazard.',
  zones: 'Choose at least one zone.',
  zonesTooMany: `Choose at most ${WEATHER_LIMITS.maxZones} zones.`,
  effective: 'Set when it takes effect.',
  expires: 'Set when it expires.',
  expiresBeforeEffective: 'It must expire after it takes effect.',
  ibwPartial: 'Fill in all four impact fields, or clear them all.',
  actionsTooMany: `Use at most ${WEATHER_LIMITS.maxActions} preparedness actions.`,
  narrativeTooLong: `The narrative is over ${WEATHER_LIMITS.narrativeMaxLength} characters.`,
  postTextBlank: 'The post text is empty. Clear it to use the headline.',
  postTextTooLong: `The post is over ${POST_TEXT_MAX} characters.`,
  alt: 'Add alt text for the imagery.',
} as const

/** An ISO scenario instant as epoch milliseconds, or null. */
function instantOf(value: unknown): number | null {
  return isIsoScenarioTime(value) ? Date.parse(value) : null
}

/** Whether imagery lacks alt text, or the hero has no media entry (the server refuses both). */
export function imageryProblem(
  draft: {
    readonly heroMediaId: string | null
    readonly media: ReadonlyArray<{ readonly mediaId: string, readonly alt: string | null }>
  },
): boolean {
  const lacksAlt = draft.media.some(entry => (entry.alt ?? '').trim() === '')
  const heroUnlisted = draft.heroMediaId !== null
    && !draft.media.some(entry => entry.mediaId === draft.heroMediaId)
  return lacksAlt || heroUnlisted
}

const IBW_LABELS = { what: 'What', where: 'Where', when: 'When', impacts: 'Impacts' } as const
const IBW_KEYS = ['what', 'where', 'when', 'impacts'] as const

/** Every problem with a product draft (empty = ready). */
export function validateProduct(
  draft: ProductDraftSubject,
  options: ValidateProductOptions = {},
): Problem[] {
  const problems: Problem[] = []
  const add = (field: string, message: string) => problems.push({ field, message })
  const p = draft.payload

  const headline = draft.headline.trim()
  if (headline === '') add('headline', PRODUCT_MESSAGES.headline)
  else if (
    codePoints(headline) > WEATHER_LIMITS.headlineMaxLength
    || units(headline) > HEADLINE_UNITS_MAX
  ) {
    add('headline', PRODUCT_MESSAGES.headlineTooLong)
  }
  if (draft.outletId === '') add('outlet', PRODUCT_MESSAGES.outlet)

  const type = isWeatherProductType(p.productType) ? p.productType : null
  if (type === null) add('productType', PRODUCT_MESSAGES.productType)
  if (!isWeatherHazard(p.hazard)) add('hazard', PRODUCT_MESSAGES.hazard)

  const action = isWeatherProductAction(p.action) ? p.action : 'new'
  if ((WEATHER_SUPERSEDING_ACTIONS as readonly string[]).includes(action)) {
    if (typeof p.supersedesContentId !== 'string' || p.supersedesContentId === '') {
      add('supersedes', `Name the product this ${action} replaces.`)
    }
  }

  const zones = Array.isArray(p.zoneSlugs) ? p.zoneSlugs : []
  if (zones.length < 1) add('zones', PRODUCT_MESSAGES.zones)
  else if (zones.length > WEATHER_LIMITS.maxZones) add('zones', PRODUCT_MESSAGES.zonesTooMany)
  else if (!zones.every(isSlug) || new Set(zones).size !== zones.length) {
    add('zones', 'Each zone can be chosen once.')
  } else if (options.knownZoneSlugs !== undefined) {
    const known = options.knownZoneSlugs
    const missing = zones.filter(slug => typeof slug !== 'string' || !known.includes(slug))
    if (missing.length > 0) add('zones', `Not a zone in this exercise: ${missing.join(', ')}.`)
  }

  const effective = instantOf(p.effectiveScenarioTime)
  const expires = instantOf(p.expiresScenarioTime)
  if (effective === null) add('effective', PRODUCT_MESSAGES.effective)
  if (expires === null) add('expires', PRODUCT_MESSAGES.expires)
  else if (effective !== null && expires <= effective) add('expires', PRODUCT_MESSAGES.expiresBeforeEffective)

  const ibw = asRecord(p.ibw)
  const ibwText = (key: (typeof IBW_KEYS)[number]) => measured(asText(ibw?.[key]))
  const anyIbw = IBW_KEYS.some(key => ibwText(key) !== '')
  for (const key of IBW_KEYS) {
    const value = ibwText(key)
    const field = `ibw.${key}`
    if (units(value) > WEATHER_LIMITS.ibwFieldMaxLength) {
      add(field, `${IBW_LABELS[key]} is over ${WEATHER_LIMITS.ibwFieldMaxLength} characters.`)
    } else if (value === '' && type === 'warning') {
      add(field, `A warning needs ${IBW_LABELS[key]}.`)
    } else if (value === '' && anyIbw) {
      add(field, PRODUCT_MESSAGES.ibwPartial)
    }
  }

  const actions = Array.isArray(p.actions) ? p.actions : []
  if (actions.length > WEATHER_LIMITS.maxActions) add('actions', PRODUCT_MESSAGES.actionsTooMany)
  actions.forEach((entry, index) => {
    const text = typeof entry === 'string' ? measured(entry) : ''
    if (text === '' || units(text) > WEATHER_LIMITS.actionMaxLength) {
      add('actions', `Action ${index + 1} must be 1 to ${WEATHER_LIMITS.actionMaxLength} characters.`)
    }
  })

  if (codePoints(measured(draft.bodyHtml)) > WEATHER_LIMITS.narrativeMaxLength) {
    add('narrative', PRODUCT_MESSAGES.narrativeTooLong)
  }

  const delivery = asRecord(p.delivery)
  const post = asRecord(delivery?.post)
  if (type === 'warning' && action !== 'cancel' && delivery?.raiseAlert === false) {
    add('delivery.alert', 'A warning always raises its alert.')
  }
  if (post?.enabled === true && typeof post.text === 'string') {
    const text = measured(post.text)
    if (text === '') add('delivery.post', PRODUCT_MESSAGES.postTextBlank)
    else if (codePoints(text) > POST_TEXT_MAX) add('delivery.post', PRODUCT_MESSAGES.postTextTooLong)
  }

  if (imageryProblem(draft)) add('imagery', PRODUCT_MESSAGES.alt)
  return problems
}

/**
 * The participant-safe projection of a draft payload, for the preview. No `delivery`, no content id
 * (XC-002); `supersedesPermalink` is null (the link exists only once the server derives it).
 */
export function toProjection(form: ProductForm, timeZone: string): WeatherProductProjection | null {
  if (form.productType === '' || form.hazard === '') return null
  const effective = isoOf(form.effectiveLocal, timeZone)
  const expires = isoOf(form.expiresLocal, timeZone)
  return {
    productType: form.productType,
    hazard: form.hazard,
    action: form.action,
    supersedesPermalink: null,
    zoneSlugs: [...form.zoneSlugs],
    effectiveScenarioTime: effective,
    expiresScenarioTime: expires,
    ibw: ibwBlank(form.ibw) ? null : { ...form.ibw },
    actions: actionLines(form.actionsText),
  }
}

/** Option lists for the selects. */
export const PRODUCT_TYPE_OPTIONS = WEATHER_PRODUCT_TYPES
export const HAZARD_OPTIONS = WEATHER_HAZARDS
export const ACTION_OPTIONS = WEATHER_PRODUCT_ACTIONS

/** `isReadyToPublish` for the registry: ready, or the problems joined into one message. */
export function productReadiness(
  draft: ContentWriteRequest,
): { readonly ready: boolean, readonly message?: string } {
  const problems = validateProduct(draft)
  return problems.length === 0
    ? { ready: true }
    : { ready: false, message: problems.map(problem => problem.message).join(' ') }
}
