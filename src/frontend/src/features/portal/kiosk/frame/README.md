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

**Mock dev view:** in `core/auth/mockSession.ts` set `isReadOnly: true` and remove `personaId`,
open `/portal?display=1`, then revert.
