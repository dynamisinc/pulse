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

import { useContext, useLayoutEffect } from 'react'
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
  // A LAYOUT effect: a state update made here is applied before paint, so a title that changed
  // because the story was retracted replaces the old headline in the live region before the
  // reader (or a screen reader) can see both (news 08).
  useLayoutEffect(() => {
    if (!silent) announce?.(title)
  }, [title, silent, announce])
  return null
}
