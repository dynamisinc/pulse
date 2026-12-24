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
the frame to draw the scenario dateline and request the shell's `kiosk` variant.

| Block | Data | Portal module (source channel) |
|---|---|---|
| Lead + three | `useTopStories` | `topStories` (news) |
| Weather column | `WeatherWidgetTile size="display"` | `weather` (weather) |
| Trending | `useTrending` through story 10's coalescer (`useBoardTrending`) | `trending` (social) |
| Latest on Pulse | `useSocialExcerpt` (newest post) | `socialStream` (social) |
| Press release | `usePressLatest` (newest) | `pressLatest` (press) |
| Alert count | the shell's `useActiveAlerts` | none; nothing at zero |

## Rules to keep

- **Fail closed, no chrome.** A block draws only with confirmed content. No spinner, no error box.
- **Sized once.** CSS is px at 1920x1080; `boardScale.ts` zooms the board to the space left under
  the alert bar and the frame's dateline, above the EXERCISE chip's corner.
- **Weather headline is verbatim** and never clamped (D4-010). Other headlines clamp.
- **Contrast is 7:1** (`kioskTokens.ts`): colours are fixed; a brand accent is kept only if it
  reaches 7:1.
- Nothing focusable, no links, no writes, no telemetry, no `z-index`.
- The shell's kiosk variant opens no social arrival stream, so the Pulse blocks follow by
  re-reading every 30 s.
