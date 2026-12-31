/**
 * features/exerciseLifecycleAdmin/hooks/useExerciseRowActions.ts
 * ---------------------------------------------------------------------------
 * React Query 5 mutations behind the org exercise table's row actions
 * (demo-feedback story 22, DF-35): RENAME, ARCHIVE,
 * RESTORE and RESET (#580), DELETE (#581), DUPLICATE (#76) and ADD ME AS PLANNER (#1130).
 *
 * Both INVALIDATE the org exercise list on success rather than writing the
 * returned row into the cache, for the same reason `useCreateExercise` does: the
 * server owns the organization's portfolio, so after a write the list asks it
 * again (and the stateful mock proves the write happened).
 *
 * ## The other places an exercise's name and status show
 *  - The exercise SWITCHER lists the caller's assignments by name and status
 *    (`['staff', 'assignments']`), so a rename AND an archive invalidate that
 *    query too.
 *  - The staff HEADER shows the ACTIVE exercise's name and status pill from the
 *    exercise scope (`ExerciseContextProvider`, not React Query, which re-reads
 *    only when asked). When the renamed or archived exercise IS the active one,
 *    the scope is re-resolved from the server (its refresh takes no arguments:
 *    the server, not this hook, says what the scope is), so the header stops
 *    saying the old name, or ENDEX for an exercise the table calls Archived. A
 *    refresh failure is the provider's own fail-closed path; it is not
 *    re-thrown here.
 *  - The planner's SETTINGS block (`EXERCISE_SETTINGS_QUERY_KEY`) is the active
 *    exercise's, and its save is a FULL REPLACE that sends `name` back. A cached
 *    block from before a rename would show the old name and, on an unrelated
 *    save, silently write it back over the rename. So renaming the ACTIVE
 *    exercise re-reads that block now (`refetchType: 'all'`: the panel is
 *    normally unmounted while this page is open, and a plain invalidate would
 *    leave the old name on screen until a remount's refetch landed). Renaming
 *    any OTHER exercise cannot reach it: the block is always the active
 *    exercise's, and switching exercise reloads the whole console
 *    (`useSetActiveExercise`), which starts with an empty cache.
 *
 * ## A 404 or 409 means the list is stale
 * Another tab (or person) renamed, archived or removed the exercise, so the row
 * this dialog was opened from no longer matches the server. Both error paths
 * re-read the org list as well, so the table catches up while the dialog says
 * what happened.
 *
 * No client telemetry: `exercise.renamed` / `exercise.archived` are emitted
 * server-side in the same unit of work as the write.
 *
 * World: STAFF. Pure data hooks: no UI, no COBRA.
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query'
import {
  useOptionalExerciseScopeRefresh,
  useResolvedScope,
  type ExerciseScopeRefresh,
} from '@/core/exerciseContext'
import { EXERCISE_SETTINGS_QUERY_KEY } from '@/features/planner/hooks/useExerciseSettings'
import {
  changeStaffRole,
  getStaffRoster,
  grantStaffRole,
  StaffAssignmentError,
} from '@/features/planner/services/staffAssignmentService'
import { STAFF_ASSIGNMENTS_QUERY_KEY } from '@/features/staff/hooks/useStaffAssignments'
import {
  archiveOrgExercise,
  deleteOrgExercise,
  duplicateOrgExercise,
  isExerciseNotFoundError,
  isNotArchivedError,
  isNotCompletedError,
  isNotDeletableError,
  isNotResettableError,
  isOutcomeUnknownError,
  previewOrgExerciseReset,
  renameOrgExercise,
  resetOrgExercise,
  unarchiveOrgExercise,
  type OrgExerciseError,
} from '../services/orgExercisesService'
import type { DuplicateExerciseResult, OrgExercise, ResetExerciseResult } from '../types'
import { ORG_EXERCISES_QUERY_KEY } from './useOrgExercises'

/** What the rename mutation takes. */
export interface RenameExerciseInput {
  readonly exerciseId: string
  readonly name: string
}

/** What the delete and reset mutations take. */
export interface DeleteExerciseInput {
  readonly exerciseId: string
  /** The name the person typed; the server compares it with the one it holds. */
  readonly confirmName: string
}

/** Re-reads the org list when the server says the row was stale (404 or 409). */
async function invalidateOnStaleRow(queryClient: QueryClient, error: OrgExerciseError) {
  if (isExerciseNotFoundError(error) || isNotCompletedError(error)
    || isNotArchivedError(error) || isNotDeletableError(error)
    || isNotResettableError(error)) {
    await queryClient.invalidateQueries({ queryKey: ORG_EXERCISES_QUERY_KEY })
  }
}

