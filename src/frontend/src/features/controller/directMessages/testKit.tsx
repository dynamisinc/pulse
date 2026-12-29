/**
 * features/controller/directMessages/testKit.tsx
 * ---------------------------------------------------------------------------
 * Renders the real staff DM route on the mock transport with a chosen session role. A suite
 * using it must replace `resolveSession` with the lifecycle session kit (see the suites).
 */

import { render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { SessionProvider, type SessionRole } from '@/core/auth'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { setSessionRole } from '@/features/controller/lifecycle/lifecycle.sessionKit.testUtils'
import { StaffDirectMessagesRoute } from './DirectMessagesRoute'

export function renderDirectMessages(role: SessionRole = 'controller') {
  setSessionRole(role)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <ExerciseContextProvider>
        <SessionProvider>
          <MemoryRouter initialEntries={['/staff/messages']}>
            <Routes>
              <Route path="/staff/messages" element={<StaffDirectMessagesRoute />} />
              <Route path="/staff" element={<p>Default staff page</p>} />
            </Routes>
          </MemoryRouter>
        </SessionProvider>
      </ExerciseContextProvider>
    </QueryClientProvider>,
  )
  return { ...view, client }
}
