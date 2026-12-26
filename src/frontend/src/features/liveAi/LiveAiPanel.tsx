/**
 * features/liveAi/LiveAiPanel.tsx
 * ---------------------------------------------------------------------------
 * The live-AI switch for an organization (Exercise management, org admin) or for
 * the current exercise (Exercise configuration, planner): autonomy-safety story 08.
 *
 * One click applies at once: there is nothing else on the panel to save with it.
 * The state is always an icon AND words (NFR-001), and it says what actually
 * happens, including when another switch or the server itself is holding AI off.
 *
 * World: STAFF (COBRA). COBRA has no switch, so the raw MUI `Switch` is used, as
 * the sibling panels use the raw `Checkbox`.
 */
import { useId } from 'react'
import { Box, CircularProgress, FormControlLabel, Stack, Switch, Typography } from '@mui/material'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleCheck,
  faCirclePause,
  faRobot,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import {
  getLiveAi,
  liveAiQueryKey,
  setLiveAi,
  type LiveAiError,
  type LiveAiScope,
  type LiveAiState,
} from './liveAiService'

const COPY: Readonly<Record<LiveAiScope, { intro: string; label: string }>> = {
  organization: {
    intro:
      'Choose whether your organization’s exercises can use live AI to draft simulated posts. '
      + 'When this is on, a planner can still turn AI off for a single exercise.',
    label: 'Allow live AI in this organization',
  },
  exercise: {
    intro: 'Choose whether the engine can use live AI to draft simulated posts in this exercise.',
    label: 'Use live AI in this exercise',
  },
}

/** What the switches add up to, in words. */
function describe(scope: LiveAiScope, state: LiveAiState): { on: boolean; text: string } {
  if (!state.available) {
    return {
      on: false,
      text: 'Live AI is not set up on this server, so this switch has no effect yet. '
        + 'The engine uses built-in sample text.',
    }
  }
  if (scope === 'exercise' && !state.allowedByOwner) {
    return {
      on: false,
      text: 'Live AI is off for your whole organization. An organization administrator can turn '
        + 'it on in Exercise management.',
    }
  }
  if (!state.enabled) {
    return {
      on: false,
      text: scope === 'exercise'
        ? 'Live AI is off. The engine drafts nothing in this exercise. Injects and posts by '
          + 'people still work.'
        : 'Live AI is off. The engine drafts nothing in any of your exercises. Injects and posts '
          + 'by people still work.',
    }
  }
  return {
    on: true,
    text: scope === 'exercise'
      ? 'Live AI is on for this exercise.'
      : 'Live AI is on for every exercise that has not turned it off.',
  }
}

function errorText(error: LiveAiError, verb: 'loaded' | 'changed'): string {
  switch (error.status) {
    case 401:
      return 'Your staff session is not active. Sign in and try again.'
    case 403:
      return 'Your role cannot change this setting.'
    default:
      return verb === 'loaded'
        ? 'The live AI setting could not be loaded. Check your connection and try again.'
        : 'Pulse could not confirm the change. Check the setting shown here before you try again.'
  }
}

function ErrorLine({ text }: { readonly text: string }) {
  return (
    <Stack role="alert" direction="row" sx={{ gap: 1, color: 'notifications.errorText', mt: 1 }}>
      <Box component="span" sx={{ mt: '2px' }}>
        <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
      </Box>
      <Typography variant="body2">{text}</Typography>
    </Stack>
  )
}

/** The switch panel. Self-contained: it owns its query, its write and all its states. */
export function LiveAiPanel({ scope }: { readonly scope: LiveAiScope }) {
  const headingId = useId()
  const statusId = useId()
  const queryClient = useQueryClient()
  const queryKey = liveAiQueryKey(scope)
  const query = useQuery<LiveAiState, LiveAiError>({ queryKey, queryFn: () => getLiveAi(scope) })
  const save = useMutation<LiveAiState, LiveAiError, boolean>({
    mutationFn: enabled => setLiveAi(scope, enabled),
    // A read still in flight could finish after the save and put the old value back.
    onMutate: () => queryClient.cancelQueries({ queryKey }),
    onSuccess: async saved => {
      await queryClient.cancelQueries({ queryKey })
      queryClient.setQueryData(queryKey, saved)
    },
    onError: error => {
      // A 4xx refused the change. After anything else the save may have landed, so the old state
      // is dropped, never shown as fact, until the server answers again.
      if (error.status !== undefined && error.status < 500) return
      void queryClient.resetQueries({ queryKey })
    },
  })
  const summary = query.data ? describe(scope, query.data) : null

  return (
    <Box
      component="section"
      aria-labelledby={headingId}
      data-testid={`live-ai-panel-${scope}`}
      sx={{ maxWidth: 860 }}
    >
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mb: 0.5 }}>
        <FontAwesomeIcon icon={faRobot} aria-hidden />
        <Typography id={headingId} variant="h6" component="h2" sx={{ fontWeight: 700 }}>
          Live AI
        </Typography>
      </Stack>
      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>
        {COPY[scope].intro}
      </Typography>

      {query.isPending ? (
        <Stack role="status" direction="row" sx={{ alignItems: 'center', gap: 1 }}>
          <CircularProgress size={16} aria-hidden />
          <Typography variant="body2">Loading the live AI setting…</Typography>
        </Stack>
      ) : null}
      {query.isError && !query.data
        ? <ErrorLine text={errorText(query.error, 'loaded')} />
        : null}

      {query.data && summary ? (
        <>
          <FormControlLabel
            control={(
              <Switch
                checked={save.isPending ? save.variables : query.data.enabled}
                onChange={(_, checked) => {
                  if (!save.isPending) save.mutate(checked)
                }}
                // The theme's `primary` is silver, which makes a switched-on Switch look disabled.
                sx={{
                  '& .MuiSwitch-switchBase.Mui-checked': { color: 'buttonPrimary.main' },
                  '& .MuiSwitch-switchBase.Mui-checked + .MuiSwitch-track': { bgcolor: 'buttonPrimary.main' },
                }}
                slotProps={{ input: { 'aria-describedby': statusId, 'aria-busy': save.isPending } }}
              />
            )}
            label={COPY[scope].label}
          />
          <Stack
            id={statusId}
            role="status"
            direction="row"
            sx={{
              gap: 1,
              color: summary.on ? 'notifications.successText' : 'notifications.warningText',
            }}
          >
            <Box component="span" sx={{ mt: '2px' }}>
              <FontAwesomeIcon icon={summary.on ? faCircleCheck : faCirclePause} aria-hidden />
            </Box>
            <Typography variant="body2">{summary.text}</Typography>
          </Stack>
        </>
      ) : null}
      {save.isError ? <ErrorLine text={errorText(save.error, 'changed')} /> : null}
    </Box>
  )
}
