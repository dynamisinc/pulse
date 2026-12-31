/** The panel behind a help button (#961, #962). STAFF world only. */

import { useId, type KeyboardEvent } from 'react'
import { Box, Link, Popover, Stack, Typography } from '@mui/material'
import { ThemeProvider } from '@mui/material/styles'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faArrowUpRightFromSquare } from '@fortawesome/free-solid-svg-icons'
import type { StaffSurfaceRole } from '@/features/app-shell'
import { cobraTheme } from '@/theme/cobraTheme'
import { staffFocusScopeProps } from '@/theme/focusRing'
import { HELP_GLOSSARY, guideUrl, type HelpText } from './helpContent'

interface HelpPanelProps {
  /** The button that opened it, or `null` while closed. */
  anchor: HTMLElement | null
  onClose: () => void
  title: string
  help: HelpText
  role: StaffSurfaceRole
  opensLeft?: boolean
}

export function HelpPanel({ anchor, onClose, title, help, role, opensLeft = false }: HelpPanelProps) {
  const id = useId()
  const roleTip = help.roleTips?.[role]

  return (
    <ThemeProvider theme={cobraTheme}>
      <Popover
        open={anchor !== null}
        // Above the report, which covers the whole page.
        sx={{ zIndex: 'tooltip' }}
        anchorEl={anchor}
        onClose={onClose}
        anchorOrigin={{ vertical: 'top', horizontal: opensLeft ? 'left' : 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: opensLeft ? 'right' : 'left' }}
        slotProps={{
          paper: {
            role: 'dialog',
            // The console's Ctrl+K stands aside while a modal layer is open (core/a11y/modalPriority).
            'aria-modal': true,
            'aria-labelledby': `${id}-title`,
            'aria-describedby': `${id}-summary`,
            tabIndex: -1,
            // A portal still bubbles keys to the control that holds the button, where A, V and B act on drafts.
            onKeyDown: (event: KeyboardEvent) => { if (event.key !== 'Escape') event.stopPropagation() },
            ...staffFocusScopeProps,
            sx: { width: 360, maxWidth: 'calc(100vw - 32px)', p: 2 },
          },
        }}
      >
        <Stack spacing={1.5}>
          <Typography id={`${id}-title`} component="h2" sx={{ fontSize: 16, fontWeight: 700 }}>
            {title}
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
    </ThemeProvider>
  )
}
