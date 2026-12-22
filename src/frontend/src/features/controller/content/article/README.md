# article: the article kind editor (news-network story 17, #734)

STAFF world (COBRA components, FontAwesome, MUI 9 `sx`). Registers `ArticleEditor` for the `article`
kind in the authoring shell's editor slot (`../README.md` has the contract). The only line outside
this folder is the import in `../editors.ts`.

## Files

| File | Role |
|---|---|
| `registerArticleEditor.ts` | `registerContentKindEditor('article', ArticleEditor, { isReadyToPublish, suggestAlert })` |
| `ArticleEditor.tsx`, `articleFormLoader.ts` | The REGISTERED component: a tiny `React.lazy` + `Suspense` stub ('Loading editor' status) inside a load-failure boundary. Imports no Tiptap. |
| `figureInsert.ts` | Where a body figure goes: always a block boundary, never through a paragraph or caption. |
| `ArticleForm.tsx` | The form (lazy chunk). Mounted with `key={draftEpoch}`, so a wholesale draft replacement re-initialises everything it holds. |
| `BodyEditor.tsx` | Tiptap body editor + labelled `role="toolbar"` (roving focus) + link panel. |
| `bodySchema.ts` | The Tiptap schema restricted to the server's `article-rich` allowlist; the client gate. |
| `MediaInserter.tsx` | Hero + inline figures: console upload client or media library; alt text. |
| `BreakingField.tsx` | "Breaking banner text" (empty = none). |
| `articleModel.ts` | Pure: payload read/write, plain-text rules, readiness. |
| `articleTestSetup.ts`, `articleTestKit.tsx` | Test-only: jsdom polyfills for ProseMirror; a host that plays the shell's slot. |

## Field to write-body mapping (server names)

kicker, headline, dek, category, bylineName (`bylinePersonaId` is kept, with a Clear button), heroMediaId,
media[] (`role: hero | inline`, `alt`), bodyHtml are write-body fields. `payload` is
`{ breaking: { text } | null, dateline: { place, agency? } | null, slugCode? }`; `storyType` (story 18)
is kept when present and never shown. Server source: `src/Pulse.WebApi/Features/News/`.

## Rules worth knowing

- The Tiptap schema is the client gate, the server sanitizer the authority. Allowed: p, br, strong, em,
  h2, h3, ul, ol, li, blockquote (optional `pull-quote`) with a trailing cite, figure[data-media-id] with
  figcaption, a[href] (http, https, mailto, `/path`; no target / rel / class), `<pulse-post data-id>`.
  Everything else is dropped on load and on paste. Author HTML is never put in an HTML sink.
- Media ids and post ids in the body are `[A-Za-z0-9_-]{1,64}` on the client (mock ids are not GUIDs); the
  server requires GUIDs and strips the rest.
- The toolbar is ONE tab stop with roving focus (Left / Right / Home / End). Buttons act without taking
  focus from the toolbar; Ctrl+K in the body opens the link panel.
- Read-only (retracted, no write access, conflict, dialog open): inputs read-only, select disabled,
  no toolbar, no upload / remove / clear controls.
- The Engine-draft flag and banner belong to the shell; editing never touches `origin`.

## Not built (this pass)

- Story templates (story 18). Beat asset picker (disabled, "Coming with E9"). Pulse post embed PICKER (needs an
  in-exercise staff post search; the node itself round-trips). Mobile-width preview toggle and preview
  re-skin: the shell owns preview, and it ignores `payload` and (in revise mode) shows the server state.
- Byline persona picker (a persona-linked byline is kept and can be cleared, not chosen).

## Bundle

`/staff/content` is statically imported by the staff route registry (and so is in the main bundle), so
only the stub, `registerArticleEditor.ts` and `articleModel.ts` (no Tiptap) are eager; `ArticleForm`
(Tiptap, ProseMirror, the media inserter) is its own chunk, fetched the first time an article opens.
Measured with `vite build`: main chunk 2,733.55 kB (822 kB gzip) with a static import, 2,302.47 kB
(686 kB gzip) lazy; `ArticleForm` chunk 428 kB (136 kB gzip), the only chunk containing ProseMirror.
`normalizeBodyHtml` needs Tiptap, so it is tests-only and never on the eager path.

