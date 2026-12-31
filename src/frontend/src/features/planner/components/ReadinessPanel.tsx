/**
 * features/planner/components/ReadinessPanel.tsx
 * ---------------------------------------------------------------------------
 * The staff-console GO-LIVE READINESS checklist (feature: exercise-build-golive,
 * story 03; COR-042; ADMIN-IDENTITY-MODEL section 5.3). It answers one question
 * for a planner: "can I stage this exercise yet, and if not, what is in the way?"
 *
 * TWO WORLDS - STAFF (D0 section 2). COBRA look via `@/theme/styledComponents`,
 * FontAwesome icons only, MUI system props in `sx` (MUI 9). Self-contained: no
 * props, own query and states, mounted as the FIRST section of
 * `ExerciseSettingsPage`.
 *
 * DRIVEN BY THE PAYLOAD. The server owns which checks exist; this panel renders
 * whatever `blocking` and `warnings` contain, labels included. An item id this
 * file has never heard of still renders. The id is used for exactly one thing:
 * looking up an optional "fix it" link in `FIX_LINKS` below.
 *
 * NEVER COLOR-ONLY (NFR-001, WCAG 2.1 AA). Each row carries a FontAwesome icon
 * (decorative, `aria-hidden`) AND the status in WORDS - "Done", "Needs
 * attention", "Nothing to check yet" - as real text. Color only decorates, using the
 * COBRA-native text tokens (`notifications.successText` / `warningText` /
 * `errorText`); COBRA defines no `palette.warning`.
 *
 * `notChecked` IS NOT `ok` AND NOT `open`. It is the server saying "there is
 * nothing to check yet" (no participants, so none without a persona), so it gets
 * its own icon and words, and it is never counted as blocking (only `open` items
 * are). "Done" there would read as finished work (#1121).
 *
 * THE SUMMARY IS THE LIVE REGION. One `role="status"` (polite) block holds the
 * summary line; a refresh that changes the outcome changes its text and is
 * announced once, without re-announcing the unchanged list. A refresh that
 * changes nothing stays silent apart from the button label.
 *
 * FIX LINKS. Only ids with a REAL existing destination are mapped; none are
 * invented. Section links use the page's `?section=` addressing on `/staff/plan`;
 * the roster lives at `/staff/participant-admin`, the run sheet and posting on
 * `/staff/console`, which planners may open. `focus` names the element that gets
 * keyboard focus on arrival (`app-shell/useFocusParam`). (The paths are literals here
 * rather than imported from `staffRouteRegistry`, which imports this feature.)
 *
 * SCENARIO TIME (COR-053): not applicable - staff world, no timestamps shown.
 */

