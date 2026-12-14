/**
 * features/orgDirectory/components/EditPersonDialog.tsx
 * ---------------------------------------------------------------------------
 * "Edit details" for one person (identity-auth-roles story 29, #884): Display name + Email,
 * prefilled, focus on the name field. Save sends ONE `PATCH /org/people/{id}` per CHANGED field
 * (name first, then email) and stops at the first failure, showing it in a `role="alert"` region
 * with an icon + words. A field that already saved is folded into the baseline, so a retry after a
 * later failure sends only what is still outstanding. Save is disabled while nothing changed.
 *
 * Rules shown to the admin (all as visible text, never colour alone):
 *   - The email helper says a change signs the person out everywhere and cancels any unused invite
 *     or reset link (they keep their password).
 *   - On the caller's OWN row, a changed email adds "You will be signed out."
 *   - For ANOTHER org admin the email field is disabled with a visible reason (the server 409s
 *     `target-is-org-admin`); their display name stays editable.
 * Client validation mirrors the server (trimmed name 1..200; email must look like one, and cannot
 * be cleared). Success goes up through `onSuccess(message)` for the page's polite status region,
 * then the dialog closes. Pending: aria-disabled controls, Esc ignored.
 * STAFF world: COBRA components, FontAwesome only, MUI 9 sx-only.
 */

import { useId, useRef, useState, type FormEvent } from 'react'
import { Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleExclamation, faLock } from '@fortawesome/free-solid-svg-icons'
import {
  CobraLinkButton,
  CobraPrimaryButton,
  CobraTextField,
} from '@/theme/styledComponents'
import { useEditOrgPersonField } from '../hooks/useOrgPeople'
import type { OrgPeopleError } from '../services/orgPeopleService'
import type { OrgPerson } from '../types'
import {
  EDIT_EMAIL_HELP,
  EDIT_PARTIAL_PREFIX,
  EDIT_PARTIAL_UNSURE_PREFIX,
  EDIT_SELF_EMAIL_NOTE,
  editErrorMessage,
  editSuccessMessage,
  MAX_DISPLAY_NAME,
  MAX_EMAIL,
  PEER_ADMIN_EMAIL_REASON,
  validateEdit,
} from './personActions'

const PENDING_SX = { '&[aria-disabled="true"]': { opacity: 0.6, cursor: 'default' } } as const
const TEXT_SX = { fontSize: 13, lineHeight: 1.5 } as const

export interface EditPersonDialogProps {
  readonly person: OrgPerson
  /** True when `person` is the signed-in caller (a changed email signs them out). */
  readonly isSelf?: boolean
  readonly onClose: () => void
  /** Receives the short success sentence for the page's status region. */
  readonly onSuccess?: (message: string) => void
}

