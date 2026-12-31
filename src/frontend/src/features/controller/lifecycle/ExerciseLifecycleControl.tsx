/**
 * features/controller/lifecycle/ExerciseLifecycleControl.tsx
 * ---------------------------------------------------------------------------
 * The console's **Start exercise** / **End exercise** control (demo-polish C6,
 * docs/features/demo-polish/23-preview-and-startex.md, #442; exercise-configuration/03 COR-032;
 * CTL-033, NFR-001). STAFF world: COBRA controls (`@/theme/styledComponents`), FontAwesome
 * only, MUI 9 `sx`-only, dense and keyboard-first -- unmistakably the machine, never a
 * participant surface.
 *
 * WHAT IT SHOWS (gated by the SERVER's allowed transitions -- `useExerciseLifecycle`):
 *   - **Start exercise** for a STAGED exercise (`live` is its legal next state). A PAUSED
 *     exercise also reaches `live`, but that is a resume -- the world-steering tier control's
 *     job -- so it is not offered here as a second "Start exercise";
 *   - **End exercise** while `completed` is a legal next state (a live or paused exercise);
 *   - **End exercise, locked** instead, when the server says End is turned off for this exercise
 *     (#941, a protected showcase exercise): a disabled button with a lock icon and the reason
 *     beside it as text ("End is turned off for this exercise."), so a controller is told why
 *     rather than left looking for a missing control. The server refuses that End regardless;
 *     this only decides how it is shown.
 *   - **Reopen exercise** for a COMPLETED exercise (#580, "we ended by mistake"): it opens a plain
 *     confirm, returns the exercise to live and resumes the scenario clock where it ended;
 *   - nothing to press otherwise (build, archived): the control then shows only the
 *     last result and any error, or renders nothing at all if there is neither.
 * While Start is offered it also shows a one-line, INFORMATIONAL readiness summary
 * (`StagedReadinessSummary`, exercise-build-golive story 04): "all blocking items done" or "N
 * blocking items open - starting is still allowed". It never gates Start (the server does not).
 * Start opens a one-step confirm (`StartExerciseDialog`, #1120) that names the exercise and says
 * what starts: a stray click during set-up must not start the clock for everyone. It is lighter
 * than End's typed word. EndEx does not undo a start; the mitigation for a premature one is PAUSE
 * (the world-steering tier control), which holds the world while the presenter recovers.
 * End opens the type-to-confirm dialog (`EndExerciseDialog`), naming the exercise.
 *
 * WHAT HAPPENS NEXT. A success updates the buttons from the response and re-resolves the exercise
 * scope, so the staff header's state pill moves (LIVE -> ENDEX) -- see the hook. Under mock data
 * the same path runs against a simulated machine. A success whose answer is for a DIFFERENT
 * exercise than the one shown (the session was switched from another tab) is not announced and
 * does not close the End dialog: the control drops into its "different exercise" state (nothing
 * to press), the scope is re-resolved, and the reason -- the change went to the session's
 * exercise, it is not confirmed for the one on screen -- is shown as text, in the dialog if open.
 *
 * ERRORS ARE TEXT. A failed read shows "Exercise state unavailable" with a **Retry** button; a
 * refused or failed transition shows an icon, a bold lead-in and the reason (the server's own
 * sentence for a 409), `role="alert"`. A failed End shows its reason inside the dialog instead,
 * where the controller is looking. Nothing here is conveyed by colour alone (NFR-001): every
 * state has words, the buttons carry text labels as well as icons, and a successful change is
 * confirmed in a polite live region ("Exercise started. The state is now LIVE.").
 *
 * AN OUTCOME ALREADY REACHED IS A SUCCESS, NOT AN ERROR (Gate-2 W-1). When a request fails in a
 * way that leaves the state unknown (a lost answer, a 409 because another controller got there
 * first) the hook re-reads the server; if the exercise is already at the target it resolves as a
 * success, and the live region says so ("The exercise had already ended. The state is now
 * ENDEX.") -- an announcement, never silence -- the End dialog (if open) closes, and focus moves
 * to this group. The live-region text is cleared after {@link STATUS_CLEAR_MS}: the state it names
 * can change under it (a later freeze), so it must not linger as a claim.
 *
 * ABSENT FOR NON-CONTROLLERS. The control renders nothing -- and, because the inner component
 * never mounts, issues no request -- unless the signed-in role is `controller`. The role is the
 * REAL session's (`useOptionalSession().role`: staff routes sit under the `SessionProvider` that
 * `app-shell/routes.tsx` hoists above `RoleAwareEntry`). There is deliberately NO prop to
 * override it: a control that can be told "you are a controller" is a control that can be shown
 * to the wrong role; tests choose the session instead (`lifecycle.sessionKit.testUtils`). With no
 * session at all it FAILS CLOSED -- renders nothing -- rather than crash the console (the
 * non-throwing read; see `core/auth`). NOT `useControllerIdentity().role`: that is a hard-coded
 * `'controller'` mock, so gating on it would be a no-op. This hides a control, it does not
 * authorize anything: the server gates both endpoints to a staff session assigned to the
 * resolved exercise (401 / 403) -- ANY assigned staff role, not only controllers -- so the
 * controller-only rule is a client-side convention until the server enforces it too.
 *
 * KEYBOARD (NFR-001). Both buttons are native buttons in the tab order. While a request is in
 * flight the dialog's buttons stay focusable (`aria-disabled`, reading "Starting...") rather than
 * `disabled`, so keyboard focus is not dropped mid-request, and a press is ignored. When a
 * success removes the button that held focus (Start disappears once the exercise is live; End
 * once it has ended) focus moves to this control's group, which is programmatically focusable,
 * so a keyboard user is never stranded on <body>. The group stays mounted after a success even
 * with nothing left to press, for exactly that reason (and so its live region keeps announcing).
 *
 * TOUCH (mobile-tablet story 15, D5-025). On a COARSE pointer the Start / End exercise buttons are
 * real 44px boxes; see `EndExerciseDialog` for the deliberate confirm (arming delay, 44px
 * spacing, keyboard-safe layout). Opening the dialog is the FIRST of the two taps; the trigger
 * never sits under the dialog's confirm (the dialog is centred, the trigger lives in the command
 * band). Role gating is unchanged: non-controllers render nothing.
 *
 * MOUNTING. The orchestrator mounts this in `ControllerConsole`'s header row through the
 * `lifecycleSlot` prop (`ControllerConsoleRoute.tsx`); see `./README.md`.
 */

