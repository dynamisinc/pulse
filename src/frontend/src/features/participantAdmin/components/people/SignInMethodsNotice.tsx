/**
 * Participants page: says which sign-in methods this exercise does not accept (#577), so staff
 * do not hand out something that will not work. Nothing is shown while all three are on, or
 * while the setting cannot be read (the page does not depend on it).
 *
 * World: STAFF (COBRA).
 */

import { Box, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleInfo, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { useExerciseSignInMethods } from '../../hooks/useExerciseSignInMethods'

export function SignInMethodsNotice() {
  const { data } = useExerciseSignInMethods()
  if (data === undefined) return null

  const off = [
    data.personalLink ? null : 'personal links',
    data.dayWord ? null : 'today\u2019s word',
    data.password ? null : 'passwords',
  ].filter(name => name !== null)
  if (off.length === 0) return null

  const allOff = off.length === 3
  return (
    <Stack
      role={allOff ? 'alert' : 'note'}
      direction="row"
      data-testid="roster-sign-in-methods"
      sx={{
        gap: 1,
        alignItems: 'flex-start',
        padding: '10px 14px',
        border: '1px solid',
        borderColor: allOff ? 'notifications.warningText' : 'grid.main',
        borderRadius: 1,
        ...(allOff
          ? { backgroundColor: 'notifications.warning', color: 'notifications.warningText' }
          : {}),
      }}
    >
      <Box component="span" sx={{ mt: '2px' }}>
        <FontAwesomeIcon icon={allOff ? faTriangleExclamation : faCircleInfo} aria-hidden />
      </Box>
      <Typography variant="body2">
        <strong>
          {allOff
            ? 'Every sign-in method is off, so participants cannot sign in.'
            : `Off for this exercise: ${off.join(' and ')}.`}
        </strong>
        {allOff
          ? ' A planner can turn one on under Exercise Settings, Sign-in methods.'
          : ' Pulse does not accept them on the sign-in page. A planner can change this under'
            + ' Exercise Settings, Sign-in methods.'}
      </Typography>
    </Stack>
  )
}
