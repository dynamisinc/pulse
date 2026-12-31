/**
 * features/controller/personaEdit/PersonaHistoryDialog.tsx
 * ---------------------------------------------------------------------------
 * The persona "History" dialog (persona-management story 04, #56; PER-004 / the pre-exercise
 * backdated post history). STAFF world: COBRA components from `@/theme/styledComponents`,
 * FontAwesome, MUI 9 `sx`-only. Opened from the planner Personas panel row and from the persona
 * edit dialog (`PersonaHistoryButton`); never shown to participants.
 *
 * WHAT IT DOES
 *  1. EXISTING HISTORY. The persona's backdated "setup" posts, newest first, each with its
 *     scenario date and time (in the exercise zone, scenario time only) and a Delete that uses the
 *     history delete (`DELETE .../history/{postId}`; planner or controller, build/staged only;
 *     a 409 sentence appears in words under the row; a 404 (already removed, or not this
 *     persona's) drops the row and is reported in the polite status region, and focus moves to the
 *     list heading).
 *  2. ADD A POST. Text, a scenario date and time (a `datetime-local` read in the EXERCISE zone,
 *     converted with the shared `zonedLocalToInstant`) and an optional engagement baseline (the
 *     composer's own collapsed "Starting engagement" section). One post per press.
 *  3. GENERATE. `PersonaHistoryGenerate`: count, window, optional brief -> an editable review
 *     list -> Add selected (one request).
 *
 * AVAILABILITY. History can be added only while the exercise is in build or staged, and not for an
 * archived persona. Otherwise the add and generate sections are not offered and the reason is shown
 * in words with an icon (never colour alone); the list stays readable. The server's 409 / 400 / 503
 * sentences appear verbatim in an always-mounted `role="alert"` region. Successes are announced in
 * a polite `role="status"` region, as is the delete's "already removed" notice.
 *
 * The date must be BEFORE the limit (the clock start once it has started, otherwise now); the
 * server owns that rule and its sentence ("Item n: the time must be before ... (scenario time).")
 * is shown as is.
 */

import { useEffect, useId, useRef, useState } from 'react'
import {
  Box,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  Typography,
} from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleCheck,
  faCircleNotch,
  faClockRotateLeft,
  faPlus,
  faTrash,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import { formatScenarioTime } from '@/core/clock/scenarioTime'
import { DEFAULT_SCENARIO_TIME_ZONE } from '@/core/clock/scenarioTime'
import { useOptionalExerciseContext } from '@/core/exerciseContext/exerciseContext'
import type { StaffPersona } from '@/features/personas'
import CobraStyles from '@/theme/CobraStyles'
import {
  CobraLinkButton,
  CobraPrimaryButton,
  CobraSecondaryButton,
  CobraTextField,
} from '@/theme/styledComponents'
import { EngagementBaselineSection } from '../components/EngagementBaselineSection'
import { ParticipantAccountConfirm } from '../components/ParticipantAccountConfirm'
import type { BaselineField } from '../hooks/useComposeAsPersona'
import { parseBaselineField } from '../services/composeService'
import {
  PERSONA_HISTORY_TEXT,
  type HistoryItemInput,
  type HistoryPost,
} from '../services/personaHistoryService'
import { zonedLocalToInstant } from '../content/zonedTime'
import { swallowConsoleChord } from './consoleChords'
import { PersonaHistoryGenerate } from './PersonaHistoryGenerate'
import { useExerciseSettings } from '@/features/planner/hooks/useExerciseSettings'
import { MUTED_TEXT, STAFF_FIELD_SX } from './personaEditStyles'
import { usePersonaHistory } from './usePersonaHistory'

export interface PersonaHistoryDialogProps {
  readonly persona: Pick<
    StaffPersona,
    'id' | 'displayName' | 'handle' | 'archived' | 'heldByParticipant'
  >
  readonly open: boolean
  readonly onClose: () => void
}

