/**
 * features/staffShell/components/PreviewAsParticipant.tsx
 * ---------------------------------------------------------------------------
 * "Preview as participant" STAGE (feature: staff-shell, story 04 — COR-041;
 * see docs/features/staff-shell/04-preview-as-participant.md and
 * docs/design/D7-application-shells/SHELL-CONTRACT.md §1 "Variants" →
 * preview-as-participant). Reworked by demo-polish C6 (docs/features/demo-polish/
 * 23-preview-and-startex.md, #442): the stage now hosts the REAL participant
 * Social channel instead of the `PortalStub` mock.
 *
 * This is the component the ORCHESTRATOR renders IN PLACE OF a staff
 * surface's work area, driven by `usePreview().active` (`../previewContext`):
 *
 * ```tsx
 * const { active, toggle } = usePreview()
 * <StaffHeader previewActive={active} onTogglePreview={toggle} />
 * {active ? <PreviewAsParticipant /> : <ControllerConsoleWorkArea />}
 * ```
 *
 * This component deliberately does NOT read `active` itself and does not
 * navigate or open a real participant session — the orchestrator's
 * conditional (work-area XOR stage) IS the "replaces the work area"
 * behavior (AC1/AC3); exiting (the Exit control below) only calls
 * `toggle()`, which flips `active` back and lets the orchestrator's same
 * conditional restore the prior work area. Because it is a swap, the work
 * area UNMOUNTS while the preview is up: see "WHAT THE SWAP COSTS" below.
 *
 * Anatomy, top → bottom (matches `Pulse Staff Shell.dc.html`'s `.pvbar` /
 * `.pvstage`):
 *  1. A staff-world (COBRA) label strip, UNMISTAKABLY marking the stage as a
 *     preview ("PREVIEW AS PARTICIPANT — READ-ONLY") + an Exit control that
 *     calls `toggle()` and hands focus back to the control that opened the preview
 *     (`usePreview().returnFocus`; the Exit button unmounts with the stage and focus must
 *     not fall to <body>).
 *  2. The stage itself: a neutral staff-world mat framing the PARTICIPANT-
 *     WORLD render — `PreviewChannelHost` (`./PreviewChannelHost`), which mounts
 *     the real `SocialChannel` under `ShellContextProvider { variant: 'preview',
 *     scenarioNow }`, the brand providers, an in-memory navigation provider and
 *     a read-only session scope. See that file's header for the composition, why
 *     nothing in it can write, and why a link inside it never moves the staff
 *     page. The host sits inside `PreviewErrorBoundary`: a render error in the
 *     channel shows "Participant preview unavailable" there and never reaches
 *     the app's fail-closed boundary (which would redirect to /login); the
 *     strip and Exit are siblings of the boundary and keep working.
 *
 * NO MOMENT PICKER (amended after Gate-1; story 23, AC1). The STARTEX / ADVISORY /
 * BURST / NOW picker this strip used to carry is NOT rendered. The Social channel
 * dates every post from the live scenario clock (`useScenarioTime`), not from the
 * shell mount's `scenarioNow`, so choosing a moment changed nothing the audience
 * could see — on stage, worse than no picker. The moment MODEL and its context
 * (`../previewContext`) are kept for a channel that can honour one; until then the
 * stage mounts the channel at its default moment, `now` — the live scenario clock.
 * Scenario time only (COR-053), never wall-clock.
 *
 * CHANNEL CHOICE AND NOTICES (exercise-portal story 24). A surface that passes
 * `defaultChannel` gets a Social / Portal radio group (only when this deployment offers Portal);
 * without it the stage is Social, as before (the evaluator). The choice is not stored. The strip
 * also says: Portal is off for this exercise; saved settings are shown, not unsaved input; and,
 * politely, which link the preview did not follow. A link to another channel is followed
 * inside the stage, with a Back button; a followed channel participants cannot open is named.
 *
 * WHAT THE SWAP COSTS (decided, not accidental). The console's work area unmounts for
 * as long as the preview is up, so React state it held is gone on Exit. What SURVIVES
 * lives above the swap or in a module store: the active persona (`ActivePersonaProvider`),
 * persona-composer drafts and the reply they were written against (the draft store; the
 * composer restores the reply when it remounts), the engine / review queue data
 * (module stores) and the toolstrip. What is LOST: an open inline edit in a console
 * panel (a run-sheet item, a review-queue draft edit), whether the persona dock was open,
 * and panel scroll positions. See the controller `lifecycle` README for the full list.
 *
 * The mat is sized for the channel's own frame (nav rail | 600px main | sidebar,
 * `previewFrameMetrics`) and scrolls (it does not shrink the frame): the channel's
 * responsive breakpoints are VIEWPORT media queries, so the frame is given the
 * width the matching breakpoint assumes and the mat scrolls when the work area
 * is narrower. The frame is a containing block for `position: fixed` (a
 * transform), so the channel's skip link and any fixed element stay inside the
 * frame instead of landing on the staff header. (The media viewer is portalled to
 * <body> and, while open, covers the staff chrome until Esc — accepted for the demo.)
 *
 * World: staff (COBRA/Cadence) for THIS component's own chrome (the label
 * strip + stage mat, `staffShellTokens`-sourced). `PreviewChannelHost`, mounted
 * below, is the ONE deliberate exception the hard gate carves out
 * (SHELL-CONTRACT §4): a staff-world frame hosting a labelled
 * participant-world render, never the reverse. That split is why the participant
 * half is its own file: it is scanned for COBRA imports on its own
 * (`previewStubTwoWorlds.test.ts`), and this file is scanned for the opposite —
 * no participant tokens in the staff strip.
 */

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Box, FormControlLabel, Radio, RadioGroup, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faArrowLeft,
  faCircleInfo,
  faTriangleExclamation,
  faXmark,
} from '@fortawesome/free-solid-svg-icons'
import { isChannelOffered } from '@/core/config/offeredFeatures'
import { useEnabledChannelIds } from '@/features/controller/portalSetup/usePortalSetup'
import {
  STAFF_COARSE_POINTER_MEDIA,
  STAFF_TOUCH_TARGET_PX,
  staffShellTokens,
} from '../staffShellTokens'
import {
  PREVIEW_FRAME_FULL_WIDTH_PX,
  PREVIEW_FRAME_NAV_WIDTH_PX,
  PREVIEW_FRAME_PORTAL_WIDTH_PX,
} from '../previewFrameMetrics'
import { resolvePreviewMomentInstant, usePreview, type PreviewChannel } from '../previewContext'
import {
  PreviewChannelHost,
  type PreviewedChannel,
  type PreviewedChannelId,
} from './PreviewChannelHost'
import type { PreviewHistory } from '../previewRouter'
import { PreviewErrorBoundary } from './PreviewErrorBoundary'

