# Network requirements

**Applies to:** Pulse as of December 2026. Give this page to the IT team of any organization whose people will join.

## Check a device first

Open **`/check`** on your Pulse address, for example `https://<your Pulse address>/check`, on the device and network you
will use on the day. Nobody needs a sign-in. It tests four things and says in words what works:

| Check | What it tests | If it does not work |
|---|---|---|
| **Signing in** | The network lets this device reach the Pulse server | Nothing in Pulse will work |
| **Live updates** | WebSocket connections stay open. If they are blocked, Pulse falls back to ordinary HTTPS, which is slower | New posts may not appear until the page is reloaded |
| **Pictures** | The network lets this device reach the picture storage | Posts show without their pictures and video |
| **Staying signed in** | The browser keeps data for the site | People have to sign in again and again |

Do this at least a week before the exercise, so there is time to change a firewall rule. **Copy results** puts the results and
the exact addresses on the clipboard, ready to paste into an email.

## What to allow

| What | Address | Port and protocol |
|---|---|---|
| The Pulse site | The address people open | 443, HTTPS |
| The Pulse server | Shown by **Copy results** on the check page | 443, HTTPS and **WebSocket (wss)** |
| Picture storage | Shown by **Copy results**, ending in `.blob.core.windows.net` | 443, HTTPS |

- All connections go out from the device. Nothing connects in.
- If the network inspects HTTPS traffic, exempt the Pulse server address. Inspection often breaks WebSocket connections.
- If the network blocks new or uncategorized sites, ask for the three addresses to be categorized or allowed by name.

## Browsers and devices

- Use a current version of Chrome, Edge, Safari or Firefox. There is nothing to install.
- Private windows can lose the sign-in when they close.
- On a managed government device, run the check on that device itself. A pass on a personal phone says nothing about it.
