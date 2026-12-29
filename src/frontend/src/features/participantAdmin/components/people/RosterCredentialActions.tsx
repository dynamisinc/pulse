/**
 * features/participantAdmin/components/people/RosterCredentialActions.tsx
 * ---------------------------------------------------------------------------
 * The two credential buttons of a roster row and the dialog that shows the result (#576):
 *
 *   Reset link           -> POST /staff/roster/{id}/password-reset      -> a one-time URL
 *   Temporary password   -> POST /staff/roster/{id}/temporary-password  -> a one-time password
 *                           (only when `hasEmail === false`: the card workflow)
 *
 * Mirrors the org directory's reset-link dialog (`features/orgDirectory`): a confirm step that
 * says plainly what will happen, then the secret in a monospace block with a Copy button and a
 * "shown once" label. The secret lives ONLY in the mutation's `data` (gcTime 0, reset when the
 * dialog closes): it is never in the roster list, a toast, a `title`, a log, or a URL. Copy runs
 * inside the click handler on text already in memory (Safari gesture rule, `copyToClipboard`).
 *
 * The temporary password's dialog states its expiry (in the exercise time zone, zone named) and
 * warns that it works for ONE sign-in and the participant must then choose a new password.
 *
 * A11y: `role="alertdialog"` named by its title, Cancel is the initial focus, a failure renders
 * inside the dialog in `role="alert"` with an icon, and an always-mounted polite status region
 * speaks "copied" and "created" (a modal hides the page from assistive tech). Focus returns to
 * the button that opened the dialog. World: STAFF, COBRA buttons, FontAwesome only.
 */

import { useRef, useState } from 'react'
import {
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  Typography,
} from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCheck,
  faCopy,
  faKey,
  faLink,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import {
  CobraLinkButton,
  CobraPrimaryButton,
  CobraSecondaryButton,
} from '@/theme/styledComponents'
import { useIssueResetLink, useIssueTemporaryPassword } from '../../hooks/useRosterMutations'
import type { RosterError } from '../../services/rosterService'
import type { RosterEntryDto } from '../../types'
import { copyToClipboard } from '../../shared/copyToClipboard'
import {
  canIssueResetLink,
  canIssueTemporaryPassword,
  credentialConfirmText,
  credentialFailureMessage,
  credentialLabel,
  type CredentialKind,
} from './credentialActions'
import { formatInstant } from './rosterDisplay'

export interface RosterCredentialActionsProps {
  readonly entry: RosterEntryDto
  /** IANA time zone the temporary password's expiry is shown in. */
  readonly timeZone?: string
}

const BUTTON_SX = {
  padding: '2px 8px',
  minWidth: 0,
  fontSize: 12.5,
  whiteSpace: 'nowrap',
} as const

const SECRET_BLOCK_SX = {
  display: 'block',
  fontSize: 13,
  wordBreak: 'break-all',
  mt: 0.5,
  p: 1,
  borderRadius: 1,
  border: '1px solid',
  borderColor: 'divider',
} as const

