/**
 * features/staffShell/components/ExerciseIdentityBadge.tsx
 * ---------------------------------------------------------------------------
 * The exercise identity badge in `StaffHeader` ("Pulse UAT Pilot / PLANNER ·
 * Jane Doe": the second line is the role and the signed-in person's name, #886;
 * the dev mock shows "CONTROLLER · SIMCELL-1"), which is also the staff EXERCISE
 * SWITCHER when the signed-in staff member holds two or more exercise
 * assignments, or can enter or leave an exercise from org scope (#835).
 *
 * WHY HERE (UAT 10/16): the switcher used to mount as a full panel ABOVE the
 * whole staff console (`ExerciseSwitcherSlot`), pushing the console down and
 * sitting a light card over the dark COBRA header. Switching now lives in the
 * header, where the exercise identity already is.
 *
 * BEHAVIOUR
 *  - 0 or 1 assignment (or the query still loading / failed): the original
 *    static, non-interactive badge, same markup as before.
 *  - 2+ assignments: the badge becomes a menu button (`aria-haspopup="menu"`,
 *    `aria-expanded`) with a FontAwesome chevron, opening a MUI `Menu` that lists
 *    each assignment (name + role). The active one carries a check icon AND the
 *    text "Active" plus `aria-current` (never color alone). Choosing another one
 *    calls the SAME `useSetActiveExercise` mutation `ExerciseSwitcher` uses (stop the hub,
 *    POST, then a full page reload so boot re-resolves the scope - #856); the menu closes
 *    on success and stays open on failure with the error shown inside it (`role="alert"`,
 *    icon + text).
 *  - The menu can always be dismissed, even mid-switch (no keyboard trap); the
 *    switch keeps running and reopening shows it still pending.
 *  - The last-known assignments are retained while a post-switch refetch runs, so
 *    the trigger is never unmounted and focus returns to it.
 *  - Keyboard: Enter/Space open the trigger; arrows move; Escape closes and MUI
 *    restores focus to the trigger; the trigger has a visible focus ring.
 *
 * ORG SCOPE (#835)
 *  - An org-scope session (signed in as org admin, no exercise bound) shows "Organization" on
 *    the name line, and the badge is a menu as soon as there is ONE enrollment to enter: the
 *    "Organization" row is marked active and each enrollment enters that exercise (the same
 *    switch, the same reload).
 *  - Inside an exercise, an org admin (a LIVE read, `useOrgScopeStatus`: the session's role is
 *    the enrollment role there) gets a "Back to organization" item, even with one enrollment. It
 *    calls the same mutation with `ORG_SCOPE_TARGET` (`POST /api/staff/org-scope`, then reload).
 *
 * The mutation hook lives in the inner `SwitchableBadge` so the static path (and
 * every header render with fewer than two assignments) never touches it.
 * Imports from `@/features/staff` go through direct file paths, never the
 * barrel, to avoid a registry -> surface -> StaffHeader import cycle.
 *
 * STAFF world only: navy-header idiom from `staffShellTokens`, FontAwesome icons,
 * MUI 9 `sx`-only; `Menu`/`MenuItem` are the same sanctioned plain-MUI pieces
 * `SurfaceLauncher` uses (COBRA has no menu component).
 */

