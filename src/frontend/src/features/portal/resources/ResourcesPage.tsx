/**
 * features/portal/resources/ResourcesPage.tsx
 * ---------------------------------------------------------------------------
 * The Resources shelf route (exercise-portal story 15, #779; PRT-022, D2-007).
 * Mount it at `resources/*` under the portal channel, OUTSIDE the portal skin
 * scope; it routes its own sub-paths (the index and `:resourceId`). See
 * README.md for the mount. It registers no channel, so it never appears in the
 * nav, and the shell's chrome and alert bar frame it like any channel page.
 *
 * World: participant, out of fiction. No COBRA, no MUI, not the news skin.
 */

import { Route, Routes } from 'react-router-dom'
import { ResourceDetail } from './ResourceDetail'
import { ResourcesList } from './ResourcesList'
import { ShelfNotFound } from './ShelfStates'

export function ResourcesPage() {
  return (
    <Routes>
      <Route index element={<ResourcesList />} />
      <Route path=":resourceId" element={<ResourceDetail />} />
      <Route path="*" element={<ShelfNotFound />} />
    </Routes>
  )
}
