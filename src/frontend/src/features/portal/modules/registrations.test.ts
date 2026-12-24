/**
 * The portal's module wiring (orchestrator-owned `modules/index.ts`): importing the
 * Portal channel registers every merged module story in the app registry, with its
 * real component. A module whose `register.ts` is not imported never reaches the page.
 */
import { describe, expect, it, vi } from 'vitest'
import '../index'
import { listPortalModules } from '../layout'
import { PressLatestModule } from './pressLatest'
import { SocialStreamModule, TrendingModule } from './socialStream'
import { TopStoriesModule } from './topStories'
import { WeatherModule } from './weather'

vi.mock('@/core/services/api', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }))

describe('portal module registrations', () => {
  it('importing the Portal channel registers each merged module with its own component', () => {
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
  })
})
