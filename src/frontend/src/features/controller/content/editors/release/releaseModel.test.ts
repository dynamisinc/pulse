/**
 * Pure tests for the release editor's model (press-room story 13): payload round trip, the keys it
 * must keep, the input path, readiness and the newsroom lookup.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { blankDraft } from '../../draftModel'
import type { StaffOutletDto } from '../../types'
import {
  MESSAGES,
  deriveInputPath,
  formatBytes,
  readPayload,
  releaseReadiness,
  writePayload,
} from './releaseModel'
import {
  existingNewsroom,
  guidSqlSortKey,
  hasDisabledNewsroom,
  newsroomFor,
  setKnownOutlets,
} from './releaseOutlets'

const empty = readPayload({})
const WIRE = {
  id: 'w1', channelId: 'press', slug: 'wire-room', parentOutletId: null, pairedPersonaId: null,
  enabled: true, sortOrder: 0,
} as unknown as StaffOutletDto
const NEWSROOM = {
  ...WIRE, id: 'o1', slug: 'p1-room', parentOutletId: 'w1', pairedPersonaId: 'p1',
} as unknown as StaffOutletDto

describe('releaseModel', () => {
  afterEach(() => setKnownOutlets(null))

  it('reads an unreadable payload as empty', () => {
    expect(empty.orgPersonaId).toBe('')
    expect(empty.document).toBeNull()
    expect(readPayload({ contact: 'x', document: [] }).contact.name).toBe('')
  })

  it('writes a contact only once it has a name, and keeps keys it does not own', () => {
    const base = { boilerplate: 'About us', crossPost: { text: 'hi' }, approval: { required: true } }
    const held = writePayload(base, { ...empty, orgPersonaId: 'p1', contact: { ...empty.contact, phone: '555' } }, '')
    expect(held.contact).toBeNull()
    expect(held.boilerplate).toBe('About us')
    expect(held.crossPost).toEqual({ text: 'hi' })
    expect(held.approval).toEqual({ required: true })
    const named = writePayload(base, { ...empty, orgPersonaId: 'p1', contact: { ...empty.contact, name: 'Pat', phone: '555' } }, '')
    expect(named.contact).toEqual({ name: 'Pat', phone: '555' })
  })

  it('writes the dateline as null when blank and round-trips a document', () => {
    const doc = { mediaId: 'm1', fileName: 'a.pdf', sizeBytes: 10 }
    const written = writePayload({}, { ...empty, orgPersonaId: 'p1', dateline: '  ', document: doc }, '<p>x</p>')
    expect(written.dateline).toBeNull()
    expect(readPayload(written).document).toEqual(doc)
    expect(written.inputPath).toBe('both')
  })

  it('derives the input path from the PDF and the body', () => {
    expect(deriveInputPath(false, '<p>text</p>')).toBe('rich')
    expect(deriveInputPath(true, '')).toBe('attachment')
    expect(deriveInputPath(true, '<p>text</p>')).toBe('both')
  })

  it('is ready with a headline and an org filed under an outlet (headline only is allowed)', () => {
    const draft = { ...blankDraft('release', 'o1'), headline: 'Boil water notice', payload: { orgPersonaId: 'p1' } }
    setKnownOutlets([WIRE, NEWSROOM])
    expect(releaseReadiness(draft)).toEqual({ ready: true })
    expect(releaseReadiness({ ...draft, headline: ' ' }).message).toContain(MESSAGES.headline)
    expect(releaseReadiness({ ...draft, payload: {} }).message).toContain(MESSAGES.org)
    expect(releaseReadiness({ ...draft, outletId: '' }).message).toContain(MESSAGES.newsroom)
    setKnownOutlets(null)
    expect(releaseReadiness(draft).message).toContain(MESSAGES.loading)
  })

  it('formats sizes', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2048)).toBe('2.0 KB')
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB')
  })
})

describe('newsroomFor', () => {
  const outlet = (over: Partial<StaffOutletDto>): StaffOutletDto => ({
    id: 'x', channelId: 'press', slug: 's', name: 'n', tagline: null, parentOutletId: null,
    pairedPersonaId: null, logo: null, categories: [], skinKey: 'k', skinOverrides: null, homeRoute: '/',
    logoMediaId: null, enabled: true, sortOrder: 0, version: 1, ...over,
  })
  const wire = outlet({ id: 'wire', slug: 'wire-room' })

  it('finds the enabled child of The Wire Room paired with the org, never The Wire Room itself', () => {
    const room = outlet({ id: 'nr', parentOutletId: 'wire', pairedPersonaId: 'org1' })
    expect(newsroomFor([wire, room], 'org1')?.id).toBe('nr')
    expect(newsroomFor([wire], 'org1')).toBeUndefined()
    expect(newsroomFor([wire, { ...room, enabled: false }], 'org1')).toBeUndefined()
    expect(newsroomFor([wire, outlet({ id: 'other', parentOutletId: 'elsewhere', pairedPersonaId: 'org1' })], 'org1'))
      .toBeUndefined()
    expect(newsroomFor([wire, room], '')).toBeUndefined()
  })
})

describe('newsroom choice', () => {
  const room = (id: string, sortOrder: number, enabled = true) => ({
    ...NEWSROOM, id, sortOrder, enabled,
  }) as unknown as StaffOutletDto

  it('breaks a SortOrder tie in SQL Server\'s Guid order, not text order (S-2)', () => {
    const low = '00000000-0000-0000-0000-000000000002'
    const high = '99999999-0000-0000-0000-000000000001'
    // Text order would pick `low`; SQL orders by the LAST group first, so `high` (...0001) wins.
    expect(guidSqlSortKey(high) < guidSqlSortKey(low)).toBe(true)
    expect(newsroomFor([WIRE, room(low, 1), room(high, 1)], 'p1')?.id).toBe(high)
    expect(newsroomFor([WIRE, room(low, 0), room(high, 1)], 'p1')?.id).toBe(low)
  })

  it('reverses the little-endian groups 1-3 like SQL Server (checked on LocalDB)', () => {
    const tail = '0000-0000-000000000000'
    const before = (a: string, b: string) => guidSqlSortKey(a) < guidSqlSortKey(b)
    // Differ only in group 1.
    expect(before(`01000000-0000-${tail}`, `00000001-0000-${tail}`)).toBe(true)
    // Only in group 2.
    expect(before('00000000-0100-0000-0000-000000000000', '00000000-0001-0000-0000-000000000000'))
      .toBe(true)
    // Only in group 3.
    expect(before('00000000-0000-0100-0000-000000000000', '00000000-0000-0001-0000-000000000000'))
      .toBe(true)
    // Not a Guid: its lowercased text.
    expect(guidSqlSortKey('Mock-Room')).toBe('mock-room')
  })

  it('prefers an enabled newsroom over a switched-off one when finding an existing one', () => {
    const list = [WIRE, room('off', 0, false), room('on', 5)]
    expect(existingNewsroom(list, 'p1')?.id).toBe('on')
  })

  it('knows a switched-off newsroom, and finds an existing one of any state', () => {
    const off = [WIRE, room('x', 0, false)]
    expect(newsroomFor(off, 'p1')).toBeUndefined()
    expect(hasDisabledNewsroom(off, 'p1')).toBe(true)
    expect(existingNewsroom(off, 'p1')?.id).toBe('x')
    expect(hasDisabledNewsroom([WIRE, room('x', 0), room('y', 1, false)], 'p1')).toBe(false)
  })
})
