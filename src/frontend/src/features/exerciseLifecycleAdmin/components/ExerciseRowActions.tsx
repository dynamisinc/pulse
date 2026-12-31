/**
 * features/exerciseLifecycleAdmin/components/ExerciseRowActions.tsx
 * ---------------------------------------------------------------------------
 * The ACTIONS cell of one org exercise row (demo-feedback story 22, DF-35).
 *
 *  - **Add me as planner** for an org admin on a row they do not plan, unless it is archived,
 *    behind `JoinAsPlannerDialog` (#1130). "Open console" is there once they do.
 *  - **Rename** on every row: opens `RenameExerciseDialog`.
 *  - **Archive** only does something on a COMPLETED exercise, or one in Build that has run, behind
 *    `ArchiveExerciseDialog`. On any other live state the button is shown
 *    disabled AND the reason is visible text beside it, "End the exercise
 *    first" (the AC: not tooltip-only), tied to the button with
 *    `aria-describedby` so a screen reader hears it too. An ARCHIVED row has no
 *    Archive button at all: it is already archived, and its status cell says so.
 *  - **Restore** only on an ARCHIVED row and only for an org admin, behind
 *    `RestoreExerciseDialog` (#580).
 *  - **Reset** on a STAGED or COMPLETED row, behind `ResetExerciseDialog` (#580).
 *  - **Duplicate** on every row, in any state, behind `DuplicateExerciseDialog` (#76).
 *  - **Delete** only on a row in BUILD that never ran, behind `DeleteExerciseDialog` (#581), which
 *    types the exercise's name. The row goes with it, so focus moves to the table.
 *
 * ## Focus after a successful archive or restore
 * MUI returns focus to the control that opened a dialog, but a successful
 * archive REMOVES that control (the row re-reads as archived) and moves the row
 * to the end of the table, so focus would fall to `<body>` and a keyboard user
 * would lose their place. So once the dialog has closed AND the refreshed row
 * reads the new status, focus goes to this row's Rename button, which survives. It
 * only moves focus that was lost (on `<body>`) or still inside this row, so a
 * person who has already moved on is never pulled back.
 *
 * Who sees which actions (story 17): each needs its own permission, `can('renameExercise')`,
 * `can('archiveExercise')` or `can('deleteExercise')` (org admin, planner); a controller sees
 * none of them. The page only mounts for the DF-20 roles (planner, org admin, controller). An evaluator never reaches
 * `/staff/exercises` (the not-allowed page), so it never sees these actions;
 * `orgAdminSurfaceFamily.test.tsx` asserts that.
 *
 * World: STAFF (COBRA). FontAwesome only; MUI 9 `sx`-only system props.
 */

import { useEffect, useId, useRef, useState } from 'react'
import { Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faBoxArchive,
  faClockRotateLeft,
  faCopy,
  faPen,
  faRotateLeft,
  faTrash,
  faUserPlus,
} from '@fortawesome/free-solid-svg-icons'
import { CobraSecondaryButton } from '@/theme/styledComponents'
import { useOptionalSession, usePermissions } from '@/core/auth'
import { useOptionalExerciseContext } from '@/core/exerciseContext'
import { sameExercise } from '@/features/staff/components/switcherShared'
import { useStaffAssignments } from '@/features/staff/hooks/useStaffAssignments'
import { ArchiveExerciseDialog } from './ArchiveExerciseDialog'
import { DeleteExerciseDialog } from './DeleteExerciseDialog'
import { DuplicateExerciseDialog } from './DuplicateExerciseDialog'
import { JoinAsPlannerDialog } from './JoinAsPlannerDialog'
import { OpenConsoleButton } from './OpenConsoleButton'
import { RenameExerciseDialog } from './RenameExerciseDialog'
import { ResetExerciseDialog } from './ResetExerciseDialog'
import { RestoreExerciseDialog } from './RestoreExerciseDialog'
import {
  isArchivedStatus,
  isBuildStatus,
  isCompletedStatus,
  isResettableStatus,
} from './exerciseRowStatus'
import type { OrgExercise } from '../types'

/** The visible reason a non-completed exercise cannot be archived (story 22 AC, verbatim). */
export const ARCHIVE_DISABLED_TEXT = 'End the exercise first'

const ACTION_BUTTON_SX = {
  minWidth: 0,
  whiteSpace: 'nowrap',
  paddingLeft: '12px',
  paddingRight: '12px',
} as const

export interface ExerciseRowActionsProps {
  readonly exercise: OrgExercise
  /** Tells the table that this row's exercise was deleted, so it can take the lost focus. */
  readonly onDeleted: (exerciseId: string) => void
}

