/**
 * features/controller/personaEdit/PersonaHistoryGenerate.tsx
 * ---------------------------------------------------------------------------
 * The "Generate" half of the persona History dialog (persona-management story 04, #56). STAFF
 * world: COBRA buttons / fields, FontAwesome, MUI 9 `sx`-only.
 *
 * FLOW. The planner picks a COUNT (1-20), a WINDOW (days before the limit: from N to M days ago,
 * 0 < M < N <= 730) and an optional BRIEF (<= 500 characters), then "Generate drafts". The server
 * writes drafts from the persona's dossier (voice notes, bio, backstory); NOTHING is saved. The
 * drafts land in an EDITABLE REVIEW LIST: each has an "Include" checkbox (on), a text box, a
 * scenario date-and-time box (exercise zone) and Remove. "Add selected (n)" sends the included
 * drafts in ONE request (`history.add(items, true)`, so telemetry says `generated: true`); the
 * drafts clear only when it succeeds, so a refusal (a time not before the limit, say) leaves them
 * in place to fix. A `note` from the server (the guard dropped some or all) shows in words.
 *
 * Validation is in words next to the field (not colour alone): a draft's empty text or unreadable
 * time blocks "Add selected" and says which. The server stays the gate for the limit.
 *
 * `disabled` (lifecycle / archived) disables the whole section; the dialog explains why above it.
 */

import { useId, useState } from 'react'
import { Box, Checkbox, FormControlLabel, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleNotch,
  faPlus,
  faTrash,
  faTriangleExclamation,
  faWandMagicSparkles,
} from '@fortawesome/free-solid-svg-icons'
import {
  CobraPrimaryButton,
  CobraSecondaryButton,
  CobraTextField,
} from '@/theme/styledComponents'
import { instantToZonedLocal, zonedLocalToInstant } from '../content/zonedTime'
import {
  PERSONA_HISTORY_LIMITS,
  type GenerateHistoryRequest,
  type HistoryDraft,
} from '../services/personaHistoryService'
import { MUTED_TEXT, STAFF_FIELD_SX } from './personaEditStyles'
import type { UsePersonaHistoryResult } from './usePersonaHistory'

export interface PersonaHistoryGenerateProps {
  readonly history: UsePersonaHistoryResult
  /** The exercise time zone the date-time boxes are read in. */
  readonly timeZone: string
  readonly disabled: boolean
  /** Called with a short sentence after drafts were added (the dialog announces it). */
  readonly onAdded: (message: string) => void
}

interface ReviewDraft {
  readonly key: number
  readonly text: string
  /** `datetime-local` value in the exercise zone. */
  readonly local: string
  readonly included: boolean
}

/** A positive whole number from a box; `undefined` when blank or not a plain integer. */
function wholeNumber(raw: string): number | undefined {
  const trimmed = raw.trim()
  return /^\d+$/.test(trimmed) ? Number(trimmed) : undefined
}

/** The problem with the request boxes, in words; `undefined` when they are fine. */
function requestProblem(count: string, from: string, to: string, brief: string): string | undefined {
  const n = wholeNumber(count)
  if (n === undefined || n < 1 || n > PERSONA_HISTORY_LIMITS.maxGenerateCount) {
    return `How many: enter a whole number from 1 to ${PERSONA_HISTORY_LIMITS.maxGenerateCount}.`
  }
  const fromDays = wholeNumber(from)
  const toDays = wholeNumber(to)
  if (fromDays === undefined || toDays === undefined || toDays < 1) {
    return 'Window: enter whole numbers of days, with the nearer end at least 1 day ago.'
  }
  if (fromDays <= toDays) return 'Window: the older end must be more days ago than the nearer end.'
  if (fromDays > PERSONA_HISTORY_LIMITS.maxWindowDays) {
    return `Window: the older end can be at most ${PERSONA_HISTORY_LIMITS.maxWindowDays} days ago.`
  }
  if (brief.length > PERSONA_HISTORY_LIMITS.maxBrief) {
    return `Brief: at most ${PERSONA_HISTORY_LIMITS.maxBrief} characters (it is ${brief.length}).`
  }
  return undefined
}

function draftProblem(draft: ReviewDraft, timeZone: string): string | undefined {
  if (draft.text.trim() === '') return 'Write some text, or remove this draft.'
  if (zonedLocalToInstant(draft.local, timeZone) === null) return 'Enter a valid date and time.'
  return undefined
}

