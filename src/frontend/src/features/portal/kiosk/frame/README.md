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

Unattended: once SignalR gives up reconnecting, the next good heartbeat (or the network coming
back) restarts the shared connection. When the sign-in is over the screen shows only the sign-in
notice and the EXERCISE chip: the alert bar is hidden, because it could no longer update.

Shell overlays (pause, EndEx, break-fiction) show over the display as for anyone. Once the sign-in
has ended the pause and EndEx pages are hidden with the bar, since they can no longer be trusted to
be current. A break-fiction (real-world) message stays: the realtime connection may still be open,
so it could be live, and a stale one left up is cleared by a reload.

In kiosk the emergency band lists the other active alerts instead of "+N more". Every 5 minutes the
screen's active queries are read again (config changes, a module whose first read failed).

**For facilitators:** a view-only sign-in's refresh window is 12 h and slides forward at every
refresh, so a screen left running does not time out by itself. To end it, rotate or revoke the
shared view-only code.

**Mock dev view:** in `core/auth/mockSession.ts` set `isReadOnly: true` and remove `personaId`,
open `/portal?display=1`, then revert.