const BASELINE_KEYS: readonly BaselineField[] = ['like', 'repost', 'reply']
const EMPTY_BASELINE: Readonly<Record<BaselineField, string>> = { like: '', repost: '', reply: '' }

/** One existing history post with its Delete (the history delete route). */
function HistoryRow({ post, timeZone, onDelete }: {
  readonly post: HistoryPost
  readonly timeZone: string
  readonly onDelete: (postId: string) => Promise<string | undefined>
}) {
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const remove = async () => {
    setPending(true)
    setFailure(undefined)
    const problem = await onDelete(post.id)
    // On success the row unmounts (the list drops it), so only a failure sets state again.
    if (problem !== undefined) {
      setFailure(problem)
      setPending(false)
    }
  }
  return (
    <Box
      component="li"
      data-testid={`history-post-${post.id}`}
      sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, padding: 1.25 }}
    >
      <Stack direction="row" sx={{ gap: 1, alignItems: 'flex-start' }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="caption" sx={{ color: MUTED_TEXT, display: 'block' }}>
            {formatScenarioTime(post.scenarioTime, timeZone)} (scenario time)
          </Typography>
          <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {post.text}
          </Typography>
        </Box>
        <CobraSecondaryButton
          size="small"
          disabled={pending}
          aria-label={`Delete history post from ${formatScenarioTime(post.scenarioTime, timeZone)}`}
          onClick={() => void remove()}
          startIcon={<FontAwesomeIcon icon={pending ? faCircleNotch : faTrash} spin={pending} />}
        >
          Delete
        </CobraSecondaryButton>
      </Stack>
      {failure !== undefined ? (
        <Stack
          direction="row"
          role="alert"
          sx={{ gap: 0.75, mt: 0.5, color: 'notifications.errorText' }}
        >
          <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
          <Typography variant="body2">{failure}</Typography>
        </Stack>
      ) : null}
    </Box>
  )
}

