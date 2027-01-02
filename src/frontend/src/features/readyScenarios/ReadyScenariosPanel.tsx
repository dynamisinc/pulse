/**
 * features/readyScenarios/ReadyScenariosPanel.tsx
 * ---------------------------------------------------------------------------
 * Pick a complete, fictional scenario and load it into this exercise (exercise-build-golive
 * story 13): accounts, opening posts, news stories and what live AI plays. Cadence holds the
 * matching inject list under the same name.
 *
 * World: STAFF (COBRA). A self-contained section of Exercise Settings, planner only.
 */
import { useId, useState } from 'react'
import { Box, CircularProgress, Stack, Typography } from '@mui/material'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import {
  faBoxOpen,
  faCircleCheck,
  faCircleInfo,
  faDownload,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import { invalidatePersonas } from '@/features/personas/personaService'
import { StaffConfirmDialog } from '@/features/planner/components/StaffConfirmDialog'
import { CobraPrimaryButton } from '@/theme/styledComponents'
import {
  getReadyScenarios,
  loadReadyScenario,
  type ReadyScenario,
  type ReadyScenarioError,
  type ReadyScenarioList,
  type ReadyScenarioLoaded,
} from './readyScenarioService'

const QUERY_KEY = ['staff', 'ready-scenarios'] as const

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

function errorText(error: ReadyScenarioError, verb: 'listed' | 'loaded'): string {
  if (error.detail) return error.detail
  if (error.status === 401) return 'Your staff session is not active. Sign in and try again.'
  if (error.status === 403) return 'Only a planner can load a scenario.'
  return verb === 'listed'
    ? 'The scenarios could not be listed. Check your connection and try again.'
    : 'Pulse could not confirm the load. It is safe to load the same scenario again.'
}

/** What the load did, in words. */
function resultText(loaded: ReadyScenarioLoaded): string {
  const { personasAdded, personasKept, postsAdded, storiesPublished, storiesDrafted } = loaded
  const added = personasAdded + postsAdded + storiesPublished + storiesDrafted
  const summary = added === 0
    ? 'Everything was already here, so nothing was added.'
    : `Added ${count(personasAdded, 'account', 'accounts')}, ${count(postsAdded, 'post', 'posts')}, `
      + `${count(storiesPublished, 'published story', 'published stories')} and `
      + `${count(storiesDrafted, 'draft story', 'draft stories')}.`
  const kept = added > 0 && personasKept > 0
    ? ` ${count(personasKept, 'account was', 'accounts were')} already here and did not change.`
    : ''
  const ai = loaded.aiScenarioSet
    ? ''
    : ' This exercise already had its own AI scenario, so that was kept.'
  return summary + kept + ai
}

function Line({ icon, color, role, children }: {
  readonly icon: IconDefinition
  readonly color: string
  readonly role?: 'alert'
  readonly children: string
}) {
  return (
    <Stack role={role} direction="row" sx={{ gap: 1, color, mt: 1 }}>
      <Box component="span" sx={{ mt: '2px' }}>
        <FontAwesomeIcon icon={icon} aria-hidden />
      </Box>
      <Typography variant="body2">{children}</Typography>
    </Stack>
  )
}

function ScenarioCard({ scenario, isLoaded, blocked, onLoad }: {
  readonly scenario: ReadyScenario
  readonly isLoaded: boolean
  /** Another scenario is here, or the exercise is past setup. */
  readonly blocked: boolean
  readonly onLoad: () => void
}) {
  const headingId = useId()
  return (
    <Box
      component="article"
      aria-labelledby={headingId}
      sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2 }}
    >
      <Typography id={headingId} variant="subtitle1" component="h3" sx={{ fontWeight: 700 }}>
        {scenario.name}
      </Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {scenario.theme} in {scenario.place}
      </Typography>
      <Typography variant="body2" sx={{ mt: 1 }}>{scenario.summary}</Typography>
      <Typography variant="body2" sx={{ mt: 1 }}>
        Adds {count(scenario.personaCount, 'account', 'accounts')},{' '}
        {count(scenario.postCount, 'opening post', 'opening posts')},{' '}
        {count(scenario.publishedStoryCount, 'published story', 'published stories')},{' '}
        {count(scenario.draftHeadlines.length, 'draft story', 'draft stories')} and a scenario for
        live AI.
      </Typography>
      {isLoaded ? (
        <>
          <Line icon={faCircleCheck} color="notifications.successText">
            This scenario is in this exercise.
          </Line>
          <Typography variant="body2" sx={{ mt: 1 }}>
            Draft stories to publish when the Cadence injects say so:
          </Typography>
          <Box component="ul" sx={{ m: 0, pl: 3, typography: 'body2' }}>
            {scenario.draftHeadlines.map(headline => <li key={headline}>{headline}</li>)}
          </Box>
        </>
      ) : null}
      {blocked ? null : (
        // One element before and after a load, never disabled, so the dialog can give the focus back to it.
        <CobraPrimaryButton
          sx={{ mt: 1.5 }}
          onClick={onLoad}
          // Starts with the words on the button, so that voice control finds it (WCAG 2.5.3).
          aria-label={`${isLoaded ? 'Load again' : 'Load scenario'}: ${scenario.name}`}
          startIcon={<FontAwesomeIcon icon={faDownload} aria-hidden />}
        >
          {isLoaded ? 'Load again' : 'Load scenario'}
        </CobraPrimaryButton>
      )}
    </Box>
  )
}