/** The accessible name of the preview's region (Gate-2 W-3). */
export const PREVIEW_REGION_LABEL = 'Participant preview (read-only)'

/** The names staff read for a link the preview did not follow. */
function linkName(pathname: string | null): string {
  if (pathname === null) return 'outside'
  const first = (pathname.split('/')[1] ?? '').toLowerCase()
  const names: Record<string, string> = {
    news: 'News',
    press: 'Press',
    weather: 'Weather',
    portal: 'Portal',
    alerts: 'alerts history',
    staff: 'staff',
    login: 'sign-in',
  }
  return names[first] ?? 'Social'
}

const CHANNEL_NAMES: Record<PreviewedChannelId, string> = {
  social: 'Social',
  portal: 'Portal',
  news: 'News',
  weather: 'Weather',
  press: 'Press',
}

/** Why a followed channel shows the participant not-found. */
function blockedText({ id, blocked }: PreviewedChannel): string {
  const where = blocked === 'hidden' ? 'not available in this deployment' : 'off for this exercise'
  return `${CHANNEL_NAMES[id]} is ${where}: participants cannot open it`
}

/** A staff notice in the strip: icon and words, never colour alone. */
function StripNotice({
  icon,
  testId,
  children,
}: {
  readonly icon: typeof faCircleInfo
  readonly testId: string
  readonly children: string
}) {
  return (
    <Typography
      component="div"
      role="note"
      data-testid={testId}
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 0.75,
        width: '100%',
        fontSize: 12,
        fontWeight: 700,
        color: staffShellTokens.accent.secondaryText,
      }}
    >
      <FontAwesomeIcon icon={icon} aria-hidden="true" />
      {children}
    </Typography>
  )
}

