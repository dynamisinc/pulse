/**
 * Weather story 11, AC "Product editor" and the contract rules: the client validation MATCHES
 * story 01's validators. The parity table runs each payload through BOTH `validateProduct` and the
 * contract's own runtime guard (`isWeatherProductProjection`) and requires them to agree on every
 * rule the guard owns; the rules only the server can check (zone existence, supersedes) have their
 * own cases. The write shape is pinned to story 01's key list.
 */
import { describe, expect, it } from 'vitest'
import type { JsonObject } from '@/features/channels/contract'
import {
  WEATHER_HAZARDS,
  WEATHER_LIMITS,
  WEATHER_PRODUCT_PAYLOAD_KEYS,
  isWeatherProductProjection,
} from '@/features/weather/contract'
import {
  PRODUCT_MESSAGES,
  actionLines,
  productReadiness,
  readProductForm,
  toProjection,
  validateProduct,
  writeProductPayload,
  type ProductDraftSubject,
} from './productModel'

const TZ = 'America/Chicago'

function basePayload(overrides: Record<string, unknown> = {}): JsonObject {
  return {
    productType: 'warning',
    hazard: 'tornado',
    action: 'new',
    supersedesContentId: null,
    zoneSlugs: ['kestrel-county-north'],
    effectiveScenarioTime: '2026-12-02T14:00:00.000Z',
    expiresScenarioTime: '2026-12-02T15:00:00.000Z',
    ibw: { what: 'A tornado', where: 'North county', when: 'Until 3 PM', impacts: 'Damage likely' },
    actions: ['Take shelter now.'],
    delivery: { raiseAlert: true, post: { enabled: true, text: null } },
    ...overrides,
  } as JsonObject
}

function subject(
  payload: JsonObject,
  extra: Partial<ProductDraftSubject> = {},
): ProductDraftSubject {
  return { headline: 'Tornado Warning', outletId: 'outlet-1', bodyHtml: '', heroMediaId: null, media: [], payload, ...extra }
}

/** The participant-safe projection the guard reads: no delivery, no content id, a derived link. */
function projectionOf(payload: JsonObject): unknown {
  const { delivery: _delivery, supersedesContentId: _id, ...rest } = payload
  return { ...rest, supersedesPermalink: payload.action === 'new' ? null : '/weather/weather-desk/earlier' }
}

const SHARED_FIELDS = /^(productType|hazard|zones|effective|expires|ibw\..+|actions)$/
const sharedProblems = (payload: JsonObject) =>
  validateProduct(subject(payload)).filter(problem => SHARED_FIELDS.test(problem.field))

const ibw = (over: Record<string, string> = {}) =>
  ({ what: 'A', where: 'B', when: 'C', impacts: 'D', ...over })
const zones = (count: number) => Array.from({ length: count }, (_, i) => `zone-${i + 1}`)

