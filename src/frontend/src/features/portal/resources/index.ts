/**
 * features/portal/resources — the Resources shelf (exercise-portal story 15,
 * #779). Story 17 mounts `ResourcesPage` and places `ResourcesLink`; see
 * README.md.
 */

export { ResourcesPage } from './ResourcesPage'
export { ResourcesLink, type ResourcesLinkProps } from './ResourcesLink'
export { useResources, useResource } from './useResources'
export type { ResourceReadStatus, UseResourceResult, UseResourcesResult } from './useResources'
export { RESOURCES_PATH, resourcePath } from './paths'
