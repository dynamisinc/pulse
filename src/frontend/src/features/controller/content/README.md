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
| `ScheduleFailureNotice.tsx`, `scheduleFailure.ts` | "Didn't publish" on a draft whose scheduled publish failed, in the list row and the editor: when it was due and why, in plain words. The due time is read from the prefix of the server's `lastError`, because the server clears `scheduledScenarioTime`. |
| `ContentEditorView.tsx`, `useDraftEditor.ts` | Editor wrapper: autosave, 409 conflict, validation, actions. |
| `Publish/Schedule/Revise/RetractDialog.tsx` | One explicit confirmation each; retract of a published item is type-to-confirm. |
| `ParticipantContentPreview.tsx` | PARTICIPANT-world render of `/preview` (no COBRA, no MUI); `ContentPreviewPane.tsx` is its staff frame. |
| `contentService.ts`, `contentMock.ts` | Live axios service and in-memory mock server (until story 07 is live). |
| `contentInjectSeam.ts`, `ContentInjectLine.tsx` | Story 16 seam and the run-sheet `content` row line. |

## Registering an editor (what a channel story does)

```tsx
import { registerContentKindEditor, type ContentKindEditorProps } from '@/features/controller/content'

function ArticleEditor({ draft, onChange, onPayloadChange, readOnly, validation, draftEpoch }: ContentKindEditorProps) {
  // Controlled: render from `draft`, report edits with `onChange` / `onPayloadChange`.
  // Staff chrome only (COBRA + FontAwesome). Omit mutating controls when `readOnly` (absent, not disabled).
}

registerContentKindEditor('article', ArticleEditor)                       // once, at module top level
registerContentKindEditor('weather_product', WeatherEditor, { ownsDeliveryOptions: true })
```

**Where the import goes.** Kind editors load on `/staff/content` through ONE file,
`editors.ts` in this folder (imported by `ContentAuthoringRoute`). Each channel story adds its own
`import '.../registerXEditor'` line there; nothing else in this folder names a channel.

### The editor props (`ContentKindEditorProps`)

| Prop | Meaning |
|---|---|
| `kind`, `mode` | The kind; `'create'` (not yet saved), `'edit'` (draft / scheduled, autosaved), `'revise'` (published: edits are held locally and sent only by the Revise dialog). |
| `draft` | The working copy, a COMPLETE write body (controlled). Always carries the current `version`. |
| `item` | The item as last read from the server, `null` while a new draft was never saved. |
| `outlet` | The draft's `StaffOutletDto` (name, handle, skin), `null` until outlets load. `useContentOutlets` is exported from the barrel. |
| `draftEpoch` | Changes ONLY when the shell replaces the draft wholesale (reload, adopt after publish / revise / feature, conflict overwrite), never for an ordinary change or a save's version advance. A rich-text editor re-initialises when it changes and treats every other `draft` change as the echo of its own edit. |
| `onChange(patch)`, `onPayloadChange(payload)` | Merge a change; marks the draft dirty and schedules the autosave. Calling `onChange(...)` then `onSave()` in one handler saves the new text. |
| `onSave()` | Saves now (joins the serialized save chain); never publishes. |
| `saveState` | `idle` / `dirty` / `saving` / `saved` / `error` / `conflict`. |
| `validation` | `{ messages }`: the server's refusal as a FLAT list of readable messages. **There are no field keys**: show them together near the top of the form; do not try to attach one to an input. |
| `readOnly` | True for a retracted item, a role without write access, and WHILE A VERSION CONFLICT IS OPEN. Render fields read-only and omit your own mutating controls. |
| `ownsDeliveryOptions` | Whether this kind registered `ownsDeliveryOptions`. |
| `newDraftStart?` | Only on a new draft opened from a link: `{ zone, settle(seed?) }`. `zone` is untrusted (check it against your own list, read after mount). Only the first `settle` counts; what `seed()` returns fills the draft without marking it changed, so opening the link saves nothing. Other editors ignore it. |

### Registration options (`RegisterContentKindEditorOptions`)

