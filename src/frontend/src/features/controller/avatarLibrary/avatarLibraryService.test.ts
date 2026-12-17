/**
 * features/controller/avatarLibrary/avatarLibraryService.test.ts
 * The avatar-library seam through the REAL mock adapter (persona-management story 05, #57): the
 * list mirrors the server (type then label, every type present, counts), every manifest row has
 * its generated SVG on disk (the mock can never drift from the art), and `copy` mirrors the
 * server (a NEW exercise media asset each time, registered so a persona create/patch accepts it;
 * an unknown id is the words "no longer in the library").
 */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { MediaUploadError, getMockMediaAsset, resetMockMediaRegistry } from '@/core/media'
import {
  AVATAR_LIBRARY_ERROR_TEXT,
  copyAvatarToExercise,
  listAvatarLibrary,
} from './avatarLibraryService'
import { AVATAR_LIBRARY_MANIFEST } from './avatarLibraryManifest.generated'

beforeEach(() => resetMockMediaRegistry())

describe('list (mock parity)', () => {
  it('serves the generated catalogue: 8/6/6 people and 5/5/4/5 org marks, ordered by type then label', async () => {
    const items = await listAvatarLibrary()
    const counts: Record<string, number> = {}
    for (const item of items) counts[item.personaType] = (counts[item.personaType] ?? 0) + 1
    expect(counts).toEqual({
      agency: 5,
      'bad-actor': 6,
      business: 5,
      citizen: 8,
      influencer: 6,
      'news-outlet': 5,
      'weather-scientific': 4,
    })
    const sorted = [...items].sort((a, b) =>
      a.personaType === b.personaType
        ? a.label.localeCompare(b.label)
        : a.personaType.localeCompare(b.personaType))
    expect(items.map(item => item.id)).toEqual(sorted.map(item => item.id))
  })

  it('has `{type}/{slug}` ids with lower-case slugs, a label, and a same-origin image url', async () => {
    for (const item of await listAvatarLibrary()) {
      expect(item.id).toMatch(/^[a-z-]+\/[a-z0-9-]{1,64}$/)
      expect(item.id.startsWith(`${item.personaType}/`)).toBe(true)
      expect(item.label.length).toBeGreaterThan(0)
      expect(item.url).toBe(`/mock-media/avatar-library/${item.id}.svg`)
    }
  })

  it('has a generated SVG on disk for every row (the manifest cannot drift from the art)', () => {
    for (const row of AVATAR_LIBRARY_MANIFEST) {
      const path = resolve(process.cwd(), 'public/mock-media/avatar-library', row.personaType, row.file)
      expect(existsSync(path), path).toBe(true)
    }
  })
})

describe('copy (mock parity)', () => {
  it('answers a new image asset, registered in the mock media registry', async () => {
    const asset = await copyAvatarToExercise('citizen/citizen-curly-teal')
    expect(asset).toMatchObject({
      kind: 'image',
      url: '/mock-media/avatar-library/citizen/citizen-curly-teal.svg',
    })
    expect(asset.id).toMatch(/^mock-media-/)
    expect(getMockMediaAsset(asset.id)?.kind).toBe('image')
  })

  it('makes a separate asset on every copy', async () => {
    const first = await copyAvatarToExercise('agency/agency-shield-cross-navy')
    const second = await copyAvatarToExercise('agency/agency-shield-cross-navy')
    expect(first.id).not.toBe(second.id)
  })

  it('says an unknown item is no longer in the library (404), as words', async () => {
    const failure = await copyAvatarToExercise('citizen/not-a-real-one').catch((e: unknown) => e)
    expect(failure).toBeInstanceOf(MediaUploadError)
    expect((failure as MediaUploadError).message).toBe(AVATAR_LIBRARY_ERROR_TEXT.notFound)
    expect((failure as MediaUploadError).status).toBe(404)
  })

  it('refuses a malformed id without calling out', async () => {
    await expect(copyAvatarToExercise('no-slash')).rejects.toBeInstanceOf(MediaUploadError)
    await expect(copyAvatarToExercise('a/b/c')).rejects.toBeInstanceOf(MediaUploadError)
  })
})
