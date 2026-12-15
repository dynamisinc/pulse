/**
 * features/orgDirectory/components/DeletePersonDialog.tsx
 * ---------------------------------------------------------------------------
 * Confirmation for "Delete" on one person (identity-auth-roles story 30, #885). Names the person
 * and lists the consequences in plain words (DELETE_CONSEQUENCES). Cancel takes initial focus so
 * Enter/Space never deletes by accident. A failure shows in an always-mounted `role="alert"`
 * region with an icon + words (never colour alone), mapped by `deleteErrorMessage`. While pending
 * both buttons are aria-disabled (so focus is kept), clicks are ignored and Esc does nothing.
 * Success goes up through `onSuccess(message)` for the page's polite status region, then the
 * dialog closes. A 404 (already gone) also closes it, announcing "already removed"; 409s stay open. STAFF world: COBRA components, FontAwesome only, MUI 9 sx-only.
 */

import { useId, useRef } from 'react'
import { Box, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleExclamation } from '@fortawesome/free-solid-svg-icons'
import { CobraDeleteButton, CobraSecondaryButton } from '@/theme/styledComponents'
import { useDeleteOrgPerson } from '../hooks/useOrgPeople'
import type { OrgPeopleError } from '../services/orgPeopleService'
import type { OrgPerson } from '../types'
import {
  DELETE_CONSEQUENCES,
  deleteAlreadyRemovedMessage,
  deleteErrorMessage,
  deleteSuccessMessage,
} from './personActions'

const PENDING_SX = { '&[aria-disabled="true"]': { opacity: 0.6, cursor: 'default' } } as const

export interface DeletePersonDialogProps {
  readonly person: OrgPerson
  readonly onClose: () => void
  /** Receives the short success sentence for the page's status region. */
  readonly onSuccess?: (message: string) => void
}

export function DeletePersonDialog({ person, onClose, onSuccess }: DeletePersonDialogProps) {
  const del = useDeleteOrgPerson()
  const titleId = useId()
  const bodyId = useId()
  const errorId = useId()
  const cancelRef = useRef<HTMLButtonElement>(null)
  const pending = del.isPending
  const failed = del.error as Partial<OrgPeopleError> | null
  const failure = del.isError ? deleteErrorMessage(failed?.status, failed?.code) : null

  const close = () => {
    if (!pending) onClose()
  }

  const confirm = () => {
    if (pending) return
    del.mutate(person.id, {
      onSuccess: () => {
        onSuccess?.(deleteSuccessMessage(person.displayName))
        onClose()
      },
      // 404: already gone, so the dialog would only offer a dead action. Close and say so.
      onError: error => {
        if (error.status === 404) {
          onSuccess?.(deleteAlreadyRemovedMessage(person.displayName))
          onClose()
        }
      },
    })
  }

  return (
    <Dialog
      open
      onClose={close}
      maxWidth="sm"
      fullWidth
      aria-labelledby={titleId}
      aria-describedby={`${bodyId} ${errorId}`}
      slotProps={{ transition: { onEntered: () => cancelRef.current?.focus() } }}
      data-testid="delete-person-dialog"
    >
      <DialogTitle id={titleId} sx={{ fontSize: 15, fontWeight: 800 }}>
        Delete {person.displayName}?
      </DialogTitle>
      <DialogContent>
        <div id={bodyId}>
          <Typography sx={{ fontSize: 13, lineHeight: 1.5 }}>
            Deleting {person.displayName} means:
          </Typography>
          <Box
            component="ul"
            sx={{ fontSize: 13, lineHeight: 1.5, margin: '8px 0 0', paddingLeft: '20px' }}
          >
            {DELETE_CONSEQUENCES.map(line => <li key={line}>{line}</li>)}
          </Box>
        </div>
        {/* Always mounted so a screen reader announces the text when it appears. */}
        <div role="alert" id={errorId} data-testid="delete-person-error">
          {failure !== null && (
            <Typography
              component="div"
              sx={{ fontSize: 13, mt: 1.5, display: 'flex', gap: 1, alignItems: 'flex-start' }}
            >
              <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" style={{ marginTop: 3 }} />
              <span>{failure}</span>
            </Typography>
          )}
        </div>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <CobraSecondaryButton
          type="button"
          ref={cancelRef}
          autoFocus
          onClick={close}
          aria-disabled={pending}
          sx={PENDING_SX}
          data-testid="delete-person-cancel"
        >
          Cancel
        </CobraSecondaryButton>
        <CobraDeleteButton
          type="button"
          onClick={confirm}
          aria-disabled={pending}
          aria-busy={pending}
          sx={PENDING_SX}
          data-testid="delete-person-confirm"
        >
          {pending ? 'Deleting…' : `Delete ${person.displayName}`}
        </CobraDeleteButton>
      </DialogActions>
    </Dialog>
  )
}