const CASES: ReadonlyArray<readonly [string, JsonObject]> = [
  ['a complete warning', basePayload()],
  ['a watch with no IBW', basePayload({ productType: 'watch', ibw: null })],
  ['an advisory with a full IBW', basePayload({ productType: 'advisory', ibw: ibw() })],
  ['a warning with no IBW', basePayload({ ibw: null })],
  ['a warning with one blank IBW field', basePayload({ ibw: ibw({ impacts: '' }) })],
  ['a watch with a partial IBW', basePayload({ productType: 'watch', ibw: ibw({ where: '' }) })],
  ['an IBW field of exactly the limit', basePayload({ ibw: ibw({ what: 'x'.repeat(WEATHER_LIMITS.ibwFieldMaxLength) }) })],
  ['an IBW field one over the limit', basePayload({ ibw: ibw({ what: 'x'.repeat(WEATHER_LIMITS.ibwFieldMaxLength + 1) }) })],
  ['expiry equal to effective', basePayload({ expiresScenarioTime: '2026-12-02T14:00:00.000Z' })],
  ['expiry before effective', basePayload({ expiresScenarioTime: '2026-12-02T13:00:00.000Z' })],
  ['no effective time', basePayload({ effectiveScenarioTime: '' })],
  ['no expiry time', basePayload({ expiresScenarioTime: '' })],
  ['no zones', basePayload({ zoneSlugs: [] })],
  ['twelve zones', basePayload({ zoneSlugs: zones(12) })],
  ['thirteen zones', basePayload({ zoneSlugs: zones(13) })],
  ['a repeated zone', basePayload({ zoneSlugs: ['a-zone', 'a-zone'] })],
  ['a zone that is not a slug', basePayload({ zoneSlugs: ['Bad Zone'] })],
  ['an unknown hazard', basePayload({ hazard: 'meteor' })],
  ['no hazard chosen', basePayload({ hazard: '' })],
  ['no type chosen', basePayload({ productType: '' })],
  ['eight actions', basePayload({ actions: Array.from({ length: 8 }, (_, i) => `Do ${i}`) })],
  ['nine actions', basePayload({ actions: Array.from({ length: 9 }, (_, i) => `Do ${i}`) })],
  ['an action of exactly the limit', basePayload({ actions: ['x'.repeat(WEATHER_LIMITS.actionMaxLength)] })],
  ['an action one over the limit', basePayload({ actions: ['x'.repeat(WEATHER_LIMITS.actionMaxLength + 1)] })],
  ['an empty action', basePayload({ actions: [''] })],
  ['an update that names its product', basePayload({ action: 'update', supersedesContentId: 'abc' })],
]

describe('validateProduct agrees with the story 01 contract guard', () => {
  it.each(CASES)('%s', (_name, payload) => {
    const guardSays = isWeatherProductProjection(projectionOf(payload))
    expect(sharedProblems(payload).length === 0).toBe(guardSays)
  })

  it('covers both verdicts, so the table cannot pass by agreeing on one answer', () => {
    const verdicts = CASES.map(([, payload]) => isWeatherProductProjection(projectionOf(payload)))
    expect(verdicts).toContain(true)
    expect(verdicts).toContain(false)
  })

  it('is stricter than the guard only on whitespace-only text (the server trims before it checks)', () => {
    const blank = basePayload({ ibw: ibw({ impacts: '   ' }), actions: ['  '] })
    expect(isWeatherProductProjection(projectionOf(blank))).toBe(true)
    expect(sharedProblems(blank).map(problem => problem.field)).toEqual(['ibw.impacts', 'actions'])
  })

  it('accepts every hazard of the closed list and refuses anything else', () => {
    for (const hazard of WEATHER_HAZARDS) {
      expect(sharedProblems(basePayload({ hazard }))).toEqual([])
    }
    expect(sharedProblems(basePayload({ hazard: 'Tornado' }))).not.toEqual([])
  })
})

