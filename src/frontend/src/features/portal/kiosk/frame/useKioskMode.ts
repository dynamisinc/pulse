/**
 * features/portal/kiosk/frame/useKioskMode.ts
 * ---------------------------------------------------------------------------
 * WHO gets the kiosk (story 18, #782; PRT-040/041, XC-001): `?display=1` AND a session from the
 * shared view-only login. Everyone else gets the normal portal.
 *
 * `isReadOnly` alone is NOT enough: the staff "preview as participant" path
 * (`ReadOnlySessionScope`) narrows a STAFF session to `isReadOnly: true`, keeping its staff
 * `role`. The `readonly` session kind is not on the wire, so the shared login is recognised by
 * its whole shape (`SharedReadOnlyLoginService`, `SessionDto`): read-only, exercise scope,
 * participant world and role, no person and no persona.
 *
 * This gate only chooses a presentation; writes are refused server-side whatever it says.
 * World: participant (display).
 */
import { useSearchParams } from 'react-router-dom'
import { useSession, type Session } from '@/core/auth'

/** Whether `session` came from the existing shared view-only login (COR-015). */
export function isSharedViewOnlySession(session: Session): boolean {
  return session.isReadOnly === true &&
    session.scope === 'exercise' &&
    session.world === 'participant' &&
    session.role === 'participant' &&
    session.personId === null &&
    session.personaId === undefined
}

export function useKioskMode(): boolean {
  const session = useSession()
  const [params] = useSearchParams()
  return params.get('display') === '1' && isSharedViewOnlySession(session)
}
