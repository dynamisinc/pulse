/**
 * The welcome card on a staff role's own first page (#964): what the role does, and two or three places to
 * go. Shown until it is closed on this browser; "Show tips again" in the account menu brings it back.
 * A controller who opens the console once the exercise has started gets no card, as the room is needed. A
 * card already showing then stays until it is closed: taking it away would move every control under the
 * pointer. STAFF world only.
 */

import { useId, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Box, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { useResolvedScope } from '@/core/exerciseContext'
import { useStaffNavigation, type StaffNavigationScope } from '@/features/app-shell'
import { STAFF_COARSE_POINTER_MEDIA, STAFF_TOUCH_TARGET_PX } from '@/features/staffShell/staffShellTokens'
import { CobraPrimaryButton } from '@/theme/styledComponents'
import { dismissTip, useTipDismissed } from './dismissedTips'
import { WELCOME } from './welcomeContent'

export function StaffWelcomeCard() {
  const navigation = useStaffNavigation()
  return navigation && <WelcomeForRole {...navigation} />
}

function WelcomeForRole({ registry, role }: StaffNavigationScope) {
  const { pathname } = useLocation()
  const tipId = `welcome:${role}`
  const dismissed = useTipDismissed(tipId)

  const home = registry.find(entry => entry.isDefaultFor?.includes(role))
  if (dismissed || pathname !== home?.path) return null
  return role === 'controller'
    ? <BeforeStart><Card role={role} registry={registry} tipId={tipId} /></BeforeStart>
    : <Card role={role} registry={registry} tipId={tipId} />
}

function BeforeStart({ children }: { children: ReactNode }) {
  const resolved = useResolvedScope()
  const status = resolved.kind === 'exercise' ? resolved.scope.status : undefined
  const [beforeStart] = useState(status === 'build' || status === 'staged')
  return beforeStart ? children : null
}

function Card({ registry, role, tipId }: StaffNavigationScope & { tipId: string }) {
  const headingId = useId()
  const { headline, description, shortcuts } = WELCOME[role]
  const pages = shortcuts.flatMap(id => registry.filter(entry => entry.id === id && entry.allowedRoles.includes(role)))

  const close = () => {
    dismissTip(tipId)
    // The button is gone: hand focus to the page rather than to <body>.
    const main = document.querySelector<HTMLElement>('[role="main"]')
    main?.setAttribute('tabindex', '-1')
    main?.focus()
  }

  return (
    <Box
      component="section"
      aria-labelledby={headingId}
      data-testid="staff-welcome-card"
      sx={{ px: 2, py: 1.5, borderBottom: '1px solid', borderColor: 'divider', backgroundColor: 'background.paper' }}
    >
      <Typography id={headingId} component="h2" sx={{ fontSize: 16, fontWeight: 700 }}>{headline}</Typography>
      <Typography variant="body2" sx={{ maxWidth: '90ch', mt: 0.5 }}>{description}</Typography>
      <Stack direction="row" sx={{ flexWrap: 'wrap', alignItems: 'center', columnGap: 2.5, rowGap: 1, mt: 1 }}>
        {pages.map(page => (
          <Box
            key={page.id}
            component={Link}
            to={page.path}
            sx={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 0.75,
              fontSize: 13,
              color: 'linkButton.main',
              [STAFF_COARSE_POINTER_MEDIA]: { minHeight: STAFF_TOUCH_TARGET_PX },
            }}
          >
            <FontAwesomeIcon icon={page.icon} size="sm" />
            {page.label}
          </Box>
        ))}
        <CobraPrimaryButton size="small" onClick={close}>Got it</CobraPrimaryButton>
      </Stack>
    </Box>
  )
}