/** The credential buttons (as fragment children of the row's action group) and their dialog. */
export function RosterCredentialActions({ entry, timeZone = 'UTC' }: RosterCredentialActionsProps) {
  const resetLink = useIssueResetLink()
  const temporary = useIssueTemporaryPassword()
  const [kind, setKind] = useState<CredentialKind | null>(null)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const openerRef = useRef<HTMLElement | null>(null)
  // `pending` is the last render's value, so two clicks in one tick would both pass it and mint two
  // secrets (the server keeps only the second). The ref closes that gap.
  const inFlightRef = useRef(false)

  const active = kind === 'temporaryPassword' ? temporary : resetLink
  const pending = active.isPending
  const secret = kind === 'resetLink' ? resetLink.data : temporary.data?.temporaryPassword
  const error: RosterError | null = kind === null ? null : active.error
  const issuedExpiry = temporary.data?.expiresAt

  const open = (next: CredentialKind, opener: HTMLElement) => {
    openerRef.current = opener
    // A reset drops any per-call onSettled, so the guard starts clear with each dialog.
    inFlightRef.current = false
    resetLink.reset()
    temporary.reset()
    setCopyState('idle')
    setKind(next)
  }

  const close = () => {
    if (pending || inFlightRef.current) return
    // Drop the secret the moment the dialog goes: nothing keeps it.
    resetLink.reset()
    temporary.reset()
    setKind(null)
    setCopyState('idle')
    const opener = openerRef.current
    // Restore focus after the dialog has unmounted.
    setTimeout(() => opener?.focus(), 0)
  }

  const confirm = () => {
    if (pending || inFlightRef.current || kind === null) return
    inFlightRef.current = true
    const settle = { onSettled: () => { inFlightRef.current = false } }
    if (kind === 'resetLink') resetLink.mutate(entry.id, settle)
    else temporary.mutate(entry.id, settle)
  }

  const copy = () => {
    // Inside the click handler, with the secret already in memory (Safari).
    if (secret === undefined) return
    void copyToClipboard(secret).then(copied => setCopyState(copied ? 'copied' : 'failed'))
  }

  const text = kind === null ? null : credentialConfirmText(kind, entry.name)
  const expiryText = issuedExpiry === undefined ? undefined : formatInstant(issuedExpiry, timeZone)
  const secretShown = secret !== undefined
  const status = copyState === 'copied'
    ? (kind === 'resetLink' ? 'Reset link copied to the clipboard.' : 'Temporary password copied to the clipboard.')
    : copyState === 'failed'
      ? 'Could not copy automatically. Select the text and copy it.'
      : secretShown
        ? `${credentialLabel(kind ?? 'resetLink')} created for ${entry.name}. It is shown once.`
        : ''

  return (
    <>
      {canIssueResetLink(entry)
        ? (
          <CobraLinkButton
            type="button"
            data-roster-action="resetLink"
            aria-label={`Password reset link for ${entry.name}`}
            startIcon={<FontAwesomeIcon icon={faLink} />}
            sx={BUTTON_SX}
            onClick={event => open('resetLink', event.currentTarget)}
          >
            Password reset link
          </CobraLinkButton>
        )
        : null}
      {canIssueTemporaryPassword(entry)
        ? (
          <CobraLinkButton
            type="button"
            data-roster-action="temporaryPassword"
            aria-label={`Temporary password for ${entry.name}`}
            startIcon={<FontAwesomeIcon icon={faKey} />}
            sx={BUTTON_SX}
            onClick={event => open('temporaryPassword', event.currentTarget)}
          >
            Temporary password
          </CobraLinkButton>
        )
        : null}

      {kind !== null && text !== null
        ? (
          <Dialog
            open
            role="alertdialog"
            onClose={close}
            disableRestoreFocus
            maxWidth="sm"
            fullWidth
            aria-labelledby={`roster-credential-${entry.id}-title`}
            aria-describedby={`roster-credential-${entry.id}-body`}
            data-testid="roster-credential-dialog"
          >
            <DialogTitle id={`roster-credential-${entry.id}-title`} sx={{ fontSize: 16, fontWeight: 700 }}>
              {text.title}
            </DialogTitle>
            <DialogContent>
              <Typography id={`roster-credential-${entry.id}-body`} variant="body2">
                {text.body}
              </Typography>

              {secretShown
                ? (
                  <div data-testid="roster-credential-result" style={{ marginTop: 12 }}>
                    <Typography sx={{ fontSize: 13, fontWeight: 700 }}>
                      {kind === 'resetLink' ? 'Reset link' : 'Temporary password'} (shown once;
                      give it to {entry.name} directly)
                    </Typography>
                    <Typography component="code" data-testid="roster-credential-secret" sx={SECRET_BLOCK_SX}>
                      {secret}
                    </Typography>
                    <CobraSecondaryButton
                      type="button"
                      size="small"
                      onClick={copy}
                      startIcon={<FontAwesomeIcon icon={copyState === 'copied' ? faCheck : faCopy} aria-hidden />}
                      sx={{ mt: 1 }}
                      data-testid="roster-credential-copy"
                    >
                      {copyState === 'copied' ? 'Copied' : kind === 'resetLink' ? 'Copy link' : 'Copy password'}
                    </CobraSecondaryButton>
                    {kind === 'temporaryPassword'
                      ? (
                        <Typography
                          data-testid="roster-credential-warning"
                          sx={{ fontSize: 13, mt: 1.5, fontWeight: 700 }}
                        >
                          It works for one sign-in only, and {entry.name} must then choose a new
                          password.
                          {expiryText !== undefined ? ` It expires ${expiryText}.` : ''}
                        </Typography>
                      )
                      : null}
                  </div>
                )
                : null}

              {/* Always mounted, inside the modal (it hides the page), so it is announced. */}
              <div role="status" aria-live="polite" data-testid="roster-credential-status">
                {status}
              </div>

              {/* Always mounted so a screen reader announces the text when it appears. */}
              <div role="alert" data-testid="roster-credential-error">
                {error !== null
                  ? (
                    <Stack direction="row" sx={{ mt: 1.5, gap: 1, alignItems: 'flex-start', color: 'notifications.errorText' }}>
                      <FontAwesomeIcon
                        icon={faTriangleExclamation}
                        aria-hidden
                        style={{ marginTop: 3 }}
                      />
                      <Typography variant="body2">
                        <strong>Nothing was created.</strong>{' '}
                        {credentialFailureMessage(error, kind, entry.name)}
                      </Typography>
                    </Stack>
                  )
                  : null}
              </div>
            </DialogContent>
            <DialogActions sx={{ padding: '8px 20px 16px', gap: 1 }}>
              <CobraLinkButton type="button" autoFocus aria-disabled={pending} onClick={close}>
                {secretShown ? 'Done' : 'Cancel'}
              </CobraLinkButton>
              {secretShown
                ? null
                : (
                  <CobraPrimaryButton
                    type="button"
                    aria-disabled={pending}
                    aria-busy={pending}
                    onClick={confirm}
                    data-testid="roster-credential-confirm"
                  >
                    {pending ? 'Working…' : text.confirmLabel}
                  </CobraPrimaryButton>
                )}
            </DialogActions>
          </Dialog>
        )
        : null}
    </>
  )
}