import { useId, useState } from 'react'
import { Box, CircularProgress, ListItemText, Menu, MenuItem, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faBuilding,
  faCheck,
  faChevronDown,
  faChevronUp,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import { useResolvedScope } from '@/core/exerciseContext'
import { useOptionalSession } from '@/core/auth/session'
import { exerciseStatusLabel } from '@/features/exerciseLifecycleAdmin/components/exerciseStatusLabel'
import { useOrgScopeStatus } from '@/features/staff/hooks/useOrgScopeStatus'
import { useStaffAssignments } from '@/features/staff/hooks/useStaffAssignments'
import { selectInternalName } from '@/features/staff/hooks/useActiveExerciseInternalName'
import {
  ORG_SCOPE_TARGET,
  useSetActiveExercise,
} from '@/features/staff/hooks/useSetActiveExercise'
import { friendlyErrorMessage, sameExercise } from '@/features/staff/components/switcherShared'
import type { Enrollment } from '@/features/staff/types'
import {
  STAFF_COARSE_POINTER_MEDIA,
  STAFF_TABLET_PORTRAIT_MEDIA,
  STAFF_TOUCH_TARGET_PX,
  staffShellTokens,
} from '../staffShellTokens'

/** The minimum number of assignments for there to be anything to switch between. */
const MIN_ASSIGNMENTS_TO_SWITCH = 2

/** The badge's name line for an org-scope session (no exercise bound). */
export const ORG_SCOPE_NAME = 'Organization'

export interface ExerciseIdentityBadgeProps {
  /** Role label shown on the badge's second line, e.g. "CONTROLLER". */
  role: string
  /** The person's name (#886) or the dev mock's call sign, shown after the role; may be empty. */
  cell: string
}

interface BadgeTextProps extends ExerciseIdentityBadgeProps {
  /** INTERNAL name (never the participant-facing scope name); null renders no name line. */
  exerciseName: string | null
}

/** The two text lines (name, role · cell), shared by static and menu-button forms. */
function BadgeText({ exerciseName, role, cell }: BadgeTextProps) {
  return (
    <>
      {exerciseName && (
        <Typography
          sx={{
            fontSize: 12,
            fontWeight: 700,
            whiteSpace: 'nowrap',
            // The desktop row is full at 1280: wrap rather than run over the scenario clock.
            '@media (max-width: 1439.95px)': { whiteSpace: 'normal', lineHeight: 1.15 },
            // Tablet portrait: a long exercise name WRAPS (never clipped, never ellipsised) so the
            // identity badge shrinks instead of pushing the header past the viewport.
            [STAFF_TABLET_PORTRAIT_MEDIA]: { whiteSpace: 'normal', lineHeight: 1.15 },
          }}
        >
          {exerciseName}
        </Typography>
      )}
      <Typography
        sx={{
          fontSize: 9.5,
          fontWeight: 700,
          letterSpacing: '0.08em',
          color: staffShellTokens.header.badgeTextMuted,
          whiteSpace: 'nowrap',
          // A long pill (WORLD FROZEN) squeezes this badge: trim the line, never run over the clock.
          maxWidth: '100%',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {cell ? `${role} · ${cell}` : role}
      </Typography>
    </>
  )
}

const badgeFrameSx = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: '1px',
  background: 'rgba(255, 255, 255, 0.08)',
  border: '1px solid rgba(255, 255, 255, 0.22)',
  borderRadius: '8px',
  px: 1.375,
  py: 0.625,
  minWidth: 0,
} as const

/**
 * Tablet overrides, spread LAST in each usage: object-key order is emission order, so a media
 * rule must come after every base declaration it overrides (a media block spread early would be
 * beaten by a later base `pr`).
 */
const badgeTabletSx = {
  [STAFF_TABLET_PORTRAIT_MEDIA]: { px: 1, pr: 1 },
  [STAFF_COARSE_POINTER_MEDIA]: { minHeight: STAFF_TOUCH_TARGET_PX },
} as const

/** Copy for a refused "Back to organization" (403: the org-admin grant is gone). */
function orgReturnErrorMessage(error: Parameters<typeof friendlyErrorMessage>[0]): string {
  if (error.status === 403) return 'You are no longer an org admin, so there is no organization view to return to.'
  return friendlyErrorMessage(error, 'Could not return to your organization.')
}

interface SwitchableBadgeProps extends ExerciseIdentityBadgeProps {
  assignments: Enrollment[]
  /** The session is org scope: no exercise is active, "Organization" is. */
  orgScope: boolean
  /** Offer "Back to organization" (an org admin inside an exercise). */
  canReturnToOrg: boolean
}

/** The menu form: switch exercise, enter one from org scope, or go back to the organization. */
function SwitchableBadge({
  role,
  cell,
  assignments,
  orgScope,
  canReturnToOrg,
}: SwitchableBadgeProps) {
  // #967: at org scope the provider binds no exercise at all, so there is none to read.
  const resolvedScope = useResolvedScope()
  const scopeExerciseId = resolvedScope.kind === 'exercise' ? resolvedScope.scope.exerciseId : null
  const switchMutation = useSetActiveExercise()
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null)
  const menuId = useId()
  const open = anchorEl !== null

  // At org scope no exercise is active.
  const activeExerciseId = orgScope ? null : scopeExerciseId
  // INTERNAL name from the assignments, never the (nullable) participant-facing scope name.
  const displayName = orgScope || scopeExerciseId === null
    ? ORG_SCOPE_NAME
    : selectInternalName(assignments, scopeExerciseId)

  // Dismissal is ALWAYS allowed (Esc, Tab, backdrop): a slow or stalled switch must
  // never trap a keyboard user in the modal menu. Closing does not cancel the
  // mutation; reopening shows the still-pending state with items disabled.
  const handleClose = () => {
    setAnchorEl(null)
  }

  const handleOpen = (target: HTMLElement) => {
    // Keep a pending switch's state so a second switch cannot start on reopen.
    if (!switchMutation.isPending) switchMutation.reset()
    setAnchorEl(target)
  }

  const handleSelect = (assignment: Enrollment) => {
    if (switchMutation.isPending) return
    if (activeExerciseId !== null && sameExercise(assignment.exerciseId, activeExerciseId)) {
      setAnchorEl(null)
      return
    }
    // On success the page reloads (see `useSetActiveExercise`); closing the menu is for the
    // instant before it does.
    switchMutation.mutate(assignment.exerciseId, {
      onSuccess: () => setAnchorEl(null),
    })
  }

  const handleReturnToOrg = () => {
    if (switchMutation.isPending) return
    switchMutation.mutate(ORG_SCOPE_TARGET, { onSuccess: () => setAnchorEl(null) })
  }

  return (
    <>
      <Box
        component="button"
        type="button"
        data-testid="staff-header-identity-badge"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`${orgScope ? 'Enter an exercise' : 'Switch exercise'} — current: ${displayName ? `${displayName}, ` : ''}${cell ? `${role} ${cell}` : role}`}
        onClick={event => handleOpen(event.currentTarget)}
        sx={{
          ...badgeFrameSx,
          position: 'relative',
          pr: 3.5,
          font: 'inherit',
          color: 'inherit',
          textAlign: 'left',
          cursor: 'pointer',
          '&:hover': { background: 'rgba(255, 255, 255, 0.16)' },
          '&:focus-visible': {
            outline: '2px solid rgba(255, 255, 255, 0.85)',
            outlineOffset: '2px',
          },
          ...badgeTabletSx,
          // The chevron is absolutely placed at right: 10, so portrait keeps room for it.
          [STAFF_TABLET_PORTRAIT_MEDIA]: { px: 1, pr: 3 },
        }}
      >
        <BadgeText exerciseName={displayName} role={role} cell={cell} />
        <Box
          component="span"
          sx={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)' }}
        >
          <FontAwesomeIcon
            icon={open ? faChevronUp : faChevronDown}
            size="xs"
            aria-hidden="true"
            style={{ opacity: 0.75 }}
          />
        </Box>
      </Box>

      <Menu
        id={menuId}
        anchorEl={anchorEl}
        open={open}
        onClose={handleClose}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
        slotProps={{
          list: { 'aria-label': 'Your exercises', dense: true, sx: { minWidth: 280, py: 0.5 } },
        }}
      >
        {orgScope && (
          <MenuItem
            data-testid="staff-header-org-scope-item"
            aria-current="true"
            disabled={switchMutation.isPending}
            onClick={handleClose}
            sx={{ py: 0.875, gap: 1, alignItems: 'center' }}
          >
            <ListItemText
              primary={ORG_SCOPE_NAME}
              secondary="ORG ADMIN"
              slotProps={{
                primary: { sx: { fontSize: 13, fontWeight: 700 } },
                secondary: { sx: { fontSize: 11 } },
              }}
            />
            <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5, flex: 'none' }}>
              <FontAwesomeIcon icon={faCheck} size="xs" aria-hidden="true" />
              <Typography component="span" sx={{ fontSize: 10, fontWeight: 700 }}>
                Active
              </Typography>
            </Stack>
          </MenuItem>
        )}

        {assignments.map(assignment => {
          const isActive =
            activeExerciseId !== null && sameExercise(assignment.exerciseId, activeExerciseId)
          const roleLabel = assignment.role.toUpperCase()
          return (
            <MenuItem
              key={assignment.exerciseId}
              data-testid={`staff-header-exercise-item-${assignment.exerciseId}`}
              aria-current={isActive ? 'true' : undefined}
              disabled={switchMutation.isPending}
              onClick={() => handleSelect(assignment)}
              sx={{ py: 0.875, gap: 1, alignItems: 'center' }}
            >
              <ListItemText
                primary={assignment.exerciseName}
                secondary={[
                  roleLabel,
                  ...(assignment.status !== undefined ? [exerciseStatusLabel(assignment.status)] : []),
                ].join(' · ')}
                slotProps={{
                  primary: { sx: { fontSize: 13, fontWeight: isActive ? 700 : 600 } },
                  secondary: { sx: { fontSize: 11 } },
                }}
              />
              {isActive && (
                <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5, flex: 'none' }}>
                  <FontAwesomeIcon icon={faCheck} size="xs" aria-hidden="true" />
                  <Typography component="span" sx={{ fontSize: 10, fontWeight: 700 }}>
                    Active
                  </Typography>
                </Stack>
              )}
            </MenuItem>
          )
        })}

        {canReturnToOrg && (
          <MenuItem
            data-testid="staff-header-return-to-org"
            disabled={switchMutation.isPending}
            onClick={handleReturnToOrg}
            sx={{ py: 0.875, gap: 1, alignItems: 'center', borderTop: '1px solid', borderColor: 'divider' }}
          >
            <FontAwesomeIcon icon={faBuilding} size="sm" aria-hidden="true" />
            <ListItemText
              primary="Back to organization"
              secondary="Org admin: Exercise Management and People"
              slotProps={{
                primary: { sx: { fontSize: 13, fontWeight: 600 } },
                secondary: { sx: { fontSize: 11 } },
              }}
            />
          </MenuItem>
        )}

        {switchMutation.isPending && (
          <Stack
            component="li"
            direction="row"
            role="status"
            aria-live="polite"
            data-testid="staff-header-switching"
            sx={{ alignItems: 'center', gap: 1, px: 2, py: 0.75, color: 'text.secondary', listStyle: 'none' }}
          >
            <CircularProgress size={14} aria-hidden="true" />
            <Typography variant="body2">Switching active exercise…</Typography>
          </Stack>
        )}

        {switchMutation.isError && (
          <Stack
            component="li"
            direction="row"
            role="alert"
            data-testid="staff-header-switch-error"
            sx={{
              alignItems: 'flex-start',
              gap: 1,
              px: 2,
              py: 0.75,
              color: 'error.main',
              listStyle: 'none',
              maxWidth: 320,
            }}
          >
            <Box component="span" sx={{ mt: '2px' }}>
              <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
            </Box>
            <Typography variant="body2">
              {switchMutation.variables === ORG_SCOPE_TARGET
                ? orgReturnErrorMessage(switchMutation.error)
                : friendlyErrorMessage(switchMutation.error, 'Could not switch your active exercise.')}
            </Typography>
          </Stack>
        )}
      </Menu>
    </>
  )
}

