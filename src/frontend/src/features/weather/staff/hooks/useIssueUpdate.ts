/**
 * features/weather/staff/hooks/useIssueUpdate.ts
 * ---------------------------------------------------------------------------
 * `useIssueUpdate()`: the follow-up mutation (weather-source story 11; story 05's helper). STAFF
 * world. `run(id, action)` creates the pre-filled draft and resolves with it (or `null` after
 * setting `error`); on success the content list is invalidated so the new draft appears in the
 * shell's list. Story 12 (the timeline panel) reuses this hook for its own follow-up buttons.
 */

import { useCallback, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ChannelContentStaffDto } from '@/features/channels/contract'
import { contentKeys } from '@/features/controller/content/useContentData'
import type { FollowUpAction } from '../model/followUp'
import { issueUpdate, IssueUpdateError } from '../services/issueUpdate'

export interface UseIssueUpdateResult {
  readonly run: (id: string, action: FollowUpAction) => Promise<ChannelContentStaffDto | null>
  readonly pending: boolean
  readonly error: IssueUpdateError | null
  readonly clearError: () => void
}

export function useIssueUpdate(): UseIssueUpdateResult {
  const client = useQueryClient()
  const { exerciseId } = useExerciseContext()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<IssueUpdateError | null>(null)

  const run = useCallback(async (id: string, action: FollowUpAction) => {
    setPending(true)
    setError(null)
    try {
      const draft = await issueUpdate(id, action)
      await client.invalidateQueries({ queryKey: contentKeys.all(exerciseId) })
      return draft
    } catch (caught) {
      setError(caught instanceof IssueUpdateError ? caught : new IssueUpdateError('failed', 'The follow-up could not be created.'))
      return null
    } finally {
      setPending(false)
    }
  }, [client, exerciseId])

  return { run, pending, error, clearError: () => setError(null) }
}
