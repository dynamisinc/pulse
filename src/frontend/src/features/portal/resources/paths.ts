/**
 * features/portal/resources/paths.ts — the shelf's host-relative routes (PC-4).
 */

export const RESOURCES_PATH = '/portal/resources'

export const resourcePath = (id: string): string => `${RESOURCES_PATH}/${encodeURIComponent(id)}`
