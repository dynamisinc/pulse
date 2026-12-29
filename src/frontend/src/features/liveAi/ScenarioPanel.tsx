/**
 * features/liveAi/ScenarioPanel.tsx
 * ---------------------------------------------------------------------------
 * What live AI plays in this exercise (engine-content-seed story 04): the situation, what the
 * public fears, what officials should say. In a live exercise a save starts the new story at once.
 *
 * World: STAFF (COBRA). It sits under the live-AI switch in Exercise configuration.
 */
import { useId, useState } from 'react'
import { Box, CircularProgress, MenuItem, Stack, Typography } from '@mui/material'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import {
  faBookOpen,
  faCircleCheck,
  faCirclePause,
  faFloppyDisk,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import { usePermissions } from '@/core/auth'
import { useLeaveWarning } from '@/features/controller/content/useLeaveGuards'
import { CobraPrimaryButton, CobraTextField } from '@/theme/styledComponents'
import { getLiveAi, liveAiQueryKey, type LiveAiError, type LiveAiState } from './liveAiService'
import {
  getScenario,
  saveScenario,
  SCENARIO_PACES,
  type Scenario,
  type ScenarioError,
  type ScenarioPace,
  type ScenarioText,
} from './scenarioService'

const PACE_LABEL: Readonly<Record<ScenarioPace, string>> = {
  slow: 'Slow: worry builds over a long time',
  standard: 'Standard',
  fast: 'Fast: worry spikes within minutes',
}

const QUERY_KEY = ['staff', 'scenario'] as const

type Draft = Omit<ScenarioText, 'responseWindowMinutes'> & { readonly minutes: string }

const draftOf = (scenario: Scenario): Draft => ({
  situation: scenario.situation,
  concern: scenario.concern,
  expectation: scenario.expectation,
  hashtag: scenario.hashtag,
  pace: scenario.pace,
  minutes: String(scenario.responseWindowMinutes),
})

/** What the AI is doing with the stored scenario, in words. */
function describe(
  scenario: Scenario,
  ai: LiveAiState | undefined,
): { on: boolean; text: string } {
  if (!scenario.saved) {
    return { on: false, text: 'No scenario yet, so the AI has no story to play.' }
  }
  const sample = scenario.isStarter ? ' This is the built-in sample. Replace it with your own.' : ''
  if (scenario.castCount === 0) {
    return {
      on: false,
      text: 'Nobody can post for the AI yet. In Personas, add at least one persona to the AI cast, '
        + `then save the scenario again.${sample}`,
    }
  }
  const cast = scenario.castCount === 1 ? '1 persona' : `${scenario.castCount} personas`
  if (ai !== undefined && !ai.available) {
    return {
      on: false,
      text: 'Live AI is not set up on this server, so posts use built-in sample text instead of this scenario. '
        + `Once it is set up, the AI plays this scenario.${sample}`,
    }
  }
  if (ai !== undefined && !(ai.enabled && ai.allowedByOwner)) {
    return {
      on: false,
      text: `Live AI is off for this exercise, so nothing is written. When it is on, the AI plays this scenario.${sample}`,
    }
  }
  if (scenario.running && scenario.held) {
    return {
      on: false,
      text: `The AI has this scenario, but it is paused or stopped, so it writes nothing now.${sample}`,
    }
  }
  if (scenario.running) {
    return { on: true, text: `The AI is playing this scenario now, as ${cast}.${sample}` }
  }
  return {
    on: false,
    text: scenario.exerciseLive
      ? `The AI is not playing this scenario. Save it to start.${sample}`
      : `Saved. The AI starts playing it, as ${cast}, when the exercise goes live.${sample}`,
  }
}

function errorText(error: ScenarioError, verb: 'loaded' | 'saved'): string {
  switch (error.status) {
    case 400:
      return error.serverMessage ?? 'The scenario was not saved. Check each field and try again.'
    case 401:
      return 'Your staff session is not active. Sign in and try again.'
    case 403:
      return 'Your role cannot change the scenario.'
    default:
      return verb === 'loaded'
        ? 'The scenario could not be loaded. Check your connection and try again.'
        : 'Pulse could not confirm the save. Your text is still here. Try again.'
  }
}

function Line({ icon, color, text, role }: {
  readonly icon: IconDefinition
  readonly color: string
  readonly text: string
  readonly role: 'alert' | 'status'
}) {
  return (
    <Stack role={role} direction="row" sx={{ gap: 1, color, mt: 1 }}>
      <Box component="span" sx={{ mt: '2px' }}>
        <FontAwesomeIcon icon={icon} aria-hidden />
      </Box>
      <Typography variant="body2">{text}</Typography>
    </Stack>
  )
}

function ScenarioForm({ scenario }: { readonly scenario: Scenario }) {
  const canEdit = usePermissions().can('editContent')
  const queryClient = useQueryClient()
  // The switch above this form shares this query; an unknown answer claims nothing here.
  const liveAi = useQuery<LiveAiState, LiveAiError>({
    queryKey: liveAiQueryKey('exercise'),
    queryFn: () => getLiveAi('exercise'),
  }).data
  // null = nothing typed since the last load or save, so the server's text shows.
  const [typed, setTyped] = useState<Draft | null>(null)
  const draft = typed ?? draftOf(scenario)
  useLeaveWarning(typed !== null)

  const save = useMutation<Scenario, ScenarioError, ScenarioText>({
    mutationFn: saveScenario,
    onMutate: () => queryClient.cancelQueries({ queryKey: QUERY_KEY }),
    onSuccess: saved => {
      queryClient.setQueryData(QUERY_KEY, saved)
      setTyped(null)
    },
  })

  const change = (part: Partial<Draft>) => {
    setTyped({ ...draft, ...part })
    save.reset()
  }
  const disabled = !canEdit || save.isPending
  const complete = [draft.situation, draft.concern, draft.expectation, draft.minutes]
    .every(value => value.trim() !== '')
  const summary = describe(scenario, liveAi)

  return (
    <Box
      component="form"
      noValidate
      onSubmit={event => {
        event.preventDefault()
        if (disabled || !complete) return
        const { minutes, ...text } = draft
        save.mutate({ ...text, responseWindowMinutes: Number(minutes) })
      }}
    >
      <Line
        role="status"
        icon={summary.on ? faCircleCheck : faCirclePause}
        color={summary.on ? 'notifications.successText' : 'notifications.warningText'}
        text={summary.text}
      />
      <Stack sx={{ gap: 2, mt: 2 }}>
        <CobraTextField
          label="What has happened"
          required
          multiline
          minRows={3}
          fullWidth
          disabled={disabled}
          value={draft.situation}
          onChange={event => change({ situation: event.target.value })}
          helperText="The facts the public would know. For example: Hurricane Odell came ashore overnight. Power is out on the east side and two shelters are open."
          slotProps={{ htmlInput: { maxLength: 1500 } }}
        />
        <CobraTextField
          label="What the public is worried about"
          required
          fullWidth
          disabled={disabled}
          value={draft.concern}
          onChange={event => change({ concern: event.target.value })}
          helperText="One worry, in their words. For example: Is the hospital still open?"
          slotProps={{ htmlInput: { maxLength: 160 } }}
        />
        <CobraTextField
          label="What officials should say"
          required
          multiline
          minRows={2}
          fullWidth
          disabled={disabled}
          value={draft.expectation}
          onChange={event => change({ expectation: event.target.value })}
          helperText="The answer that calms the public. Players never see this."
          slotProps={{ htmlInput: { maxLength: 400 } }}
        />
        <Stack direction={{ xs: 'column', md: 'row' }} sx={{ gap: 2 }}>
          <CobraTextField
            label="Hashtag"
            fullWidth
            disabled={disabled}
            value={draft.hashtag}
            onChange={event => change({ hashtag: event.target.value })}
            helperText="Optional. One word."
            slotProps={{ htmlInput: { maxLength: 41 } }}
          />
          <CobraTextField
            label="Minutes officials have to answer"
            type="number"
            required
            fullWidth
            disabled={disabled}
            value={draft.minutes}
            onChange={event => change({ minutes: event.target.value })}
            helperText="After this, silence makes the worry grow faster. 1 to 180."
            slotProps={{ htmlInput: { min: 1, max: 180, step: 1 } }}
          />
          <CobraTextField
            label="How fast worry grows"
            select
            fullWidth
            disabled={disabled}
            value={draft.pace}
            onChange={event => {
              const pace = SCENARIO_PACES.find(known => known === event.target.value)
              if (pace) change({ pace })
            }}
            helperText="How quickly posts get angrier while nobody answers."
          >
            {SCENARIO_PACES.map(pace => (
              <MenuItem key={pace} value={pace}>{PACE_LABEL[pace]}</MenuItem>
            ))}
          </CobraTextField>
        </Stack>
      </Stack>

      {scenario.exerciseLive ? (
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 2 }}>
          This exercise is live. Saving starts the new story right away. AI drafts already waiting
          for review are from the old story, so check them before you approve any.
        </Typography>
      ) : null}
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1.5, mt: 2 }}>
        <CobraPrimaryButton
          type="submit"
          disabled={disabled || !complete}
          startIcon={save.isPending
            ? <CircularProgress size={16} color="inherit" aria-hidden />
            : <FontAwesomeIcon icon={faFloppyDisk} aria-hidden />}
        >
          {save.isPending ? 'Saving…' : 'Save scenario'}
        </CobraPrimaryButton>
        {typed !== null && !save.isPending ? (
          <Typography variant="body2" role="status">Not saved yet</Typography>
        ) : null}
      </Stack>
      {save.isError ? (
        <Line
          role="alert"
          icon={faTriangleExclamation}
          color="notifications.errorText"
          text={errorText(save.error, 'saved')}
        />
      ) : null}
      {save.isSuccess ? (
        <Line role="status" icon={faCircleCheck} color="notifications.successText" text="Scenario saved." />
      ) : null}
    </Box>
  )
}

