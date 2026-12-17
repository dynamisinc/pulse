# controller/personaEdit — persona profile edit + persona create (staff, COBRA)

Demo-polish story 21, frontend half (**PE-FE**; backend half PE-BE ships `PATCH /api/staff/personas/{id}`).
Lets a controller rename a persona and set its bio, location, verified mark, avatar and banner from the
console. **Handles are immutable** (the engine matches on them) and are shown read-only.

**World: STAFF.** COBRA components, dense, keyboard-first, FontAwesome only, MUI 9 `sx`-only. Nothing
participant-styled is imported (`personaEdit.worlds.test.ts` enforces it, both directions).

## What the console mounts

```tsx
import { PersonaEditButton } from '@/features/controller/personaEdit'

<PersonaContextPanel persona={activePersona} actionsSlot={<PersonaEditButton persona={activePersona} />} />
```

`PersonaEditButton` takes `{ persona: StaffPersona }` and is self-contained. It needs the console's providers
(`ExerciseContextProvider`, `ActivePersonaProvider`, React Query).

## Files

| File | Role |
|---|---|
| `PersonaEditButton.tsx` | The only export the route uses: button + dialog + "Saved" status; returns focus to itself. |
| `PersonaEditDialog.tsx` | The COBRA dialog (form; mounted only while open). Includes the story-33 **Imitates** select (unverified drafts only; options from `useStaffPersonas()`, never `PersonaPicker`). |
| `ImageChooser.tsx` | Avatar / banner: upload (`useMediaUpload`) or pick from the library; preview. |
| `VerifiedConfirmDialog.tsx` | Confirmation when Verified is turned on or off (SOC-052). |
| `DiscardChangesDialog.tsx` / `consoleChords.ts` | "Discard your changes?" on Esc; swallows the console's ⌘K. |
| `usePersonaEdit.ts` | The save flow: PATCH, then `invalidatePersonas()`, `selectPersona(updated)`, ONE `steering_action`. |
| `personaEditService.ts` | `patchPersona`, error mapping (400 text verbatim), response parser. |
| `personaEditMock.ts` | Mock adapter: the contract's exact 400 texts (incl. the `imitatesPersonaId` rules: self / unknown or other exercise / not verified / edited persona verified); **edits the mock persona directory**. |
| `personaEditForm.ts` / `textRules.ts` / `personaEditStyles.ts` | Pure: validation, the draft -> merge-patch diff, AA colours. |
| `libraryPicker.ts` | The ONE import seam to C1's `MediaLibraryPicker`. |
| `PersonaEditHarness.testUtils.tsx` | Test-only render harness. |

## Contract notes (PE-BE, after the Gate-1 fold)

- JSON merge-patch (RFC 7396), `Content-Type: application/merge-patch+json` (anything else is 415).
  Only **changed** fields are sent; `null` clears `bio` / `location` / `avatarMediaId` / `bannerMediaId`
  (never `""`); `imitatesPersonaId` (story 33, DF-49) is a persona id or `null` and is cleared when Verified is turned on; the persona is never echoed back; `{}` is valid but the dialog never sends it.
- The server's 400 sentence is shown to the controller **verbatim**; 401 / 403 / 404 / 415 / 5xx / network
  have their own staff copy.
- **Never truncate user text.** Lengths are counted in **UTF-16 units** — the server's `string.Length`, so an
  emoji counts 2 (256 emoji fill the bio) — and an over-long field shows its limit and blocks Save (a cut
  through a surrogate pair is a server 400). Control characters and bidi overrides are refused (the bio may
  hold line breaks and tabs); a display name needs a visible character by the **server's own rule**
  (`textRules.hasVisibleCharacter`: separators, controls, format, combining marks, surrogates, unassigned and
  the five blank filler glyphs); lookalike names are allowed (SOC-052).
- **The 200 body is the server's `FromPersona`.** `templateId` is `""` for every template-less persona (the
  whole seeded cast) and the optional strings are *omitted*; the parser validates only what the console relies
  on (`parseStaffPersonaResponse`). The staff DTO has **no media id / has-image flag**: a missing avatar URL
  means "none set" *or* "signing failed", so Remove is always offered and the copy never claims "none is set".
- **Dismissing:** a clean dialog closes on Esc / backdrop; with unsaved work the backdrop is ignored and Esc asks
  "Discard your changes?"; ⌘K / Ctrl+K is swallowed so the console palette cannot open behind the modal.
