/**
 * features/press/composer/revise/ReviseContainer.tsx
 * ---------------------------------------------------------------------------
 * `/press/compose/:releaseId/revise`: a press officer updates their own PUBLISHED release
 * (press-room story 11; PRS-005, Q6). Story 07's `<ReleaseComposer mode="revise">` with the
 * `RevisePanel` below the sheet; nothing is saved until the one confirmation.
 *
 *   ended / read-only session    -> the ended or read-only state (`useCanWrite`), checked only
 *                                   on OPENING: a sheet open at EndEx keeps its text
 *   not a press officer          -> the composer's read-only state
 *   unknown / another org's id   -> the composer's not-found
 *   retracted                    -> not-found (there is nothing to update; no retract UI, Q6)
 *   not yet published            -> the ordinary release sheet
 *
 * The release is read FRESH on every visit (its `version` is the concurrency token, so a
 * cached copy would raise false conflicts). After `revise` answers, the sheet closes to the
 * release page, which shows the "Updated" marker.
 *
 * World: participant. No COBRA, no MUI.
 */

import { useCallback, useEffect, useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import { useCanWrite, useExerciseEndedFlag } from '@/features/participant-shell/writeGate'
import type { ReleaseAuthorDto, ReleaseOrgDto } from '../../contract'
import { fetchRelease, PressApiError, useReleaseOrgs } from '../../data'
import { pressReleaseKey, pressRootKey } from '../../data/pressKeys'
import { composePath } from '../../pages/composePath'
import { ComposerState } from '../sheet/ComposerState'
import { ReleaseComposer } from '../sheet/ReleaseComposer'
import { RevisePanel, type UnsentChanges } from './RevisePanel'
import { RELEASE_UPDATED_STATE } from './revisePath'

export function ReviseContainer({ releaseId }: { readonly releaseId: string }) {
  const { exerciseId } = useExerciseContext()
  const canWrite = useCanWrite()
  const ended = useExerciseEndedFlag()
  const [opened, setOpened] = useState(false)
  const orgs = useReleaseOrgs()
  const query = useQuery({
    queryKey: [...pressRootKey(exerciseId), 'revise', releaseId],
    queryFn: ({ signal }) => fetchRelease(releaseId, signal),
    enabled: orgs.status === 'ready',
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: (count, error) => count < 2 && !(error instanceof PressApiError && error.status === 404),
  })

  useEffect(() => {
    document.title = 'Update release \u00b7 The Wire Room'
  }, [])

  if (!canWrite && !opened) return <ComposerState kind={ended ? 'ended' : 'readOnly'} />
  if (orgs.status === 'loading') return <ComposerState kind="loading" />
  if (orgs.status === 'none') return <ComposerState kind="readOnly" />
  if (orgs.status === 'error') return <ComposerState kind="error" onRetry={() => void orgs.refetch()} />
  // Data wins over a later refetch error: an open sheet (and its unsent text) is never replaced.
  if (query.data === undefined) {
    if (!query.isError) return <ComposerState kind="loading" />
    const missing = query.error instanceof PressApiError
      && (query.error.status === 404 || query.error.status === 403)
    return missing
      ? <ComposerState kind="notFound" />
      : <ComposerState kind="error" onRetry={() => void query.refetch()} />
  }
  const release = query.data
  if (!orgs.orgs.some(o => o.personaId === release.orgPersonaId) || release.state === 'retracted') {
    return <ComposerState kind="notFound" />
  }
  if (!opened) setOpened(true)
  return <ReviseSheet first={release} orgs={orgs.orgs} />
}

function ReviseSheet({ first, orgs }: {
  readonly first: ReleaseAuthorDto
  readonly orgs: readonly ReleaseOrgDto[]
}) {
  const { exerciseId } = useExerciseContext()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [base, setBase] = useState(first)
  const [note, setNote] = useState('')
  const [unsent, setUnsent] = useState<readonly UnsentChanges[]>([])
  const [done, setDone] = useState<ReleaseAuthorDto | null>(null)

  const onRevised = useCallback((release: ReleaseAuthorDto) => {
    queryClient.setQueryData(pressReleaseKey(exerciseId, release.id), release)
    setDone(release)
  }, [exerciseId, queryClient])

  // Navigate once the sheet (and its leave guard) has unmounted.
  useEffect(() => {
    if (done === null) return
    void navigate(done.permalink ?? '/press', { replace: true, state: RELEASE_UPDATED_STATE })
  }, [done, navigate])

  if (done !== null) return <ComposerState kind="loading" />
  if (base.state !== 'published') return <Navigate to={composePath(base.id)} replace />

  return (
    <ReleaseComposer
      key={base.version}
      mode="revise"
      orgs={orgs}
      initialRelease={base}
      unsavedExtra={note.trim() !== ''}
      wireRecord={context => (
        <RevisePanel
          context={context}
          note={note}
          onNote={setNote}
          unsent={unsent}
          backTo={base.permalink ?? '/press'}
          onRevised={onRevised}
          onLoadTheirs={next => {
            setUnsent(previous => [...previous, next])
            setBase(next.theirs)
          }}
        />
      )}
    />
  )
}
