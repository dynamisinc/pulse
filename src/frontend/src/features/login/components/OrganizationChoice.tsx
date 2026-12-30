/**
 * The "Choose an organization" step of staff sign-in, for a person who is staff in several.
 * STAFF world (COBRA). The heading takes focus, and `aria-describedby` makes the expiry note part
 * of what a screen reader announces with it.
 */

import { useEffect, useRef, type ReactNode } from 'react'
import { Box, Stack, Typography } from '@mui/material'
import { CobraLinkButton, CobraSecondaryButton } from '@/theme/styledComponents'
import type { StaffOrgChoice } from '../services/staffSignInService'

/** The disabled look for buttons that use `aria-disabled` (so focus is never lost). */
const ARIA_DISABLED_SX = {
  '&[aria-disabled="true"]': { opacity: 0.55, cursor: 'not-allowed' },
} as const

interface OrganizationChoiceProps {
  readonly choose: readonly StaffOrgChoice[]
  readonly submitting: boolean
  readonly onChoose: (picked: StaffOrgChoice) => void
  readonly onBack: () => void
  /** The progress and error lines. */
  readonly children?: ReactNode
}

export function OrganizationChoice({
  choose, submitting, onChoose, onBack, children,
}: OrganizationChoiceProps) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    heading.current?.focus()
  }, [])

  return (
    <Stack data-testid="staff-org-choice" sx={{ gap: 2, width: '100%', maxWidth: 360 }}>
      <Box>
        <Typography
          variant="h6"
          component="h2"
          tabIndex={-1}
          ref={heading}
          aria-describedby="staff-org-choice-expiry"
          sx={{ fontWeight: 700, outline: 'none' }}
        >
          Choose an organization
        </Typography>
        <Typography
          id="staff-org-choice-expiry"
          variant="body2"
          sx={{ color: 'text.secondary' }}
        >
          Your sign-in matches {choose.length} organizations. This choice expires in 2
          minutes.
        </Typography>
      </Box>
      <Stack
        component="ul"
        aria-label="Organizations"
        sx={{ gap: 1, m: 0, p: 0, listStyle: 'none' }}
      >
        {choose.map(org => (
          <li key={org.slug}>
            <CobraSecondaryButton
              type="button"
              fullWidth
              aria-disabled={submitting}
              onClick={() => onChoose(org)}
              sx={ARIA_DISABLED_SX}
            >
              {org.orgName}
            </CobraSecondaryButton>
          </li>
        ))}
      </Stack>
      {children}
      <CobraLinkButton
        type="button"
        onClick={onBack}
        aria-disabled={submitting}
        sx={ARIA_DISABLED_SX}
      >
        Use a different account
      </CobraLinkButton>
    </Stack>
  )
}