/**
 * The active exercise and its refresh, or nulls at ORG scope (#967): Exercise Management is an
 * org admin's home page, where no exercise is active, so no row can be "the active one" and there
 * is no scope to refresh. Inside an exercise both are the provider's, exactly as before.
 */
function useActiveExerciseScope(): {
  activeExerciseId: string | null
  refreshScope: ExerciseScopeRefresh | undefined
} {
  const resolvedScope = useResolvedScope()
  const refreshScope = useOptionalExerciseScopeRefresh()
  return resolvedScope.kind === 'exercise'
    ? { activeExerciseId: resolvedScope.scope.exerciseId, refreshScope }
    : { activeExerciseId: null, refreshScope: undefined }
}

/**
 * Renames one of the organization's exercises. On success the org list and the
 * switcher's assignments re-read; when the renamed exercise is the active one,
 * its settings block re-reads and the scope re-resolves (the header's name).
 * See the module header.
 */
export function useRenameExercise(): UseMutationResult<
  OrgExercise,
  OrgExerciseError,
  RenameExerciseInput
> {
  const queryClient = useQueryClient()
  const { activeExerciseId, refreshScope } = useActiveExerciseScope()

  return useMutation<OrgExercise, OrgExerciseError, RenameExerciseInput>({
    mutationFn: ({ exerciseId, name }) => renameOrgExercise(exerciseId, name),
    onSuccess: async (_renamed, { exerciseId }) => {
      const isActive = exerciseId === activeExerciseId
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ORG_EXERCISES_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: STAFF_ASSIGNMENTS_QUERY_KEY }),
        // The settings save is a full replace: a cached pre-rename block would write
        // the old name back. Re-read it even while the panel is unmounted.
        ...(isActive
          ? [queryClient.invalidateQueries({
            queryKey: EXERCISE_SETTINGS_QUERY_KEY,
            refetchType: 'all',
          })]
          : []),
      ])
      if (isActive) {
        // The provider handles (and fails closed on) its own refresh failure.
        await refreshScope?.().catch(() => undefined)
      }
    },
    onError: error => invalidateOnStaleRow(queryClient, error),
  })
}

/**
 * Archives one completed exercise (takes its id). On success the org list and the
 * switcher's assignments re-read, and the scope re-resolves when the archived
 * exercise is the active one (the header's status pill). The list also re-reads
 * on a stale row. See the module header.
 */
export function useArchiveExercise(): UseMutationResult<OrgExercise, OrgExerciseError, string> {
  const queryClient = useQueryClient()
  const { activeExerciseId, refreshScope } = useActiveExerciseScope()

  return useMutation<OrgExercise, OrgExerciseError, string>({
    mutationFn: exerciseId => archiveOrgExercise(exerciseId),
    onSuccess: async (_archived, exerciseId) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ORG_EXERCISES_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: STAFF_ASSIGNMENTS_QUERY_KEY }),
      ])
      if (exerciseId === activeExerciseId) {
        // The provider handles (and fails closed on) its own refresh failure.
        await refreshScope?.().catch(() => undefined)
      }
    },
    onError: error => invalidateOnStaleRow(queryClient, error),
  })
}

/**
 * Restores one archived exercise (takes its id). The same places show its status as after an
 * archive, so the same reads are refreshed.
 */
export function useUnarchiveExercise(): UseMutationResult<OrgExercise, OrgExerciseError, string> {
  const queryClient = useQueryClient()
  const { activeExerciseId, refreshScope } = useActiveExerciseScope()

  return useMutation<OrgExercise, OrgExerciseError, string>({
    mutationFn: exerciseId => unarchiveOrgExercise(exerciseId),
    onSuccess: async (_restored, exerciseId) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ORG_EXERCISES_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: STAFF_ASSIGNMENTS_QUERY_KEY }),
      ])
      if (exerciseId === activeExerciseId) {
        // The provider handles (and fails closed on) its own refresh failure.
        await refreshScope?.().catch(() => undefined)
      }
    },
    onError: error => invalidateOnStaleRow(queryClient, error),
  })
}

/**
 * Deletes one exercise that never ran. On success the org list and the switcher's assignments
 * re-read. The scope is never touched: the server refuses to delete the exercise this session is
 * signed in to, so the deleted one cannot be the active one.
 */
export function useDeleteExercise(): UseMutationResult<
  void,
  OrgExerciseError,
  DeleteExerciseInput
