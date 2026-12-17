/**
 * features/weather/staff/zones/ZoneDeleteDialog.tsx
 * ---------------------------------------------------------------------------
 * The one confirmation before a weather zone is deleted (weather-source story 13; review CR-001).
 * STAFF world: the console's `ContentDialog` frame, a destructive COBRA primary.
 *
 * WHY IT CAN REFUSE. Deleting a zone hides it from the participant weather site, the portal widget
 * and the permalink pages, but the alert bar keeps showing a warning that is still in force. So a
 * zone that a product still uses must not be deleted. The SERVER refuses it too (a 409 whose
 * `detail`
 * is shown here as it is, in the alert region); this dialog reads the server's usage route for the
 * zone FIRST (`useZoneInForce`, the same rule as the 409), so the controller sees which products
 * block the delete before pressing anything. It fails CLOSED: while the read is loading, and when
 * it fails or is cut off, "Delete zone" stays disabled and the dialog says why.
 *
 * WHAT DELETING DOES (said in words, not promised more than is true): participants and the editors
 * can no longer choose the zone; a current forecast for it drops off the site; products already
 * written keep working but may show the zone as a tidied-up form of its slug instead of its name.
 * Deleting the default promotes the next zone; deleting the last one leaves the participant weather
 * site "not found" and blocks the editors until a zone is added.
 */

import { Box } from '@mui/material'
import { faTrash } from '@fortawesome/free-solid-svg-icons'
import { ContentDialog } from '@/features/controller/content/ContentDialog'
import { useZoneInForce } from './useZoneAdmin'
import type { WeatherZoneStaff } from './zoneAdminTypes'

const SHOWN_HEADLINES = 8

export interface ZoneDeleteDialogProps {
  readonly zone: WeatherZoneStaff
  /** How many zones exist now (the last one is a bigger consequence). */
  readonly zoneCount: number
  readonly busy: boolean
  /** Server refusal text from the last attempt (the delete guard's 409 `detail`). */
  readonly errors: readonly string[]
  readonly onConfirm: () => void
  readonly onCancel: () => void
}

export function ZoneDeleteDialog(props: ZoneDeleteDialogProps) {
  const { zone, zoneCount, busy, errors, onConfirm, onCancel } = props
  const guard = useZoneInForce(zone.id)
  const users = guard.status === 'ready' ? guard.users : []
  const count = guard.status === 'ready' ? guard.count : 0
  const blocked = count > 0
  const allowed = guard.status === 'ready' && count === 0

  return (
    <ContentDialog
      testId="zone-delete"
      title={`Delete ${zone.name}?`}
      icon={faTrash}
      confirmLabel="Delete zone"
      confirmIcon={faTrash}
      destructive
      confirmDisabled={!allowed}
      busy={busy}
      errors={errors}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <Box data-testid="zone-delete-guard" role="status" sx={{ fontSize: 14 }}>
        {guard.status === 'loading' ? 'Checking for products in force in this zone.' : null}
        {guard.status === 'unknown'
          ? (guard.reason === 'truncated'
            ? 'The list of products for this zone is too long to check completely, so the delete '
              + 'is refused. Close this and remove expired products first.'
            : 'Could not check whether products are in force in this zone, so the delete is '
              + 'refused. Close this and try again.')
          : null}
        {blocked
          ? (
            <>
              <strong>
                {count} {count === 1 ? 'product still uses' : 'products still use'} this zone.
              </strong>{' '}
              Retract or delete {count === 1 ? 'it' : 'them'}, move{' '}
              {count === 1 ? 'it' : 'them'} to another zone, or let{' '}
              {count === 1 ? 'it' : 'them'} expire, first.
              <Box component="ul" data-testid="zone-delete-blockers" sx={{ my: 0.5 }}>
                {users.slice(0, SHOWN_HEADLINES).map((user, index) => (
                  // A headline can repeat, so the index is part of the key.
                  <li key={`${index}-${user.headline}`}>
                    {user.headline}
                    {user.status === 'published' ? '' : ` (${user.status})`}
                  </li>
                ))}
                {count > Math.min(users.length, SHOWN_HEADLINES)
                  ? <li>and {count - Math.min(users.length, SHOWN_HEADLINES)} more</li>
                  : null}
              </Box>
            </>
          )
          : null}
        {allowed ? 'No product is known to use this zone.' : null}
      </Box>
      <Box data-testid="zone-delete-consequence" sx={{ fontSize: 14 }}>
        After you delete it, participants and the editors can no longer choose this zone, and a
        current forecast for it drops off the weather site. Products already written keep working,
        but may show the zone as a tidied-up version of its slug instead of its name.
        {zone.isDefault && zoneCount > 1
          ? ' This is the default zone: the first remaining zone becomes the default.'
          : ''}
        {zoneCount === 1
          ? ' This is the last zone: the participant weather site will show "not found", and the '
            + 'product and forecast editors are blocked until you add a zone.'
          : ''}
      </Box>
    </ContentDialog>
  )
}