/** The scenario form. Self-contained: it owns its query, its write and all its states. */
export function ScenarioPanel() {
  const headingId = useId()
  const query = useQuery<Scenario, ScenarioError>({ queryKey: QUERY_KEY, queryFn: getScenario })

  return (
    <Box
      component="section"
      aria-labelledby={headingId}
      data-testid="scenario-panel"
      sx={{ maxWidth: 860, mt: 4 }}
    >
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mb: 0.5 }}>
        <FontAwesomeIcon icon={faBookOpen} aria-hidden />
        <Typography id={headingId} variant="h6" component="h3" sx={{ fontWeight: 700 }}>
          Scenario for the AI
        </Typography>
      </Stack>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        Describe your scenario, and the AI writes the public’s posts about it. The public gets more
        worried while officials stay silent and calms down when they answer.
      </Typography>
      {query.isPending ? (
        <Stack role="status" direction="row" sx={{ alignItems: 'center', gap: 1, mt: 1 }}>
          <CircularProgress size={16} aria-hidden />
          <Typography variant="body2">Loading the scenario…</Typography>
        </Stack>
      ) : null}
      {query.isError && !query.data ? (
        <Line
          role="alert"
          icon={faTriangleExclamation}
          color="notifications.errorText"
          text={errorText(query.error, 'loaded')}
        />
      ) : null}
      {query.data ? <ScenarioForm scenario={query.data} /> : null}
    </Box>
  )
}