/** Mounted only while Portal is shown: says so when the exercise has Portal off. */
function PortalOffNotice() {
  // `data` is absent while loading or unreadable: no notice is better than a wrong one.
  const channels = useEnabledChannelIds()
  if (!channels.data || channels.data.includes('portal')) return null
  // The portal lists stories, so say where participants do read them (#1116).
  const open = (Object.keys(CHANNEL_NAMES) as PreviewedChannelId[])
    .filter(id => channels.data.includes(id) && isChannelOffered(id))
    .map(id => CHANNEL_NAMES[id])
  return (
    <StripNotice icon={faTriangleExclamation} testId="preview-portal-off">
      {open.length === 0
        ? 'Portal is off for this exercise: participants cannot open it'
        : 'Portal is off for this exercise: participants cannot open it. '
          + `They can open: ${open.join(', ')}`}
    </StripNotice>
  )
}

/** Read by assistive tech, not seen. */
const visuallyHidden = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap',
} as const

/** The strip's pill buttons (Back, Exit). */
const stripButtonSx = {
  display: 'flex',
  alignItems: 'center',
  gap: 0.625,
  border: `1px solid ${staffShellTokens.toolstrip.borderColor}`,
  borderRadius: '999px',
  background: 'transparent',
  color: staffShellTokens.accent.secondaryText,
  font: '700 11px ui-sans-serif, system-ui, sans-serif',
  px: 1.25,
  py: 0.625,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  flex: 'none',
  // 44px under a coarse pointer, as real layout space (story 13).
  [STAFF_COARSE_POINTER_MEDIA]: { minHeight: STAFF_TOUCH_TARGET_PX },
} as const

export interface PreviewAsParticipantProps {
  /**
   * The channel to open on. Passing it offers the Social / Portal choice; without it the
   * stage shows Social.
   */
  readonly defaultChannel?: PreviewChannel
  /** The surface behind the stage holds unsaved input (the preview shows saved settings). */
  readonly hasUnsavedInput?: boolean
}