- Telemetry: the **console** emits `steering_action { action: 'persona_edit', fields }` (field **names**
  only), `target { persona, id }`, once per successful edit, in mock and live mode. The server emits none (DP-9).

## Mock vs live

`USE_MOCK_DATA` (`@/core/config/mockData`) is the one flip point. In mock mode the edit replaces the persona in
the mock directory (`SEEDED_PERSONAS`), so the staff picker, the participant feed's author lookup and the
active-persona panel all show it after `invalidatePersonas()`. `resetMockPersonaEdits()` restores the seeds.

## Persona create (#55: persona-management 03 + persona-operation 05)

Mid-exercise creation of a persona by a planner or controller. Same folder, same worlds rules
(`personaEdit.worlds.test.ts` covers the new files and the planner panel).

| File | Role |
|---|---|
| `PersonaCreateButton.tsx` | "New persona" button + dialog; gated by `useCanEditContent` (absent for an evaluator / no session). Mounted in the console's Ctrl+K search (`ControllerConsoleRoute`, `renderPersonaResults`, above the picker so it is one Tab from the search) and in Settings. |
| `PersonaCreateDialog.tsx` | COBRA dialog: display name, `@`-prefixed handle, type, audience size (defaults from the type until touched), Verified (no confirm dialog: part of a deliberate form), avatar via `ImageChooser creating`. Create is never disabled by an invalid form: it shows the problems and focuses the first. A 409 returns focus to Handle. |
| `personaCreateForm.ts` / `handleRule.ts` | Pure: the type -> kind/default-band table, draft + validation, the POST body; the handle rule (strip one `@`, 1-30 of `A-Za-z0-9_`). |
| `personaCreateService.ts` / `personaCreateMock.ts` | `POST /api/staff/personas` (JSON); 400/409 sentences verbatim, staff copy for the rest. The mock adds to `SEEDED_PERSONAS` (case-insensitive duplicate -> 409 `@{handle} is already used in this exercise.`). |
| `usePersonaCreate.ts` | On success: `invalidatePersonas()`, `selectPersona(created)` (console only), ONE `steering_action { action: 'persona_create' }` with target `{ persona, id }`. |

**Handle edit.** `StaffPersona.createdByStaff` (parsed tolerantly: only a literal `true`) makes the edit
dialog show the handle as an editable field; `handle` is sent in the merge-patch only when changed. The
server answers 409 "This handle can no longer change: the persona has already been used." once the
persona has been used (and always for a seeded persona); the sentence is shown verbatim. The mock
cannot see "used": it allows the edit for a staff-created persona and 409s a seeded one or a taken handle.

**Settings.** `planner/components/PersonasPanel.tsx` (section `personas` of `ExerciseSettingsPage`,
shown to planner/controller): list, filter, New persona, per-row Edit (the same dialogs). Neither dialog
needs the console's `ActivePersonaProvider` (`useOptionalActivePersona`).

## Persona templates (#53: persona-management 01)

Voice notes, backstory, templates, archive. Same folder, same worlds rules.

| File | Role |
|---|---|
| `PersonaCreateDialog.tsx` | Gains **Start from a template** (searchable select of ACTIVE library templates via `usePersonaLibrary`): pre-fills every field (`draftFromTemplate`) and sends `templateId`; plus optional Bio, **Voice notes**, **Backstory**. A snapshot: what the form holds is what is stored. |
| `PersonaEditDialog.tsx` | Voice notes + Backstory fields (patch: changed only, `null` clears). |
| `ArchiveConfirmDialog.tsx` | Shared confirmation shell (what happens + the server's sentence verbatim). |
| `personaLifecycleService.ts` / `personaLifecycleMock.ts` | `POST /staff/personas/{id}/archive`, `/restore`, `/save-to-library`. 409 texts verbatim: `This persona is a participant's account and cannot be archived.` and `@{handle} is already used in this organization's library.` The mock treats the mock participant's persona (`persona-dreyes_fh`) as enrolled. |
| `usePersonaLifecycle.ts` | Success: `invalidatePersonas()`, archive also `deselectPersona(id)` (clears the console's active / recent / pinned persona), save also `invalidateTemplates()`; ONE `steering_action` `persona_archive` / `persona_restore` / `persona_save_template`, target `{ persona, id }`. |

`StaffPersona` gains `voiceNotes?`, `backstory?`, `archived?` (parsed tolerantly). `useStaffPersonas(includeArchived)`
adds `?includeArchived=true` (Settings "Show archived"); the default staff list, and so the console picker, omits
archived personas, while the participant projection never does.