/** One row's actions and the dialogs they open. See the module header. */
export function ExerciseRowActions({ exercise, onDeleted }: ExerciseRowActionsProps) {
  const [open, setOpen] = useState<
    'join' | 'rename' | 'duplicate' | 'archive' | 'restore' | 'reset' | 'delete' | null
  >(null)
  // Set by a successful archive or restore; consumed once the row reads the status it waits for.
  const [focusRenameOnceArchived, setFocusRenameOnceArchived] = useState<boolean | null>(null)
  // Set when the delete or restore dialog closes: a refusal re-reads the row, which can take the button with it.
  const [checkFocus, setCheckFocus] = useState(false)
  const rowRef = useRef<HTMLDivElement>(null)
  const renameRef = useRef<HTMLButtonElement>(null)
  const reasonId = useId()
  // Story 17: rename and archive are org-admin / planner; a controller would get a 403, so the
  // actions are absent (a controller still sees the row's status in the table).
  const permissions = usePermissions()
  // WR-005: ... and, per row, only where the server says the caller manages it (a planner only
  // plans some exercises). A backend that predates the field omits it: org admin manages all.
  const manages = exercise.canManage ?? permissions.role === 'orgAdmin'
  const canRename = manages && permissions.can('renameExercise')
  const canDuplicate = manages && permissions.can('duplicateExercise')
  const canArchive = manages && permissions.can('archiveExercise')
  const canRestore = manages && permissions.can('unarchiveExercise')
  const canReset = manages && permissions.can('resetExercise')
    && isResettableStatus(exercise.status)
  const canDelete = manages && permissions.can('deleteExercise')
    && isBuildStatus(exercise.status) && exercise.hasRun === false
  const archived = isArchivedStatus(exercise.status)
  // The server's own rule: a run that has ended, or one that ran and is back in Build.
  const canArchiveNow = isCompletedStatus(exercise.status)
    || (isBuildStatus(exercise.status) && exercise.hasRun === true)
  // Offered for an exercise the caller holds a role in, unless this console is already in it.
  const activeId = useOptionalExerciseContext()?.exerciseId
  const isActive = activeId !== undefined && sameExercise(activeId, exercise.exerciseId)
  const assignments = useStaffAssignments().data
  const assignment = assignments?.find(a => sameExercise(a.exerciseId, exercise.exerciseId))
  const isAssigned = assignment !== undefined
  const personId = useOptionalSession()?.personId ?? null
  // Only once the assignments have loaded: until then nobody can say they do not plan it.
  const canJoin = permissions.can('joinAsPlanner') && assignments !== undefined
    && assignment?.role !== 'planner' && personId !== null && !archived

  // See "Focus after a successful archive" in the module header. Runs after the
  // commit that both unmounts the dialog (MUI's own focus restore runs first) and
  // shows the row archived (its DOM move has already happened).
  useEffect(() => {
    if (focusRenameOnceArchived !== archived || open !== null) return
    setFocusRenameOnceArchived(null)
    const active = document.activeElement
    const focusWasLost = active === null || active === document.body
    if (focusWasLost || (rowRef.current?.contains(active) ?? false)) {
      renameRef.current?.focus()
    }
  }, [focusRenameOnceArchived, open, archived])

  useEffect(() => {
    if (!checkFocus || open !== null) return
    setCheckFocus(false)
    if (document.activeElement !== null && document.activeElement !== document.body) return
    const survivor = renameRef.current ?? rowRef.current?.closest<HTMLElement>('[role="group"]')
    survivor?.focus()
  }, [checkFocus, open])

  return (
    <Stack
      ref={rowRef}
      direction="row"
      data-testid={`org-exercise-actions-${exercise.exerciseId}`}
      sx={{ alignItems: 'center', gap: 1, flexWrap: 'wrap' }}
    >
      {isAssigned && !isActive && !archived && (
        <OpenConsoleButton exerciseId={exercise.exerciseId} exerciseName={exercise.name} />
      )}

      {canJoin && (
        <CobraSecondaryButton
          type="button"
          size="small"
          startIcon={<FontAwesomeIcon icon={faUserPlus} aria-hidden="true" />}
          onClick={() => setOpen('join')}
          aria-label={`Add me as planner to ${exercise.name}`}
          sx={ACTION_BUTTON_SX}
        >
          Add me as planner
        </CobraSecondaryButton>
      )}

      {canRename && (
        <CobraSecondaryButton
          type="button"
          size="small"
          startIcon={<FontAwesomeIcon icon={faPen} aria-hidden="true" />}
          ref={renameRef}
          onClick={() => setOpen('rename')}
          aria-label={`Rename ${exercise.name}`}
          sx={ACTION_BUTTON_SX}
        >
          Rename
        </CobraSecondaryButton>
      )}

      {canDuplicate && (
        <CobraSecondaryButton
          type="button"
          size="small"
          startIcon={<FontAwesomeIcon icon={faCopy} aria-hidden="true" />}
          onClick={() => setOpen('duplicate')}
          aria-label={`Duplicate ${exercise.name}`}
          sx={ACTION_BUTTON_SX}
        >
          Duplicate
        </CobraSecondaryButton>
      )}

      {archived || !canArchive ? null : (
        <>
          <CobraSecondaryButton
            type="button"
            size="small"
            startIcon={<FontAwesomeIcon icon={faBoxArchive} aria-hidden="true" />}
            onClick={() => setOpen('archive')}
            disabled={!canArchiveNow}
            aria-label={`Archive ${exercise.name}`}
            aria-describedby={canArchiveNow ? undefined : reasonId}
            sx={ACTION_BUTTON_SX}
          >
            Archive
          </CobraSecondaryButton>
          {canArchiveNow ? null : (
            <Typography
              id={reasonId}
              variant="caption"
              data-testid={`org-exercise-archive-reason-${exercise.exerciseId}`}
              sx={{ color: 'text.secondary' }}
            >
              {ARCHIVE_DISABLED_TEXT}
            </Typography>
          )}
        </>
      )}

      {archived && canRestore && (
        <CobraSecondaryButton
          type="button"
          size="small"
          startIcon={<FontAwesomeIcon icon={faRotateLeft} aria-hidden="true" />}
          onClick={() => setOpen('restore')}
          aria-label={`Restore ${exercise.name}`}
          sx={ACTION_BUTTON_SX}
        >
          Restore
        </CobraSecondaryButton>
      )}

      {canReset && (
        <CobraSecondaryButton
          type="button"
          size="small"
          startIcon={<FontAwesomeIcon icon={faClockRotateLeft} aria-hidden="true" />}
          onClick={() => setOpen('reset')}
          aria-label={`Reset ${exercise.name}`}
          sx={ACTION_BUTTON_SX}
        >
          Reset
        </CobraSecondaryButton>
      )}

      {/* Only before a first run: after one, archiving is the way to put an exercise away. */}
      {canDelete && (
        <CobraSecondaryButton
          type="button"
          size="small"
          startIcon={<FontAwesomeIcon icon={faTrash} aria-hidden="true" />}
          onClick={() => setOpen('delete')}
          aria-label={`Delete ${exercise.name}`}
          sx={ACTION_BUTTON_SX}
        >
          Delete
        </CobraSecondaryButton>
      )}

      {open === 'join' && personId !== null && (
        <JoinAsPlannerDialog
          exercise={exercise}
          personId={personId}
          current={assignment}
          onClose={() => {
            // The button that opened it goes once they plan the exercise.
            setCheckFocus(true)
            setOpen(null)
          }}
        />
      )}
      {open === 'reset' && (
        <ResetExerciseDialog
          exercise={exercise}
          onClose={wasReset => {
            // The Reset button left with the old state.
            if (wasReset) setFocusRenameOnceArchived(false)
            setOpen(null)
          }}
        />
      )}
      {open === 'delete' && (
        <DeleteExerciseDialog
          exercise={exercise}
          onClose={() => {
            setCheckFocus(true)
            setOpen(null)
          }}
          onDeleted={onDeleted}
        />
      )}
      {open === 'duplicate' && (
        <DuplicateExerciseDialog exercise={exercise} onClose={() => setOpen(null)} />
      )}
      {open === 'rename' && (
        <RenameExerciseDialog exercise={exercise} onClose={() => setOpen(null)} />
      )}
      {open === 'restore' && (
        <RestoreExerciseDialog
          exercise={exercise}
          onClose={() => {
            setCheckFocus(true)
            setOpen(null)
          }}
          onRestored={() => {
            setFocusRenameOnceArchived(false)
            setOpen(null)
          }}
        />
      )}
      {open === 'archive' && (
        <ArchiveExerciseDialog
          exercise={exercise}
          onClose={() => setOpen(null)}
          onArchived={() => {
            setFocusRenameOnceArchived(true)
            setOpen(null)
          }}
        />
      )}
    </Stack>
  )
}
