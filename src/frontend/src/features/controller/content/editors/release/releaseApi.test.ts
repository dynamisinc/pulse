/**
 * The release editor's LIVE (non-mock) API paths, with `api` mocked (press-room story 13, cold
 * review S-1): the PDF upload (multipart, status mapping, response shape) and the newsroom create
 * (request shape, response guard, slug retry on 409).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MOCK_OUTLETS } from '@/features/channels/mocks'
import type { StaffOutletDto } from '../../types'

const http = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }))
vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/services/api', () => ({ api: http }))

import { DOCUMENT_ERRORS, fetchReleaseDocument, uploadReleaseDocument } from './releaseDocument'
import { NEWSROOM_ERRORS, createNewsroom } from './releaseNewsroom'

beforeEach(() => {
  http.post.mockReset()
  http.get.mockReset()
})

const pdf = () => new File(['%PDF-1.7'], 'plan.pdf', { type: 'application/pdf' })
const failure = (status: number) => ({ response: { status } })

describe('uploadReleaseDocument (live)', () => {
  it('posts multipart to /media/documents and parses the asset', async () => {
    http.post.mockResolvedValue({
      data: { mediaId: 'm1', fileName: 'plan.pdf', sizeBytes: 8, url: 'https://x/plan.pdf' },
    })
    const asset = await uploadReleaseDocument(pdf())
    expect(asset.mediaId).toBe('m1')
    const [route, body, config] = http.post.mock.calls[0] ?? []
    expect(route).toBe('/media/documents')
    expect(body).toBeInstanceOf(FormData)
    expect((body as FormData).get('file')).toBeInstanceOf(File)
    expect(config).toMatchObject({ headers: { 'Content-Type': 'multipart/form-data' } })
  })

  it('maps statuses to fixed messages and fails closed on a bad body', async () => {
    const cases: [number, string][] = [
      [400, DOCUMENT_ERRORS.failed], [403, DOCUMENT_ERRORS.refused],
      [413, DOCUMENT_ERRORS.tooLarge],
      [415, DOCUMENT_ERRORS.unsupported], [422, DOCUMENT_ERRORS.scanned],
      [429, DOCUMENT_ERRORS.rateLimited], [500, DOCUMENT_ERRORS.failed],
    ]
    for (const [status, message] of cases) {
      http.post.mockRejectedValueOnce(failure(status))
      await expect(uploadReleaseDocument(pdf())).rejects.toThrow(message)
    }
    http.post.mockResolvedValueOnce({ data: { nope: true } })
    await expect(uploadReleaseDocument(pdf())).rejects.toThrow(DOCUMENT_ERRORS.failed)
  })

  it('fetches a download link by id, and null when it is not found', async () => {
    http.get.mockResolvedValueOnce({
      data: { mediaId: 'm1', fileName: 'a.pdf', sizeBytes: 1, url: 'u' },
    })
    expect((await fetchReleaseDocument('m1'))?.url).toBe('u')
    http.get.mockRejectedValueOnce(failure(404))
    expect(await fetchReleaseDocument('gone')).toBeNull()
  })
})

const press = MOCK_OUTLETS.find(outlet => outlet.channelId === 'press')
if (!press) throw new Error('no press mock outlet')
const WIRE: StaffOutletDto = {
  ...press, parentOutletId: null, logoMediaId: null, enabled: true, sortOrder: 0, version: 1,
}
const ORG = { id: 'persona-1', handle: '@Fairhaven_Power', displayName: 'Fairhaven Power' }

describe('createNewsroom (live)', () => {
  it('posts the provisioner shape and keeps the server\'s values', async () => {
    const created = { ...WIRE, id: 'new', slug: 'fairhaven-power', parentOutletId: WIRE.id,
      pairedPersonaId: ORG.id, sortOrder: 7, version: 3, enabled: false, logoMediaId: 'logo' }
    http.post.mockResolvedValue({ data: created })
    const room = await createNewsroom(ORG, [WIRE])
    expect(http.post).toHaveBeenCalledWith('/outlets', expect.objectContaining({
      channelId: 'press', slug: 'fairhaven-power', name: 'Fairhaven Power',
      parentOutletId: WIRE.id, pairedPersonaId: ORG.id, skinKey: WIRE.skinKey, enabled: true,
    }))
    expect(room).toMatchObject({ sortOrder: 7, version: 3, enabled: false, logoMediaId: 'logo' })
  })

  it('retries with the next suffix on a 409 slug conflict', async () => {
    http.post.mockRejectedValueOnce(failure(409))
    http.get.mockResolvedValueOnce({ data: [WIRE] })
    http.post.mockResolvedValueOnce({ data: { ...WIRE, id: 'new', slug: 'fairhaven-power-2' } })
    await createNewsroom(ORG, [WIRE])
    expect(http.post.mock.calls[1]?.[1]).toMatchObject({ slug: 'fairhaven-power-2' })
  })

  it('returns the org\'s existing newsroom on a 409 instead of creating a second (W-2)', async () => {
    const existing = { ...WIRE, id: 'there', slug: 'fairhaven-power', parentOutletId: WIRE.id,
      pairedPersonaId: ORG.id }
    http.post.mockRejectedValueOnce(failure(409))
    http.get.mockResolvedValueOnce({ data: [WIRE, existing] })
    const room = await createNewsroom(ORG, [WIRE])
    expect(room.id).toBe('there')
    expect(http.post).toHaveBeenCalledTimes(1)
  })

  it('ignores another org\'s newsroom and another channel\'s child, and retries with -2 (S-2)', async () => {
    const otherOrg = { ...WIRE, id: 'o1', slug: 'other', parentOutletId: WIRE.id,
      pairedPersonaId: 'someone-else' }
    const otherChannel = { ...WIRE, id: 'o2', slug: 'news-child', channelId: 'news' as const,
      parentOutletId: WIRE.id, pairedPersonaId: ORG.id }
    http.post.mockRejectedValueOnce(failure(409))
    http.get.mockResolvedValueOnce({ data: [WIRE, otherOrg, otherChannel] })
    http.post.mockResolvedValueOnce({ data: { ...WIRE, id: 'new', slug: 'fairhaven-power-2' } })
    const room = await createNewsroom(ORG, [WIRE])
    expect(room.id).toBe('new')
    expect(http.post.mock.calls[1]?.[1]).toMatchObject({ slug: 'fairhaven-power-2' })
  })

  it('stops when the re-read fails, and says so when the newsroom is switched off (S-1, S-4)', async () => {
    http.post.mockRejectedValueOnce(failure(409))
    http.get.mockRejectedValueOnce(failure(500))
    await expect(createNewsroom(ORG, [WIRE])).rejects.toThrow(NEWSROOM_ERRORS.failed)
    expect(http.post).toHaveBeenCalledTimes(1)
    http.post.mockRejectedValueOnce(failure(409))
    http.get.mockResolvedValueOnce({ data: [WIRE, { ...WIRE, id: 'off', slug: 'x',
      parentOutletId: WIRE.id, pairedPersonaId: ORG.id, enabled: false }] })
    await expect(createNewsroom(ORG, [WIRE])).rejects.toThrow(NEWSROOM_ERRORS.switchedOff)
  })

  it('does not take the reserved slug, and maps a role refusal', async () => {
    http.post.mockRejectedValueOnce(failure(403))
    await expect(createNewsroom({ ...ORG, handle: '@staff', displayName: 'Staff' }, [WIRE]))
      .rejects.toThrow(NEWSROOM_ERRORS.forbidden)
    expect(http.post.mock.calls[0]?.[1]).toMatchObject({ slug: 'staff-2' })
  })

  it('gives up after repeated conflicts, and rejects a response that is not an outlet', async () => {
    http.post.mockRejectedValue(failure(409))
    http.get.mockResolvedValue({ data: [WIRE] })
    await expect(createNewsroom(ORG, [WIRE])).rejects.toThrow(NEWSROOM_ERRORS.failed)
    expect(http.post).toHaveBeenCalledTimes(5)
    http.post.mockReset()
    http.post.mockResolvedValue({ data: { id: 1 } })
    await expect(createNewsroom(ORG, [WIRE])).rejects.toThrow(NEWSROOM_ERRORS.failed)
  })

  it('needs The Wire Room', async () => {
    await expect(createNewsroom(ORG, [])).rejects.toThrow(NEWSROOM_ERRORS.noWireRoom)
  })
})