/**
 * The header's exercise identity badge: static with fewer than two assignments,
 * a switcher menu button with two or more (or, #835, from org scope with one, and for an org
 * admin inside an exercise). See the module header.
 */
export function ExerciseIdentityBadge({ role, cell }: ExerciseIdentityBadgeProps) {
  const resolvedScope = useResolvedScope()
  const exerciseId = resolvedScope.kind === 'exercise' ? resolvedScope.scope.exerciseId : null
  const session = useOptionalSession()
  // Org scope by EITHER answer (#967): the router already refused a session/provider mismatch.
  const orgScope = session?.scope === 'org' || exerciseId === null
  // Only an exercise-bound STAFF session needs the live read; at org scope the answer is known.
  const orgScopeStatus = useOrgScopeStatus(session?.scope === 'exercise' && session.world === 'staff')
  const canReturnToOrg = !orgScope && orgScopeStatus.data === true
  const assignmentsQuery = useStaffAssignments()
  // The switch mutation's `resetQueries()` clears the assignments while they refetch.
  // Keep the last-known list so `SwitchableBadge` (the menu, the trigger, and the
  // focus target) stays mounted through the reset instead of being swapped out.
  const [lastKnown, setLastKnown] = useState<Enrollment[]>([])
  if (assignmentsQuery.isSuccess && assignmentsQuery.data !== lastKnown) {
    setLastKnown(assignmentsQuery.data)
  }
  const assignments = assignmentsQuery.isSuccess ? assignmentsQuery.data : lastKnown

  if (
    assignments.length >= MIN_ASSIGNMENTS_TO_SWITCH ||
    (orgScope && assignments.length > 0) ||
    canReturnToOrg
  ) {
    return (
      <SwitchableBadge
        role={role}
        cell={cell}
        assignments={assignments}
        orgScope={orgScope}
        canReturnToOrg={canReturnToOrg}
      />
    )
  }

  return (
    <Box
      data-testid="staff-header-identity-badge"
      title="Exercise identity — static while conduct is live (COR-005)"
      sx={{ ...badgeFrameSx, ...badgeTabletSx }}
    >
      <BadgeText
        exerciseName={orgScope || exerciseId === null
          ? ORG_SCOPE_NAME
          : selectInternalName(assignments, exerciseId)}
        role={role}
        cell={cell}
      />
    </Box>
  )
}
