/**
 * "Sign in with Microsoft" and the like, under the staff sign-in form. STAFF world (COBRA).
 * Shows nothing until the server says that this environment offers it.
 */

import { useState } from 'react'
import { Box, Divider, Stack, Typography } from '@mui/material'
import { useQuery } from '@tanstack/react-query'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faBuilding, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { CobraSecondaryButton } from '@/theme/styledComponents'
import { beginWorkAccountSignIn, listWorkAccountMethods } from '../services/workAccountService'

export function WorkAccountButtons({ orgSlug }: { readonly orgSlug?: string }) {
  const { data: methods = [] } = useQuery({
    queryKey: ['staff-login', 'work-account-methods'],
    queryFn: listWorkAccountMethods,
    retry: false,
    enabled: !USE_MOCK_DATA,
  })
  const [leaving, setLeaving] = useState(false)
  const [failed, setFailed] = useState(false)

  if (methods.length === 0) return null

  const begin = async (provider: string) => {
    if (leaving) return
    setLeaving(true)
    setFailed(false)
    try {
      window.location.assign(await beginWorkAccountSignIn(provider, orgSlug))
    } catch {
      setLeaving(false)
      setFailed(true)
    }
  }

  return (
    <Stack sx={{ gap: 2, width: '100%', maxWidth: 360 }}>
      <Divider>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>or</Typography>
      </Divider>
      {methods.map(method => (
        <CobraSecondaryButton
          key={method.key}
          type="button"
          fullWidth
          startIcon={<FontAwesomeIcon icon={faBuilding} aria-hidden />}
          aria-disabled={leaving}
          onClick={() => void begin(method.key)}
        >
          {`Sign in with ${method.displayName}`}
        </CobraSecondaryButton>
      ))}
      {failed ? (
        <Stack
          role="alert"
          direction="row"
          sx={{ alignItems: 'flex-start', gap: 1, color: 'error.main' }}
        >
          <Box component="span" sx={{ mt: '2px' }}>
            <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
          </Box>
          <Typography variant="body2">
            Work account sign-in is not answering. Try again, or use your password.
          </Typography>
        </Stack>
      ) : null}
    </Stack>
  )
}
