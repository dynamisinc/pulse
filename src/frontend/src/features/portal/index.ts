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
 * module story's `register.ts`; import it from here (`import './modules'`)
 * when the first one lands.
 *
 * `createElement` rather than JSX keeps this file a plain `index.ts`.
 *
 * World: participant.
 */

import { createElement } from 'react'
import { registerChannel } from '@/features/channels/routing'
import { PortalChannel, PortalThemeScope } from './PortalChannel'

registerChannel({
  id: 'portal',
  pathPrefix: '/portal',
  element: createElement(PortalChannel),
  themeScope: PortalThemeScope,
}, import.meta.hot)

export { PortalChannel, PortalThemeScope } from './PortalChannel'
