/* eslint-disable react-refresh/only-export-components -- test-only fixtures, not app code */
/**
 * TEST-ONLY fixture modules for the portal mount (story 17). `registerFixtureModules` registers
 * one stub per PC-1 module id in the APP registry through `registerPortalModule`, the seam
 * modules 09-12 use, each drawn through `ModuleFrame` with one content link. Never import from
 * app code.
 */
import type { PortalModuleId } from '../../contract'
import { ModuleFrame } from '../ModuleFrame'
import { ModuleLink } from '../ModuleLink'
import { registerPortalModule } from '../registry'
import type { PortalModuleProps, PortalModuleRegistration } from '../types'

export const FIXTURE_TITLES: Readonly<Record<PortalModuleId, string>> = {
  topStories: 'Top Stories',
  socialStream: 'Latest from Pulse',
  trending: 'Trending',
  pressLatest: 'Official Releases',
  weather: 'Weather',
}

function FixtureModule({ moduleId }: PortalModuleProps) {
  return (
    <ModuleFrame moduleId={moduleId} title={FIXTURE_TITLES[moduleId]} status="ready">
      <ModuleLink moduleId={moduleId} to="/news/newsline-7/story">
        {`${FIXTURE_TITLES[moduleId]} item`}
      </ModuleLink>
    </ModuleFrame>
  )
}

const Component = FixtureModule

const REGISTRATIONS: readonly PortalModuleRegistration[] = [
  { id: 'topStories', channelId: 'news', region: 'lead', order: 0, Component },
  { id: 'socialStream', channelId: 'social', region: 'rail', order: 1, Component },
  { id: 'trending', channelId: 'social', region: 'rail', order: 2, Component },
  { id: 'pressLatest', channelId: 'press', region: 'lead', order: 3, Component },
  { id: 'weather', channelId: 'weather', region: 'rail', order: 4, Component },
]

export function registerFixtureModules(): void {
  REGISTRATIONS.forEach(registerPortalModule)
}
