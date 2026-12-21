/**
 * features/staffShell/chromeSettings/useStaffMarking.ts
 * ---------------------------------------------------------------------------
 * The staff header's classification marking (#940, JD-15): the exercise's TOP banner text, as a
 * planner set it in Settings → Compliance chrome, or `STAFF_CLASSIFICATION` when there is none.
 *
 * Rules (rulings on #940):
 *  - The text comes from `GET /api/staff/chrome-settings` (any staff role assigned to the
 *    exercise may read it). Its `topText` is `null` when nothing is set — unlike the participant
 *    `GET /api/chrome-config`, which fills an unset banner with the long participant default.
 *  - `STAFF_CLASSIFICATION` shows when nothing is set (null or blank), while the read is
 *    loading, when it fails, and at ORG scope (#967), where there is no exercise and no request
 *    is sent at all. The marking never disappears.
 *  - Compliance chrome switched OFF hides only the participant banners: the staff marking stays.
 *  - The planner's own header updates the moment they save (the save writes into the shared
 *    `CHROME_SETTINGS_QUERY_KEY`). Every other staff header re-reads the setting every 30 s,
 *    so a change reaches another staff screen within half a minute.
 *
 * World: STAFF. A pure data hook — the header owns the COBRA look; the banner's participant
 * colours are never borrowed (two worlds).
 */

import { useQuery } from '@tanstack/react-query'
import { useResolvedScope } from '@/core/exerciseContext'
import { CHROME_SETTINGS_QUERY_KEY } from './chromeSettingsQuery'
import { getChromeSettings, type ChromeSettings } from './chromeSettingsService'

/**
 * The marking shown when the exercise has no top banner text of its own (SHELL-CONTRACT §1
 * "Classification strings"). Also the org-scope and loading/error marking.
 */
export const STAFF_CLASSIFICATION = 'UNCLASSIFIED // FOUO'

/** How often a staff header re-reads the banner setting, so another screen's change shows. */
export const STAFF_MARKING_REFRESH_MS = 30_000

/** The set top banner text, trimmed, or `null` when none is set. */
const selectTopText = (settings: ChromeSettings): string | null => {
  const trimmed = settings.topText?.trim() ?? ''
  return trimmed.length > 0 ? trimmed : null
}

/** The classification marking for the staff header. Never empty. */
export function useStaffMarking(): string {
  const scope = useResolvedScope()
  const { data } = useQuery({
    queryKey: CHROME_SETTINGS_QUERY_KEY,
    queryFn: getChromeSettings,
    select: selectTopText,
    enabled: scope.kind === 'exercise',
    refetchInterval: STAFF_MARKING_REFRESH_MS,
  })
  return scope.kind === 'exercise' && data ? data : STAFF_CLASSIFICATION
}
