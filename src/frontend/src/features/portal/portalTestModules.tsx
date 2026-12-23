/* eslint-disable react-refresh/only-export-components -- test-only fixtures, not app code */
/**
 * TEST-ONLY fixture modules for the portal mount (story 17). Registers one stub per PC-1 module
 * id in the APP registry through `registerPortalModule`, the seam modules 09-12 use, each drawn
 * through `ModuleFrame` with one content link. Never import from app code.
 */
import { PORTAL_MODULE_CHANNELS, PORTAL_MODULE_IDS, type PortalModuleId } from './contract'
import { ModuleFrame, ModuleLink, registerPortalModule, type PortalModuleProps } from './layout'
import type { PortalModuleRegistration } from './layout'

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

export function registerFixtureModules(): void {
  PORTAL_MODULE_IDS.forEach((id, index) => {
    registerPortalModule({
      id,
      channelId: PORTAL_MODULE_CHANNELS[id],
      region: id === 'topStories' || id === 'pressLatest' ? 'lead' : 'rail',
      order: index,
      Component: FixtureModule,
    } as PortalModuleRegistration)
  })
}
