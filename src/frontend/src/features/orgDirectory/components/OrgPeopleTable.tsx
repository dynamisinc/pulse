/**
 * features/orgDirectory/components/OrgPeopleTable.tsx
 * ---------------------------------------------------------------------------
 * The org people table (story 19, #574): a real `<table>` with a caption, column headers, and per
 * row: name + email, status (org-admin badge, disabled, locked-out: ALWAYS icon + text, never
 * colour alone), an enrollment summary (exercise name + role, lead marker) and the actions, each
 * opening `PersonActionDialog`. The caller's own row offers no Disable (and says "you"); the
 * server's `cannot-disable-self` 409 is still mapped in the dialog. "Reset link" is disabled on
 * org-admin and disabled rows with a VISIBLE text reason (the server would 409; the 409 mappings
 * stay for a stale row). "Invite" (#849) shows only on a row with no email and no password (a
 * legacy allowlist staffer), and "Send invite" (#862) on a row with an email but no password;
 * neither on a disabled or org-admin row (`inviteActionFor`). Both open `InvitePersonDialog` for
 * that person, so the invite reuses them instead of creating a duplicate. "Edit details" (#884)
 * opens `EditPersonDialog` (name + email) on every row. "Delete" (#885) opens
 * `DeletePersonDialog`; absent on the caller's own row, disabled with a visible reason on another
 * org admin's row (`deleteAvailabilityFor`). A dialog's success
 * sentence is passed up via `onActionSuccess`.
 * STAFF world, COBRA, FontAwesome.
 */

import { useId, useRef, useState, type ReactNode } from 'react'
import { Box, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faBan,
  faClock,
  faEnvelope,
  faKey,
  faPen,
  faLock,
  faShieldHalved,
  faStar,
  faTrash,
  faUserCheck,
  faUserMinus,
  faUserPlus,
} from '@fortawesome/free-solid-svg-icons'
import type { IconDefinition } from '@fortawesome/free-solid-svg-icons'
import { CobraSecondaryButton } from '@/theme/styledComponents'
import type { OrgPerson } from '../types'
import { DeletePersonDialog } from './DeletePersonDialog'
import { EditPersonDialog } from './EditPersonDialog'
import { InvitePersonDialog } from './InvitePersonDialog'
import { PersonActionDialog } from './PersonActionDialog'
import {
  deleteAvailabilityFor,
  inviteActionFor,
  PEER_ADMIN_DELETE_REASON,
  resetUnavailableReason,
  type PersonActionKind,
} from './personActions'

const CELL_SX = {
  padding: '8px 12px',
  borderBottom: '1px solid',
  borderBottomColor: 'grid.main',
  textAlign: 'left',
  verticalAlign: 'top',
} as const

const ACTION_SX = { minWidth: 0, whiteSpace: 'nowrap' } as const

function Badge({ icon, text, testId }: { icon: IconDefinition; text: string; testId?: string }) {
  return (
    <Stack
      direction="row"
      data-testid={testId}
      sx={{ alignItems: 'center', gap: 0.75, fontSize: 12, fontWeight: 700 }}
    >
      <FontAwesomeIcon icon={icon} aria-hidden="true" />
      <span>{text}</span>
    </Stack>
  )
}

export interface OrgPeopleTableProps {
  readonly people: readonly OrgPerson[]
  /** The signed-in person's id, so their own Disable is not offered. */
  readonly currentPersonId: string | null
  /** Receives the short success sentence of a completed action (for the page status region). */
  readonly onActionSuccess?: (message: string) => void
  /**
   * TODO(#667 merge): the per-exercise staff link hook. Receives an enrollment's exercise and
   * returns the node to render for its name; the default is PLAIN TEXT. #667's merge passes a link
   * to that exercise's staff editor here. Nothing from #667 is imported by this feature.
   */
  readonly renderExerciseLink?: (exerciseId: string, exerciseName: string) => ReactNode
}

const plainExerciseName = (_exerciseId: string, exerciseName: string): ReactNode => exerciseName

