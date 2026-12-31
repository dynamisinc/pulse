/**
 * features/evaluator/components/AnnotationCapture.tsx
 * ---------------------------------------------------------------------------
 * The capture popover (D6-003, EVL-020): one popover, not a modal, with a focused note field and
 * the STRENGTH / IMPROVEMENT / OBSERVATION chips. Presentational: the live timeline drives it
 * through `timeline/NoteCapture`, the mock dashboard through `shell/EvaluatorFlyoutLayer`.
 *
 * Keys, inside the popover only (NFR-001, WCAG 2.1.4):
 *  - Enter in the field saves; Shift+Enter adds a line.
 *  - Alt+1/2/3 picks a category anywhere; plain 1/2/3 does when focus is outside the field.
 *  - Esc cancels.
 * The text is only ever a form value or React text, never HTML (NFR-004). STAFF world (COBRA).
 */

import { useId, type KeyboardEvent, type Ref } from 'react'
import { Alert, Box, Stack, Typography } from '@mui/material'
import { visuallyHidden } from '@mui/utils'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCheck } from '@fortawesome/free-solid-svg-icons'
import {
  CobraLinkButton,
  CobraPrimaryButton,
  CobraSecondaryButton,
  CobraTextField,
} from '@/theme/styledComponents'
import { cobraTheme } from '@/theme/cobraTheme'
import {
  cleanNoteBody,
  NOTE_CATEGORIES,
  NOTE_MAX_CHARS,
  type NoteCategory,
} from '../services/notesService'

export interface AnnotationCaptureProps {
  title: string
  /** What the note is about. */
  anchorLabel: string
  category: NoteCategory
  body: string
  onCategoryChange: (category: NoteCategory) => void
  onBodyChange: (body: string) => void
  onSave: () => void
  onCancel: () => void
  saving?: boolean
  /** A failed save, in words. The text stays. */
  error?: string | null
  footnote?: string
  fieldRef?: Ref<HTMLTextAreaElement>
}

export function AnnotationCapture({
  title,
  anchorLabel,
  category,
  body,
  onCategoryChange,
  onBodyChange,
  onSave,
  onCancel,
  saving = false,
  error = null,
  footnote,
  fieldRef,
}: AnnotationCaptureProps) {
  const titleId = useId()
  const anchorId = useId()
  const length = cleanNoteBody(body).length
  const tooLong = length > NOTE_MAX_CHARS
  const empty = length === 0

  const save = () => {
    if (!saving && !empty && !tooLong) onSave()
  }
  // The request is already on its way: cancelling could not take it back.
  const cancel = () => {
    if (!saving) onCancel()
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const inField = e.target instanceof HTMLTextAreaElement
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      cancel()
      return
    }
    // Ctrl too, so AltGr (Ctrl+Alt) still types its character.
    if (e.ctrlKey || e.metaKey) return
    // `code` as well: Option+1 on a Mac types another character.
    const digit = /^Digit([123])$/.exec(e.code)?.[1] ?? e.key
    const picked = ['1', '2', '3'].includes(digit)
      ? NOTE_CATEGORIES[Number(digit) - 1]
      : undefined
    if (picked && (e.altKey || !inField)) {
      e.preventDefault()
      e.stopPropagation()
      onCategoryChange(picked.value)
      return
    }
    if (e.key === 'Enter' && inField && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      if (!e.repeat) save()
    }
  }

  return (
    <Box
      role="dialog"
      aria-labelledby={titleId}
      aria-describedby={anchorId}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      sx={{
        position: 'fixed',
        bottom: 24,
        right: 24,
        zIndex: 1250,
        width: 'min(440px, calc(100vw - 48px))',
        maxHeight: 'calc(100vh - 48px)',
        overflow: 'auto',
        bgcolor: '#fff',
        border: '1px solid #b9c7d8',
        borderRadius: '12px',
        boxShadow: '0 20px 60px rgba(12,20,32,.28)',
        p: '14px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: 1.25,
      }}
    >
      <Stack sx={{ gap: 0.25 }}>
        <Typography
          id={titleId}
          component="h2"
          sx={{ fontSize: 11, fontWeight: 800, letterSpacing: '.12em', color: '#4a4f55' }}
        >
          {title}
        </Typography>
        <Typography id={anchorId} sx={{ fontSize: 12, overflowWrap: 'anywhere' }}>
          {`About: ${anchorLabel}`}
        </Typography>
      </Stack>

      <CobraTextField
        autoFocus
        inputRef={fieldRef}
        label="Note"
        placeholder="What did you observe?"
        multiline
        minRows={2}
        maxRows={8}
        value={body}
        onChange={e => onBodyChange(e.target.value)}
        error={tooLong}
        helperText={`${length} / ${NOTE_MAX_CHARS} characters${tooLong ? ' (too long)' : ''}`}
        slotProps={{ htmlInput: { readOnly: saving } }}
        fullWidth
        size="small"
      />
      <Box role="status" sx={visuallyHidden}>
        {tooLong ? `Note is over the ${NOTE_MAX_CHARS} character limit` : ''}
      </Box>

      <Stack direction="row" role="group" aria-label="Category" sx={{ gap: 0.75, flexWrap: 'wrap' }}>
        {NOTE_CATEGORIES.map((option, index) => {
          const selected = option.value === category
          return (
            <CobraSecondaryButton
              key={option.value}
              size="small"
              aria-pressed={selected}
              aria-keyshortcuts={`Alt+${index + 1}`}
              onClick={() => onCategoryChange(option.value)}
              startIcon={selected ? <FontAwesomeIcon icon={faCheck} /> : undefined}
              // Selected: a tick and a heavier border as well as the fill, never colour alone.
              sx={selected ? { fontWeight: 800, borderWidth: 2, bgcolor: '#eef3f9' } : undefined}
            >
              {`${index + 1} ${option.label}`}
            </CobraSecondaryButton>
          )
        })}
      </Stack>

      {error !== null && <Alert severity="error">{error}</Alert>}

      <Typography sx={{ fontSize: 11, color: cobraTheme.palette.text.muted }}>
        Enter saves · Shift+Enter new line · Alt+1/2/3 category · Esc cancels
        {footnote !== undefined && ` · ${footnote}`}
      </Typography>

      <Stack direction="row" sx={{ gap: 1, justifyContent: 'flex-end' }}>
        <CobraLinkButton onClick={cancel} aria-disabled={saving}>Cancel</CobraLinkButton>
        {/* aria-disabled while saving: a disabled button would drop focus. */}
        <CobraPrimaryButton
          onClick={save}
          disabled={empty || tooLong}
          aria-disabled={saving || empty || tooLong}
        >
          {saving ? 'Saving…' : 'Save note'}
        </CobraPrimaryButton>
      </Stack>
    </Box>
  )
}
