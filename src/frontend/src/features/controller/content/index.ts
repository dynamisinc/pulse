/**
 * features/controller/content — public barrel (STAFF world; channels-foundation story 17, #713).
 *
 * The staff authoring and publish seam ("Channel content"). Channels import ONLY
 * `registerContentKindEditor` (+ its prop types) from here, as a side effect of their own import:
 * see `README.md`. The route registry imports `ContentAuthoringRoute` and
 * `CONTENT_AUTHORING_ROUTE`.
 */

// ORDER MATTERS: the editor registry is evaluated BEFORE the route, because the route imports
// `./editors`, which imports channel editor modules that call `registerContentKindEditor` (from
// this
// barrel) at their top level. Re-exports evaluate in this order, so the registry must come first.
export { registerContentKindEditor } from './kindEditors'
export type {
  ContentEditableFields,
  ContentEditorMode,
  ContentReadiness,
  ContentKindEditorComponent,
  ContentKindEditorProps,
  ContentSaveState,
  ContentValidation,
  RegisterContentKindEditorOptions,
} from './kindEditors'

export { ContentAuthoringRoute } from './ContentAuthoringRoute'
export { ContentAuthoringShell } from './ContentAuthoringShell'
export type { ContentAuthoringShellProps } from './ContentAuthoringShell'
export { CONTENT_AUTHORING_ROUTE } from './routeMeta'

export { useContentOutlets } from './useContentData'
export type { StaffOutletDto } from './types'

// Story 16's one wiring call (the "Add to inject queue" control stays absent until it is made).
export { registerContentInjectAttach } from './contentInjectSeam'
export type { AttachContentToInjectInput, ContentInjectAttachHandler } from './contentInjectSeam'

// The run sheet's `content` row line (rendered by `RunSheetRow`).
export { ContentInjectLine } from './ContentInjectLine'
export { contentItemIdOf } from './contentItemId'