import { useEffect, useId, useRef, useState } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleCheck,
  faCircleExclamation,
  faLock,
  faPlay,
  faRotateLeft,
  faStop,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import { Stack, Typography } from '@mui/material'
import {
  CobraLinkButton,
  CobraPrimaryButton,
  CobraSecondaryButton,
} from '@/theme/styledComponents'
import { usePermissions } from '@/core/auth'
import { touchTargetSx, useCoarsePointer } from '../components/confirm'
import { useActiveExerciseInternalName } from '@/features/staff/hooks/useActiveExerciseInternalName'
import { useReadiness } from '@/features/planner/hooks/useReadiness'
import { EndExerciseDialog } from './EndExerciseDialog'
import { LifecycleConfirmDialog } from './LifecycleConfirmDialog'
import { StartExerciseDialog } from './StartExerciseDialog'
import { useExerciseLifecycle } from './useExerciseLifecycle'
import type { LifecycleTarget } from './lifecycleService'

/**
 * What the polite live region says after a success, keyed by the target. `done` = this console's
 * request was answered; `already` = the exercise was found at the target by a re-read (the
 * answer was lost, or another controller got there first). The state names match the header pill.
 */
const STATUS_TEXT: Readonly<Record<LifecycleTarget, { done: string; already: string }>> = {
  // Never requested from this console (the planner's); present so the record is total.
  build: {
    done: 'Exercise unstaged. The state is now BUILD.',
    already: 'The exercise was already back in build. The state is now BUILD.',
  },
  staged: {
    done: 'Exercise staged. The state is now STAGED.',
    already: 'The exercise was already staged. The state is now STAGED.',
  },
  live: {
    done: 'Exercise started. The state is now LIVE.',
    already: 'The exercise was already started. The state is now LIVE.',
  },
  completed: {
    done: 'Exercise ended. The state is now ENDEX.',
    already: 'The exercise had already ended. The state is now ENDEX.',
  },
}

