# Portal setup (staff)

Exercise-portal story 16 (#780). `/staff/portal-setup`, controller and planner. COBRA.

| File | Holds |
|---|---|
| `PortalSetupRoute.tsx` | the registry's element: staff shell frame, keyed by exercise |
| `PortalSettingsForm.tsx`, `ModuleRows.tsx` | masthead and modules, one `PUT /api/portal/config` with `version` |
| `ResourcesManager.tsx`, `ResourceEditor.tsx` | the Resources shelf |
| `StarterStories.tsx` | "Add starter stories" (story 21), `POST /api/portal/filler/seed` |
| `settingsModel.ts`, `resourceModel.ts` | pure drafts, request bodies, reapply after a 409 |
| `portalSetupService.ts`, `usePortalSetup.ts` | the API seam and React Query keys (`portal-setup`, exercise id) |
| `portalSetupMock.ts` | the mock transport (mock mode and tests) |

The route exists only while the Portal channel is offered (`core/config/offeredFeatures`).
