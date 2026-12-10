/**
 * features/controller/content/ReviseDialog.tsx
 * ---------------------------------------------------------------------------
 * "Revise" a PUBLISHED item (story 17, "Publish controls"). STAFF world. The controller has edited
 * the item in the editor (`mode: 'revise'`, held locally, never autosaved); this dialog chooses HOW
 * the change shows, and sending it is the single explicit confirmation.
 *
 * Each choice says, in plain words, what participants will see (FC-1 Updated-stamp rule):
 *   Update         an "Updated" time + the note in the revision history;
 *   Correction     an "Updated" time + the note as an editor's correction;
 *   Quiet rewrite  the new text and an "Updated" time, no note, no revision entry.
 * A note is required for Update and Correction (the server refuses without one). The body sent is
 * the editor's draft as `fields`, whose `version` is the version being revised (a stale one is a
 * 409 the shell turns into the reload prompt).
 */

import { useId, useState } from 'react'
import { Box } from '@mui/material'
import { faPenToSquare } from '@fortawesome/free-solid-svg-icons'
import { CobraTextField } from '@/theme/styledComponents'
import type { ChannelContentStaffDto, ContentWriteRequest } from '@/features/channels/contract'
import { ContentDialog } from './ContentDialog'
import { errorMessages } from './contentErrors'
import { REVISE_CHOICES } from './contentVocabulary'
import { useContentActions } from './useContentData'
import { ContentApiError, type ReviseKind } from './types'

export interface ReviseDialogProps {
  readonly item: ChannelContentStaffDto
  /** The editor's working copy; its `version` is the version being revised. */
  readonly draft: ContentWriteRequest
  readonly onClose: () => void
  /** Called with the server's revised item; a 409 is thrown to the shell through `onConflict`. */
  readonly onDone: (item: ChannelContentStaffDto) => void
  readonly onConflict: (current: ChannelContentStaffDto | null, messages: readonly string[]) => void
}

export function ReviseDialog({ item, draft, onClose, onDone, onConflict }: ReviseDialogProps) {
  const actions = useContentActions()
  const name = useId()
  const [kind, setKind] = useState<ReviseKind>('update')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<readonly string[]>([])
  const choice = REVISE_CHOICES.find(entry => entry.kind === kind)
  const needsNote = choice?.needsNote === true
  const noteMissing = needsNote && note.trim() === ''

  const confirm = async (): Promise<void> => {
    if (noteMissing) return
    setBusy(true)
    setErrors([])
    try {
      const revised = await actions.revise(item.id, {
        kind,
        ...(needsNote ? { note: note.trim() } : {}),
        fields: draft,
      })
      onDone(revised)
    } catch (error) {
      const messages = errorMessages(error)
      if (error instanceof ContentApiError && error.kind === 'conflict') {
        onConflict(error.current, messages)
        return
      }
      setErrors(messages)
      setBusy(false)
    }
  }

  return (
    <ContentDialog
      testId="revise-dialog"
      title="Revise published item"
      icon={faPenToSquare}
      confirmLabel="Publish revision"
      confirmIcon={faPenToSquare}
      confirmDisabled={noteMissing}
      busy={busy}
      errors={errors}
      onConfirm={() => void confirm()}
      onCancel={onClose}
    >
      <Box sx={{ fontSize: 14 }}>
        Your changes to <strong>{item.headline}</strong> go live as soon as you confirm. Choose what participants
        will see.
      </Box>
      <Box component="fieldset" sx={{ border: 0, m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Box component="legend" sx={{ fontSize: 13, fontWeight: 700, mb: 0.5 }}>Kind of revision</Box>
        {REVISE_CHOICES.map(entry => (
          <Box
            key={entry.kind}
            component="label"
            sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', fontSize: 14, cursor: 'pointer' }}
          >
            <input
              type="radio"
              name={name}
              value={entry.kind}
              checked={kind === entry.kind}
              onChange={() => setKind(entry.kind)}
              data-testid={`revise-kind-${entry.kind}`}
              style={{ marginTop: 4 }}
            />
            <span>
              <strong>{entry.label}</strong>
              <Box component="span" sx={{ display: 'block', fontSize: 12, color: 'text.secondary' }}>
                {entry.effect}
              </Box>
            </span>
          </Box>
        ))}
      </Box>
      {needsNote ? (
        <CobraTextField
          size="small"
          multiline
          minRows={2}
          label={kind === 'correction' ? 'Correction note (participants see this)' : 'Update note (participants see this)'}
          value={note}
          onChange={event => setNote(event.target.value)}
          error={noteMissing && errors.length > 0}
          helperText={noteMissing ? 'A note is required for this kind of revision.' : undefined}
          slotProps={{ htmlInput: { 'data-testid': 'revise-note' } }}
        />
      ) : null}
    </ContentDialog>
  )
}