describe('rules the guard cannot see', () => {
  it('requires supersedes for update, upgrade and cancel, and not for new', () => {
    for (const action of ['update', 'upgrade', 'cancel']) {
      const problems = validateProduct(subject(basePayload({ action })))
      expect(problems.map(problem => problem.field)).toContain('supersedes')
    }
    expect(validateProduct(subject(basePayload())).map(problem => problem.field)).not.toContain('supersedes')
    const named = validateProduct(subject(basePayload({ action: 'cancel', supersedesContentId: 'abc' })))
    expect(named.map(problem => problem.field)).not.toContain('supersedes')
  })

  it('checks zone existence only when the known slugs are given', () => {
    const payload = basePayload({ zoneSlugs: ['kestrel-county-north', 'atlantis'] })
    expect(validateProduct(subject(payload))).toEqual([])
    const withKnown = validateProduct(subject(payload), { knownZoneSlugs: ['kestrel-county-north'] })
    expect(withKnown).toEqual([{ field: 'zones', message: 'Not a zone in this exercise: atlantis.' }])
  })

  it('requires a headline, an outlet, and keeps the headline within 200 characters', () => {
    expect(validateProduct(subject(basePayload(), { headline: '   ' })).map(p => p.field)).toContain('headline')
    expect(validateProduct(subject(basePayload(), { outletId: '' })).map(p => p.field)).toContain('outlet')
    const exact = 'H'.repeat(WEATHER_LIMITS.headlineMaxLength)
    expect(validateProduct(subject(basePayload(), { headline: exact }))).toEqual([])
    expect(validateProduct(subject(basePayload(), { headline: `${exact}H` })).map(p => p.field))
      .toEqual(['headline'])
  })

  it('caps the narrative at 4000 characters', () => {
    const exact = 'n'.repeat(WEATHER_LIMITS.narrativeMaxLength)
    expect(validateProduct(subject(basePayload(), { bodyHtml: exact }))).toEqual([])
    expect(validateProduct(subject(basePayload(), { bodyHtml: `${exact}n` })).map(p => p.message))
      .toEqual([PRODUCT_MESSAGES.narrativeTooLong])
  })

  it('refuses a warning whose alert is switched off, but not a cancel', () => {
    const off = { raiseAlert: false, post: { enabled: false, text: null } }
    expect(validateProduct(subject(basePayload({ delivery: off }))).map(p => p.field))
      .toContain('delivery.alert')
    const cancel = basePayload({ action: 'cancel', supersedesContentId: 'abc', delivery: off })
    expect(validateProduct(subject(cancel))).toEqual([])
  })

  it('caps the post text at 280 code points and refuses a blank one', () => {
    const post = (text: string) => basePayload({
      delivery: { raiseAlert: true, post: { enabled: true, text } },
    })
    expect(validateProduct(subject(post('p'.repeat(280))))).toEqual([])
    expect(validateProduct(subject(post('p'.repeat(281)))).map(p => p.field)).toEqual(['delivery.post'])
    expect(validateProduct(subject(post('   '))).map(p => p.field)).toEqual(['delivery.post'])
    // Counted in code points, not UTF-16 units: 280 astral characters are fine.
    expect(validateProduct(subject(post('\u{1F32A}'.repeat(280))))).toEqual([])
  })

  it('requires alt text on imagery and an entry for the hero', () => {
    const noAlt = subject(basePayload(), { heroMediaId: 'm1', media: [{ mediaId: 'm1', role: 'hero', alt: ' ' }] })
    expect(validateProduct(noAlt).map(p => p.field)).toEqual(['imagery'])
    const unlisted = subject(basePayload(), { heroMediaId: 'm1', media: [] })
    expect(validateProduct(unlisted).map(p => p.field)).toEqual(['imagery'])
    const ok = subject(basePayload(), { heroMediaId: 'm1', media: [{ mediaId: 'm1', role: 'hero', alt: 'Radar loop' }] })
    expect(validateProduct(ok)).toEqual([])
  })

  it('productReadiness joins the problems, or is ready', () => {
    expect(productReadiness({ ...subject(basePayload()), kind: 'weather_product' } as never)).toEqual({ ready: true })
    const blocked = productReadiness({ ...subject(basePayload({ ibw: null })), kind: 'weather_product' } as never)
    expect(blocked.ready).toBe(false)
    expect(blocked.message).toContain('A warning needs What.')
  })
})

describe('the write-side alert lock (D4-011)', () => {
  it('a warning always writes raiseAlert true, even if the form says false', () => {
    const form = readProductForm(basePayload(), TZ)
    const written = writeProductPayload({ ...form, raiseAlert: false }, TZ)
    expect((written.delivery as { raiseAlert: boolean }).raiseAlert).toBe(true)
  })

  it('a cancel always writes raiseAlert false, even if the form says true', () => {
    const form = readProductForm(basePayload({ action: 'cancel', supersedesContentId: 'abc' }), TZ)
    const written = writeProductPayload({ ...form, raiseAlert: true }, TZ)
    expect((written.delivery as { raiseAlert: boolean }).raiseAlert).toBe(false)
  })
})