export function PreviewAsParticipant({
  defaultChannel,
  hasUnsavedInput = false,
}: PreviewAsParticipantProps = {}) {
  const { moment, toggle, returnFocus } = usePreview()

  // One instant per selected moment (always the default, `now`, while no picker is rendered): the
  // channel below must not re-render (and every memoized feed row with it) because the staff
  // strip did.
  const momentInstant = useMemo(() => resolvePreviewMomentInstant(moment), [moment])

  const offersChoice = defaultChannel !== undefined && isChannelOffered('portal')
  const [chosen, setChosen] = useState<PreviewChannel>(defaultChannel ?? 'social')
  const channel: PreviewChannel = offersChoice ? chosen : 'social'

  // Opening moves focus into the named region (NFR-001).
  const frameRef = useRef<HTMLElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    frameRef.current?.focus({ preventScroll: true })
  }, [])

  // The refused-link message. `count` alternates a trailing space, so the same link pressed
  // twice still changes the live region and is announced again.
  const [refusal, setRefusal] = useState({ text: '', count: 0 })
  const onRefused = useCallback((pathname: string | null) => {
    setRefusal(current => ({
      text: `Preview doesn't open ${linkName(pathname)} links`,
      count: current.count + 1,
    }))
  }, [])
  // A new page starts at the top, with no stale message.
  const [history, setHistory] = useState<PreviewHistory | null>(null)
  const onNavigated = useCallback((_pathname: string, next: PreviewHistory) => {
    if (stageRef.current) stageRef.current.scrollTop = 0
    setRefusal(current => (current.text === '' ? current : { ...current, text: '' }))
    setHistory(next)
  }, [])

  // The channel on screen: the chosen one, or one reached by a link.
  const [followed, setFollowed] = useState<PreviewedChannel>({ id: channel, blocked: null })

  // Exit unmounts this stage, and the button the keyboard user pressed with it: hand focus back to
  // the control that OPENED the preview (the header toggle, which stays mounted) in the same
  // gesture, so it never falls to <body> (NFR-001). The provider remembers that element when the
  // preview is entered; nothing here looks anything up in the header's markup.
  const exit = () => {
    toggle()
    returnFocus()
  }

  return (
    <Stack
      data-testid="preview-as-participant"
      sx={{
        height: '100%',
        gap: 1.5,
        p: 1.5,
        bgcolor: staffShellTokens.workArea.background,
      }}
    >
      {/* 1. Staff-world label strip + Exit (AC1/AC3/AC5). */}
      <Stack
        direction="row"
        data-testid="preview-bar"
        sx={{
          alignItems: 'center',
          gap: 1.25,
          bgcolor: staffShellTokens.toolstrip.background,
          border: `1px solid ${staffShellTokens.toolstrip.borderColor}`,
          borderRadius: '10px',
          px: 1.5,
          py: 1,
          flex: 'none',
          flexWrap: 'wrap',
        }}
      >
        <Typography
          data-testid="preview-bar-label"
          sx={{
            fontSize: 10,
            fontWeight: 800,
            letterSpacing: '0.12em',
            color: staffShellTokens.accent.cadenceRed,
            whiteSpace: 'nowrap',
          }}
        >
          PREVIEW AS PARTICIPANT — READ-ONLY
        </Typography>

        {offersChoice && (
          <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
            {/* The starting channel only: a followed link does not move the checked radio. */}
            <Typography aria-hidden sx={{ fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap' }}>
              Start on
            </Typography>
            <RadioGroup
              row
              aria-label="Start on"
              name="preview-channel"
              value={channel}
              onChange={event => {
                setChosen(event.target.value === 'portal' ? 'portal' : 'social')
                setRefusal({ text: '', count: 0 })
                setHistory(null)
              }}
            >
              {(['social', 'portal'] as const).map(value => (
                <FormControlLabel
                  key={value}
                  value={value}
                  control={<Radio size="small" />}
                  label={value === 'social' ? 'Social' : 'Portal'}
                  sx={{
                    mr: 1.5,
                    '& .MuiFormControlLabel-label': { fontSize: 12, fontWeight: 700 },
                    [STAFF_COARSE_POINTER_MEDIA]: { minHeight: STAFF_TOUCH_TARGET_PX },
                  }}
                />
              ))}
            </RadioGroup>
          </Stack>
        )}

        {history?.canGoBack && (
          <Box
            component="button"
            type="button"
            data-testid="preview-back"
            onClick={history.back}
            sx={stripButtonSx}
          >
            <FontAwesomeIcon icon={faArrowLeft} aria-hidden="true" />
            Back in preview
          </Box>
        )}

        <Box sx={{ flex: 1 }} />

        <Typography
          sx={{
            fontSize: 10.5,
            fontWeight: 500,
            color: staffShellTokens.accent.secondaryText,
            whiteSpace: 'nowrap',
          }}
        >
          Nothing here reaches the exercise
        </Typography>

        <Box
          component="button"
          type="button"
          data-testid="preview-exit"
          onClick={exit}
          sx={stripButtonSx}
        >
          <FontAwesomeIcon icon={faXmark} size="sm" />
          Exit preview
        </Box>

        {followed.blocked !== null && (
          <StripNotice icon={faTriangleExclamation} testId="preview-blocked">
            {blockedText(followed)}
          </StripNotice>
        )}
        {followed.id === 'portal' && followed.blocked === null && <PortalOffNotice />}
        {hasUnsavedInput && (
          <StripNotice icon={faCircleInfo} testId="preview-unsaved">
            Showing saved settings. Your unsaved changes are not included.
          </StripNotice>
        )}
        {/* Always mounted, so the first refusal is announced. */}
        <Typography
          component="div"
          role="status"
          data-testid="preview-refused"
          sx={{
            width: refusal.text ? '100%' : 0,
            fontSize: 12,
            fontWeight: 700,
            color: staffShellTokens.accent.secondaryText,
          }}
        >
          {refusal.text && (
            <>
              <FontAwesomeIcon icon={faCircleInfo} aria-hidden="true" />{' '}
              {refusal.text}
              {refusal.count % 2 === 0 ? '\u00a0' : ''}
            </>
          )}
          {/* Why a followed channel is not there. The note above shows it; this announces it. */}
          {!refusal.text && followed.blocked !== null && (
            <Box component="span" sx={visuallyHidden}>{blockedText(followed)}</Box>
          )}
        </Typography>
      </Stack>

      {/* 2. The stage: a neutral staff-world mat framing the participant-world render. */}
      <Box
        ref={stageRef}
        data-testid="preview-stage"
        sx={{
          flex: 1,
          minHeight: 0,
          overflow: 'auto',
          bgcolor: '#e9edf1',
          border: `1px solid ${staffShellTokens.toolstrip.borderColor}`,
          borderRadius: '12px',
          p: { xs: 1.5, md: 3 },
          display: 'flex',
        }}
      >
        <Box
          // A named REGION, so the preview is identifiable without sight: a screen-reader user
          // can tell where the participant's view starts (landmark navigation) and that it is a
          // read-only rendering, not the console. The channel inside brings the one `main`.
          component="section"
          ref={frameRef}
          tabIndex={-1}
          aria-label={PREVIEW_REGION_LABEL}
          data-testid="preview-frame"
          // The participant world starts here: the staff shell's focus rule stops at this edge.
          data-participant-preview=""
          sx={{
            width: '100%',
            maxWidth: PREVIEW_FRAME_FULL_WIDTH_PX,
            // Centered when there is room, start-aligned (never clipped on the left)
            // when the mat scrolls.
            mx: 'auto',
            borderRadius: '8px',
            // `clip`, not `hidden`: `hidden` would make this the scroll container the
            // channel's sticky rails bind to; they must bind to the mat.
            overflow: 'clip',
            boxShadow: '0 18px 50px rgba(0, 0, 0, 0.22)',
            alignSelf: 'flex-start',
            // A transform makes this the containing block for `position: fixed`
            // descendants (the channel's skip link), keeping them off the staff header.
            transform: 'translateZ(0)',
            // The channels' breakpoints are VIEWPORT media queries (Social: 3 columns at
            // >= 1184px, nav + main at >= 840px; Portal: 2 columns at >= 1024px): give the
            // frame the width the matching breakpoint lays out for, and let the mat scroll
            // when the work area is narrower.
            ...(followed.id !== 'social'
              ? {
                [`@media (min-width: ${PREVIEW_FRAME_PORTAL_WIDTH_PX}px)`]: {
                  minWidth: PREVIEW_FRAME_PORTAL_WIDTH_PX,
                },
              }
              : {
                [`@media (min-width: ${PREVIEW_FRAME_FULL_WIDTH_PX}px)`]: {
                  minWidth: PREVIEW_FRAME_FULL_WIDTH_PX,
                },
                [`@media (min-width: ${PREVIEW_FRAME_NAV_WIDTH_PX}px) and (max-width: ${PREVIEW_FRAME_FULL_WIDTH_PX - 1}px)`]: {
                  minWidth: PREVIEW_FRAME_NAV_WIDTH_PX,
                },
              }),
          }}
        >
          {/* Keyed: each channel starts afresh, with a fresh error boundary. */}
          <PreviewErrorBoundary key={channel}>
            <PreviewChannelHost
              channel={channel}
              scenarioNow={momentInstant}
              onRefused={onRefused}
              onNavigated={onNavigated}
              onChannel={setFollowed}
            />
          </PreviewErrorBoundary>
        </Box>
      </Box>
    </Stack>
  )
}