export function EditPersonDialog({
  person,
  isSelf = false,
  onClose,
  onSuccess,
}: EditPersonDialogProps) {
  const edit = useEditOrgPersonField()
  const titleId = useId()
  const nameHelpId = useId()
  const emailHelpId = useId()
  const emailLockedId = useId()
  const errorId = useId()
  const nameRef = useRef<HTMLInputElement>(null)
  const emailRef = useRef<HTMLInputElement>(null)
  const [displayName, setDisplayName] = useState(person.displayName)
  const [email, setEmail] = useState(person.email ?? '')
  // What the server already holds; advanced as each PATCH succeeds so a retry sends only the rest.
  const [saved, setSaved] = useState({ displayName: person.displayName, email: person.email ?? '' })
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [touched, setTouched] = useState(false)

  const emailLocked = person.orgRole === 'orgAdmin' && !isSelf
  const nameChanged = displayName.trim() !== saved.displayName
  // The server lower-cases the address, so a case-only edit is a no-op there and must be one
  // here too (review S-1).
  const emailChanged = !emailLocked && email.trim().toLowerCase() !== saved.email.toLowerCase()
  const changed = nameChanged || emailChanged
  const problems = validateEdit(displayName, email, emailLocked || !emailChanged)
  const showProblems = touched
  const pending = saving || edit.isPending

  const close = () => {
    if (!pending) onClose()
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (pending || !changed) return
    setTouched(true)
    const problem = problems.displayName ?? problems.email
    if (problem !== null) {
      setFailure(problem)
      // Review: move focus to the first invalid field, whose description now includes the message.
      ;(problems.displayName !== null ? nameRef : emailRef).current?.focus()
      return
    }
    setFailure(null)
    setSaving(true)
    const next = { ...saved }
    try {
      if (nameChanged) {
        await edit.mutateAsync({ personId: person.id, field: 'displayName', value: displayName.trim() })
        next.displayName = displayName.trim()
      }
      if (emailChanged) {
        await edit.mutateAsync({ personId: person.id, field: 'email', value: email.trim() })
        next.email = email.trim()
      }
      onSuccess?.(editSuccessMessage(next.displayName, isSelf && emailChanged))
      onClose()
    } catch (error) {
      const failed = error as Partial<OrgPeopleError>
      const message = editErrorMessage(failed.status, failed.code)
      // Review W-2: the name may already have saved before the email failed; say so.
      const nameSaved = nameChanged && next.displayName !== saved.displayName
      // A network failure or 5xx may still have applied the email: say "may not have" then.
      const unsure = failed.status === undefined || failed.status >= 500
      const prefix = unsure ? EDIT_PARTIAL_UNSURE_PREFIX : EDIT_PARTIAL_PREFIX
      setFailure(nameSaved ? `${prefix}${message}` : message)
      setTouched(true)
    } finally {
      setSaved(next)
      setSaving(false)
    }
  }

  return (
    <Dialog
      open
      onClose={close}
      maxWidth="sm"
      fullWidth
      aria-labelledby={titleId}
      data-testid="edit-person-dialog"
    >
      <DialogTitle id={titleId} sx={{ fontSize: 15, fontWeight: 800 }}>
        Edit details for {person.displayName}
      </DialogTitle>
      <form onSubmit={event => { void submit(event) }} noValidate>
        <DialogContent>
          <CobraTextField
            label="Display name"
            name="displayName"
            autoComplete="off"
            value={displayName}
            onChange={e => setDisplayName(e.target.value)}
            disabled={pending}
            required
            fullWidth
            autoFocus
            error={showProblems && problems.displayName !== null}
            helperText={`Up to ${MAX_DISPLAY_NAME} characters.`}
            slotProps={{
              htmlInput: {
                maxLength: MAX_DISPLAY_NAME + 50,
                ref: nameRef,
                'aria-describedby': showProblems && problems.displayName !== null
                  ? `${nameHelpId} ${errorId}`
                  : nameHelpId,
                'aria-invalid': showProblems && problems.displayName !== null ? true : undefined,
              },
              formHelperText: { id: nameHelpId },
            }}
            sx={{ mb: 2 }}
          />
          <CobraTextField
            label="Email"
            name="email"
            type="email"
            autoComplete="off"
            value={email}
            onChange={e => setEmail(e.target.value)}
            disabled={pending || emailLocked}
            required
            fullWidth
            error={showProblems && problems.email !== null}
            helperText={EDIT_EMAIL_HELP}
            slotProps={{
              htmlInput: {
                // Room past the limit: an over-long paste shows the length message, not a cut.
                maxLength: MAX_EMAIL + 50,
                ref: emailRef,
                'aria-describedby': [
                  emailHelpId,
                  emailLocked ? emailLockedId : null,
                  showProblems && problems.email !== null ? errorId : null,
                ].filter(Boolean).join(' '),
                'aria-invalid': showProblems && problems.email !== null ? true : undefined,
              },
              formHelperText: { id: emailHelpId },
            }}
          />
          {emailLocked && (
            <Typography
              id={emailLockedId}
              data-testid="edit-email-locked-reason"
              sx={{ ...TEXT_SX, mt: 1, display: 'flex', gap: 1, alignItems: 'flex-start' }}
            >
              <FontAwesomeIcon icon={faLock} aria-hidden="true" style={{ marginTop: 3 }} />
              <span>{PEER_ADMIN_EMAIL_REASON}</span>
            </Typography>
          )}
          {isSelf && emailChanged && (
            <Typography data-testid="edit-self-signout" sx={{ ...TEXT_SX, mt: 1, fontWeight: 700 }}>
              {EDIT_SELF_EMAIL_NOTE}
            </Typography>
          )}
          {/* Always mounted so a screen reader announces the text when it appears. */}
          <div role="alert" id={errorId} data-testid="edit-person-error">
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
            data-testid="edit-person-save"
          >
            {pending ? 'Saving…' : 'Save'}
          </CobraPrimaryButton>
        </DialogActions>
      </form>
    </Dialog>
  )
}