- `ownsDeliveryOptions?: boolean`: hides the generic "Raise alert / Post from @outlet" block and sends
  no `PublishOptions` on the call. The server then applies `PublishOptionsResolver` (first non-null
  wins): the call's options, else the options PERSISTED at schedule time, else the kind descriptor's
  reading of the payload `delivery` block. So **persisted schedule-time options outrank a payload
  edited later** (a note for the story-16 and weather owners).
- `suggestAlert?: (item) => { severity } | null`: pre-fills the alert severity as a suggestion only.
- `isReadyToPublish?: (draft) => { ready: boolean, message?: string }`: checked on the saved working
  copy before Publish or Schedule opens; when not ready the dialog does not open and `message` is shown.

### Rules

- One editor per kind; a different component for the same kind throws, the same one is a no-op.
- The shell owns outlet, featured rank, background tag, autosave, version conflicts, validation
  display, publish / schedule / revise / retract, the participant preview and leaving safely. The
  editor owns the kind's own fields only.
- A kind with NO editor still opens ("Manage"): the placeholder stands where the editor would be and
  Publish, Schedule, Unschedule, Retract, Restore, Delete and Feature all work. Only editing (Save,
  Revise, the draft fields) needs an editor.
- A published item is never autosaved: edits are held and sent by the Revise dialog. A revise whose
  only change is the background tag defaults to NOT moving the "Updated" time; a payload change does
  not (a payload can be participant-visible), though the controller may uncheck it on purpose.
- Publishing a SCHEDULED item defaults to keeping the options chosen at schedule time. The staff DTO
  does not expose them, so the label says it may raise an alert or post and that the screen cannot
  show which; "Replace them" is the way to be certain. **Server follow-up for the story owners: the
  staff DTO should expose the saved publish options.**
- While a publish / schedule / attach dialog is open the editor and shell fields are read-only and
  autosave is held, so the text on screen is the text that publishes. Publish, Schedule, Retract and
  Restore re-read the item first and say so when it changed or the action no longer applies.
- Leaving with unsaved or held text is blocked: `NavigationGuard.tsx` (a router blocker, only under a
  data router) plus a `beforeunload` warning. A blocked navigation saves first, else asks "Leave
  without saving?". The unmount flush is skipped with no session and reports a refusal through the
  notice callback.
- Feature / unfeature keep any held revise edit (they update only the item's rank and version).

## Story 16 (content injects)

"Add to inject queue" is absent until story 16 calls `registerContentInjectAttach(handler)` once
(`contentInjectSeam.ts`). The run-sheet row already renders `ContentInjectLine` for a `content`
inject carrying a `contentItemId`.

## Rules worth knowing

- Read-only roles (`useCanWriteChannelContent()` false) get the list and preview and no mutating control.
- Scenario time with a wall-clock pair in the staff UI; participants see scenario time only.
- The preview is participant world: `previewTwoWorlds.test.ts` scans it for COBRA / MUI imports.
- Tests: `ContentAuthoringShell.test.tsx` and `ContentEditorView.test.tsx` (a test-only editor proves the
  slot and the props contract), `useDraftEditor.test.tsx`, `ContentDialogs.test.tsx`,
  `ParticipantContentPreview.test.tsx`, `previewTwoWorlds.test.ts`, `ContentInjectLine.test.tsx`, and
  pure units for `publishOptions`, `zonedTime` (DST gap and ambiguous hour), `draftModel`, `contentService`.

## Known limits

- The list polls every 4 s (no push) and asks for the newest 200 rows; a full page shows a note.
- The wall time beside a scheduled scenario time is an ESTIMATE ("about"): a pause or time jump moves it.
- Unschedule does not clear the delivery options persisted at schedule time on the server; the staff
  DTO does not expose them, so the dialogs say so and a draft publish always sends explicit options.
- Validation messages carry no field keys (the API returns a flat list).
- The in-memory mock does not simulate sanitization (the preview sanitizes regardless) or persisted options.
- The preview ignores `payload`, so a weather product previews as a near-empty article and there is
  no per-kind preview slot; in revise mode it shows the server state, not the pending revision.
- `AttachToInjectDialog` is built ahead of story 16: unreachable until `registerContentInjectAttach`
  is called, and not tested end to end.
- The dev mock store is not exercise-scoped and does not model saved publish options or the held
  state (mock builds only).
