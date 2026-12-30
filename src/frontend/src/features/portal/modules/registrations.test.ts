/**
 * The portal's module wiring (orchestrator-owned `modules/index.ts`): importing the
 * Portal channel's code registers every merged module story in the app registry, with
 * its real component. A module whose `register.ts` is not imported never reaches the page.
 */
import { describe, expect, it, vi } from 'vitest'
import '../index'
import { getRegisteredChannels } from '@/features/channels/routing'
import { listPortalModules } from '../layout'
import { PressLatestModule } from './pressLatest'
import { SocialStreamModule, TrendingModule } from './socialStream'
import { TopStoriesModule } from './topStories'
import { WeatherModule } from './weather'

vi.mock('@/core/services/api', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }))

describe('portal module registrations', () => {
  it('loading the Portal channel registers each merged module with its own component', async () => {
    await getRegisteredChannels().find(channel => channel.id === 'portal')?.preload?.()

    const byId = new Map(listPortalModules().map(m => [m.id, m.Component]))
    expect([...byId.keys()].sort()).toEqual([
      'pressLatest',
      'socialStream',
      'topStories',
      'trending',
      'weather',
    ])
    expect(byId.get('topStories')).toBe(TopStoriesModule)
    expect(byId.get('socialStream')).toBe(SocialStreamModule)
    expect(byId.get('trending')).toBe(TrendingModule)
    expect(byId.get('pressLatest')).toBe(PressLatestModule)
    expect(byId.get('weather')).toBe(WeatherModule)
  }, 60_000) // Loading the channel compiles it: slow on a loaded machine, so not the 10 s default.
})
