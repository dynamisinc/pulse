/**
 * features/news/containers/useOutletLookup.ts
 * ---------------------------------------------------------------------------
 * Resolves the outlet named by a route's `:outletSlug` from the exercise's ENABLED news outlets
 * (`useOutlets('news')`, news-network 02; XC-001/002). Unknown outlet, an outlet of another
 * exercise, and a disabled `news` channel are all the same answer, `not-found`: the list the
 * server returns simply does not contain it (or is itself a 404).
 *
 * Why not `useOutletSkin(slug)`: it reads `GET /outlets/{slug}` and throws on a 404, so an
 * unknown outlet would surface as an ERROR with a retry (and be told apart from a not-found).
 * The list read has a first-class `not-found` status. Follow-up listed in the story report.
 *
 * World: participant. No UI.
 */

import { useMemo } from 'react'
import type { OutletDto } from '@/features/channels'
import { useOutlets } from '@/features/channels'

export type OutletLookup =
  | { readonly kind: 'loading' }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'error'; readonly retry: () => void }
  | { readonly kind: 'ready'; readonly outlet: OutletDto }

export function useOutletLookup(outletSlug: string): OutletLookup {
  const { status, outlets, refetch } = useOutlets('news')
  return useMemo<OutletLookup>(() => {
    if (status === 'loading') return { kind: 'loading' }
    if (status === 'not-found') return { kind: 'not-found' }
    if (status === 'error') return { kind: 'error', retry: () => void refetch() }
    const outlet = outlets?.find(candidate => candidate.slug === outletSlug)
    return outlet === undefined ? { kind: 'not-found' } : { kind: 'ready', outlet }
  }, [status, outlets, outletSlug, refetch])
}
