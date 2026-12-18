# personaLibrary: the org persona-template library (staff, COBRA)

Persona-management story 01 (#53; COR-020). The organization's reusable persona templates: create, edit, clone,
archive, restore. **World: STAFF** (COBRA, FontAwesome only, MUI 9 `sx`-only); `personaEdit.worlds.test.ts` scans
this folder.

- **Route:** `/staff/personas` (`PersonaLibraryRoute`), one entry in `features/staff/staffRouteRegistry.tsx`
  (`persona-library`, group Administer, roles planner / controller / evaluator / orgAdmin: the READ gate is any live
  staff session of the org). Linked from Settings > Personas (`PersonaLibraryLink`).
- **Write gate:** org admin, or a planner on any exercise of the org (server-enforced). `useCanWriteLibrary` offers
  the controls to orgAdmin, planner and controller (a controller may hold a planner assignment elsewhere, which the
  session cannot show; the server's 403 is mapped to clear copy). An evaluator gets the read-only view (no write
  control rendered).
- **API** (`services/templateService.ts`, mock in `templateMock.ts`): `GET/POST /staff/persona-templates`,
  `PATCH .../{id}`, `POST .../{id}/clone|archive|restore`. 409 `@{handle} is already used in this organization's
  library.` shown verbatim. The response JSON shape is an assumption (`parseTemplate` is tolerant: `archived` and/or
  `archivedAt`).
- **Voice notes** are required (COR-020): a framed, large field in `TemplateEditorDialog`.
- `usePersonaLibrary({ includeArchived })` + `invalidateTemplates()`: a plain hook (not React Query) so any dialog can
  list templates without a provider.
- Templates carry no avatar until #57: initials only. No telemetry (outside any exercise: the server logs only).

## Casts (story 02, #54)

`CastsSection` (on the library page) lists and edits the organization's casts: named, ordered sets of
templates. `services/castService.ts` is the API seam for the cast routes and the seed route
(`POST /staff/personas/seed-cast`); `services/castMock.ts` implements the contract's rules for mock mode.
The planner's Seed from cast dialog lives in `features/planner/components/SeedFromCastDialog.tsx`.