export function OrgPeopleTable({
  people,
  currentPersonId,
  onActionSuccess,
  renderExerciseLink = plainExerciseName,
}: OrgPeopleTableProps) {
  const [open, setOpen] = useState<{ person: OrgPerson; kind: PersonActionKind } | null>(null)
  const [inviting, setInviting] = useState<OrgPerson | null>(null)
  const [editing, setEditing] = useState<OrgPerson | null>(null)
  const [deleting, setDeleting] = useState<OrgPerson | null>(null)
  const reasonIdPrefix = useId()
  const tableRef = useRef<HTMLTableElement>(null)
  // After a delete the trigger row is gone; park focus on the table (WCAG 2.4.3). Deferred so it
  // lands after the dialog's own focus restore.
  const deleted = (message: string) => {
    onActionSuccess?.(message)
    setTimeout(() => tableRef.current?.focus(), 0)
  }

  return (
    <>
      <Box
        component="table"
        ref={tableRef}
        tabIndex={-1}
        data-testid="org-people-table"
        sx={{ outline: 'none', width: '100%', borderCollapse: 'collapse', fontSize: 13 }}
      >
        <caption style={{ textAlign: 'left', position: 'absolute', left: -10000 }}>
          People in your organization
        </caption>
        <thead>
          <tr>
            {['Person', 'Status', 'Exercises', 'Actions'].map(h => (
              <Box component="th" scope="col" key={h} sx={CELL_SX}>{h}</Box>
            ))}
          </tr>
        </thead>
        <tbody>
          {people.map(p => {
            const isSelf = currentPersonId !== null && p.id === currentPersonId
            const isAdmin = p.orgRole === 'orgAdmin'
            const resetReason = resetUnavailableReason(p)
            const inviteAction = inviteActionFor(p)
            const resetReasonId = `${reasonIdPrefix}-reset-${p.id}`
            const deleteMode = deleteAvailabilityFor(p, isSelf)
            const deleteReasonId = `${reasonIdPrefix}-delete-${p.id}`
            return (
              <tr key={p.id} data-testid={`org-person-${p.id}`}>
                <Box component="td" sx={CELL_SX}>
                  <Typography sx={{ fontSize: 13, fontWeight: 700 }}>
                    {p.displayName}{isSelf ? ' (you)' : ''}
                  </Typography>
                  <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>
                    {p.email ?? 'No email'}
                  </Typography>
                </Box>
                <Box component="td" sx={CELL_SX}>
                  <Stack sx={{ gap: 0.5 }}>
                    {isAdmin && <Badge icon={faShieldHalved} text="Org admin" testId="badge-org-admin" />}
                    {p.disabled && <Badge icon={faBan} text="Disabled" testId="badge-disabled" />}
                    {p.lockedOutUntil !== null && (
                      <Badge icon={faLock} text="Locked out" testId="badge-locked-out" />
                    )}
                    {p.waitingForAccess && (
                      <>
                        <Badge icon={faClock} text="Waiting for access" testId="badge-waiting" />
                        <Typography sx={{ fontSize: 12, maxWidth: 260 }}>
                          Signed in with a work account. Add them to an exercise under Exercise
                          Settings &gt; Staff, or make them an admin. To keep them out, disable them.
                        </Typography>
                      </>
                    )}
                    {p.invited === true && !p.disabled && (
                      <Badge icon={faEnvelope} text="Invited" testId="badge-invited" />
                    )}
                    {!isAdmin && !p.disabled && !p.waitingForAccess && p.invited !== true
                      && p.lockedOutUntil === null && (
                      <span style={{ fontSize: 12 }}>Active</span>
                    )}
                  </Stack>
                </Box>
                <Box component="td" sx={CELL_SX}>
                  {p.enrollments.length === 0
                    ? <span style={{ fontSize: 12 }}>No exercises</span>
                    : (
                      <ul style={{ margin: 0, padding: 0, listStyle: 'none' }}>
                        {p.enrollments.map(e => (
                          <li key={`${e.exerciseId}-${e.role}`} style={{ fontSize: 12 }}>
                            {renderExerciseLink(e.exerciseId, e.exerciseName)}: {e.role}
                            {e.isLead && (
                              <>
                                {' '}
                                <FontAwesomeIcon icon={faStar} aria-hidden="true" />
                                {' '}(lead)
                              </>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                </Box>
                <Box component="td" sx={CELL_SX}>
                  <Stack direction="row" sx={{ gap: 1, flexWrap: 'wrap' }}>
                    <CobraSecondaryButton
                      type="button"
                      size="small"
                      sx={ACTION_SX}
                      startIcon={<FontAwesomeIcon icon={isAdmin ? faUserMinus : faUserPlus} aria-hidden="true" />}
                      aria-label={`${isAdmin ? 'Remove org admin from' : 'Make org admin'} ${p.displayName}`}
                      onClick={() => setOpen({ person: p, kind: isAdmin ? 'revokeAdmin' : 'grantAdmin' })}
                    >
                      {isAdmin ? 'Remove admin' : 'Make admin'}
                    </CobraSecondaryButton>
                    <CobraSecondaryButton
                      type="button"
                      size="small"
                      sx={ACTION_SX}
                      startIcon={<FontAwesomeIcon icon={faPen} aria-hidden="true" />}
                      aria-label={`Edit details for ${p.displayName}`}
                      onClick={() => setEditing(p)}
                    >
                      Edit details
                    </CobraSecondaryButton>
                    {deleteMode !== 'none' && (
                      <CobraSecondaryButton
                        type="button"
                        size="small"
                        sx={ACTION_SX}
                        startIcon={<FontAwesomeIcon icon={faTrash} aria-hidden="true" />}
                        aria-label={`Delete ${p.displayName}`}
                        aria-describedby={deleteMode === 'blocked' ? deleteReasonId : undefined}
                        disabled={deleteMode === 'blocked'}
                        onClick={() => setDeleting(p)}
                      >
                        Delete
                      </CobraSecondaryButton>
                    )}
                    {!isSelf && (
                      <CobraSecondaryButton
                        type="button"
                        size="small"
                        sx={ACTION_SX}
                        startIcon={<FontAwesomeIcon icon={p.disabled ? faUserCheck : faBan} aria-hidden="true" />}
                        aria-label={`${p.disabled ? 'Enable' : 'Disable'} ${p.displayName}`}
                        onClick={() => setOpen({ person: p, kind: p.disabled ? 'enable' : 'disable' })}
                      >
                        {p.disabled ? 'Enable' : 'Disable'}
                      </CobraSecondaryButton>
                    )}
                    {inviteAction !== null && (
                      <CobraSecondaryButton
                        type="button"
                        size="small"
                        sx={ACTION_SX}
                        startIcon={<FontAwesomeIcon icon={faEnvelope} aria-hidden="true" />}
                        aria-label={`${inviteAction === 'invite' ? 'Invite' : 'Send invite to'} ${p.displayName}`}
                        onClick={() => setInviting(p)}
                      >
                        {inviteAction === 'invite' ? 'Invite' : 'Send invite'}
                      </CobraSecondaryButton>
                    )}
                    <CobraSecondaryButton
                      type="button"
                      size="small"
                      sx={ACTION_SX}
                      startIcon={<FontAwesomeIcon icon={faKey} aria-hidden="true" />}
                      aria-label={`Copy password-reset link for ${p.displayName}`}
                      aria-describedby={resetReason === null ? undefined : resetReasonId}
                      disabled={resetReason !== null}
                      onClick={() => setOpen({ person: p, kind: 'resetPassword' })}
                    >
                      Reset link
                    </CobraSecondaryButton>
                  </Stack>
                  {deleteMode === 'blocked' && (
                    <Typography
                      id={deleteReasonId}
                      data-testid="delete-unavailable-reason"
                      sx={{ fontSize: 12, mt: 0.5 }}
                    >
                      {PEER_ADMIN_DELETE_REASON}
                    </Typography>
                  )}
                  {resetReason !== null && (
                    <Typography
                      id={resetReasonId}
                      data-testid="reset-unavailable-reason"
                      sx={{ fontSize: 12, mt: 0.5 }}
                    >
                      {resetReason}
                    </Typography>
                  )}
                </Box>
              </tr>
            )
          })}
        </tbody>
      </Box>
      {open !== null && (
        <PersonActionDialog
          person={open.person}
          kind={open.kind}
          isSelf={currentPersonId !== null && open.person.id === currentPersonId}
          onClose={() => setOpen(null)}
          onSuccess={onActionSuccess}
        />
      )}
      {editing !== null && (
        <EditPersonDialog
          person={editing}
          isSelf={currentPersonId !== null && editing.id === currentPersonId}
          onClose={() => setEditing(null)}
          onSuccess={onActionSuccess}
        />
      )}
      {deleting !== null && (
        <DeletePersonDialog
          person={deleting}
          onClose={() => setDeleting(null)}
          onSuccess={deleted}
        />
      )}
      {inviting !== null && (
        <InvitePersonDialog
          person={{ id: inviting.id, displayName: inviting.displayName, email: inviting.email }}
          onClose={() => setInviting(null)}
          onSuccess={onActionSuccess}
        />
      )}
    </>
  )
}
