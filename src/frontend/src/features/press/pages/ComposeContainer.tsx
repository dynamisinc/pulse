/**
 * features/press/pages/ComposeContainer.tsx
 * ---------------------------------------------------------------------------
 * The `/press/compose[/:releaseId]` container (press-room story 07): decides WHICH composer
 * identity is on screen, and `ComposeLoader` loads what it needs and shows the right state.
 *
 *   ended / read-only       -> the ended or read-only state (`useCanWrite`, the shell's write
 *                              seam). Checked only on OPENING: a sheet already open at EndEx
 *                              keeps its text (the composer says it cannot be sent).
 *   orgs loading            -> in-fiction loading state
 *   no orgs (not a PIO)     -> the read-only state; the composer is NEVER mounted
 *   orgs failed             -> a retry state
 *   :releaseId loading      -> loading; 404 / an org the person cannot release as -> not found
 *   otherwise               -> `<ReleaseComposer>`
 *
 * THE URL FOLLOWS THE DRAFT, THE EDITOR DOES NOT RESTART. The first save creates the draft;
 * `onCreated` swaps the address to `/press/compose/{id}` (replace, so Back does not return to a
 * blank sheet) while the same composer stays mounted: the loader is keyed by `epoch`, which only
 * moves when the route changes to a release THE COMPOSER DID NOT CREATE. The publish panel
 * (story 08) fills `publishPanel` by default; story 10 fills `returnedBanner` and `wireRecord`;
 * `slots` overrides any of them.
 *
 * World: participant. No COBRA, no MUI.
 */

import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useExerciseContext } from '@/core/exerciseContext'
import { useCanWrite, useExerciseEndedFlag } from '@/features/participant-shell/writeGate'
import { PressApiError, useRelease, useReleaseOrgs } from '../data'
import { ADOPTED_DRAFT_STATE, composePath } from './composePath'
import { ComposerState, ReleaseComposer, type ReleaseComposerProps } from '../composer/sheet'
import { PublishPanel } from '../composer/publish'
import { ReturnedBanner } from '../approval/ReturnedBanner'
import { useReleaseAudit } from '../approval/useApprovals'
import { AuthorWireRecord } from '../approval/WireRecord'

type Slots = Pick<ReleaseComposerProps, 'publishPanel' | 'returnedBanner' | 'wireRecord'>

export interface ComposeContainerProps {
  /** The `:releaseId` route param, or null for a new release. */
  readonly releaseId: string | null
  /** The slots stories 08 / 10 fill. */
  readonly slots?: Slots
  /** Test seam: the autosave debounce. */
  readonly debounceMs?: number
}

interface Identity {
  /** The route id last seen. */
  readonly observed: string | null
  /** The id the current loader was started for (a created draft does not change it). */
  readonly loadId: string | null
  readonly epoch: number
  /** The draft this composer created, if any. */
  readonly created: string | null
}

export function ComposeContainer({ releaseId, slots, debounceMs }: ComposeContainerProps) {
  const { exerciseId } = useExerciseContext()
  const navigate = useNavigate()
  const [identity, setIdentity] = useState<Identity>({
    observed: releaseId, loadId: releaseId, epoch: 0, created: null,
  })
  if (releaseId !== identity.observed) {
    setIdentity(releaseId === identity.created
      ? { ...identity, observed: releaseId }
      : { observed: releaseId, loadId: releaseId, epoch: identity.epoch + 1, created: null })
  }

  const onCreated = useCallback((id: string) => {
    setIdentity(current => ({ ...current, created: id }))
    void navigate(composePath(id), { replace: true, state: ADOPTED_DRAFT_STATE })
  }, [navigate])

  return (
    <ComposeLoader
      key={`${exerciseId}/${identity.epoch}`}
      releaseId={identity.loadId}
      onCreated={onCreated}
      slots={slots}
      debounceMs={debounceMs}
    />
  )
}

interface ComposeLoaderProps {
  readonly releaseId: string | null
  readonly onCreated: (id: string) => void
  readonly slots: Slots | undefined
  readonly debounceMs: number | undefined
}

function ComposeLoader({ releaseId, onCreated, slots, debounceMs }: ComposeLoaderProps) {
  useEffect(() => {
    document.title = 'Release \u00b7 The Wire Room'
  }, [])

  const canWrite = useCanWrite()
  const ended = useExerciseEndedFlag()
  const [opened, setOpened] = useState(false)
  const orgs = useReleaseOrgs()
  const release = useRelease(releaseId)
  const trail = useReleaseAudit(releaseId)
  const returnStands = trail.data?.[trail.data.length - 1]?.kind === 'returned'

  if (!canWrite && !opened) return <ComposerState kind={ended ? 'ended' : 'readOnly'} />
  if (orgs.status === 'loading') return <ComposerState kind="loading" />
  if (orgs.status === 'none') return <ComposerState kind="readOnly" />
  if (orgs.status === 'error') return <ComposerState kind="error" onRetry={() => void orgs.refetch()} />

  if (releaseId !== null) {
    if (release.isPending) return <ComposerState kind="loading" />
    if (release.isError) {
      const missing = release.error instanceof PressApiError
        && (release.error.status === 404 || release.error.status === 403)
      return missing
        ? <ComposerState kind="notFound" />
        : <ComposerState kind="error" onRetry={() => void release.refetch()} />
    }
    if (!orgs.orgs.some(o => o.personaId === release.data.orgPersonaId)) {
      return <ComposerState kind="notFound" />
    }
  }

  if (!opened) setOpened(true)

  return (
    <ReleaseComposer
      orgs={orgs.orgs}
      initialRelease={releaseId === null ? null : (release.data ?? null)}
      onCreated={onCreated}
      publishPanel={context => <PublishPanel context={context} ended={ended} />}
      returnedBanner={context => <ReturnedBanner context={context} />}
      returnedBannerOnDraft={returnStands}
      wireRecord={context => <AuthorWireRecord context={context} />}
      {...(slots ?? {})}
      {...(debounceMs === undefined ? {} : { debounceMs })}
    />
  )
}
