# article: the article kind editor (news-network story 17, #734)

STAFF world (COBRA components, FontAwesome, MUI 9 `sx`). Registers `ArticleEditor` for the `article`
kind in the authoring shell's editor slot (`../README.md` has the contract). The only line outside
this folder is the import in `../editors.ts`.

## Files

| File | Role |
|---|---|
| `registerArticleEditor.ts` | `registerContentKindEditor('article', ArticleEditor, { isReadyToPublish, suggestAlert })` |
| `ArticleEditor.tsx` | The form. Mounted with `key={draftEpoch}`, so a wholesale draft replacement re-initialises everything it holds. |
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
