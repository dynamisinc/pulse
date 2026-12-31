/**
 * features/controller/personaEdit/PersonaCastToggle.tsx
 * ---------------------------------------------------------------------------
 * The "Include in AI cast" switch of one persona (persona-management story 07, #971). STAFF
 * world: MUI 9 `sx`-only, FontAwesome only, never mounted on a participant surface. Used in two
 * places: the planner Personas panel row (beside Archive / Restore) and the persona edit dialog.
 *
 * WHAT IT DOES. Turning it on lets the AI engine post as the persona (storyline bursts, and
 * ambient chatter for a resident or helper on the ambient allow-list) from its next tick;
 * turning it off stops NEW engine posts as it (posts already drafted or queued are kept). The
 * change is IMMEDIATE and independent of the edit dialog's Save: it is its own request
 * (`PUT /staff/personas/{id}/castable`) through `usePersonaLifecycle`, which
 * refreshes the staff persona reads and emits one `steering_action` `persona_cast_toggle`
 * `{ castable }` on success only.
 *
 * STATES (never colour alone, NFR-001): the state is always in WORDS beside an icon, "In AI cast"
 * or "Not in AI cast".
 *   - HIDDEN when the persona has no `castable` (an older backend that does not send it).
 *   - REPLACED by words for a participant's account (#1102): the AI must never write as a real
 *     person, and the server refuses it. One that is somehow ON keeps the switch, to turn it off.
 *   - DISABLED, with the reason in words, for an ARCHIVED persona (the server refuses it too).
 *   - SAVING: the switch is disabled and "Saving..." shows while the request runs.
 *   - REFUSED: the server's 409 (a participant's account / archived) is shown VERBATIM next to
 *     the switch in an always-mounted `role="alert"` region, so a screen reader announces it. The
 *     switch stays where it was.
 *
 * Each instance owns its own lifecycle hook (own busy / error), so a refusal on one row never
 * shows on another. The switch value is local state seeded from `persona.castable`, moved by a
 * successful flip, and re-synced whenever the persona's own `castable` changes (the list refetch).
 */

import { useEffect, useId, useState } from 'react'
import { Box, FormControlLabel, Stack, Switch, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleNotch,
  faRobot,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import type { StaffPersona } from '@/features/personas'
import { MUTED_TEXT } from './personaEditStyles'
import { usePersonaLifecycle } from './usePersonaLifecycle'

/** Words shown when the persona is archived (the switch is disabled). */
export const CAST_ARCHIVED_REASON = 'Archived. Restore this persona to change its AI cast.'

/** Words shown instead of the switch for a persona that a participant plays. */
export const CAST_PARTICIPANT_REASON = 'A participant\'s account. The AI cannot post as it.'

export interface PersonaCastToggleProps {
  readonly persona: Pick<StaffPersona, 'id' | 'displayName' | 'castable' | 'archived' | 'heldByParticipant'>
  /** Called after the server accepted a flip (not on a refusal). */
  readonly onChanged?: (castable: boolean) => void
}

export function PersonaCastToggle({ persona, onChanged }: PersonaCastToggleProps) {
  const lifecycle = usePersonaLifecycle()
  const reasonId = useId()
  const [value, setValue] = useState<boolean>(persona.castable === true)
  useEffect(() => {
    setValue(persona.castable === true)
  }, [persona.castable])

  if (persona.castable === undefined) return null
  if (persona.heldByParticipant === true && !value) {
    return (
      <Typography
        variant="body2"
        data-testid={`persona-cast-participant-${persona.id}`}
        sx={{ fontSize: 12, color: MUTED_TEXT }}
      >
        {CAST_PARTICIPANT_REASON}
      </Typography>
    )
  }

  const archived = persona.archived === true
  const busy = lifecycle.busy
  const stateText = value ? 'In AI cast' : 'Not in AI cast'

  return (
    <Stack
      data-testid={`persona-cast-${persona.id}`}
      sx={{ gap: 0.25, alignItems: 'flex-start' }}
    >
      <FormControlLabel
        sx={{ m: 0, gap: 0.5 }}
        control={
          <Switch
            size="small"
            checked={value}
            disabled={archived || busy}
            onChange={event => {
              const next = event.target.checked
              void lifecycle.setCastable(persona, next).then(ok => {
                if (ok) {
                  setValue(next)
                  onChanged?.(next)
                }
              })
            }}
            slotProps={{
              input: {
                'aria-label': `Include in AI cast: ${persona.displayName}`,
                'aria-describedby': archived ? reasonId : undefined,
              },
            }}
          />
        }
        label={
          <Stack direction="row" component="span" sx={{ gap: 0.5, alignItems: 'center' }}>
            <FontAwesomeIcon icon={faRobot} aria-hidden />
            <Typography component="span" variant="body2" sx={{ fontSize: 12 }}>
              Include in AI cast:{' '}
              <strong data-testid={`persona-cast-state-${persona.id}`}>{stateText}</strong>
            </Typography>
            {busy ? (
              <Stack direction="row" component="span" sx={{ gap: 0.5, alignItems: 'center' }}>
                <FontAwesomeIcon icon={faCircleNotch} spin aria-hidden />
                <Typography component="span" variant="body2" sx={{ fontSize: 12 }}>
                  Saving…
                </Typography>
              </Stack>
            ) : null}
          </Stack>
        }
      />
      {archived ? (
        <Typography
          id={reasonId}
          variant="body2"
          data-testid={`persona-cast-reason-${persona.id}`}
          sx={{ fontSize: 12, color: MUTED_TEXT }}
        >
          {CAST_ARCHIVED_REASON}
        </Typography>
      ) : null}
      <Box role="alert" data-testid={`persona-cast-alert-${persona.id}`}>
        {lifecycle.error !== undefined ? (
          <Stack direction="row" sx={{ gap: 0.5, alignItems: 'flex-start' }}>
            <Box component="span" sx={{ mt: '2px', color: 'notifications.errorText' }}>
              <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
            </Box>
            <Typography
              variant="body2"
              data-testid={`persona-cast-error-${persona.id}`}
              sx={{ fontSize: 12, color: 'notifications.errorText' }}
            >
              <strong>Not changed.</strong> {lifecycle.error}
            </Typography>
          </Stack>
        ) : null}
      </Box>
    </Stack>
  )
}
