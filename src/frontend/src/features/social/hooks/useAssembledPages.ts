/**
 * features/social/hooks/useAssembledPages.ts
 * ---------------------------------------------------------------------------
 * Pages of posts as renderable `PostView`s (feeds-discovery/08, #345). Participant world: hooks
 * over `assembleFeedView`, the one XC-002 narrowing and author resolution.
 *
 *  - Loading an older page never rebuilds the pages already shown, so their memoized rows do not
 *    render again (NFR-002).
 *  - A post is kept in the first page that has it.
 *  - A post by an account created after the cast was read (a late joiner) cannot be shown yet.
 *    The cast is asked for again, once per account, and the post then appears in its place.
 *
 * `useVisiblePages` also drops posts taken down this session. `<Feed>` uses `useAssembledPages`
 * because it does that itself, along with moving focus.
 */

import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { Persona } from '@/features/personas'
import { invalidatePersonas } from '@/features/personas/personaService'
import type { Post, PostView } from '@/features/social'
import { assembleFeedView } from '../services/feedService'
import { removedPosts } from '../services/removedPosts'

export type PostPages = readonly (readonly PostView[])[]

export function useAssembledPages(
  pages: readonly (readonly Post[])[],
  personas: readonly Persona[],
): PostPages {
  const cast = useMemo(() => ({
    ids: new Set(personas.map(persona => persona.id)),
    views: new WeakMap<readonly Post[], readonly PostView[]>(),
  }), [personas])

  const asked = useRef(new Set<string>())
  useEffect(() => {
    if (cast.ids.size === 0) return
    const missing = pages.flat()
      .map(post => post.authorPersonaId)
      .filter(id => !cast.ids.has(id) && !asked.current.has(id))
    if (missing.length === 0) return
    for (const id of missing) asked.current.add(id)
    invalidatePersonas()
  }, [pages, cast])

  return useMemo(() => {
    const seen = new Set<string>()
    return pages.map(page => {
      let views = cast.views.get(page)
      if (views === undefined) {
        views = assembleFeedView(page, personas)
        cast.views.set(page, views)
      }
      const fresh = views.filter(view => !seen.has(view.id))
      for (const view of views) seen.add(view.id)
      return fresh.length === views.length ? views : fresh
    })
  }, [pages, personas, cast])
}

/** {@link useAssembledPages} without the posts taken down this session. */
export function useVisiblePages(
  pages: readonly (readonly Post[])[],
  personas: readonly Persona[],
): PostPages {
  const assembled = useAssembledPages(pages, personas)
  const removed = useSyncExternalStore(removedPosts.subscribe, removedPosts.getAll)
  return useMemo(
    () => (removed.size === 0
      ? assembled
      : assembled.map(page => page.filter(post => !removed.has(post.id)))),
    [assembled, removed],
  )
}