/** `live` reached by Reopen rather than Start (#580). */
const REOPENED_TEXT = {
  done: 'Exercise reopened. The state is now LIVE.',
  already: 'The exercise was already reopened. The state is now LIVE.',
} as const

/**
 * INFORMATIONAL readiness at Start (exercise-build-golive story 04). Mounted only while Start is
 * offered (a staged exercise), so no readiness request exists otherwise. It NEVER gates Start:
 * StartEx is not readiness-gated on the server either. Status is icon plus words; nothing is
 * shown while readiness loads or if it cannot be read (silence, not a guess).
 */
function StagedReadinessSummary() {
  const query = useReadiness()
  const data = query.isError ? undefined : query.data
  if (data === undefined) return null
  const openBlocking = data.blocking.filter(item => item.status === 'open').length
  const allDone = openBlocking === 0
  const text = allDone
    ? 'Readiness: all blocking items done'
    : `Readiness: ${openBlocking} blocking ${openBlocking === 1 ? 'item' : 'items'} open — starting is still allowed`
  return (
    <Typography
      component="span"
      data-testid="lifecycle-readiness"
      sx={{ fontSize: 12, display: 'inline-flex', gap: 0.75, alignItems: 'center' }}
    >
      <FontAwesomeIcon icon={allDone ? faCircleCheck : faTriangleExclamation} aria-hidden="true" />
      <span>{text}</span>
    </Typography>
  )
}

/** How long a result stays in the live region before it is cleared (see the module header). */
export const STATUS_CLEAR_MS = 5000

/**
 * The control. It takes NO props: whether it exists is decided by the signed-in session alone
 * (see "ABSENT FOR NON-CONTROLLERS" above).
 */
export function ExerciseLifecycleControl() {
  // Story 17: StartEx / EndEx are controller-only (a planner would get a 403).
  const permissions = usePermissions()
  if (!permissions.can('startExercise') && !permissions.can('endExercise')) return null
  return <ExerciseLifecycleControlBody />
}

