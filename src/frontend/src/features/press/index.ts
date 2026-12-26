/**
 * features/press/index.ts
 * ---------------------------------------------------------------------------
 * Press's one `registerChannel()` call (press-room story 07, #743). Imported ONCE, for its side
 * effect, by the participant composition root (`App.tsx`, next to `./features/news`); the
 * registry and the shell are never edited.
 *
 *  - `/press` and every path below it are Press's; it routes them itself (`routes.tsx`).
 *  - `themeScope` is a pass-through: each page mounts its own `wire-room` skin scope.
 *  - the shell's channel nav, the enablement guard and `ChannelNotFound` come from the router.
 *
 * `createElement` rather than JSX keeps this file a plain `index.ts`.
 *
 * World: participant.
 */

import { createElement } from 'react'
import { lazyChannel, registerChannel, UnskinnedScope } from '@/features/channels/routing'
import { installPressPublicMock } from './mocks/installPressPublicMock'
import './skin'

// Dev / test only (a no-op on a live build): press reads answer from the press fixtures.
installPressPublicMock()

const PressChannel = lazyChannel(() => import('./PressChannel').then(m => m.PressChannel))

registerChannel({
  id: 'press',
  pathPrefix: '/press',
  element: createElement(PressChannel),
  themeScope: UnskinnedScope,
  preload: PressChannel.preload,
}, import.meta.hot)

export { PRESS_ROUTES, matchPressRoute } from './routeTable'
export type { PressRouteMatch } from './routeTable'
