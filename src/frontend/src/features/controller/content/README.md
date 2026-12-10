# features/controller/content: Channel content (staff authoring and publish seam)

Channels-foundation story 17 (#713, FC-8). STAFF world (COBRA components, FontAwesome, MUI 9 `sx`
only). One place for a controller to author, schedule, publish, correct and retract channel content.
Kind-specific editors plug in; this folder owns everything around them.

## Where things are

| File | Role |
|---|---|
| `ContentAuthoringRoute.tsx` | Route component (`CONTENT_AUTHORING_ROUTE` in `routeMeta.ts`, `/staff/content`). The staff route registry mounts it (orchestrator-owned). `?preview={id}` opens a preview. |
| `ContentAuthoringShell.tsx` | List + editor views, New group, read-only gating, outcome line. |
| `ContentList.tsx`, `ContentStatusChip.tsx` | Filterable list; status as text + icon + colour. Polls for live sync. |
| `ContentEditorView.tsx`, `useDraftEditor.ts` | Editor wrapper: autosave, 409 conflict, validation, actions. |
| `Publish/Schedule/Revise/RetractDialog.tsx` | One explicit confirmation each; retract of a published item is type-to-confirm. |
| `ParticipantContentPreview.tsx` | PARTICIPANT-world render of `/preview` (no COBRA, no MUI); `ContentPreviewPane.tsx` is its staff frame. |
| `contentService.ts`, `contentMock.ts` | Live axios service and in-memory mock server (until story 07 is live). |
| `contentInjectSeam.ts`, `ContentInjectLine.tsx` | Story 16 seam and the run-sheet `content` row line. |

## Registering an editor (what a channel story does)

```tsx
import { registerContentKindEditor, type ContentKindEditorProps } from '@/features/controller/content'

function ArticleEditor({ draft, onChange, onPayloadChange, readOnly, validation }: ContentKindEditorProps) {
  // Controlled: render from `draft`, report edits with `onChange` / `onPayloadChange`.
  // Staff chrome only (COBRA + FontAwesome). Omit mutating controls when `readOnly` (absent, not disabled).
}

registerContentKindEditor('article', ArticleEditor)                       // once, at module top level
registerContentKindEditor('weather_product', WeatherEditor, { ownsDeliveryOptions: true })
```

- One editor per kind; a different component for the same kind throws, the same one is a no-op.
- The shell owns outlet, featured rank, background tag, autosave, version conflicts, validation
  display, publish / schedule / revise / retract and the participant preview. The editor owns the
  kind's own fields only.
- `ownsDeliveryOptions: true` hides the generic "Raise alert / Post from @outlet" block; the kind's
  own `delivery` payload is used (FC-7a).
- A kind with no editor shows a disabled "No editor for this kind" row, never a crash.
- A published item is never autosaved: edits are held locally and sent by the Revise dialog (`mode: 'revise'`).

## Story 16 (content injects)

"Add to inject queue" is absent until story 16 calls `registerContentInjectAttach(handler)` once
(`contentInjectSeam.ts`). The run-sheet row already renders `ContentInjectLine` for a `content`
inject carrying a `contentItemId`.

## Rules worth knowing

- Read-only roles (`useCanControl()` false) get the list and preview and no mutating control.
- Scenario time with a wall-clock pair in the staff UI; participants see scenario time only.
- The preview is participant world: `previewTwoWorlds.test.ts` scans it for COBRA / MUI imports.
- Tests: `ContentAuthoringShell.test.tsx` (includes a test-only editor proving the slot),
  `ContentInjectLine.test.tsx`, `previewTwoWorlds.test.ts`.
