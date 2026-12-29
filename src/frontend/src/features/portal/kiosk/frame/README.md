# Kiosk-lite frame (exercise-portal story 18, #782)

A TV in the room showing the portal. Sign a browser in with the **shared view-only code**, open
`/portal?display=1`, press F11.

| File | What it does |
|------|--------------|
| `KioskGate` / `useKioskMode` | `display=1` **and** a shared view-only session (not merely `isReadOnly`: the staff preview narrows to that too) |
| `KioskFrame` | requests the shell's `kiosk` variant, draws the scenario-time dateline, holds `children` |
| `useKioskKeepAlive` | `GET /session` heartbeat (silent refresh is the axios client's); notices the end of the sign-in |
| `useNonInteractive`, `shellKioskStyles` | no focusable control, no pointer, no scroll, large alert bar |
| `useWakeLock`, `useRetryWithBackoff`, `KioskExpired` | unattended behaviour |
| `kioskTokens` | the frame's own colours and type (`--kiosk-*`), for the board to use |

The shell draws the EXERCISE chip; do not add another. No writes, no telemetry.
The Resources shelf is not part of the display: `/portal/resources...?display=1` redirects to
`/portal?display=1`.

Unattended: the shared connection keeps reconnecting by itself (`core/realtime/connection.ts`); a good
heartbeat, or the network coming back, also asks for it. Both join one attempt. When the sign-in is over the screen shows only the sign-in
notice and the EXERCISE chip: the alert bar is hidden, because it could no longer update.

Shell overlays (pause, EndEx, break-fiction) show over the display as for anyone. Once the sign-in
has ended the pause and EndEx pages are hidden with the bar, since they can no longer be trusted to
be current. A break-fiction (real-world) message stays: the realtime connection may still be open,
so it could be live, and a stale one left up is cleared by a reload. Note that a stale one looks
live (its WALL CLOCK keeps ticking) and covers the sign-in notice until someone reloads.

In kiosk the emergency band lists the other active alerts instead of "+N more". Every 5 minutes the
screen's active queries are read again (config changes, a module whose first read failed).

**Alert bar size.** Type is `1.4584vw` (28 px at 1920, 18.7 px at 1280, 56 px at 3840). While the
bar is taller than 55% of the screen it steps down: `1.25vw`, `1.05vw`, then `0.9vw`. At `0.9vw` it
stops: alerts come first (PRT-010), so every alert stays listed and the board shrinks into what is
left. Nothing is truncated; only a list taller than the whole screen at `0.9vw` would run off it.

Measured in Chromium with the story 19 board and alerts of about 200 characters (board body text as
it paints, 28 px times the board's scale):

| Screen | 0 | 1 | 2 | 3 | 4 alerts |
|---|---|---|---|---|---|
| 1280x720 | 18.7 px | 16.4 px | 13.6 px | 10.9 px | 8.1 px (bar 328 px) |
| 1920x1080 | 28 px | 26.5 px | 22.5 px | 18.5 px | 14.5 px (bar 480 px) |
| 3840x2160 | 56 px | 53.5 px | 45.6 px | 37.7 px | 29.8 px (bar 933 px) |

So the board stays readable (about 12 px or more) with 2 long alerts at 720p and 4 at 1080p. Four
alerts at 720p are under 55% of the screen, so the bar does not step down for them.

**For facilitators:** a view-only sign-in's refresh window is 12 h and slides forward at every
refresh, so a screen left running does not time out by itself. To end it, rotate or revoke the
shared view-only code.

**Mock dev view:** in `core/auth/mockSession.ts` set `isReadOnly: true` and remove `personaId`,
open `/portal?display=1`, then revert.
