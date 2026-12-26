/**
 * features/portal/index.ts
 * ---------------------------------------------------------------------------
 * The Portal's one `registerChannel()` call (exercise-portal story 17, #781).
 * Imported ONCE, for its side effect, by the participant composition root
 * (`App.tsx`, next to `./features/news`); the registry and the shell are never
 * edited.
 *
 *  - `/portal` and every path below it are the Portal's (`PortalChannel`).
 *  - `themeScope` is a pass-through: the page mounts `PortalSkinScope` itself.
 *  - the shell's channel nav, the enablement guard and `ChannelNotFound` come
 *    from the router, so a disabled portal is unreachable and `/` stays
 *    Social's (PRT-001).
 *
 * MODULE REGISTRATIONS (orchestrator-owned): `./modules/index.ts` imports each
 * module story's `register.ts`, and is imported here once, for its side effect.
 *
 * `createElement` rather than JSX keeps this file a plain `index.ts`.
 *
 * World: participant.
 */

import { createElement } from 'react'
import { lazyChannel, registerChannel, UnskinnedScope } from '@/features/channels/routing'

// The modules register themselves, so they load with the page that lists them.
const PortalChannel = lazyChannel(async () => {
  const [{ PortalChannel: Channel }] = await Promise.all([
    import('./PortalChannel'),
    import('./modules'),
  ])
  return Channel
})

registerChannel({
  id: 'portal',
  pathPrefix: '/portal',
  element: createElement(PortalChannel),
  themeScope: UnskinnedScope,
  preload: PortalChannel.preload,
}, import.meta.hot)