## Opening an article is not an edit

The shell treats every `onChange` as an edit. The body editor therefore reports HTML only when it
differs from the last HTML it reported, seeded with the loaded body in normalized form, and
`setEditable(..., false)` never emits. A loaded body that is not normalized (`<b>`, a bare `<li>`) is left
alone on open; the first real edit emits the whole normalized body. What a body from the Engine (or any
non-editor source) can lose on that first edit: anything outside the allowlist (h1/h4, tables, images,
div/span wrappers, style and class attributes, link target/rel, ids that are not `[A-Za-z0-9_-]{1,64}`),
and bare text or `<li>` text gets wrapped in `<p>`. The server sanitizer would strip the same things.

## Follow-ups and server-contract questions

- Shell follow-up: the AC labels "Visible correction (editor's note)" and "Quiet rewrite (only 'Updated'
  changes)" are not what the shell's Revise dialog says (`REVISE_CHOICES`: Update, Correction, Quiet
  rewrite). The help here uses the dialog's own words; the dialog's labels are the shell's to change.
- Server-contract question: payload strings strip U+200D (zero-width joiner), as the server refuses it.
  That also breaks some emoji sequences and Persian/Indic names. Mirrored on purpose; worth asking
  whether the server should allow it.
- A body with a figure whose `data-media-id` has no `media[]` entry (and the reverse) is flagged in the
  media section with a one-click fix; Undo of a Remove can bring a figure back without its entry.
- Pending media (uploaded, no alt yet) is local to the inserter and is lost on reload by design: the
  server refuses every save while any entry lacks alt.

## StrictMode, destroyed editors and error containment

- `main.tsx` mounts the app in `<StrictMode>`: every effect runs twice and Tiptap destroys and
  re-creates its editor on a deferred timer. On a cold first open, an effect once ran against an
  already-destroyed editor (`reading 'cached'`) and the uncontained throw sent the controller to
  /login. Every effect in `BodyEditor` (seed, `setEditable`, `onEditorReady`) now returns early on
  `editor.isDestroyed` and re-runs for the live instance; `MediaInserter` and `figureInsert` refuse a
  destroyed editor; the last-emitted record is per editor instance. All article tests render under
  `<StrictMode>` (`renderArticle` in `articleTestKit.tsx`); `ArticleEditor.strictmode.test.tsx` holds
  the explicit cold-mount tests (the crash only shows on the first mount after the chunk arrives).
- Two boundaries, two jobs. (1) `ArticleEditor.tsx` handles ONLY a failed chunk load (offline, or a
  deploy replaced the hashed files): "Could not load the editor." and Retry, which re-creates the
  `React.lazy` (a rejected one stays rejected) and so re-runs the import. Each editor instance holds its
  OWN lazy; only a successfully loaded module is shared, so a later mount always retries a failed
  import. A browser may remember a failed `import()` of the same URL until reload, so after a second
  failed Retry the message adds "Reload the page" (no cache-busting hack). Focus moves to the message,
  then to the loading status / editor region after Retry. (2) The shell's
  `ContentEditorBoundary` (`../ContentEditorBoundary.tsx`) wraps the kind-editor slot: any throw from an
  editor shows "The editor failed. Your changes up to that point are kept." with Retry (remount from the shell's
  draft) while status, Publish, Schedule, Retract, Restore and Back stay usable. An unmounted editor
  cannot send new edits; the error is logged once with `console.error`. Errors that are not load
  failures pass through (1) to (2).
- Media: an asset waits as PENDING (alt required) and only one may wait; alt is judged by the shell's
  `effectiveAlt` (sanitized then trimmed), so `<b></b>` is empty.