> {
  const queryClient = useQueryClient()

  return useMutation<void, OrgExerciseError, DeleteExerciseInput>({
    mutationFn: ({ exerciseId, confirmName }) => deleteOrgExercise(exerciseId, confirmName),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ORG_EXERCISES_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: STAFF_ASSIGNMENTS_QUERY_KEY }),
      ])
    },
    onError: error => invalidateOnStaleRow(queryClient, error),
  })
}

/**
 * Makes a new exercise from an existing one. The copy takes the source's staff team, so the switcher's
 * assignments re-read as well as the org list. The source is unchanged, so the scope is not touched.
 */
export function useDuplicateExercise(): UseMutationResult<
  DuplicateExerciseResult,
  OrgExerciseError,
  RenameExerciseInput
> {
  const queryClient = useQueryClient()

  return useMutation<DuplicateExerciseResult, OrgExerciseError, RenameExerciseInput>({
    mutationFn: ({ exerciseId, name }) => duplicateOrgExercise(exerciseId, name),
    // Also after a failure: when only the answer was lost, the copy exists and the list must show it.
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ORG_EXERCISES_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: STAFF_ASSIGNMENTS_QUERY_KEY }),
      ])
    },
  })
}

/** Counts what a reset would remove. Read afresh each time the dialog opens. */
export function useExerciseResetPreview(
  exerciseId: string,
  enabled: boolean,
): UseQueryResult<ResetExerciseResult, OrgExerciseError> {
  return useQuery<ResetExerciseResult, OrgExerciseError>({
    queryKey: ['org', 'exercise-reset', exerciseId],
    queryFn: () => previewOrgExerciseReset(exerciseId),
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
}

/**
 * Takes one exercise back to Build without its run. When it is the active one, everything this
 * console has read belongs to the run that is gone, so all of it re-reads and the scope re-resolves.
 */
export function useResetExercise(): UseMutationResult<
  ResetExerciseResult,
  OrgExerciseError,
  DeleteExerciseInput
> {
  const queryClient = useQueryClient()
  const { activeExerciseId, refreshScope } = useActiveExerciseScope()

  return useMutation<ResetExerciseResult, OrgExerciseError, DeleteExerciseInput>({
    mutationFn: ({ exerciseId, confirmName }) => resetOrgExercise(exerciseId, confirmName),
    onSuccess: async (_reset, { exerciseId }) => {
      if (exerciseId !== activeExerciseId) {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ORG_EXERCISES_QUERY_KEY }),
          queryClient.invalidateQueries({ queryKey: STAFF_ASSIGNMENTS_QUERY_KEY }),
        ])
        return
      }
      await queryClient.invalidateQueries({
        // The dialog is still open; its count is of the run that has just gone.
        predicate: query => query.queryKey[1] !== 'exercise-reset',
      })
      await refreshScope?.().catch(() => undefined)
    },
    onError: error => (isOutcomeUnknownError(error)
      ? queryClient.invalidateQueries({ queryKey: ORG_EXERCISES_QUERY_KEY })
      : invalidateOnStaleRow(queryClient, error)),
  })
}

/** What {@link useJoinAsPlanner} takes. */
export interface JoinAsPlannerInput {
  readonly exerciseId: string
  /** The signed-in org admin's own person. */
  readonly personId: string
}

/**
 * Makes a person a planner of an exercise. Somebody who already works in it in another role holds
 * one enrollment there, so that one's role changes instead of a second being added.
 */
async function joinAsPlanner({ exerciseId, personId }: JoinAsPlannerInput): Promise<void> {
  try {
    await grantStaffRole(exerciseId, personId, 'planner')
  } catch (error) {
    if (!(error instanceof StaffAssignmentError) || error.code !== 'conflicting-enrollment') {
      throw error
    }
    const own = (await getStaffRoster(exerciseId)).enrollments.find(e => e.personId === personId)
    if (own === undefined) throw error // Theirs is a participant's enrollment: nothing to change here.
    if (own.role !== 'planner') await changeStaffRole(own.id, 'planner')
  }
}

/** Adds the signed-in org admin to an exercise as a planner, then re-reads what they can open. */
export function useJoinAsPlanner(): UseMutationResult<void, Error, JoinAsPlannerInput> {
  const queryClient = useQueryClient()

  return useMutation<void, Error, JoinAsPlannerInput>({
    mutationFn: joinAsPlanner,
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ORG_EXERCISES_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: STAFF_ASSIGNMENTS_QUERY_KEY }),
      ])
    },
  })
}
