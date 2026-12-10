/**
 * features/news/containers/NewsPageTitle.tsx
 * ---------------------------------------------------------------------------
 * Renders nothing; while mounted it sets `document.title` (foundation `useChannelTitle`) and
 * announces the title politely (`NewsChannel`'s live region). It is a COMPONENT, not a hook, so
 * a container can leave it out of a state entirely: the not-found view is bare `ChannelNotFound`
 * (which sets its own "Page not found"), so the title is identical to the router-rendered
 * not-found of a disabled channel and nothing here can overwrite it.
 *
 * World: participant. In-fiction words only.
 */

import { useContext, useEffect } from 'react'
import { useChannelTitle } from '@/features/channels/routing'
import { NewsPageContext } from './newsPageContext'

export interface NewsPageTitleProps {
  readonly title: string
  /** Loading titles are set but not spoken. */
  readonly silent?: boolean
}

export function NewsPageTitle({ title, silent = false }: NewsPageTitleProps) {
  useChannelTitle(title)
  const announce = useContext(NewsPageContext)?.announce
  useEffect(() => {
    if (!silent) announce?.(title)
  }, [title, silent, announce])
  return null
}
