/**
 * Exercise Settings > Sign-in methods (identity-auth-roles story 22, #577): which ways
 * participants may sign in to this exercise. A self-contained staff (COBRA) panel, like
 * `PracticeModePanel`.
 */

import { useState } from 'react'
import { Box, Checkbox, CircularProgress, FormControlLabel, FormHelperText, Stack, Typography } from '@mui/material'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleCheck,
  faFloppyDisk,
  faRightToBracket,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import { CobraPrimaryButton } from '@/theme/styledComponents'
import CobraStyles from '@/theme/CobraStyles'
import { READINESS_QUERY_KEY } from '../hooks/useReadiness'
import {
  getSignInMethods,
  setSignInMethods,
  type SignInMethodsError,
  type SignInMethodSwitches,
  type SignInMethodsState,
  type SignInMethodsUpdate,
} from '../services/signInMethodsService'

const QUERY_KEY = ['staff', 'sign-in-methods'] as const

const LAST_METHOD_MESSAGE =
  'This exercise has participants, so at least one sign-in method must stay on.'

const METHODS: readonly { key: keyof SignInMethodSwitches; label: string; help: string }[] = [
  {
    key: 'personalLink',
    label: 'Personal link',
    help: 'Each person opens their own link, or scans the code on their card.',
  },
  {
    key: 'dayWord',
    label: 'Today\u2019s word',
    help: 'People type their sign-in name and the word you set for the day.',
  },
  {
    key: 'password',
    label: 'Password',
    help: 'People type their handle and a password of their own.',
  },
]

function errorMessage(error: SignInMethodsError, verb: 'loaded' | 'saved'): string {
  switch (error.status) {
    case 401:
      return 'Your staff session is not active. Sign in to the console and try again.'
    case 403:
      return verb === 'saved'
        ? 'Only a planner of this exercise can change its sign-in methods.'
        : 'Your staff account is not assigned to this exercise.'
    case 404:
      return 'This exercise no longer exists. Pick another exercise and try again.'
    case 409:
      return LAST_METHOD_MESSAGE
    case undefined:
      return `Pulse could not be reached, so the sign-in methods were not ${verb}. Check your connection and try again.`
    default:
      return `The sign-in methods were not ${verb}. Try again.`
  }
}

function PanelAlert({ message }: { message: string }) {
  return (
    <Stack
      role="alert"
      direction="row"
      sx={{ alignItems: 'flex-start', gap: 1, color: 'error.main', mt: 1.5 }}
    >
      <Box component="span" sx={{ mt: '2px' }}>
        <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
      </Box>
      <Typography variant="body2">{message}</Typography>
    </Stack>
  )
}

function SignInMethodsForm({ state }: { state: SignInMethodsState }) {
  const queryClient = useQueryClient()
  const save = useMutation<SignInMethodsState, SignInMethodsError, SignInMethodsUpdate>({
    mutationFn: setSignInMethods,
    onSuccess: saved => {
      queryClient.setQueryData(QUERY_KEY, saved)
      void queryClient.invalidateQueries({ queryKey: READINESS_QUERY_KEY })
    },
  })

  // Only what the planner changed, and only that is sent: another planner's change to another
  // method is never undone from here.
  const [edits, setEdits] = useState<SignInMethodsUpdate>({})
  const chosen: SignInMethodSwitches = {
    personalLink: edits.personalLink ?? state.personalLink,
    dayWord: edits.dayWord ?? state.dayWord,
    password: edits.password ?? state.password,
  }
  const dirty = METHODS.some(({ key }) => chosen[key] !== state[key])
  const turningOff = METHODS.some(({ key }) => state[key] && !chosen[key])
  const noneLeft = METHODS.every(({ key }) => !chosen[key])
  const refused = noneLeft && state.hasParticipantAccounts

  return (
    <Box>
      <Stack role="group" aria-labelledby="sign-in-methods-heading" sx={{ gap: 1, mt: 1 }}>
        {METHODS.map(({ key, label, help }) => (
          <Box key={key}>
            <FormControlLabel
              control={
                <Checkbox
                  id={`sign-in-method-${key}`}
                  checked={chosen[key]}
                  disabled={save.isPending}
                  onChange={event => {
                    // Ticking a box back to its stored value is no change, so it is not sent.
                    const value = event.target.checked
                    setEdits({ ...edits, [key]: value === state[key] ? undefined : value })
                    save.reset()
                  }}
                  slotProps={{ input: { 'aria-describedby': `sign-in-method-${key}-help` } }}
                />
              }
              label={label}
            />
            <FormHelperText id={`sign-in-method-${key}-help`} sx={{ mt: 0, ml: 4 }}>
              {help}
            </FormHelperText>
          </Box>
        ))}
      </Stack>

      {refused ? <PanelAlert message={LAST_METHOD_MESSAGE} /> : null}

      {turningOff && !refused ? (
        <Typography role="status" variant="body2" sx={{ mt: 1.5 }}>
          {!chosen.personalLink && state.personalLink
            ? 'Links and cards you already gave out will stop working. '
            : ''}
          Anyone already signed in stays signed in.
        </Typography>
      ) : null}

      <Box sx={{ mt: 2 }}>
        <CobraPrimaryButton
          type="button"
          onClick={() => save.mutate(edits, { onSuccess: () => setEdits({}) })}
          disabled={save.isPending || !dirty || refused}
          startIcon={save.isPending
            ? <CircularProgress size={16} color="inherit" aria-hidden="true" />
            : <FontAwesomeIcon icon={faFloppyDisk} />}
        >
          {save.isPending ? 'Saving…' : 'Save sign-in methods'}
        </CobraPrimaryButton>
      </Box>

      {save.isError ? <PanelAlert message={errorMessage(save.error, 'saved')} /> : null}

      {save.isSuccess ? (
        <Stack
          role="status"
          direction="row"
          sx={{ alignItems: 'center', gap: 1, color: 'success.main', mt: 1.5 }}
        >
          <FontAwesomeIcon icon={faCircleCheck} aria-hidden />
          <Typography variant="body2">
            Saved. The participant sign-in page now shows only the methods that are on.
          </Typography>
        </Stack>
      ) : null}
    </Box>
  )
}

export function SignInMethodsPanel() {
  const query = useQuery<SignInMethodsState, SignInMethodsError>({
    queryKey: QUERY_KEY,
    queryFn: getSignInMethods,
    staleTime: 0,
  })

  return (
    <Box
      component="section"
      aria-labelledby="sign-in-methods-heading"
      sx={{ paddingBottom: CobraStyles.Padding.MainWindow, maxWidth: 860 }}
    >
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mb: 0.5 }}>
        <FontAwesomeIcon icon={faRightToBracket} aria-hidden />
        <Typography id="sign-in-methods-heading" variant="h6" component="h2" sx={{ fontWeight: 700 }}>
          Sign-in methods
        </Typography>
      </Stack>
      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>
        Choose how participants may sign in to this exercise. The view-only code for
        observers is separate and does not change here.
      </Typography>

      {query.isPending ? (
        <Stack role="status" direction="row" sx={{ alignItems: 'center', gap: 1, mt: 2 }}>
          <CircularProgress size={16} aria-hidden="true" />
          <Typography variant="body2">Loading sign-in methods…</Typography>
        </Stack>
      ) : null}
      {query.isError ? <PanelAlert message={errorMessage(query.error, 'loaded')} /> : null}
      {query.isSuccess ? <SignInMethodsForm state={query.data} /> : null}
    </Box>
  )
}
