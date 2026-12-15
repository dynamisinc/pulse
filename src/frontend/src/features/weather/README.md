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
| `/weather/:outletSlug/:contentSlug` | product / forecast permalink | 09 |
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
owner on 2026-12-15: alerts stay in the left column on desktop. Imagery: product and forecast
images use `ProductImagery` (it carries its own EXERCISE watermark slot). `WeatherImageRegion`
takes `src`/`alt` only, for a bare image; never wrap `ProductImagery` in it.

## Skin
`skin/weatherDeskTokens.ts`: navy band, white page, cool-grey surface, plain-sans chrome. The
monospace stack is `ProductText`'s own (not a token). Severity hues are `ext.weather.warning`,
`watch`, `advisory` (4.5:1 on the page; advisory `#8a4b00` is the Q-27 default, not yet confirmed
by design). There are no icon keys: `components/product/severity.ts` owns the severity icons.

## Known limits
- `zones` is reserved as an outlet slug in the frontend route table; the server reserves only
  `staff`, so an outlet slugged `zones` would have its permalinks resolve as zone pages. Follow-up
  on the server side.
- The client and server skin-override validators are separate and may differ (as for news).
- No webfont is shipped: Public Sans is named first and falls back to system faces.
