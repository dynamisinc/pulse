# features/weather — the Weather Desk (participant world)

Channel mount, routes and skin (story 06), product components (07), contract (01). Participant
world: no COBRA (`@/theme/*`), no MUI components, FontAwesome icons only, scenario time only.

## Mounting
`index.ts` calls `registerChannel('weather')` at `/weather`; the composition root adds one
side-effect import (`import './features/weather'`). Importing it also registers the final
`weather-desk` tokens and the `ext.weather` schema (replacing F13's stub).

## Routes (`routes/routeTable.ts`)
| Path | Page | Story |
|---|---|---|
| `/weather` | site, default zone | 08 |
| `/weather/zones/:zoneSlug` | site, one zone | 08 |
| `/weather/:outletSlug/:contentSlug` | product / forecast permalink (built) | 09 |
| `/weather/:outletSlug` | redirects to `/weather` when the slug is a weather outlet (the server's `homeRoute`); otherwise not-found | 06 |

Anything else is the participant `ChannelNotFound`. A permalink or outlet-home whose
`:outletSlug` is not a weather outlet (exact match, as news) is not-found before any skin mounts.

## The page seam (read this before building 08 or 09)
`WeatherChannel` resolves the outlet and renders the slot in `routes/pageSlots.tsx`. A slot returns
ONE `WeatherPageShell` whose `state` follows its own data:

- `pending`: bare loading placeholder (unskinned).
- `not-found`: the bare `ChannelNotFound`, identical to the router's disabled-channel one, no
  masthead, no skin. Use it for an unknown zone slug and for an unknown / draft / scheduled /
  cross-exercise permalink.
- `ready`: `OutletSkinScope` > masthead + `main` > your children; `title` becomes the document title.

Why a returned state and not a callback: the slot's render is the decision, so the masthead is
never mounted before a not-found, nothing sets state during render, and there is no flash. Do not
render `ChannelNotFound` or the masthead yourself, do not call `useChannelTitle` in the slot, do not
mount your own skin scope. `useWeatherOutlet()` gives you the resolved outlet. Slots are keyed by
exercise id and params. A render throw is caught by `WeatherRouteBoundary` (channel error state).

Layout: `WeatherSiteLayout` has `rail` (alerts) and `main`. DOM order == visual order at every
width: alerts lead (column 1 on desktop). The D4 mockup puts alerts on the right; this is a
deliberate difference so reading and keyboard order never diverge. Confirmed by the product
owner on 2026-12-15: alerts stay in the left column on desktop. Imagery: all weather
images use `ProductImagery`, which carries the EXERCISE watermark slot (NFR-008); there is no
other image wrapper, so every image path reserves the slot.

## Skin
`skin/weatherDeskTokens.ts`: navy band, white page, cool-grey surface, plain-sans chrome. The
monospace stack is `ProductText`'s own (not a token). Severity hues are `ext.weather.warning`,
`watch`, `advisory` (4.5:1 on BOTH the page and the surface; advisory `#8a4b00` is the Q-27 default, not yet confirmed
by design). There are no icon keys: `components/product/severity.ts` owns the severity icons.

## Known limits
- `zones` is reserved as an outlet slug in the frontend route table; the server reserves only
  `staff`, so an outlet slugged `zones` would have its permalinks resolve as zone pages. Follow-up
  on the server side.
- The client and server skin-override validators are separate and may differ (as for news).
- No webfont is shipped: Public Sans is named first and falls back to system faces.

## Site, summary and zones reads (story 03 frontend half, #754)
Plain read hooks over the shared axios client, guarded (`contract/site.ts`, `contract/zones.ts`),
with fixtures answering in mock mode (`mocks/weatherSiteMock.ts`, same `USE_MOCK_DATA` flip as
channels). `useWeatherSite(zone?)` (story 08), `useWeatherSummary(zone?)` (story 10, live; see "Widget") and `useZones()`
return `{ status, <data>, isFetching, error, refetch }`; `status` is `loading` | `ready` |
`not-found` (the server's bare 404: unknown zone, disabled channel; render the not-found state) |
`error` (network, 5xx, a 404 that carries a body, or a body that fails its guard: never rendered).
Keys are `weatherSiteKey` / `weatherSummaryKey` / `weatherZonesKey` (exercise id keys the cache only;
`weatherReadKey(exerciseId)` = `['channels', ex, 'weather', 'read']` invalidates all of them and matches none of the foundation's weather outlets/content keys). Fixtures for 08 / 10 are in `contract/site.fixtures.ts`
(`WEATHER_SITE_FIXTURE`, `WEATHER_SITE_EMPTY_ZONE_FIXTURE`, `WEATHER_SITE_NO_CLOCK_FIXTURE`,
`WEATHER_SUMMARY_FIXTURE`, ...). Rules for recomputing state from `supersededBy` / `cancelled` are in
story 03, "Rules the client mirrors".

**Layering read confirmation.** `useWeatherSite(zone?, options?)` takes `{ onRead?(signal, queryKey),
refetchOnMount? }`; with no options it is the plain read (React Query defaults, 60 s `staleTime`: a remount
inside it does not refetch). The site home instead owns its query in `hooks/useWeatherSiteLive.ts` (see
"Site home"), and `useWeatherSummary` confirms its own read (see "Widget"). `''` means the default zone.

## Site home (story 08)
`/weather` and `/weather/zones/:zoneSlug` render `pages/WeatherSiteContainer` (data and the page seam)
over `pages/WeatherHomePage` (presentation of one `WeatherSiteDto`). Parts live in
`components/site/`: `AlertsPanel` (+ pure `alertsModel`, the story 03 "rules the client mirrors"),
`CurrentConditions`, `ForecastPeriods`, `ZoneSelector`, `ConditionIcon`.

- Data: `hooks/useWeatherSiteLive.ts` owns the query (same `weatherSiteKey` as `useWeatherSite`) so
  it can stamp reads for the foundation read confirmation: a cached site response is never shown
  until a read that started after the mount has succeeded (a retracted warning cannot reappear from
  cache). Weather-channel frames and `ScenarioClockChanged` revalidate through `createRefetchScheduler`.
- The zone is remembered for the session in memory (`hooks/weatherZoneMemory.ts`), client-side only.
- Product states are recomputed from one scenario-now snapshot; `supersededBy` and `cancelled` are
  sticky; a `cancel` product is shown as a notice, never as in force.

**Recipe for a cached read that must fail closed.** **`status: 'ready'` is NOT safe on its own**: it maps
from cached data even while no read of this mount has been confirmed, so a product retracted or
cancelled while the reader was away would show. Rendering must gate on the confirmation hook's
`confirmed` / `failed`. The recipe, as `useContentItem` does it:

```ts
const queryClient = useQueryClient()
const queryKey = useWeatherSiteKey(zone)            // memoized: one identity per exercise + zone
const site = useWeatherSite(zone, {
  onRead: (signal, key) => stampRead(queryClient, key, signal, true),
  refetchOnMount: 'always',
})
const { confirmed, failed, recheck, recheckWithheld, recheckFailed, retryRead } =
  useReadConfirmation({ queryClient, queryKey, enabled: true })
// STREAM GAP: in `useChannelStream`'s `onResync`, call `recheck()` and THEN start a read.
// render site.site only when confirmed && !recheckWithheld; error when failed || recheckFailed
// (retry through `retryRead`); otherwise loading
```

(`stampRead`, `useReadConfirmation` from `channels/data/readConfirmation`.) `''` means the default zone.
`useWeatherSummary` already applies it, the stream-gap recheck included: its `ready` is safe to
render. With no button on the tile, it also retries by itself (`useRecheckRecovery`).

## Widget (story 10)
`widget/WeatherWidgetTile` over `hooks/useWeatherSummary`: the portal tile and kiosk face. The contract
for consumers is in `docs/features/weather-source/implementation.md`, "Widget integration contract".

Site home follow-ups and calls (gate-1 fold):
- Zone persistence is in memory per exercise (lost on reload; the deep link survives). A product call:
  `sessionStorage` would survive a reload.
- The zone select changes local state only; a visible "Show" button navigates (WCAG 3.2.2).
- Window states are recomputed only under a real scenario clock; a wall-mirroring clock keeps the
  server's states (COR-053).
- No page-view telemetry from the home yet. FOLLOW-UP: add the forecast `id` to the site DTO so the
  home can emit `article_view` keyed by content id (a permalink-keyed view would double-count against
  story 09; the server accepts any `entityType` string but has no honest permalink type).

## Staff editors (story 11, #762): `staff/` is the STAFF world
Everything under `staff/` is controller tooling: COBRA components, FontAwesome, desktop-first. It is
the one folder here the participant gates skip (`weather.static.test.ts`, `twoWorldsSeparation.test.ts`);
`staff/staff.static.test.ts` holds its own rules (COBRA only, no raw MUI Button/TextField, no `any`).
The participant half of the live preview lives OUTSIDE it, in `components/preview/`
(`ProductPreview`, `ForecastPreview`), so both participant gates scan it.

| File | Role |
|---|---|
| `staff/register.ts` | `registerContentKindEditor('weather_product', ProductEditor, { ownsDeliveryOptions: true, isReadyToPublish })` and `('forecast', ForecastEditor, { isReadyToPublish })`. Imported once from `features/controller/content/editors.ts` (the orchestrator adds the line). |
| `staff/ProductEditor.tsx`, `ForecastEditor.tsx` | The two kind editors (F17's `ContentKindEditorProps` contract; read-only = controls absent; remounted per `draftEpoch`). |
| `staff/model/productModel.ts`, `forecastModel.ts` | Form <-> payload and client validation that MATCHES story 01 (parity tables against the contract guards). Payloads are exactly story 01's staff key list. |
| `staff/model/deliveryModel.ts`, `staff/deliveryOptions/` | Alert band text (read-only, from the type), locked alert for a warning, `@WeatherDesk` post (default = headline verbatim, 280 cap, Q2 default). Persisted in the payload `delivery` block. |
| `staff/components/` | `ImageryField` (alt text first; image/video only), `ZonePicker` (over `useStaffZones`, the staff zone route), `ScenarioTimeField` (scenario / wall pair), `ConditionPicker` (icon + text), `PreviewFrame`, `FollowUpActions`. |
| `staff/model/followUp.ts`, `services/issueUpdate.ts`, `hooks/useIssueUpdate.ts` | Follow-up actions (Update, Upgrade to warning, Cancel) over story 05's `POST /api/weather/products/{id}/issue-update`; answered by the in-memory content mock until that route is live (`USE_MOCK_DATA`). |

Rules worth knowing:
- Publishing is F17's, untouched: the editors fill the draft; `isReadyToPublish` is the same validation the form shows.
- The headline is stored verbatim (trim only) and is never cleaned or case-changed; every other string has control characters removed as typed, never truncated (over-long values are reported, as the server rejects them).
- The preview is fed the participant-safe PROJECTION only: no `delivery` block, no content id (XC-002).
- The server's validation messages carry no field keys (see `kindEditors.ts`), so they are listed at the top; client problems sit beside their fields once a field is left, and in a "Before it can publish" summary.
- Follow-ups for story 12: `FollowUpActions` takes `onDraftCreated(draft)`; the F17 shell has no "open this item" seam yet, so inside the shell the editor only reports the created draft. `useIssueUpdate` and `availableFollowUps` are the entry points for the timeline panel.
- Known gap: a cancel of a warning keeps its IBW (the contract requires it on every warning), where story 05 says the helper clears it; see the story's follow-ups.

## Product and forecast permalink (story 09)
`/weather/:outletSlug/:contentSlug` renders `pages/ProductPageContainer` (reads and the page seam)
over `ProductPage` (a `weather_product`), `ForecastPermalinkPage` (a `forecast`) or `ProductTombstone`
(retracted). Reads: `hooks/useWeatherProduct.ts` (a narrowing wrapper over the foundation's
`useContentItem`, so its fail-closed cache, live tombstone swap and one 404 apply unchanged; a wrong
kind, a response for another permalink or a payload that fails its guard is never rendered),
`useZones` (names) and, for a product, `hooks/useWeatherProductStatus.ts`.

- **State.** The permalink item does not say what replaced or cancelled it, so a product also reads
  the site of one of its zones (the product's zones in order; a zone that answers 404 is skipped) and
  finds its row (`supersededBy`, `state`). The page waits for that confirmed read;
  `pages/productPageModel.ts` applies story 03's rules through the same `alertDisplayState` as the home
  (sticky `cancelled` / `supersededBy`, a cancel is a notice, window states recomputed only under a
  real scenario clock). With a confirmed read and NO row the server does not list the product, and
  because it never leaves an in-force product off (`WeatherReadService` step 1, uncapped current group)
  that means not in force now (ended / cancelled / superseded past the historic cap of 10, or published
  after scenario now): NOT AMONG THE CURRENT ALERTS, calm, with a link to the zone's alerts. STATUS NOT
  CONFIRMED is only for no confirmed read (it failed, or every zone answered 404). Never IN EFFECT.
  Stream frames and clock changes revalidate the read. "Issued" can show a time after now after a
  backward jump. Follow-up (server): `state` and `supersededBy` on the permalink read.
- **Tombstone.** A retracted permalink is the foundation tombstone in the Weather Desk skin ("This
  product has been withdrawn" + scenario time): its input has no headline or body to leak.
- **Telemetry.** `useContentViewTelemetry` from `ProductPage` (`extraPayload.productType`) and
  `ForecastPermalinkPage` (`payload.kind: forecast`), keyed by the real content id.
- **Mock mode.** `mocks/weatherContentMock.ts` registers the permalinks the site fixtures link to with
  the channels mock's permalink-only registry (`registerMockPermalinkContent`, additive).
- Known limit: a soft-deleted zone's name cannot be recovered client-side (slug-derived fallback).

## Staff zone admin (story 13, WX-004)
`staff/zones/`: the controller's panel over story 02's zone API (`GET /weather/zones/staff`, `POST`,
`PUT /{id}`, `DELETE /{id}?version=`). `ZoneAdminPanel` lists zones in order (name, slug, kind, default
as icon + text) and, for a writer (`useCanWriteChannelContent`), adds, edits, moves up/down (buttons, never
drag), makes default and deletes behind one confirmation; other roles see the list only. There is no
reorder or default route: both are a PUT carrying `sortOrder` / `isDefault`, and a move rewrites only
the zones whose order changes. The slug is set when adding and is read-only afterwards (the server
refuses a change). Delete is refused while a product is in force in the zone (see below).

- **Reach.** The editors' "add a zone first" prompt has "Manage zones", which opens `ZoneAdminDialog`
  in the console. `WeatherZoneAdminRoute` is the standalone page, registered as `weather-zones` at
  `/staff/weather-zones`.
- **Delete guard (CR-001).** A zone that a product still uses must not be deleted (it would vanish from the
  site, widget and permalinks while the alert bar still shows the warning). The delete dialog first reads the
  server's own usage route, `GET /weather/zones/{id}/usage` (`{ count, items: [{ id, headline, status }],
  truncated }`, the exact rule of the delete guard, so the dialog and the 409 cannot disagree), fresh each
  open. Any use: "Delete zone" is disabled and the headlines are listed, marked "(draft)" or "(scheduled)". A
  failed read, or a truncated one that found nothing, refuses too (fail closed). The server's 409 carries
  `detail`, `item` and `inForceCount`; the dialog shows the `detail`, and a stale-version 409 (`item` but no
  `inForceCount`) is the reload prompt. After a refusal the dialog's check is refreshed; after a successful
  delete it is not re-read.
- **Focus.** Buttons are not disabled while a save runs (handlers ignore the press), so focus survives;
  after a move focus returns to that zone's button (or the opposite direction at an end); after a delete
  it goes to the next row's Edit button, or the heading.
- **Cache.** Every write (and every failed write) invalidates `weatherReadKey(exerciseId)`, the root of
  the editors' `useStaffZones`, the participant `useZones` and the site reads, so they refresh with no
  reload. Nothing sends an exercise id (XC-001).
- **Mock mode.** `mocks/weatherZoneStore.ts` is a stateful zone store behind the mock adapter, keyed by
  exercise id (`X-Mock-Exercise` header from `withWeatherMock(config, exerciseId)`, default
  `ex-mock-0001`) and cleared by the session reset. Slug unique, immutable and reserved after delete;
  version 409 carrying the current zone; one default (the zone losing the flag gets a version bump);
  delete promotes the next and is refused while the mock timeline (`setMockZoneTimeline`) has a product
  still using the zone. The site and summary mocks stay fixture-driven and do not read the store.
