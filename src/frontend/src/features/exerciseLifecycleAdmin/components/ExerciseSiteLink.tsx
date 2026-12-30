/**
 * features/exerciseLifecycleAdmin/components/ExerciseSiteLink.tsx
 * ---------------------------------------------------------------------------
 * An exercise's own web address (#679): a link that opens it in a NEW tab, and a Copy button.
 * A new tab, because the site is the participant world and must never replace the console
 * under a staff user (XC-002).
 *
 * The copy result is a word, not only an icon, and is announced (NFR-001).
 *
 * World: STAFF (COBRA).
 */
import { useState } from 'react'
import { Box, Link, Stack } from '@mui/material'
import { visuallyHidden } from '@mui/utils'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faArrowUpRightFromSquare, faCopy } from '@fortawesome/free-solid-svg-icons'
import { CobraLinkButton } from '@/theme/styledComponents'
import { copyToClipboard } from '@/features/participantAdmin/shared/copyToClipboard'

export interface ExerciseSiteLinkProps {
  /** The site, `https://…` (already checked with `isSiteUrl`). */
  readonly siteUrl: string
  /** The exercise's staff-facing name, so each Copy button has its own accessible name. */
  readonly exerciseName: string
}

const COPY_WORDS = { idle: 'Copy', copied: 'Copied', failed: 'Not copied' } as const

export function ExerciseSiteLink({ siteUrl, exerciseName }: ExerciseSiteLinkProps) {
  const [copy, setCopy] = useState<keyof typeof COPY_WORDS>('idle')

  return (
    <Stack direction="row" sx={{ alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
      <Link
        href={siteUrl}
        target="_blank"
        rel="noopener noreferrer"
        variant="body2"
        sx={{ wordBreak: 'break-all', color: 'buttonPrimary.main' }}
      >
        {siteUrl.replace(/^https:\/\//, '')}
        {' '}
        <FontAwesomeIcon icon={faArrowUpRightFromSquare} size="xs" aria-hidden />
        <Box component="span" sx={visuallyHidden}> (opens in a new tab)</Box>
      </Link>
      <CobraLinkButton
        size="small"
        startIcon={<FontAwesomeIcon icon={faCopy} />}
        onClick={() => {
          void copyToClipboard(siteUrl).then(ok => { setCopy(ok ? 'copied' : 'failed') })
        }}
        onBlur={() => { setCopy('idle') }}
        aria-label={`Copy the web address of ${exerciseName}`}
      >
        {COPY_WORDS[copy]}
      </CobraLinkButton>
      <Box component="span" role="status" sx={visuallyHidden}>
        {copy === 'idle' ? '' : copy === 'copied' ? 'Web address copied.' : 'The web address could not be copied.'}
      </Box>
    </Stack>
  )
}