export function PersonaHistoryGenerate({
  history,
  timeZone,
  disabled,
  onAdded,
}: PersonaHistoryGenerateProps) {
  const headingId = useId()
  const [count, setCount] = useState('5')
  const [fromDays, setFromDays] = useState('30')
  const [toDays, setToDays] = useState('2')
  const [brief, setBrief] = useState('')
  const [drafts, setDrafts] = useState<readonly ReviewDraft[]>([])
  const [note, setNote] = useState<string | undefined>(undefined)
  const [nextKey, setNextKey] = useState(1)
  const [showProblems, setShowProblems] = useState(false)

  const problem = requestProblem(count, fromDays, toDays, brief)
  const busy = history.busy || history.generating
  const included = drafts.filter(draft => draft.included)
  const blocked = included.some(draft => draftProblem(draft, timeZone) !== undefined)

  const generate = async () => {
    setShowProblems(true)
    if (problem !== undefined) return
    const request: GenerateHistoryRequest = {
      count: Number(count),
      fromDaysAgo: Number(fromDays),
      toDaysAgo: Number(toDays),
      ...(brief.trim() !== '' ? { brief: brief.trim() } : {}),
    }
    const result = await history.generate(request)
    if (result === undefined) return
    setNote(result.note)
    setDrafts(
      result.drafts.map((draft: HistoryDraft, index) => ({
        key: nextKey + index,
        text: draft.text,
        local: instantToZonedLocal(new Date(draft.scenarioTime), timeZone),
        included: true,
      })),
    )
    setNextKey(current => current + result.drafts.length)
  }

  const addSelected = async () => {
    if (included.length === 0 || blocked) return
    const items = included.flatMap(draft => {
      const instant = zonedLocalToInstant(draft.local, timeZone)
      return instant === null ? [] : [{ text: draft.text, scenarioTime: instant.toISOString() }]
    })
    const ok = await history.add(items, true)
    if (ok) {
      setDrafts([])
      setNote(undefined)
      onAdded(`Added ${items.length} generated ${items.length === 1 ? 'post' : 'posts'}.`)
    }
  }

  const patch = (key: number, change: Partial<ReviewDraft>) =>
    setDrafts(current => current.map(draft => (draft.key === key ? { ...draft, ...change } : draft)))

  return (
    <Box component="section" aria-labelledby={headingId} data-testid="history-generate">
      <Typography id={headingId} variant="subtitle1" component="h3" sx={{ fontWeight: 700 }}>
        Generate with AI
      </Typography>
      <Typography variant="body2" sx={{ color: MUTED_TEXT, mb: 1 }}>
        Writes drafts from this persona&apos;s voice notes, bio and backstory. Nothing is posted until
        you review the drafts and choose Add selected.
      </Typography>
      <Stack direction="row" sx={{ gap: 1.5, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <CobraTextField
          size="small"
          label="How many (1 to 20)"
          value={count}
          disabled={disabled || busy}
          onChange={event => setCount(event.target.value)}
          sx={{ ...STAFF_FIELD_SX, width: 150 }}
          slotProps={{ htmlInput: { inputMode: 'numeric', 'data-testid': 'history-gen-count' } }}
        />
        <CobraTextField
          size="small"
          label="From days ago"
          value={fromDays}
          disabled={disabled || busy}
          onChange={event => setFromDays(event.target.value)}
          sx={{ ...STAFF_FIELD_SX, width: 150 }}
          slotProps={{ htmlInput: { inputMode: 'numeric', 'data-testid': 'history-gen-from' } }}
        />
        <CobraTextField
          size="small"
          label="To days ago"
          value={toDays}
          disabled={disabled || busy}
          onChange={event => setToDays(event.target.value)}
          sx={{ ...STAFF_FIELD_SX, width: 150 }}
          slotProps={{ htmlInput: { inputMode: 'numeric', 'data-testid': 'history-gen-to' } }}
        />
      </Stack>
      <CobraTextField
        size="small"
        multiline
        minRows={2}
        fullWidth
        label="Brief (optional)"
        helperText={`${brief.length} / ${PERSONA_HISTORY_LIMITS.maxBrief}. For example: focus on flood preparedness.`}
        value={brief}
        disabled={disabled || busy}
        onChange={event => setBrief(event.target.value)}
        sx={{ ...STAFF_FIELD_SX, mt: 1.5 }}
        slotProps={{ htmlInput: { 'data-testid': 'history-gen-brief' } }}
      />
      {showProblems && problem !== undefined ? (
        <Stack direction="row" role="alert" sx={{ gap: 0.75, mt: 1, color: 'notifications.errorText' }}>
          <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
          <Typography variant="body2" data-testid="history-gen-problem">{problem}</Typography>
        </Stack>
      ) : null}
      <Box sx={{ mt: 1.5 }}>
        <CobraSecondaryButton
          disabled={disabled || busy}
          onClick={() => void generate()}
          startIcon={
            <FontAwesomeIcon
              icon={history.generating ? faCircleNotch : faWandMagicSparkles}
              spin={history.generating}
            />
          }
          data-testid="history-generate-button"
        >
          {history.generating ? 'Generating…' : 'Generate drafts'}
        </CobraSecondaryButton>
      </Box>

      {note !== undefined ? (
        <Typography variant="body2" data-testid="history-gen-note" sx={{ mt: 1 }}>
          <strong>Note.</strong> {note}
        </Typography>
      ) : null}

      {drafts.length > 0 ? (
        <Box data-testid="history-review" sx={{ mt: 2 }}>
          <Typography variant="subtitle2" component="h4" sx={{ fontWeight: 700 }}>
            Review drafts ({included.length} of {drafts.length} selected)
          </Typography>
          <Stack component="ul" sx={{ listStyle: 'none', m: 0, p: 0, gap: 1.5, mt: 1 }}>
            {drafts.map((draft, index) => {
              const issue = draft.included ? draftProblem(draft, timeZone) : undefined
              return (
                <Box
                  component="li"
                  key={draft.key}
                  data-testid={`history-draft-${index}`}
                  sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, padding: 1.25 }}
                >
                  <Stack direction="row" sx={{ alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                    <FormControlLabel
                      sx={{ m: 0 }}
                      control={
                        <Checkbox
                          size="small"
                          checked={draft.included}
                          disabled={busy}
                          onChange={event => patch(draft.key, { included: event.target.checked })}
                          slotProps={{
                            input: { 'aria-label': `Include draft ${index + 1}` },
                          }}
                        />
                      }
                      label={`Draft ${index + 1}`}
                    />
                    <Box sx={{ flex: 1 }} />
                    <CobraSecondaryButton
                      size="small"
                      disabled={busy}
                      aria-label={`Remove draft ${index + 1}`}
                      onClick={() => setDrafts(current => current.filter(item => item.key !== draft.key))}
                      startIcon={<FontAwesomeIcon icon={faTrash} />}
                    >
                      Remove
                    </CobraSecondaryButton>
                  </Stack>
                  <CobraTextField
                    size="small"
                    multiline
                    minRows={2}
                    fullWidth
                    label={`Text of draft ${index + 1}`}
                    value={draft.text}
                    disabled={busy}
                    onChange={event => patch(draft.key, { text: event.target.value })}
                    sx={{ ...STAFF_FIELD_SX, mt: 1 }}
                  />
                  <CobraTextField
                    type="datetime-local"
                    size="small"
                    label={`Time of draft ${index + 1} (scenario time, ${timeZone})`}
                    value={draft.local}
                    disabled={busy}
                    onChange={event => patch(draft.key, { local: event.target.value })}
                    sx={{ ...STAFF_FIELD_SX, mt: 1 }}
                    slotProps={{ inputLabel: { shrink: true } }}
                  />
                  {issue !== undefined ? (
                    <Stack direction="row" sx={{ gap: 0.75, mt: 0.5, color: 'notifications.errorText' }}>
                      <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
                      <Typography variant="body2">{issue}</Typography>
                    </Stack>
                  ) : null}
                </Box>
              )
            })}
          </Stack>
          <Box sx={{ mt: 1.5 }}>
            <CobraPrimaryButton
              disabled={disabled || busy || included.length === 0 || blocked}
              onClick={() => void addSelected()}
              startIcon={<FontAwesomeIcon icon={history.busy ? faCircleNotch : faPlus} spin={history.busy} />}
              data-testid="history-add-selected"
            >
              {history.busy ? 'Adding…' : `Add selected (${included.length})`}
            </CobraPrimaryButton>
          </Box>
        </Box>
      ) : null}
    </Box>
  )
}