function ScenarioChooser({ list }: { readonly list: ReadyScenarioList }) {
  const queryClient = useQueryClient()
  const [asking, setAsking] = useState<ReadyScenario | null>(null)
  const load = useMutation<ReadyScenarioLoaded, ReadyScenarioError, string>({
    mutationFn: loadReadyScenario,
    // A load changes settings, personas, stories, readiness and the AI scenario. The settings form
    // saves the whole block, so it must not keep the values from before the load.
    onSettled: async () => {
      // The persona lists are not React Query reads, so they need their own signal.
      invalidatePersonas()
      await queryClient.invalidateQueries()
      setAsking(null)
    },
  })

  return (
    <>
      {list.canLoad ? null : (
        <Line icon={faCircleInfo} color="text.primary">
          Scenarios can only be loaded while the exercise is being built or is staged.
        </Line>
      )}
      {list.canLoad && list.loadedKey !== null ? (
        <Line icon={faCircleInfo} color="text.primary">
          An exercise holds one ready-made scenario. Use a separate exercise for another one.
        </Line>
      ) : null}
      {/* Always here, so that a screen reader hears the text arrive. */}
      <Box role="status">
        {load.isSuccess ? (
          <Line icon={faCircleCheck} color="notifications.successText">
            {resultText(load.data)}
          </Line>
        ) : null}
      </Box>
      {load.isError ? (
        <Line role="alert" icon={faTriangleExclamation} color="notifications.errorText">
          {errorText(load.error, 'loaded')}
        </Line>
      ) : null}
      <Stack sx={{ gap: 2, mt: 2 }}>
        {list.scenarios.map(scenario => (
          <ScenarioCard
            key={scenario.key}
            scenario={scenario}
            isLoaded={list.loadedKey === scenario.key}
            blocked={!list.canLoad || (list.loadedKey !== null && list.loadedKey !== scenario.key)}
            onLoad={() => {
              load.reset()
              setAsking(scenario)
            }}
          />
        ))}
      </Stack>
      {asking ? (
        <StaffConfirmDialog
          open
          title={`Load ${asking.name} into this exercise?`}
          paragraphs={[
            'It adds the accounts, posts, news stories and AI scenario, and turns on Social and News. '
              + 'It does not remove or change anything already here, and it does not turn live AI on.',
            'There is no undo. An exercise with nothing in it yet works best. Save any changes you made in '
              + 'the other settings sections first, or they are lost.',
            'The opening posts are dated from today, so load it on the day of the exercise or the day '
              + 'before.',
          ]}
          confirmLabel="Load scenario"
          pending={load.isPending}
          onConfirm={() => load.mutate(asking.key)}
          onCancel={() => setAsking(null)}
        />
      ) : null}
    </>
  )
}

/** The section. Self-contained: it owns its query, its write and all its states. */
export function ReadyScenariosPanel() {
  const headingId = useId()
  const query = useQuery<ReadyScenarioList, ReadyScenarioError>({
    queryKey: QUERY_KEY,
    queryFn: getReadyScenarios,
  })

  return (
    <Box
      component="section"
      aria-labelledby={headingId}
      data-testid="ready-scenarios-panel"
      sx={{ maxWidth: 860 }}
    >
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mb: 0.5 }}>
        <FontAwesomeIcon icon={faBoxOpen} aria-hidden />
        <Typography id={headingId} variant="h6" component="h2" sx={{ fontWeight: 700 }}>
          Ready-made scenarios
        </Typography>
      </Stack>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        Complete, fictional exercises. Load the one you created in Cadence, so that its social media
        injects have accounts to post from. Every place, organization and person is invented.
      </Typography>
      {query.isPending ? (
        <Stack role="status" direction="row" sx={{ alignItems: 'center', gap: 1, mt: 1 }}>
          <CircularProgress size={16} aria-hidden />
          <Typography variant="body2">Loading the list…</Typography>
        </Stack>
      ) : null}
      {query.isError && !query.data ? (
        <Line role="alert" icon={faTriangleExclamation} color="notifications.errorText">
          {errorText(query.error, 'listed')}
        </Line>
      ) : null}
      {query.data ? <ScenarioChooser list={query.data} /> : null}
    </Box>
  )
}
