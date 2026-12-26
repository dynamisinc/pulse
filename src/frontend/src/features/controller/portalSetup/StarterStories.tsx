/**
 * features/controller/portalSetup/StarterStories.tsx
 * ---------------------------------------------------------------------------
 * "Add starter stories" (exercise-portal story 21, #784; PRT-030): one press seeds the evergreen
 * filler pack through `POST /api/portal/filler/seed`. The server owns the pack, the idempotency
 * and the audit; this only triggers it and says what happened. STAFF world: COBRA.
 *
 * The progress and the result are text with an icon in one polite live region that stays
 * mounted (never colour only). It is cleared on each press, so the same answer twice is announced
 * twice. No client telemetry.
 */

import { useEffect, useRef } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleCheck,
  faCircleExclamation,
  faNewspaper,
  faSpinner,
} from '@fortawesome/free-solid-svg-icons'
import { CobraSecondaryButton } from '@/theme/styledComponents'
import { COARSE_TARGET_SX } from '../consoleTouch'
import type { FillerSeedResult } from './types'
import { useSeedStarterStories } from './usePortalSetup'

function resultMessage({ created, skipped, published, scheduled }: FillerSeedResult): string {
  if (created === 0) {
    return skipped === 0
      ? 'No stories were added.'
      : `No new stories: all ${skipped} were added before. Removed stories are not restored.`
  }
  if (skipped > 0) return `Added ${created}, skipped ${skipped}.`
  const stories = created === 1 ? 'story' : 'stories'
  return `Added ${created} ${stories}: ${published} published now, ${scheduled} scheduled.`
}

export function StarterStories() {
  const seed = useSeedStarterStories()
  const section = useRef<HTMLDivElement>(null)
  // Set on the press itself: `isPending` only shows on the next render.
  const running = useRef(false)

  const add = (): void => {
    if (running.current) return
    running.current = true
    seed.mutate(undefined, { onSettled: () => { running.current = false } })
  }

  // Disabling the button drops keyboard focus to the page: hand it back once it is enabled.
  useEffect(() => {
    if ((seed.isSuccess || seed.isError) && document.activeElement === document.body) {
      section.current?.querySelector('button')?.focus()
    }
  }, [seed.isSuccess, seed.isError])

  return (
    <Box
      component="section"
      ref={section}
      aria-labelledby="portal-starter-heading"
      sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1.5 }}
    >
      <Box component="h2" id="portal-starter-heading" sx={{ m: 0, fontSize: 16, fontWeight: 800 }}>
        Starter stories
      </Box>
      <Box id="portal-starter-help" sx={{ fontSize: 14 }}>
        Adds about a dozen everyday local-news stories, tagged background (staff only), some
        published now and the rest scheduled through the scenario, so quiet stretches don&apos;t
        look empty. Participants see the stories published now straight away. Add them close to the
        start: before the exercise clock starts, the scheduled stories count from now, so adding
        them early makes them all appear together when the clock starts. Safe to press again (it
        never duplicates or overwrites edits). Removed stories are not restored.
      </Box>
      <CobraSecondaryButton
        data-testid="starter-add"
        aria-describedby="portal-starter-help"
        startIcon={<FontAwesomeIcon icon={faNewspaper} aria-hidden="true" />}
        disabled={seed.isPending}
        onClick={add}
        sx={COARSE_TARGET_SX}
      >
        {seed.isPending ? 'Adding stories…' : 'Add starter stories'}
      </CobraSecondaryButton>
      <Box role="status" data-testid="starter-result" sx={{ fontSize: 14, fontWeight: 700 }}>
        {seed.isPending ? (
          <>
            <FontAwesomeIcon icon={faSpinner} aria-hidden="true" />
            {' Adding stories…'}
          </>
        ) : null}
        {seed.isSuccess ? (
          <>
            <FontAwesomeIcon icon={faCircleCheck} aria-hidden="true" />
            {` ${resultMessage(seed.data)}`}
          </>
        ) : null}
        {seed.isError ? (
          <>
            <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
            {` ${seed.error.message}`}
          </>
        ) : null}
      </Box>
    </Box>
  )
}
