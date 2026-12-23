import { describe, expect, it } from 'vitest'
import { MOCK_HARBOR_ORG, MOCK_KESTREL_ORG, MOCK_RETURNED_RELEASE_AUTHOR } from '../../mocks'
import {
  blankFields,
  blockedReason,
  bodyPreview,
  describeChanges,
  fieldsFromRelease,
  formatBytes,
  headlineOnlyNote,
  isMeaningful,
  monogramOf,
  NO_CONTACT,
  toWriteRequest,
} from './draftModel'

describe('draftModel', () => {
  it('a blank sheet is not meaningful; any single input makes it so', () => {
    const blank = blankFields(MOCK_KESTREL_ORG)
    expect(isMeaningful(blank)).toBe(false)
    expect(isMeaningful({ ...blank, headline: '  ' })).toBe(false)
    expect(isMeaningful({ ...blank, headline: 'x' })).toBe(true)
    expect(isMeaningful({ ...blank, bodyHtml: '<p>x</p>' })).toBe(true)
  })

  it('the headline is the only required input', () => {
    const blank = blankFields(MOCK_KESTREL_ORG)
    expect(blockedReason(blank)).toBe('Add a headline to release this.')
    const titled = { ...blank, headline: 'Shelters open' }
    expect(blockedReason(titled)).toBeNull()
    expect(headlineOnlyNote(titled)).toMatch(/no body or attachment/)
    expect(headlineOnlyNote({ ...titled, bodyHtml: '<p>b</p>' })).toBeNull()
    expect(headlineOnlyNote({ ...titled, document: { mediaId: 'd', fileName: 'a.pdf', sizeBytes: 1 } })).toBeNull()
    expect(headlineOnlyNote(blank)).toBeNull()
  })

  it('the write body carries no exercise id, origin or human, and follows the org default contact', () => {
    const body = toWriteRequest({ ...blankFields(MOCK_KESTREL_ORG), headline: 'H', dateline: ' FAIRHAVEN \u2014 ' }, MOCK_KESTREL_ORG, 2)
    expect(Object.keys(body).sort()).toEqual([
      'bodyHtml', 'contact', 'dateline', 'documentMediaId', 'headline', 'imageMediaIds', 'images',
      'orgPersonaId', 'version',
    ])
    expect(body.contact?.name).toBe('Dana Whitfield')
    expect(body.dateline).toBe('FAIRHAVEN \u2014')
    expect(body.version).toBe(2)
  })

  it('a nameless contact is not sent', () => {
    const fields = {
      ...blankFields(MOCK_HARBOR_ORG),
      headline: 'H',
      contactOverride: { name: '', title: null, phone: '555', email: null },
    }
    expect(toWriteRequest(fields, MOCK_HARBOR_ORG, 0).contact).toBeNull()
  })

  it('round-trips a release into fields; a contact equal to the org default follows the org', () => {
    const release = {
      ...MOCK_RETURNED_RELEASE_AUTHOR,
      orgPersonaId: MOCK_KESTREL_ORG.personaId,
      payload: {
        ...MOCK_RETURNED_RELEASE_AUTHOR.payload,
        contact: MOCK_KESTREL_ORG.letterhead.defaultContact,
      },
    }
    const fields = fieldsFromRelease(release, MOCK_KESTREL_ORG)
    expect(fields.contactOverride).toBeNull()
    expect(fields.headline).toBe(release.headline)
  })

  it('describes what differs from the server copy (the 409 prompt)', () => {
    const mine = fieldsFromRelease(MOCK_RETURNED_RELEASE_AUTHOR, MOCK_HARBOR_ORG)
    expect(describeChanges(mine, MOCK_RETURNED_RELEASE_AUTHOR, MOCK_HARBOR_ORG)).toEqual([])
    const changed = describeChanges(
      { ...mine, headline: 'Mine', bodyHtml: '<p>x</p>' },
      MOCK_RETURNED_RELEASE_AUTHOR,
      MOCK_HARBOR_ORG,
    )
    expect(changed).toEqual(['headline', 'body'])
  })

  describe('images in the 409 comparison', () => {
    const release = MOCK_RETURNED_RELEASE_AUTHOR
    const base = fieldsFromRelease(release, MOCK_HARBOR_ORG)
    const image = (mediaId: string, alt: string) => ({
      mediaId, alt, url: `/mock-media/${mediaId}`, width: 1, height: 1,
    })
    const theirs = {
      ...release,
      media: [image('a', 'Map north'), image('b', '')].map(i => ({
        id: i.mediaId, kind: 'image' as const, url: i.url, width: 1, height: 1, alt: i.alt,
        role: 'inline' as const, posterUrl: null, contentType: 'image/jpeg', durationSec: null, caption: null,
      })),
    }
    const differs = (...images: ReturnType<typeof image>[]) =>
      describeChanges({ ...base, images }, theirs, MOCK_HARBOR_ORG)

    it.each([
      ['the server order', [image('a', 'Map north'), image('b', '')]],
      ['another order', [image('b', ''), image('a', 'Map north')]],
      ['tags and padding the server strips', [image('a', ' Map <b>north</b> '), image('b', '')]],
      ['a cleared description', [image('a', ''), image('b', '')]],
    ])('is no change: %s', (_name, images) => {
      expect(differs(...images)).toEqual([])
    })

    it.each([
      ['a rewritten description', [image('a', 'Map south'), image('b', '')]],
      ['a description they lack', [image('a', 'Map north'), image('b', 'Shelter')]],
      ['an image added', [image('a', 'Map north'), image('b', ''), image('c', '')]],
      ['an image removed', [image('a', 'Map north')]],
      ['an image swapped', [image('a', 'Map north'), image('c', '')]],
    ])('is a change: %s', (_name, images) => {
      expect(differs(...images)).toEqual(['images'])
    })
  })

  it('S-1: an explicit "no contact" survives a reload instead of coming back as the org default', () => {
    const cleared = { ...blankFields(MOCK_KESTREL_ORG), headline: 'H', contactOverride: NO_CONTACT }
    expect(toWriteRequest(cleared, MOCK_KESTREL_ORG, 0).contact).toBeNull()
    const saved = {
      ...MOCK_RETURNED_RELEASE_AUTHOR,
      orgPersonaId: MOCK_KESTREL_ORG.personaId,
      payload: { ...MOCK_RETURNED_RELEASE_AUTHOR.payload, contact: null },
    }
    expect(fieldsFromRelease(saved, MOCK_KESTREL_ORG).contactOverride).toBe(NO_CONTACT)
    // An org with no default: null contact is simply "follow the org" (nothing to follow).
    expect(fieldsFromRelease(saved, MOCK_HARBOR_ORG).contactOverride).toBeNull()
  })

  it('small formatters', () => {
    expect(formatBytes(500)).toBe('500 B')
    expect(formatBytes(184320)).toBe('184 KB')
    expect(formatBytes(2_500_000)).toBe('2.5 MB')
    expect(monogramOf('Kestrel County EM')).toBe('KC')
    expect(monogramOf('')).toBe('?')
    expect(bodyPreview('<p>Hello <strong>there</strong></p>')).toBe('Hello there')
    expect(bodyPreview('<p>' + 'x'.repeat(300) + '</p>', 20)).toHaveLength(20)
  })
})
