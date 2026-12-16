/* eslint-disable react-refresh/only-export-components --
   test-only harness: defines a probe component next to the render helper. */
/**
 * features/controller/personaEdit/PersonaCreateHarness.testUtils.tsx
 * ---------------------------------------------------------------------------
 * TEST-ONLY render harness for persona CREATE (#55). Never imported by app code.
 * Mounts the console's real providers (COBRA theme, React Query, `ExerciseContextProvider`,
 * `ActivePersonaProvider`) around caller-supplied children, with three probes:
 *   - `active-persona`   id of the console's ACTIVE persona (`none` when unset);
 *   - `staff-ids`        the ids `useStaffPersonas()` currently lists (what the picker shows);
 *   - `participant-ids`  the ids `usePersonas()` lists (the participant feed's author lookup).
 * The suite is expected to stub the session itself (`rolePermissions.testUtils`), because the
 * create button is gated by `useCanEditContent`.
 */

import type { ReactNode } from 'react'
import { render, screen, waitFor, type RenderResult } from '@testing-library/react'
import { expect } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '@mui/material/styles'
import { cobraTheme } from '@/theme/cobraTheme'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { MEDIA_LIBRARY_QUERY_KEY, resolveMediaLibrary } from '@/core/media'
import { usePersonas, useStaffPersonas } from '@/features/personas'
import { ActivePersonaProvider, useActivePersona } from '../hooks/useActivePersona'

const TEST_EXERCISE_ID = 'ex-mock-0001'

function Probes() {
  const { activePersona } = useActivePersona()
  const staff = useStaffPersonas()
  const participant = usePersonas()
  return (
    <>
      <output data-testid="active-persona">{activePersona?.id ?? 'none'}</output>
      <output data-testid="staff-ids">
        {staff.loading ? 'loading' : staff.personas.map(persona => persona.id).join(',')}
      </output>
      <output data-testid="participant-ids">
        {participant.loading ? 'loading' : participant.personas.map(persona => persona.id).join(',')}
      </output>
    </>
  )
}

/** Renders `children` in the console providers; resolves once the persona reads have landed. */
export async function renderInConsole(children: ReactNode): Promise<RenderResult> {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(
    [...MEDIA_LIBRARY_QUERY_KEY, TEST_EXERCISE_ID, 'image'],
    await resolveMediaLibrary('image'),
  )
  const utils = render(
    <ThemeProvider theme={cobraTheme}>
      <QueryClientProvider client={queryClient}>
        <ExerciseContextProvider>
          <ActivePersonaProvider>
            <Probes />
            {children}
          </ActivePersonaProvider>
        </ExerciseContextProvider>
      </QueryClientProvider>
    </ThemeProvider>,
  )
  await waitFor(() => expect(screen.getByTestId('staff-ids')).not.toHaveTextContent('loading'))
  return utils
}
