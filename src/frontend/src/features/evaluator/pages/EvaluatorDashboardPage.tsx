/**
 * features/evaluator/pages/EvaluatorDashboardPage.tsx
 * ---------------------------------------------------------------------------
 * Work-area content for the Evaluator Dashboard (D6), hosted inside the real
 * shared staff shell (D7) — `App.tsx` mounts this page as `StaffShellFrame`'s
 * `children`, with `StaffHeader` / `Toolstrip` filling the frame's header /
 * toolstrip slots. This component registers its own tools into the ONE
 * shell-owned toolstrip dock (`EvaluatorToolstripRegistration`, D7-011)
 * rather than drawing a strip of its own.
 *
 * REAL (non-mock) builds show the live Timeline ONLY (evaluation-timeline
 * story 06): no tabs, no dev toggle, no Annotations / AAR tools, no app-wide
 * keyboard shortcuts and no mock state — `EvaluatorStateProvider` is not mounted.
 * An evaluator can add notes on that Timeline (evaluator-tools story 02).
 *
 * MOCK builds keep four views: Live (storyline board + live stream + read-only
 * world view), Timeline, Replay (video-scrubber over the exercise), Metrics
 * (latency / coverage / sentiment). Read-only throughout (COR-013) — steering
 * lives in the Controller Console.
 */

import { Box, Stack, Typography } from '@mui/material'
import { EvaluatorStateProvider, useEvaluatorState } from '../contexts/EvaluatorStateContext'
import { EvaluatorToolstripRegistration } from '../components/shell/EvaluatorToolstripRegistration'
import { EvaluatorFlyoutLayer } from '../components/shell/EvaluatorFlyoutLayer'
import { DevExerciseStateToggle } from '../components/DevExerciseStateToggle'
import { StorylineBoard } from '../components/StorylineBoard'
import { LiveStream } from '../components/LiveStream'
import { WorldView } from '../components/WorldView'
import { TimelineExplorer } from '../components/TimelineExplorer'
import { useCanAddNotes } from '../hooks/useCanAddNotes'
import { ReplayPlayer } from '../components/replay/ReplayPlayer'
import { MetricsViews } from '../components/metrics/MetricsViews'
import type { EvaluatorView } from '../types'
import { cobraTheme } from '@/theme/cobraTheme'
import { USE_MOCK_DATA } from '@/core/config/mockData'

const TABS: EvaluatorView[] = ['live', 'timeline', 'replay', 'metrics']

const visuallyHidden = {
  position: 'absolute',
  // Strings: in `sx` a bare 1 means 100%
  width: '1px',
  height: '1px',
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const

function ReadOnlyCaption() {
  const canNote = useCanAddNotes()
  return (
    <Typography sx={{ font: '500 11px ui-sans-serif,system-ui,sans-serif', color: cobraTheme.palette.text.muted, pb: 0.75 }}>
      {canNote
        ? 'Read-only apart from your notes — steering lives in the Controller Console (COR-013)'
        : 'Read-only — evaluators observe; steering lives in the Controller Console (COR-013)'}
    </Typography>
  )
}

/** The mock build's Timeline: the shared explorer plus the D6 mock-only features. */
function MockTimeline() {
  const {
    timelineStoryline, setTimelineStoryline, openAnnotation, jumpToReplayMoment,
    annotationPopoverOpen, closeAnnotation,
  } = useEvaluatorState()
  return (
    <TimelineExplorer
      mockTools={{
        storyline: { value: timelineStoryline, onChange: setTimelineStoryline },
        onBookmark: openAnnotation,
        onViewInSitu: jumpToReplayMoment,
        annotationOpen: annotationPopoverOpen,
        closeAnnotation,
      }}
    />
  )
}

/** What a real build shows: the timeline and nothing else. */
function LiveTimelinePage() {
  return (
    <Box sx={{ position: 'relative', height: '100%', overflow: 'hidden' }}>
      <Box sx={{ position: 'absolute', inset: 0, overflow: 'auto' }}>
        <Stack sx={{ gap: 1.5, p: '18px 22px' }}>
          <Typography component="h1" sx={visuallyHidden}>Evaluator dashboard</Typography>
          <ReadOnlyCaption />
          <TimelineExplorer />
        </Stack>
      </Box>
    </Box>
  )
}

function EvaluatorDashboardContent() {
  const { view, setView } = useEvaluatorState()

  return (
    <Stack sx={{ gap: 1.75, p: '18px 22px', minHeight: '100%' }}>
      <Typography component="h1" sx={visuallyHidden}>Evaluator dashboard</Typography>
      <DevExerciseStateToggle />

      <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 0.5, borderBottom: '1px solid #dcdcdc', pb: 0 }}>
        {TABS.map(tab => {
          const active = view === tab
          return (
            <Box
              key={tab}
              component="button"
              type="button"
              aria-pressed={active}
              onClick={() => setView(tab)}
              sx={{
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                font: '700 12px ui-sans-serif,system-ui,sans-serif',
                letterSpacing: '.1em',
                padding: '8px 14px',
                color: active ? '#1e3a5f' : cobraTheme.palette.text.muted,
                boxShadow: active ? 'inset 0 -2.5px 0 #1e3a5f' : 'none',
              }}
            >
              {tab.toUpperCase()}
            </Box>
          )
        })}
        <Box sx={{ flex: 1 }} />
        <ReadOnlyCaption />
      </Stack>

      {view === 'live' && (
        <Stack sx={{ gap: 1.75 }}>
          <StorylineBoard />
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0,1fr)', md: 'minmax(0,1.35fr) minmax(0,1fr)' }, gap: 1.75, alignItems: 'start' }}>
            <LiveStream />
            <WorldView />
          </Box>
        </Stack>
      )}

      {view === 'timeline' && <MockTimeline />}
      {view === 'replay' && <ReplayPlayer />}
      {view === 'metrics' && <MetricsViews />}
    </Stack>
  )
}

export function EvaluatorDashboardPage() {
  if (!USE_MOCK_DATA) return <LiveTimelinePage />

  return (
    <EvaluatorStateProvider>
      {/* The frame's work-area column is the positioning context; the surface
          owns its own scroll + its absolutely-positioned flyout overlays. */}
      <Box sx={{ position: 'relative', height: '100%', overflow: 'hidden' }}>
        <Box sx={{ position: 'absolute', inset: 0, overflow: 'auto' }}>
          <EvaluatorToolstripRegistration />
          <EvaluatorDashboardContent />
        </Box>
        <EvaluatorFlyoutLayer />
      </Box>
    </EvaluatorStateProvider>
  )
}