/** The controller-only body. Its hooks (and so its request) exist only for a controller. */
function ExerciseLifecycleControlBody() {
  const lifecycle = useExerciseLifecycle()
  const touchSx = useCoarsePointer() ? touchTargetSx : undefined
  // INTERNAL name (staff world); the scope's name is participant-facing and nullable.
  const exerciseName = useActiveExerciseInternalName()
  const {
    canStart,
    canReopen,
    canEnd,
    endLocked,
    pending,
    transitionError,
    lastTransition,
    lastTransitionAlreadyDone,
    loadPhase,
    loadError,
    transition,
    clearError,
    reload,
  } = lifecycle

  const [confirmingEnd, setConfirmingEnd] = useState(false)
  const [confirmingStart, setConfirmingStart] = useState(false)
  const [confirmingReopen, setConfirmingReopen] = useState(false)
  // Whether the last `live` was a reopen: the same target, but not "started".
  const [reopened, setReopened] = useState(false)
  // Unique per mount: the console can mount this control in more than one frame.
  const endLockedReasonId = useId()
  const groupRef = useRef<HTMLDivElement>(null)
  // Bumped on every success, so the focus effect runs once per success and never on mount.
  const [settledCount, setSettledCount] = useState(0)
  // The `settledCount` whose live-region text has been cleared (see STATUS_CLEAR_MS).
  const [statusClearedFor, setStatusClearedFor] = useState(0)

  useEffect(() => {
    if (settledCount === 0) return
    // The button that held focus (Start, or End / the dialog's confirm) is gone: keep focus here.
    const active = document.activeElement
    if (active === null || active === document.body || !groupRef.current?.contains(active)) {
      groupRef.current?.focus()
    }
  }, [settledCount])

  useEffect(() => {
    if (settledCount === 0) return undefined
    const timer = window.setTimeout(() => setStatusClearedFor(settledCount), STATUS_CLEAR_MS)
    return () => window.clearTimeout(timer)
  }, [settledCount])

  const openStartConfirm = () => {
    if (pending !== undefined) return
    clearError()
    setConfirmingStart(true)
  }

  const start = async () => {
    setReopened(false)
    if (await transition('live')) {
      setConfirmingStart(false)
      setSettledCount(count => count + 1)
    }
  }

  const cancelStart = () => {
    clearError()
    setConfirmingStart(false)
  }

  const openReopenConfirm = () => {
    clearError()
    setConfirmingReopen(true)
  }

  const reopen = async () => {
    setReopened(true)
    if (await transition('live')) {
      setConfirmingReopen(false)
      setSettledCount(count => count + 1)
    }
  }

  const cancelReopen = () => {
    clearError()
    setConfirmingReopen(false)
  }

  const openEndConfirm = () => {
    clearError()
    setConfirmingEnd(true)
  }

  const end = async () => {
    if (await transition('completed')) {
      setConfirmingEnd(false)
      setSettledCount(count => count + 1)
    }
  }

  const cancelEnd = () => {
    clearError()
    setConfirmingEnd(false)
  }

  // A failed Start, End or Reopen is explained in its dialog; every other error is explained here.
  const confirming = confirmingStart || confirmingEnd || confirmingReopen
  const inlineError = confirming ? undefined : transitionError
  // Nothing to press and nothing to say. A control that has already SETTLED a transition keeps
  // its group (it holds focus and the live region); and an open dialog is NEVER torn down
  // because the buttons behind it went away (the exercise moved on while the controller read or typed).
  const nothingToShow =
    !canStart && !canReopen && !canEnd && !endLocked && loadPhase !== 'error' && settledCount === 0
    && inlineError === undefined
  if (nothingToShow && !confirming) {
    // Before staging there is no button yet, so say where it will come from.
    return lifecycle.state === 'build' ? (
      <Typography component="span" data-testid="lifecycle-not-staged" sx={{ fontSize: 12 }}>
        Not staged yet. A planner stages it in Exercise Settings, under Readiness. Then you can
        start it here.
      </Typography>
    ) : null
  }

  const statusText = lastTransition === undefined || statusClearedFor === settledCount
    ? ''
    : (lastTransition === 'live' && reopened ? REOPENED_TEXT : STATUS_TEXT[lastTransition])[
      lastTransitionAlreadyDone ? 'already' : 'done'
    ]

  return (
    <>
      <Stack
        ref={groupRef}
        direction="row"
        role="group"
        aria-label="Exercise lifecycle"
        tabIndex={-1}
        data-testid="exercise-lifecycle-control"
        sx={{ alignItems: 'center', gap: 1, flexWrap: 'wrap', outline: 'none' }}
      >
        {canStart && (
          <CobraPrimaryButton
            size="small"
            startIcon={<FontAwesomeIcon icon={faPlay} aria-hidden="true" />}
            onClick={openStartConfirm}
            aria-haspopup="dialog"
            aria-disabled={pending !== undefined}
            sx={touchSx}
            data-testid="lifecycle-start"
          >
            Start exercise
          </CobraPrimaryButton>
        )}

        {canStart && <StagedReadinessSummary />}

        {canReopen && (
          <CobraSecondaryButton
            size="small"
            startIcon={<FontAwesomeIcon icon={faRotateLeft} aria-hidden="true" />}
            onClick={openReopenConfirm}
            aria-haspopup="dialog"
            aria-disabled={pending !== undefined}
            sx={touchSx}
            data-testid="lifecycle-reopen"
          >
            Reopen exercise
          </CobraSecondaryButton>
        )}

        {canEnd && (
          <CobraSecondaryButton
            size="small"
            startIcon={<FontAwesomeIcon icon={faStop} aria-hidden="true" />}
            onClick={openEndConfirm}
            aria-haspopup="dialog"
            aria-disabled={pending !== undefined}
            sx={touchSx}
            data-testid="lifecycle-end"
          >
            End exercise
          </CobraSecondaryButton>
        )}

        {endLocked && (
          <>
            {/* Disabled, not aria-disabled: there is nothing to press, ever, for this exercise.
                The reason is visible text beside it (never colour or a tooltip alone, NFR-001)
                and is also the button's description for assistive technology. */}
            <CobraSecondaryButton
              size="small"
              startIcon={<FontAwesomeIcon icon={faLock} aria-hidden="true" />}
              disabled
              aria-describedby={endLockedReasonId}
              sx={touchSx}
              data-testid="lifecycle-end-locked"
            >
              End exercise
            </CobraSecondaryButton>
            <Typography
              id={endLockedReasonId}
              component="span"
              data-testid="lifecycle-end-locked-reason"
              sx={{ fontSize: 12 }}
            >
              End is turned off for this exercise.
            </Typography>
          </>
        )}

        {loadPhase === 'error' && (
          <Typography
            role="alert"
            component="span"
            data-testid="lifecycle-load-error"
            sx={{ fontSize: 12, display: 'inline-flex', gap: 0.75, alignItems: 'center' }}
          >
            <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
            <span>
              <strong>Exercise state unavailable.</strong> {loadError}
            </span>
            <CobraLinkButton size="small" onClick={reload} sx={touchSx} data-testid="lifecycle-retry">
              Retry
            </CobraLinkButton>
          </Typography>
        )}

        {inlineError !== undefined && (
          <Typography
            role="alert"
            component="span"
            data-testid="lifecycle-error"
            sx={{ fontSize: 12, display: 'inline-flex', gap: 0.75, alignItems: 'center' }}
          >
            <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
            <span>
              <strong>The exercise state was not changed.</strong> {inlineError}
            </span>
          </Typography>
        )}

        {/* Always mounted, so a later change is announced (a live region present at mount is
            what assistive technology watches). Empty until a transition succeeds, and again
            STATUS_CLEAR_MS after. */}
        <Typography
          role="status"
          aria-live="polite"
          component="span"
          data-testid="lifecycle-status"
          sx={{ fontSize: 12, fontWeight: 600 }}
        >
          {statusText}
        </Typography>
      </Stack>

      {confirmingStart && (
        <StartExerciseDialog
          exerciseName={exerciseName}
          pending={pending === 'live'}
          error={transitionError}
          onConfirm={() => void start()}
          onCancel={cancelStart}
        />
      )}

      {confirmingReopen && (
        <LifecycleConfirmDialog
          title="Reopen the exercise?"
          confirmLabel="Reopen exercise"
          pendingLabel="Reopening…"
          failedLead="The exercise was not reopened."
          pending={pending === 'live'}
          error={transitionError}
          onConfirm={() => void reopen()}
          onCancel={cancelReopen}
          data-testid="reopen-exercise-dialog"
        >
          {exerciseName ? <strong>{exerciseName}</strong> : 'The exercise'} goes back to LIVE for
          everyone in it, and the scenario clock carries on from where it ended. Participants can
          post again at once, and a burst that End cut off carries on, unless the world was frozen:
          then it stays frozen until you resume. Nothing is deleted.
        </LifecycleConfirmDialog>
      )}

      {confirmingEnd && (
        <EndExerciseDialog
          exerciseName={exerciseName}
          pending={pending === 'completed'}
          error={transitionError}
          onConfirm={() => void end()}
          onCancel={cancelEnd}
        />
      )}
    </>
  )
}
