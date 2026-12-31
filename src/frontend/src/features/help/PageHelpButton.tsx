/**
 * The help button of a staff page (#961), at the foot of the staff toolstrip. It finds the page from the address, and opens a
 * panel that says what the page is for, what it means for the reader's role, and which guide section
 * to read. It opens on a press only, so a mouse, a keyboard and a touch screen all work the same way.
 * STAFF world only.
 */

import { useId, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Box, Link, Popover, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faArrowUpRightFromSquare, faCircleInfo } from '@fortawesome/free-solid-svg-icons'
import { useStaffNavigation, type StaffNavigationScope, type StaffRouteEntry } from '@/features/app-shell'
import {
  STAFF_COARSE_POINTER_MEDIA,
  STAFF_TOUCH_TARGET_PX,
  staffShellTokens,
} from '@/features/staffShell/staffShellTokens'
import { ToolstripCaption } from '@/features/staffShell/components/ToolstripCaption'
import { staffFocusScopeProps } from '@/theme/focusRing'
import { CobraIconButton } from '@/theme/styledComponents'
import { HELP_GLOSSARY, PAGE_HELP, guideUrl } from './helpContent'

/** The page being shown: the longest route that holds the path (the report sits under the console). */
function entryAt(registry: readonly StaffRouteEntry[], path: string): StaffRouteEntry | undefined {
  return registry
    .filter(entry => path === entry.path || path.startsWith(`${entry.path}/`))
    .sort((a, b) => b.path.length - a.path.length)[0]
}

interface PageHelpButtonProps {
  /** In the staff toolstrip: sized and captioned like the tools above it. */
  inToolstrip?: boolean
}

export function PageHelpButton(props: PageHelpButtonProps) {
  const navigation = useStaffNavigation()
  return navigation && <PageHelp {...props} registry={navigation.registry} role={navigation.role} />
}

function PageHelp({ inToolstrip = false, registry, role }: PageHelpButtonProps & StaffNavigationScope) {
  const { pathname } = useLocation()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const id = useId()

  const page = entryAt(registry, pathname)
  const help = page ? PAGE_HELP[page.id] : undefined
  if (!page || !help) return null

  const roleTip = help.roleTips?.[role]

  return (
    <>
      <Stack sx={{ alignItems: 'center' }}>
        <CobraIconButton
          label={`Help: ${page.label}`}
          aria-haspopup="dialog"
          aria-expanded={anchor !== null}
          onClick={event => setAnchor(event.currentTarget)}
          sx={{
            width: 40,
            height: 40,
            color: staffShellTokens.accent.secondaryText,
            [STAFF_COARSE_POINTER_MEDIA]: { width: STAFF_TOUCH_TARGET_PX, height: STAFF_TOUCH_TARGET_PX },
            ...(inToolstrip && {
              borderRadius: '10px',
              border: `1px solid ${staffShellTokens.toolstrip.borderColor}`,
            }),
          }}
        >
          <FontAwesomeIcon icon={faCircleInfo} size="sm" />
        </CobraIconButton>
        {inToolstrip && <ToolstripCaption>HELP</ToolstripCaption>}
      </Stack>
      <Popover
        open={anchor !== null}
        // Above the report, which covers the whole page.
        sx={{ zIndex: 'tooltip' }}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'top', horizontal: inToolstrip ? 'left' : 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: inToolstrip ? 'right' : 'left' }}
        slotProps={{
          paper: {
            role: 'dialog',
            // The console's Ctrl+K stands aside while a modal layer is open (core/a11y/modalPriority).
            'aria-modal': true,
            'aria-labelledby': `${id}-title`,
            'aria-describedby': `${id}-summary`,
            tabIndex: -1,
            ...staffFocusScopeProps,
            sx: { width: 360, maxWidth: 'calc(100vw - 32px)', p: 2 },
          },
        }}
      >
        <Stack spacing={1.5}>
          <Typography id={`${id}-title`} component="h2" sx={{ fontSize: 16, fontWeight: 700 }}>
            {page.label}
          </Typography>
          <Typography id={`${id}-summary`} variant="body2" sx={{ fontWeight: 600 }}>
            {help.summary}
          </Typography>
          <Typography variant="body2">{help.details}</Typography>
          {roleTip && (
            <Typography variant="body2">
              <strong>For your role:</strong> {roleTip}
            </Typography>
          )}
          {help.terms && (
            <Box component="dl" sx={{ m: 0, fontSize: 13, lineHeight: 1.45 }}>
              {help.terms.map(term => (
                <Box key={term} sx={{ mb: 0.75 }}>
                  <Box component="dt" sx={{ fontWeight: 700 }}>{term}</Box>
                  <Box component="dd" sx={{ m: 0 }}>{HELP_GLOSSARY[term]}</Box>
                </Box>
              ))}
            </Box>
          )}
          {help.guide && (
            <Link
              href={guideUrl(help.guide)}
              target="_blank"
              rel="noopener noreferrer"
              variant="body2"
              sx={{ alignSelf: 'flex-start', color: 'linkButton.main' }}
            >
              Read more in the guide (opens in a new tab){' '}
              <FontAwesomeIcon icon={faArrowUpRightFromSquare} size="xs" />
            </Link>
          )}
        </Stack>
      </Popover>
    </>
  )
}
