/**
 * features/news/index.ts
 * ---------------------------------------------------------------------------
 * News's one `registerChannel()` call (news-network 02, #719). Imported ONCE, for its side
 * effect, by the participant composition root (`App.tsx`, next to
 * `./features/social/registerSocialChannel`); the registry and the shell are never edited.
 *
 *  - `/news` and every path below it are News's; it routes them itself (`routes.tsx`).
 *  - `themeScope` is a pass-through: each outlet mounts its own `OutletSkinScope` per route.
 *  - the shell's channel nav, the enablement guard and `ChannelNotFound` come from the router.
 *
 * `createElement` rather than JSX keeps this file a plain `index.ts`.
 *
 * World: participant.
 */

import { createElement } from 'react'
import { registerChannel } from '@/features/channels/routing'
import { NewsChannel, NewsThemeScope } from './NewsChannel'

registerChannel({
  id: 'news',
  pathPrefix: '/news',
  element: createElement(NewsChannel),
  themeScope: NewsThemeScope,
}, import.meta.hot)

export { NewsChannel, NewsThemeScope } from './NewsChannel'
export { NEWS_ROUTES, matchNewsRoute } from './routeTable'
export type { NewsRouteMatch } from './routeTable'
