# Kiosk-lite portal board (exercise-portal story 19, #783)

The content of story 18's `KioskFrame`: one non-moving, non-interactive composition of the portal
for a wall display. Participant world, portal skin.

```tsx
import { KioskPortalBoard } from '@/features/portal/kiosk/board'

<KioskFrame>
  <KioskPortalBoard portal={portalDto} />
</KioskFrame>
```

It expects the shell's providers, a `QueryClient`, a router and the shell's alert bar above it, and
the frame to draw the scenario dateline and request the shell's `kiosk` variant. The frame must
not add a second `<main>` (the board is the `main` landmark), and everything it draws sits above
the board: `boardScale.ts` gives the board the space from its own top edge down.

| Block | Data | Portal module (source channel) |
|---|---|---|
| Lead + three | `useTopStories` | `topStories` (news) |
| Weather column | `WeatherWidgetTile size="display"` | `weather` (weather) |
| Trending | story 10's `useTrendingExcerpt` | `trending` (social) |
| Latest on Pulse | `useSocialExcerpt` (newest post) | `socialStream` (social) |
| Press release | `usePressLatest` (newest) | `pressLatest` (press) |
| Alert count | the shell's `useActiveAlerts` | none; nothing at zero |

## Rules to keep

- **Fail closed, no chrome.** No spinner, no error box. News, press and weather drop on a
  retraction, or when the read after a stream gap fails. The Pulse blocks drop when the 30 s
  re-read fails or goes 60 s without succeeding; a takedown itself can take up to 30 s to show.
- **Sized once.** CSS is px at 1920x1080; `boardScale.ts` zooms the board to the space left under
  the alert bar and the frame's dateline, above the EXERCISE chip's corner.
- **Weather headline is verbatim** and never clamped (D4-010): it steps 56 / 44 / 36 px by length
  (`headlineSize.ts`). Past 130 characters the column widens and the count line goes. Other
  headlines clamp.
- The header count reads "N alerts above" (the alert bar's set), unlike the weather tile's "N
  alerts in effect or pending" (weather products).
- **Contrast is 7:1** (`kioskTokens.ts`): colours are fixed; a brand accent is kept only if it
  reaches 7:1.
- **Re-fit.** The board is measured again when its nearest boxed ancestor resizes or the alert bar
  publishes a new height; a host need not give it a height.
- Heading rules are scoped under `.board`, so a host's `h1`/`h2` rule does not resize them.
- Nothing focusable, no links, no writes, no telemetry, no `z-index`.
- The shell's kiosk variant opens no social arrival stream, so the Pulse blocks follow by
  re-reading every 30 s.
