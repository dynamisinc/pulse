/**
 * features/press/approval/approvalPath.ts
 * The approval pages' addresses (press-room story 10). `approvals` is a static segment, so it
 * outranks an org newsroom slug in the press route table.
 */

export const APPROVALS_PATH = '/press/approvals'

export function approvalPath(releaseId: string): string {
  return `${APPROVALS_PATH}/${encodeURIComponent(releaseId)}`
}