import { useNavigate } from 'react-router-dom'
import { Box, CircularProgress, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import {
  faArrowRight,
  faCircleCheck,
  faCircleQuestion,
  faClipboardCheck,
  faRotate,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import { CobraLinkButton, CobraSecondaryButton } from '@/theme/styledComponents'
import { usePermissions } from '@/core/auth'
import { DEVICE_CHECK_PATH } from '@/features/app-shell/constants'
import CobraStyles from '@/theme/CobraStyles'
import { useReadiness } from '../hooks/useReadiness'
import type {
  ReadinessError,
  ReadinessItem,
  ReadinessStatus,
} from '../services/readinessService'

// ---------------------------------------------------------------------------
// Fix links (id -> real destination). Omit an id when no destination exists.
// ---------------------------------------------------------------------------

interface FixLink {
  readonly label: string
  readonly to: { readonly pathname: string; readonly search: string }
}

const PLAN_PATH = '/staff/plan'
const PARTICIPANT_ADMIN_PATH = '/staff/participant-admin'
const CONSOLE_PATH = '/staff/console'

/** A section of Exercise Settings, with focus on one of its controls. */
function planLink(label: string, section: string, focus: string): FixLink {
  return { label, to: { pathname: PLAN_PATH, search: `?section=${section}&focus=${focus}` } }
}

/** Another page, with focus on one of its controls. */
function pageLink(label: string, pathname: string, focus: string): FixLink {
  return { label, to: { pathname, search: `?focus=${focus}` } }
}

const ADD_STAFF_LINK = planLink('Open staff', 'staff', 'staff-add-person')
const MAKE_LEAD_LINK = planLink('Open staff', 'staff', 'staff-make-lead')

const FIX_LINKS: Readonly<Record<string, FixLink>> = {
  'controller-enrolled': ADD_STAFF_LINK,
  'evaluator-enrolled': ADD_STAFF_LINK,
  'lead-controller': MAKE_LEAD_LINK,
  'schedule-set': planLink('Set the schedule', 'identity', 'exercise-settings-scheduledStartAt'),
  // Story 09: the participant-facing name lives in the Identity & schedule section.
  'participant-name': planLink(
    'Set the participant-facing name', 'identity', 'exercise-settings-participantName',
  ),
  'chrome-valid': planLink('Fix compliance chrome', 'chrome', 'compliance-chrome-enabled'),
  'sign-in-methods': planLink(
    'Open sign-in methods', 'sign-in-methods', 'sign-in-method-personalLink',
  ),
  // The roster is where people are added (with their persona handle) and where
  // the view-only/day-word access is managed - the screen that actually fixes these.
  'participant-access': pageLink('Open participants', PARTICIPANT_ADMIN_PATH, 'roster-add'),
  'sign-in-issued': pageLink('Open participants', PARTICIPANT_ADMIN_PATH, 'roster'),
  'personas-bound': pageLink('Open participants', PARTICIPANT_ADMIN_PATH, 'roster'),
  'persona-avatars': planLink('Open personas', 'personas', 'personas-filter'),
  'run-sheet-items': pageLink('Open the run sheet', CONSOLE_PATH, 'run-sheet'),
  'run-sheet-repair': pageLink('Open the run sheet', CONSOLE_PATH, 'run-sheet'),
  // Posting starts from the console's PERSONAS tool: pick who posts, then write.
  'opening-feed': pageLink('Post from the console', CONSOLE_PATH, 'staff-tool-personas'),
}

// ---------------------------------------------------------------------------
// Status presentation
// ---------------------------------------------------------------------------

interface StatusPresentation {
  readonly icon: IconDefinition
  readonly words: string
  readonly color: string
}

const STATUS_PRESENTATION: Readonly<Record<ReadinessStatus, StatusPresentation>> = {
  ok: { icon: faCircleCheck, words: 'Done', color: 'notifications.successText' },
  open: {
    icon: faTriangleExclamation,
    words: 'Needs attention',
    color: 'notifications.errorText',
  },
  notChecked: {
    icon: faCircleQuestion,
    words: 'Nothing to check yet',
    color: 'text.secondary',
  },
}

/** Staff-facing copy for a failed load. */
function friendlyErrorMessage(error: ReadinessError): string {
  switch (error.status) {
    case 401:
      return 'Your staff session is not active. Sign in to the console and try again.'
    case 403:
      return 'Your account is not allowed to see this exercise’s readiness.'
    default:
      return error.status === undefined
        ? 'Readiness could not be loaded. Check your connection and try again.'
        : 'Readiness could not be loaded. Try again.'
  }
}

/** Where an exercise that is past the build stands; "Ready to stage" would be out of date there. */
const STATE_SUMMARY: Readonly<Record<string, string>> = {
  staged: 'Staged. A controller can start it.',
  live: 'This exercise is running',
  paused: 'This exercise is running, and paused',
  completed: 'This exercise has ended',
  archived: 'This exercise is archived',
}

/** The summary sentence. Counts `open` items itself: `notChecked` never blocks. */
function summaryText(state: string, ready: boolean, openBlocking: number): string {
  const summary = STATE_SUMMARY[state]
  if (summary !== undefined) {
    if (openBlocking === 0) return summary
    return `${summary.replace(/\.$/, '')}. ${openBlocking} `
      + `${openBlocking === 1 ? 'item needs' : 'items need'} attention`
  }
  if (openBlocking > 0) {
    return `${openBlocking} blocking ${openBlocking === 1 ? 'item' : 'items'} open`
  }
  return ready ? 'Ready to stage' : 'Not ready to stage'
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

function ReadinessRow({ item }: { item: ReadinessItem }) {
  const navigate = useNavigate()
  const presentation = STATUS_PRESENTATION[item.status]
  const { can } = usePermissions()
  const link = item.status === 'ok' ? undefined : FIX_LINKS[item.id]
  // Staff is hidden from anyone who can't assign staff, and only a planner picks the lead, so
  // don't send others there.
  const fix = (link === ADD_STAFF_LINK && !can('assignStaff'))
    || (link === MAKE_LEAD_LINK && !(can('assignStaff') && can('setLeadController')))
    ? undefined
    : link

  return (
    <Box
      component="li"
      data-testid={`readiness-item-${item.id}`}
      data-status={item.status}
      sx={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 1.25,
        padding: '8px 0',
        borderBottom: '1px solid',
        borderColor: 'divider',
      }}
    >
      <Box component="span" sx={{ color: presentation.color, mt: '3px', flexShrink: 0 }}>
        <FontAwesomeIcon icon={presentation.icon} aria-hidden fixedWidth />
      </Box>
      <Box sx={{ flexGrow: 1, minWidth: 0 }}>
        <Stack direction="row" sx={{ alignItems: 'baseline', flexWrap: 'wrap', gap: 1 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            {item.label}
          </Typography>
          <Typography
            variant="body2"
            component="span"
            data-testid={`readiness-status-${item.id}`}
            sx={{ color: presentation.color, fontWeight: 700 }}
          >
            {presentation.words}
          </Typography>
        </Stack>
        {item.detail !== null && item.detail.length > 0 ? (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            {item.detail}
          </Typography>
        ) : null}
      </Box>
      {fix !== undefined ? (
        <CobraLinkButton
          // A real anchor (so it can be opened in a new tab); a plain click is
          // routed in-app instead of reloading the page.
          href={`${fix.to.pathname}${fix.to.search}`}
          onClick={event => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return
            event.preventDefault()
            void navigate(fix.to)
          }}
          size="small"
          endIcon={<FontAwesomeIcon icon={faArrowRight} aria-hidden />}
          sx={{ flexShrink: 0 }}
        >
          {fix.label}
          <Box component="span" sx={visuallyHidden}>
            {`: ${item.label}`}
          </Box>
        </CobraLinkButton>
      ) : null}
    </Box>
  )
}

const visuallyHidden = {
  position: 'absolute',
  // Strings: in `sx` a bare 1 means 100%
  width: '1px',
  height: '1px',
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const

interface ReadinessListProps {
  readonly headingId: string
  readonly heading: string
  readonly blurb: string
  readonly items: readonly ReadinessItem[]
  readonly testId: string
}

function ReadinessList({ headingId, heading, blurb, items, testId }: ReadinessListProps) {
  return (
    <Box component="section" aria-labelledby={headingId} data-testid={testId} sx={{ mt: 2.5 }}>
      <Typography id={headingId} variant="subtitle1" component="h3" sx={{ fontWeight: 700 }}>
        {heading}
      </Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {blurb}
      </Typography>
      {items.length === 0 ? (
        <Typography variant="body2" sx={{ mt: 1 }}>
          Nothing to show.
        </Typography>
      ) : (
        <Box component="ul" sx={{ listStyle: 'none', margin: 0, padding: 0, mt: 0.5 }}>
          {items.map(item => (
            <ReadinessRow key={item.id} item={item} />
          ))}
        </Box>
      )}
    </Box>
  )
}

// ---------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------

/**
 * The readiness panel. Loads the checklist, renders the summary and the two
 * lists, and offers Refresh. Mounted by `ExerciseSettingsPage` with no props.
 */
export function ReadinessPanel() {
  const query = useReadiness()
  // A failed refetch keeps the last data in the cache; never show it beside the
  // error as if it were current.
  const data = query.isError ? undefined : query.data
  const openBlocking = data?.blocking.filter(item => item.status === 'open').length ?? 0

  return (
    <Box
      component="section"
      aria-labelledby="readiness-heading"
      data-testid="readiness-panel"
      sx={{ paddingBottom: CobraStyles.Padding.MainWindow, maxWidth: 860 }}
    >
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mb: 0.5 }}>
        <FontAwesomeIcon icon={faClipboardCheck} aria-hidden />
        <Typography id="readiness-heading" variant="h6" component="h2" sx={{ fontWeight: 700 }}>
          Readiness
        </Typography>
      </Stack>

      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>
        Your go-live checklist. Blocking items must be done before this exercise can be staged.
        Warnings are worth a look but never stop you.
      </Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>
        A week ahead, ask everyone to open{' '}
        <Box component="span" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>
          {`${window.location.origin}${DEVICE_CHECK_PATH}`}
        </Box>
        {' '}on the device and network they will use. It says whether Pulse will work there.
      </Typography>

      <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1.5, mt: 1.5 }}>
        {/* The live region: its text changes only when the outcome does. */}
        <Box role="status" data-testid="readiness-summary" sx={{ minHeight: 24 }}>
          {query.isPending ? (
            <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
              <CircularProgress size={16} aria-hidden="true" />
              <Typography variant="body2">Loading readiness&hellip;</Typography>
            </Stack>
          ) : null}
          {data !== undefined ? (
            <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
              <Box
                component="span"
                sx={{
                  color:
                    openBlocking === 0 && data.ready
                      ? 'notifications.successText'
                      : 'notifications.errorText',
                }}
              >
                <FontAwesomeIcon
                  icon={openBlocking === 0 && data.ready ? faCircleCheck : faTriangleExclamation}
                  aria-hidden
                />
              </Box>
              <Typography variant="body1" sx={{ fontWeight: 700 }}>
                {summaryText(data.lifecycleState, data.ready, openBlocking)}
              </Typography>
            </Stack>
          ) : null}
        </Box>

        <CobraSecondaryButton
          type="button"
          size="small"
          // aria-disabled, not disabled: disabling the focused button would drop keyboard focus.
          aria-disabled={query.isFetching}
          onClick={() => {
            if (!query.isFetching) void query.refetch()
          }}
          startIcon={
            query.isFetching ? (
              <CircularProgress size={14} color="inherit" aria-hidden="true" />
            ) : (
              <FontAwesomeIcon icon={faRotate} aria-hidden />
            )
          }
        >
          {query.isFetching ? 'Refreshing…' : 'Refresh'}
        </CobraSecondaryButton>
      </Stack>

      {query.isError ? (
        <Stack
          role="alert"
          data-testid="readiness-load-error"
          sx={{ mt: 1.5, gap: 1, alignItems: 'flex-start', color: 'notifications.errorText' }}
        >
          <Stack direction="row" sx={{ alignItems: 'flex-start', gap: 1 }}>
            <Box component="span" sx={{ mt: '2px' }}>
              <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
            </Box>
            <Typography variant="body2">{friendlyErrorMessage(query.error)}</Typography>
          </Stack>
          <CobraSecondaryButton type="button" size="small" onClick={() => void query.refetch()}>
            Try again
          </CobraSecondaryButton>
        </Stack>
      ) : null}

      {data !== undefined ? (
        <>
          <ReadinessList
            headingId="readiness-blocking-heading"
            heading="Blocking"
            blurb="Each of these must be done before this exercise can be staged."
            items={data.blocking}
            testId="readiness-blocking"
          />
          <ReadinessList
            headingId="readiness-warnings-heading"
            heading="Warnings"
            blurb="Shown so nothing surprises you. These do not stop a stage."
            items={data.warnings}
            testId="readiness-warnings"
          />
        </>
      ) : null}
    </Box>
  )
}
