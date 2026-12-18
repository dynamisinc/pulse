/**
 * features/personaLibrary/PersonaLibraryRoute.tsx
 * ---------------------------------------------------------------------------
 * The `/staff/personas` route element (persona-management story 01, #53): the staff shell around
 * the persona library page, composed exactly like `OrgDirectoryRoute` (no ExerciseContextProvider
 * here: it is hoisted above the staff tree). STAFF world (COBRA via StaffShellFrame).
 */

import { StaffShellFrame } from '@/features/staffShell/StaffShellFrame'
import { StaffHeader } from '@/features/staffShell/components/StaffHeader'
import { Toolstrip } from '@/features/staffShell/components/Toolstrip'
import { ToolstripProvider } from '@/features/staffShell/toolRegistry'
import { PersonaLibraryPage } from './pages/PersonaLibraryPage'

export const PersonaLibraryRoute = () => (
  <ToolstripProvider>
    <StaffShellFrame header={<StaffHeader surfaceName="Persona library" />} toolstrip={<Toolstrip />}>
      <PersonaLibraryPage />
    </StaffShellFrame>
  </ToolstripProvider>
)
