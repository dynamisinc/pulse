# Story: Bundled avatar library + upload

**Feature:** Persona management & cast libraries  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Complete (PR #973)
**Requirements:** COR-024  ·  **Design decisions:** R-004 (interim treatment)  ·  **Issue:** #57

## Context
An avatar library: bundled, rights-cleared avatar/profile image sets organized by persona type, plus
upload (COR-024). Beat integration for generated avatars lands in E9 (Phase 4) — this story is the
bundled library + upload path.

**Interim treatment until this lands (R-004, session 3; reaffirms the D1-R6 deferral):** surfaces
render **duotone head-and-shoulders silhouettes** for human accounts and **monograms** for org/
institutional accounts — raw initials are retired. The library must not break what the interim
treatment protects: org accounts keep a monogram/logo-analog option so the intentional
near-identical impersonation pair (SOC-052) stays possible.

## Acceptance Criteria
- [ ] A bundled, rights-cleared avatar/profile-image library is available, organized by persona type,
      selectable when creating a template (story 01) or mid-exercise persona (story 03).
- [ ] Custom avatar **upload** is supported; uploads are validated (MIME/size) and sanitized per
      NFR-004.
- [ ] Avatars are exercise-scoped where used and served via access-checked URLs (exercise-isolation
      story 02).

## Out of Scope
Beat-generated avatars (E9, Phase 4); the persona fields themselves (story 01).

## Technical Notes
Staff world + media storage. Upload path shares the content-security controls (NFR-004) and
access-checked media URLs (COR-002). See implementation.md (story 05).

## Dependencies
Stories 01/03 (avatar pick); exercise-isolation story 02 (media URLs); content-security (NFR-004).

## Tests
- Integration: avatar pick from library and validated upload; uploaded avatar served via access-checked
  URL.

## Scope update 2026-10-16 (ADMIN-IDENTITY-MODEL)

Source: [`docs/design/ADMIN-IDENTITY-MODEL.md`](../../design/ADMIN-IDENTITY-MODEL.md) §4.1 (Tier-2 signed off by Tom, 2026-10-16). Wave A4. Library avatars are uploaded through `MediaUploadService` and therefore pass through the re-encode / EXIF-strip pipeline (identity-auth-roles 24). A persona whose avatar is cleared by moderation or duplication falls back to the default avatar.
- [ ] User guide (C5 docs-as-done): `docs/guide/planner-guide.md` is updated in the same PR, or the PR states "no guide impact".

## Build decisions 2026-12-17 (Tom) and contract

**Decisions (Tom, 2026-12-17).** (1) Generated SVG avatars now, plus a drop-in folder so a licensed photo set can
replace or extend them later with no code change. (2) A library pick is COPIED into the exercise's media, so it is an
ordinary exercise-scoped image (access-checked URL, the same pipeline as an upload). (3) Templates (story 01) carry a
library avatar OR an organization-level upload: new organization-scoped media storage. (4) Org/agency personas keep
the monogram (SOC-052 lookalike pairs), plus library org marks and upload.

**Codebase facts that shape the contract (mapped 2026-12-17).** SVG is refused by `MediaSniffer`, the
`MediaBlobNames` regex and the dev static map (and inline SVG can carry script), so the library ships as PNG
rendered from the SVG sources at build time. The re-encode / EXIF-strip pipeline (identity-auth-roles 24) is not
built: library imports and uploads pass today's sniff + size checks, and pass through 24 when it lands. There is no
media moderation or delete today, so "falls back when cleared" is the existing client fallback (`Avatar` renders the
silhouette or monogram when there is no URL or the image fails to load).

### Library (bundled, drop-in)
- **Sources:** `assets/avatar-library/` holds a parametric generator (`generate.mjs`) that writes SVG sources and
  renders each to a 512×512 PNG with the Playwright Chromium already in the dev toolchain
  (`npm --prefix src/frontend run avatars:render`). The PNGs are committed under
  `src/Pulse.WebApi/AvatarLibrary/{personaType}/{slug}.png` and copied to the build output.
- **Drop-in:** any `.png`, `.jpg`/`.jpeg` or `.webp` file placed in `AvatarLibrary/{personaType}/` is in the library
  after the next deploy, no code change. An optional `AvatarLibrary/{personaType}/library.json`
  (`[{ "file": "x.png", "label": "…" }]`) sets labels; without it the label comes from the file name. Delete the
  generated PNGs to replace rather than extend. `docs/OPERATE.md` explains this.
- **Catalog:** `AvatarLibraryCatalog` (singleton) scans the folder once at startup. Item id = `{personaType}/{slug}`
  (slug = file name without extension, lower-case `[a-z0-9-]`, ≤ 64). Each file must sniff as png/jpeg/webp and be
  ≤ the image ceiling (5 MB); a file that fails is skipped with a warning, never served. Unknown type folders are
  skipped with a warning. Kinds: `agency`, `news-outlet`, `weather-scientific`, `business` folders hold org marks;
  `citizen`, `influencer`, `bad-actor` hold head-and-shoulders portraits.
- **Routes** (staff; `EngineCockpitStaffAuthorizationFilter`):
  - `GET /api/staff/avatar-library` → `200 [{ id, personaType, kind, label, url }]`, ordered by type then label.
  - `GET /api/staff/avatar-library/{personaType}/{slug}` → the image bytes (sniffed content type,
    `X-Content-Type-Options: nosniff`, long cache), `404` for an unknown id. Bundled and rights-cleared, so not
    exercise data; still staff-only.
  - `POST /api/staff/avatar-library/{personaType}/{slug}/copy` → copies the item into the CURRENT exercise's media
    through `MediaUploadService` (same sniff, store, row and `MediaAssetView` as an upload) → `201 MediaAssetView`.
    Gate: planner or controller in the exercise, read-only denied; rate-limited with the media-upload policy. The
    dialog then sets `avatarMediaId` exactly as for an upload: persona create/PATCH validation is unchanged.

### Organization media (template avatars)
- **Entity** `OrganizationMediaAsset : IOrganizationScoped`: `Id`, `OrganizationId`, `Kind` (`image` only),
  `ContentType`, `BlobName` = `org/{organizationId:D}/templates/{id:N}.{ext}`, `Bytes`, `OriginalFileName`,
  `UploadedByStaffUserId`, `CreatedAt`. No delete (XC-010).
- **Upload:** `POST /api/staff/persona-templates/avatar` (multipart, one image; the story 01 template write gate:
  org admin, or a planner in an exercise of that organization) → sniff (png/jpeg/gif/webp), ≤ 5 MB → store → `201
  { id, url }`. Errors mirror `MediaUploadService` (400/413/415/503).
- **Signing:** a separate `IOrganizationMediaUrlSigner` (the exercise signer is frozen) issues the same read-only
  user-delegation SAS (Azure) or dev static URL (Local). Its guard: the blob must sit under
  `org/{caller's organization}/`; anything else throws. `MediaBlobNames` gains the org pattern; the exercise
  pattern and `MediaScopeGuard` are unchanged.
- **Template fields:** `PersonaTemplate.AvatarLibraryId` (`nvarchar(128)`, null) and
  `PersonaTemplate.AvatarOrganizationMediaId` (FK, Restrict, null). At most one is set (CK constraint). The template
  DTO gains `avatar: { source: 'library' | 'upload', libraryId?, mediaId?, url } | null`; template create/PATCH
  accept `avatarLibraryId` or `avatarOrganizationMediaId` (or `null` to clear). An unknown library id or another
  organization's media id is `400`.
- **Persona from template:** when a persona is created with a `templateId` and no `avatarMediaId`, the server copies
  the template's avatar into the exercise's media and sets `AvatarMediaId` (library bytes or the org blob). A
  missing source (file removed from the drop-in folder) creates the persona without an avatar and logs a warning.
- **Save to library** (story 01): the persona's avatar, if any, is copied into organization media and set as the new
  template's avatar.

### Frontend
- `ImageChooser` (persona create and edit dialogs) gains "Avatar library": a picker (`AvatarLibraryPicker`, tabs per
  persona type, the persona's own type first) that calls `copy` and reports the new media id like an upload.
- The template editor (`features/personaLibrary`) gains an avatar field: pick from the library or upload an image.
- The org monogram stays the fallback for org personas; nothing in `Avatar.tsx` changes.
- Mock mode: the library is served from `public/mock-media/avatar-library/` (the generated SVG sources, loaded only as
  `<img>` sources, so no script runs), and the mocks mirror
  the server's texts.

### Migration
`PersonaTemplateAvatars`: creates `OrganizationMediaAssets`; adds the two `PersonaTemplates` columns and the CK.
Additive only. Deploy and rollback notes in `docs/OPERATE.md`.

### Out of scope here
Re-encode (identity-auth-roles 24), media moderation/delete, banner images on templates, Beat-generated avatars (E9).
