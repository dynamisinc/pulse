/**
 * features/staffAccount/components/EditMyNameDialog.tsx
 * ---------------------------------------------------------------------------
 * "Edit my name" (identity-auth-roles story 31, #886): the signed-in staff member changes their
 * OWN display name. One field, prefilled with the current name and focused. Save sends one
 * `PATCH /api/staff/me`; the answer is written into the profile cache
 * (`useUpdateStaffDisplayName`), so the header and the identity badge show the new name at once.
 * Save is disabled while nothing changed (a whitespace-only change is no change).
 *
 * - Errors (client check or server answer) show in an always-mounted `role="alert"` region with an
 *   icon AND words, never colour alone; the field is marked invalid and described by the message,
 *   and focus returns to it.
 * - A staff record linked to the Dynamis identity provider gets the #884 note as visible text.
 * - Pending: aria-disabled controls and Esc / backdrop ignored, so a save is never abandoned
 *   half-way. Success goes up through `onSaved(name)` for the header's polite status region.
 *
 * STAFF world: COBRA components, FontAwesome only, MUI 9 sx-only.
 */

import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleExclamation, faCircleInfo } from '@fortawesome/free-solid-svg-icons'
import { CobraLinkButton, CobraPrimaryButton, CobraTextField } from '@/theme/styledComponents'
import { useUpdateStaffDisplayName } from '../hooks/useStaffProfile'
import type { StaffProfile, StaffProfileError } from '../services/staffProfileService'
import {
  DYNAMIS_NOTE,
  MAX_DISPLAY_NAME,
  NAME_HELP,
  saveErrorMessage,
  validateName,
} from './editMyNameText'

const PENDING_SX = { '&[aria-disabled="true"]': { opacity: 0.6, cursor: 'default' } } as const
const TEXT_SX = { fontSize: 13, lineHeight: 1.5 } as const

export interface EditMyNameDialogProps {
  readonly profile: StaffProfile
  readonly onClose: () => void
  /** Receives the saved name (for the polite announcement). */
  readonly onSaved?: (displayName: string) => void
}

export function EditMyNameDialog({ profile, onClose, onSaved }: EditMyNameDialogProps) {
  const update = useUpdateStaffDisplayName()
  const titleId = useId()
  const helpId = useId()
  const noteId = useId()
  const errorId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [displayName, setDisplayName] = useState(profile.displayName)
  const [failure, setFailure] = useState<string | null>(null)
  const [invalid, setInvalid] = useState(false)
  // Bumped to move focus to the field AFTER the re-render that re-enables it (a disabled input
  // cannot take focus, and it is disabled while a save is pending; Sonnet review 2).
  const [focusRequest, setFocusRequest] = useState(0)


  const pending = update.isPending

  // Runs again when `pending` clears, so a request made while the field was still disabled is not
  // lost (re-review 1: the error render can land before the mutation's own state settles).
  useEffect(() => {
    if (focusRequest > 0 && !pending) inputRef.current?.focus()
  }, [focusRequest, pending])
  const changed = displayName.trim() !== profile.displayName

  const close = () => {
    if (!pending) onClose()
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (pending || !changed) return
    const problem = validateName(displayName)
    if (problem !== null) {
      setFailure(problem)
      setInvalid(true)
      setFocusRequest(n => n + 1)
      return
    }
    setFailure(null)
    setInvalid(false)
    try {
      const saved = await update.mutateAsync(displayName.trim())
      onSaved?.(saved.displayName)
      onClose()
    } catch (error) {
      const failed = error as Partial<StaffProfileError>
      setFailure(saveErrorMessage(failed.status, failed.code))
      setInvalid(failed.code === 'invalid-display-name' || failed.code === 'invalid-request')
      setFocusRequest(n => n + 1)
    }
  }

  const describedBy = [
    helpId,
    profile.dynamisLinked ? noteId : null,
    failure !== null ? errorId : null,
  ].filter(Boolean).join(' ')

  return (
    <Dialog
      open
      onClose={close}
      maxWidth="sm"
      fullWidth
      aria-labelledby={titleId}
      data-testid="edit-my-name-dialog"
    >
      <DialogTitle id={titleId} sx={{ fontSize: 15, fontWeight: 800 }}>
        Edit my name
      </DialogTitle>
      <form onSubmit={event => { void submit(event) }} noValidate>
        <DialogContent>
          <CobraTextField
            label="Your name"
            name="displayName"
            autoComplete="name"
            value={displayName}
            onChange={e => setDisplayName(e.target.value)}
            disabled={pending}
            required
            fullWidth
            autoFocus
            error={invalid}
            helperText={NAME_HELP}
            slotProps={{
              htmlInput: {
                // Room past the limit: an over-long paste shows the length message, not a cut.
                maxLength: MAX_DISPLAY_NAME + 50,
                ref: inputRef,
                'aria-describedby': describedBy,
                'aria-invalid': invalid ? true : undefined,
                'data-testid': 'edit-my-name-input',
              },
              formHelperText: { id: helpId },
            }}
          />
          {profile.dynamisLinked && (
            <Typography
              id={noteId}
              data-testid="edit-my-name-dynamis-note"
              sx={{ ...TEXT_SX, mt: 1.5, display: 'flex', gap: 1, alignItems: 'flex-start' }}
            >
              <FontAwesomeIcon icon={faCircleInfo} aria-hidden="true" style={{ marginTop: 3 }} />
              <span>{DYNAMIS_NOTE}</span>
            </Typography>
          )}
          {/* Always mounted so a screen reader announces the text when it appears. */}
          <div role="alert" id={errorId} data-testid="edit-my-name-error">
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
          <CobraLinkButton onClick={close} aria-disabled={pending} sx={PENDING_SX}>
            Cancel
          </CobraLinkButton>
          <CobraPrimaryButton
            type="submit"
            disabled={!changed}
            aria-disabled={pending}
            aria-busy={pending}
            sx={PENDING_SX}
            data-testid="edit-my-name-save"
          >
            {pending ? 'Saving…' : 'Save'}
          </CobraPrimaryButton>
        </DialogActions>
      </form>
    </Dialog>
  )
}