describe('a disabled post (cold review M1)', () => {
  it('writes no post text, even an over-long one, and keeps it in the form', () => {
    const long = 'x'.repeat(WEATHER_LIMITS.postTextMaxCodePoints + 20)
    const form = readProductForm(
      basePayload({ delivery: { raiseAlert: true, post: { enabled: true, text: long } } }), TZ)
    const off = writeProductPayload({ ...form, postEnabled: false }, TZ)
    expect((off.delivery as { post: { text: string | null } }).post.text).toBeNull()
    expect(form.postText).toBe(long)
    const on = writeProductPayload({ ...form, postEnabled: true }, TZ)
    expect((on.delivery as { post: { text: string | null } }).post.text).toBe(long)
  })
})

describe('an all-tags IBW on a non-warning (cold review M2)', () => {
  it('is written as null, not as a block the server rejects as empty', () => {
    const form = readProductForm(basePayload({
      productType: 'watch', ibw: { what: '<b></b>', where: '<i> </i>', when: '<b></b>', impacts: '<u></u>' },
    }), TZ)
    expect(writeProductPayload(form, TZ).ibw).toBeNull()
  })
})

describe('lengths in the server\'s units (cold review L1)', () => {
  const emoji = '\u{1F32A}'
  it('an IBW field counts UTF-16 units: 500 emoji is 1000 units (ok), 501 is not', () => {
    const at = (n: number) => validateProduct(subject(basePayload({
      ibw: { what: emoji.repeat(n), where: 'x', when: 'x', impacts: 'x' },
    })))
    expect(at(WEATHER_LIMITS.ibwFieldMaxLength / 2).some(p => p.field === 'ibw.what')).toBe(false)
    expect(at(WEATHER_LIMITS.ibwFieldMaxLength / 2 + 1).some(p => p.field === 'ibw.what')).toBe(true)
  })

  it('an action line counts UTF-16 units: 150 emoji is 300 units (ok), 151 is not', () => {
    const at = (n: number) => validateProduct(subject(basePayload({ actions: [emoji.repeat(n)] })))
    expect(at(WEATHER_LIMITS.actionMaxLength / 2).some(p => p.field === 'actions')).toBe(false)
    expect(at(WEATHER_LIMITS.actionMaxLength / 2 + 1).some(p => p.field === 'actions')).toBe(true)
  })

  it('the headline must also fit the funnel\'s 300 UTF-16 units (and stays verbatim)', () => {
    const headline = emoji.repeat(WEATHER_LIMITS.headlineMaxLength - 49)
    expect(headline.length).toBeGreaterThan(300)
    const problems = validateProduct(subject(basePayload(), { headline }))
    expect(problems.some(p => p.field === 'headline')).toBe(true)
    expect(writeProductPayload(readProductForm(basePayload(), TZ), TZ)).not.toHaveProperty('headline')
    expect(validateProduct(subject(basePayload(), { headline: emoji.repeat(150) }))
      .some(p => p.field === 'headline')).toBe(false)
  })

  it('the post text still counts code points: 280 emoji is fine', () => {
    const ok = validateProduct(subject(basePayload({
      delivery: {
        raiseAlert: true,
        post: { enabled: true, text: emoji.repeat(WEATHER_LIMITS.postTextMaxCodePoints) },
      },
    })))
    expect(ok.some(p => p.field === 'delivery.post')).toBe(false)
  })
})

describe('measuring like the server (tags stripped, then trimmed)', () => {
  it('an IBW field that is only a tag is empty, so a warning is not ready', () => {
    const tagged = basePayload({ ibw: { what: '<b></b>', where: 'x', when: 'x', impacts: 'x' } })
    const messages = validateProduct(subject(tagged)).map(p => p.message)
    expect(messages).toContain('A warning needs What.')
  })

  it('an action line that is only a tag is empty to the server, so it is flagged', () => {
    expect(validateProduct(subject(basePayload({ actions: ['<i></i>'] })))
      .some(p => p.field === 'actions')).toBe(true)
  })
})

