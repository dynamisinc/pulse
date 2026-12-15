# staffAccount (staff world, every staff role)

Identity-auth-roles story 31 (#886): the signed-in staff member's own account menu.

- `GET /api/staff/me` -> `{ displayName, dynamisLinked }`; `PATCH /api/staff/me { displayName }`
  changes the caller's OWN name (no id is ever sent). 400 `invalid-request` | `invalid-display-name`,
  403 (disabled or deleted meanwhile), 409 `concurrent-change`.
- `StaffAccountMenu` sits in `StaffHeader` beside "Sign out" on every staff surface: a menu button
  showing the person's name, with **Edit my name** -> `EditMyNameDialog`. Nothing renders without a
  real staff-world session.
- One cache entry, `['staff','me', actingHumanId]`. The PATCH answer is written into it, so the
  button and the identity badge (`useControllerIdentity().callSign` reads `useStaffDisplayName`)
  change without a reload. `useStaffDisplayName` is safe without a `QueryClientProvider` (returns `''`).
- A Dynamis-linked staff record gets a visible note: the next Dynamis sign-in may replace the name in
  exports (#884 technical notes).
- COBRA dialog, FontAwesome only, MUI 9 `sx`. Errors in `role="alert"` with icon and words; success
  announced in a polite status region.

Layout: `services/` (axios), `hooks/` (React Query), `components/`.
