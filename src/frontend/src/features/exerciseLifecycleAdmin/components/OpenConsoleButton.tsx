/**
 * features/exerciseLifecycleAdmin/components/OpenConsoleButton.tsx
 * ---------------------------------------------------------------------------
 * Enters an exercise from Exercise Management: the same switch as the header's
 * exercise menu (`useSetActiveExercise`: the server moves the session, then the
 * page reloads into the console). The menu is easy to miss, and somebody who has
 * just created an exercise is looking here.
 *
 * The caller decides whether to show it. The server refuses anyone who holds no
 * role in the exercise, and that refusal is shown as text.
 *
 * World: STAFF (COBRA).
 */

import { Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faRightToBracket, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { CobraSecondaryButton } from '@/theme/styledComponents'
import { friendlyErrorMessage } from '@/features/staff/components/switcherShared'
import { useSetActiveExercise } from '@/features/staff/hooks/useSetActiveExercise'

export interface OpenConsoleButtonProps {
  readonly exerciseId: string
  readonly exerciseName: string
}

/** "Open console" for one exercise. See the module header. */
export function OpenConsoleButton({ exerciseId, exerciseName }: OpenConsoleButtonProps) {
  const { mutate, isPending, isError, error } = useSetActiveExercise()

  return (
    <>
      <CobraSecondaryButton
        type="button"
        size="small"
        startIcon={<FontAwesomeIcon icon={faRightToBracket} aria-hidden="true" />}
        // aria-disabled, not disabled: disabling the focused button would drop keyboard focus.
        aria-disabled={isPending}
        aria-label={`Open console for ${exerciseName}`}
        onClick={() => {
          if (!isPending) mutate(exerciseId)
        }}
        sx={{ minWidth: 0, whiteSpace: 'nowrap', px: '12px' }}
      >
        {isPending ? 'Opening…' : 'Open console'}
      </CobraSecondaryButton>
      {isError && (
        <Stack
          role="alert"
          direction="row"
          sx={{ alignItems: 'center', gap: 0.75, color: 'notifications.errorText' }}
        >
          <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
          <Typography variant="body2">
            {friendlyErrorMessage(error, 'Could not open this exercise.')}
          </Typography>
        </Stack>
      )}
    </>
  )
}