function PersonaHistoryBody({ persona, onClose }: Omit<PersonaHistoryDialogProps, 'open'>) {
  const titleId = useId()
  // The saved settings first: another planner may have changed the zone since this page loaded,
  // and the server judges and quotes times in the saved one (#1118).
  const settings = useExerciseSettings()
  const scopeZone = useOptionalExerciseContext()?.timeZone
  const timeZone = settings.data?.timeZone ?? scopeZone ?? DEFAULT_SCENARIO_TIME_ZONE
  const heldByParticipant = persona.heldByParticipant === true
  const [participantConfirmed, setParticipantConfirmed] = useState(false)
  const history = usePersonaHistory(
    persona.id,
    heldByParticipant
      ? { displayName: persona.displayName, confirmed: participantConfirmed }
      : undefined,
  )
  const [text, setText] = useState('')
  const [local, setLocal] = useState('')
  const [baselineFields, setBaselineFields] = useState(EMPTY_BASELINE)
  const [announcement, setAnnouncement] = useState('')
  const [submitted, setSubmitted] = useState(false)
  // A delete unmounts the focused button (success or 404), so focus moves to the list heading.
  const listHeadingRef = useRef<HTMLHeadingElement>(null)
  const [focusTick, setFocusTick] = useState(0)
  useEffect(() => {
    if (focusTick > 0) listHeadingRef.current?.focus()
  }, [focusTick])
  const deletePost = async (postId: string) => {
    const problem = await history.remove(postId)
    if (problem === undefined) setFocusTick(current => current + 1)
    return problem
  }

  const archived = persona.archived === true
  const unavailableReason = archived
    ? PERSONA_HISTORY_TEXT.archived
    : history.unavailableReason
  const disabled = unavailableReason !== undefined

  const instant = zonedLocalToInstant(local, timeZone)
  const textProblem = text.trim() === '' ? 'Write the post text.' : undefined
  const timeProblem = instant === null ? 'Enter a scenario date and time.' : undefined

  const baselineErrors: Partial<Record<BaselineField, string>> = {}
  const baseline: { like?: number; repost?: number; reply?: number } = {}
  for (const key of BASELINE_KEYS) {
    const result = parseBaselineField(baselineFields[key])
    if (!result.ok) baselineErrors[key] = result.error
    else if (result.value !== undefined) baseline[key] = result.value
  }
  const baselineValid = Object.keys(baselineErrors).length === 0
  const parsedBaseline: HistoryItemInput['engagementBaseline'] =
    baselineValid && Object.keys(baseline).length > 0 ? baseline : undefined

  const addPost = async () => {
    setSubmitted(true)
    if (textProblem !== undefined || instant === null || !baselineValid) return
    const ok = await history.add(
      [{
        text,
        scenarioTime: instant.toISOString(),
        ...(parsedBaseline !== undefined ? { engagementBaseline: parsedBaseline } : {}),
      }],
      false,
    )
    if (ok) {
      setText('')
      setLocal('')
      setBaselineFields(EMPTY_BASELINE)
      setSubmitted(false)
      setAnnouncement('Added 1 post.')
    }
  }

  const busy = history.busy || history.generating

  return (
    <>
      <DialogTitle id={titleId} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <FontAwesomeIcon icon={faClockRotateLeft} aria-hidden />
        History: {persona.displayName} (@{persona.handle})
      </DialogTitle>
      <DialogContent dividers>
        <Stack sx={{ gap: 2.5 }}>
          <Typography variant="body2" sx={{ color: MUTED_TEXT }}>
            Posts dated before the exercise, so this persona&apos;s profile already has a past when
            participants arrive. They are marked as setup content.
          </Typography>

          {disabled ? (
            <Stack
              direction="row"
              role="status"
              data-testid="history-unavailable"
              sx={{
                gap: 1,
                padding: '10px 12px',
                border: '1px solid',
                borderColor: 'divider',
                borderRadius: 1,
                alignItems: 'flex-start',
              }}
            >
              <Box component="span" sx={{ mt: '2px' }}>
                <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
              </Box>
              <Typography variant="body2">
                <strong>History cannot be added now.</strong> {unavailableReason}
              </Typography>
            </Stack>
          ) : null}

          <Box role="status" aria-live="polite" data-testid="history-status">
            {announcement !== '' ? (
              <Stack direction="row" sx={{ gap: 0.75, alignItems: 'center' }}>
                <FontAwesomeIcon icon={faCircleCheck} aria-hidden />
                <Typography variant="body2">{announcement}</Typography>
              </Stack>
            ) : null}
            {history.notice !== undefined ? (
              <Stack
                direction="row"
                data-testid="history-notice"
                sx={{ gap: 0.75, alignItems: 'center' }}
              >
                <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
                <Typography variant="body2">{history.notice}</Typography>
              </Stack>
            ) : null}
          </Box>
          <Box role="alert" data-testid="history-error">
            {history.error !== undefined ? (
              <Stack
                direction="row"
                sx={{
                  gap: 1,
                  padding: '10px 12px',
                  border: '1px solid',
                  borderColor: 'notifications.errorText',
                  borderRadius: 1,
                  color: 'notifications.errorText',
                  alignItems: 'flex-start',
                }}
              >
                <Box component="span" sx={{ mt: '2px' }}>
                  <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
                </Box>
                <Typography variant="body2">
                  <strong>Not done.</strong>{' '}
                  <span data-testid="history-error-text">{history.error}</span>
                </Typography>
              </Stack>
            ) : null}
          </Box>

          <Box component="section" aria-label="Existing history">
            <Typography
              variant="subtitle1"
              component="h3"
              ref={listHeadingRef}
              tabIndex={-1}
              sx={{ fontWeight: 700, outline: 'none' }}
            >
              Existing history
            </Typography>
            {history.loading ? (
              <Stack role="status" direction="row" sx={{ gap: 1, alignItems: 'center', mt: 1 }}>
                <FontAwesomeIcon icon={faCircleNotch} spin aria-hidden />
                <Typography variant="body2">Loading history&hellip;</Typography>
              </Stack>
            ) : history.posts.length === 0 ? (
              <Typography variant="body2" data-testid="history-empty" sx={{ mt: 0.5 }}>
                No history yet.
              </Typography>
            ) : (
              <Stack
                component="ul"
                data-testid="history-list"
                sx={{ listStyle: 'none', m: 0, p: 0, gap: 1, mt: 1 }}
              >
                {history.posts.map(post => (
                  <HistoryRow
                    key={post.id}
                    post={post}
                    timeZone={timeZone}
                    onDelete={deletePost}
                  />
                ))}
              </Stack>
            )}
          </Box>

          {disabled ? null : (
            <>
              {heldByParticipant ? (
                <ParticipantAccountConfirm
                  displayName={persona.displayName}
                  checked={participantConfirmed}
                  disabled={busy}
                  onChange={setParticipantConfirmed}
                />
              ) : null}
              <Box component="section" aria-label="Add a post" data-testid="history-add">
                <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 700 }}>
                  Add a post
                </Typography>
                <CobraTextField
                  size="small"
                  multiline
                  minRows={3}
                  fullWidth
                  label="Post text"
                  value={text}
                  disabled={busy}
                  onChange={event => setText(event.target.value)}
                  error={submitted && textProblem !== undefined}
                  helperText={submitted ? textProblem : undefined}
                  sx={{ ...STAFF_FIELD_SX, mt: 1 }}
                  slotProps={{ htmlInput: { 'data-testid': 'history-text' } }}
                />
                <CobraTextField
                  type="datetime-local"
                  size="small"
                  label={`Posted at (scenario time, ${timeZone})`}
                  value={local}
                  disabled={busy}
                  onChange={event => setLocal(event.target.value)}
                  error={submitted && timeProblem !== undefined}
                  helperText={
                    submitted && timeProblem !== undefined
                      ? timeProblem
                      : 'Must be before the exercise clock started, or before now if it has not.'
                  }
                  sx={{ ...STAFF_FIELD_SX, mt: 1.5, display: 'block' }}
                  slotProps={{
                    inputLabel: { shrink: true },
                    htmlInput: { 'data-testid': 'history-time' },
                  }}
                />
                <Box sx={{ mt: 1 }}>
                  <EngagementBaselineSection
                    fields={baselineFields}
                    errors={baselineErrors}
                    baseline={parsedBaseline}
                    onChange={(field, value) =>
                      setBaselineFields(current => ({ ...current, [field]: value }))}
                    locked={busy}
                  />
                </Box>
                <Box sx={{ mt: 1.5 }}>
                  <CobraPrimaryButton
                    disabled={busy}
                    onClick={() => void addPost()}
                    startIcon={
                      <FontAwesomeIcon
                        icon={history.busy ? faCircleNotch : faPlus}
                        spin={history.busy}
                      />
                    }
                    data-testid="history-add-button"
                  >
                    {history.busy ? 'Adding…' : 'Add post'}
                  </CobraPrimaryButton>
                </Box>
              </Box>
              <PersonaHistoryGenerate
                history={history}
                timeZone={timeZone}
                disabled={false}
                onAdded={setAnnouncement}
              />
            </>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ padding: CobraStyles.Padding.DialogContent }}>
        <CobraLinkButton onClick={onClose} data-testid="history-close">
          Close
        </CobraLinkButton>
      </DialogActions>
    </>
  )
}

export function PersonaHistoryDialog({ persona, open, onClose }: PersonaHistoryDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      onKeyDown={event => {
        swallowConsoleChord(event)
      }}
      maxWidth="md"
      fullWidth
      scroll="paper"
      transitionDuration={0}
      aria-label={`History for ${persona.displayName}`}
      data-testid="persona-history-dialog"
    >
      {/* Mounted only while open: each opening re-reads the list and starts from empty forms. */}
      {open ? <PersonaHistoryBody persona={persona} onClose={onClose} /> : null}
    </Dialog>
  )
}
