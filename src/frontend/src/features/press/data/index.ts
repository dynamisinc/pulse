/**
 * features/press/data — the press author data layer (press-room story 07, #743):
 * the API client, its typed errors, and the React Query hooks. Later press
 * stories add their hooks here (publish / schedule: 08; approvals: 10).
 */

export {
  createRelease,
  deleteRelease,
  fetchRelease,
  fetchReleaseOrgs,
  readReleaseAuthorDto,
  updateRelease,
  uploadPressDocument,
} from './pressApi'
export type { UploadPressDocumentOptions } from './pressApi'
export {
  DOCUMENT_REJECTION_TEXT,
  PressApiError,
  PressContractError,
  PressDocumentError,
  isSaveRejection,
  retryAfterMsOf,
  saveRejectionText,
  transientSaveText,
  ReleaseCommittedError,
  ReleaseCommitUnknownError,
  ReleaseConflictError,
  statusOf,
} from './pressErrors'
export type { DocumentRejection } from './pressErrors'
export { pressDraftsKey, pressOrgsKey, pressReleaseKey, pressRootKey } from './pressKeys'
export { dropDraft, refreshDrafts, settleDraft } from './draftCache'
export { useReleaseOrgs } from './useReleaseOrgs'
export type { ReleaseOrgsStatus, UseReleaseOrgsResult } from './useReleaseOrgs'
export { useDeleteRelease, useRelease, useSaveRelease } from './useRelease'
export type { SaveReleaseVariables } from './useRelease'
export { usePressDocumentUpload } from './usePressDocumentUpload'
export type { DocumentUploadState, UsePressDocumentUploadResult } from './usePressDocumentUpload'
export type { PressImageInput, ReleaseWriteBody } from './pressWriteBody'