describe('the staff payload', () => {
  it('is exactly the contract key list without supersedesPermalink', () => {
    const written = writeProductPayload(readProductForm(basePayload(), TZ), TZ)
    const expected = WEATHER_PRODUCT_PAYLOAD_KEYS.filter(key => key !== 'supersedesPermalink')
    expect(Object.keys(written).sort()).toEqual([...expected].sort())
    expect(written).not.toHaveProperty('supersedesPermalink')
  })

  it('round-trips a stored payload through the form (times in the exercise zone, ISO in the payload)', () => {
    const stored = basePayload()
    const form = readProductForm(stored, TZ)
    expect(form.effectiveLocal).toBe('2026-12-02T08:00')
    expect(form.expiresLocal).toBe('2026-12-02T09:00')
    expect(writeProductPayload(form, TZ)).toEqual(stored)
  })

  it('drops unknown and stale keys instead of sending them', () => {
    const noisy = basePayload({ supersedesPermalink: '/weather/x/y', severity: 'emergency', planningNote: 'secret' })
    const written = writeProductPayload(readProductForm(noisy, TZ), TZ)
    expect(Object.keys(written)).not.toContain('severity')
    expect(Object.keys(written)).not.toContain('planningNote')
    expect(Object.keys(written)).not.toContain('supersedesPermalink')
  })

  it('clears the supersedes link of a new product, keeps it for an update', () => {
    const base = readProductForm(basePayload({ action: 'update', supersedesContentId: 'abc' }), TZ)
    expect(writeProductPayload(base, TZ).supersedesContentId).toBe('abc')
    expect(writeProductPayload({ ...base, action: 'new' }, TZ).supersedesContentId).toBeNull()
  })

  it('writes a blank IBW as null and trims what it keeps', () => {
    const form = readProductForm(basePayload({ productType: 'watch', ibw: null }), TZ)
    expect(writeProductPayload(form, TZ).ibw).toBeNull()
    const trimmed = writeProductPayload({ ...form, ibw: { what: ' a ', where: 'b', when: 'c', impacts: 'd' } }, TZ)
    expect(trimmed.ibw).toEqual({ what: 'a', where: 'b', when: 'c', impacts: 'd' })
  })

  it('drops blank action lines and keeps the order', () => {
    expect(actionLines('One\n\n  Two  \n')).toEqual(['One', 'Two'])
  })

  it('a payload with no delivery block (a projection read) gets the Q2 defaults', () => {
    const { delivery: _d, ...bare } = basePayload({ productType: 'advisory', ibw: null })
    const form = readProductForm(bare as JsonObject, TZ)
    expect(form).toMatchObject({ raiseAlert: true, postEnabled: false, postText: null })
  })

  it('an unreadable payload reads as an empty form, never throws', () => {
    expect(readProductForm({}, TZ)).toMatchObject({ productType: '', hazard: '', zoneSlugs: [], effectiveLocal: '' })
    expect(readProductForm({ zoneSlugs: 5, ibw: 'x', actions: {}, delivery: [] } as unknown as JsonObject, TZ).zoneSlugs)
      .toEqual([])
  })
})

describe('the participant-safe projection (XC-002)', () => {
  it('never carries the delivery block or a content id', () => {
    const form = readProductForm(basePayload({ action: 'update', supersedesContentId: 'abc' }), TZ)
    const projection = toProjection(form, TZ)
    expect(projection).not.toBeNull()
    expect(Object.keys(projection ?? {})).not.toContain('delivery')
    expect(Object.keys(projection ?? {})).not.toContain('supersedesContentId')
    expect(projection?.supersedesPermalink).toBeNull()
  })

  it('is null until a type and a hazard are chosen', () => {
    expect(toProjection(readProductForm({}, TZ), TZ)).toBeNull()
  })
})
