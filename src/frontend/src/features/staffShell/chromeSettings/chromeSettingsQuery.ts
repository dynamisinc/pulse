/**
 * features/staffShell/chromeSettings/chromeSettingsQuery.ts
 * ---------------------------------------------------------------------------
 * The ONE React Query key for `GET /api/staff/chrome-settings` (#940). Two staff readers share it:
 *
 *  - the planner's Compliance chrome editor (`planner/hooks/useChromeSettings.ts`), whose save
 *    writes the server's response straight into this key; and
 *  - the staff header's classification marking (`useStaffMarking`).
 *
 * Sharing the key is what makes a save show in the planner's own header at once, with no
 * second request. It lives here, not in `planner`, because `planner` imports the staff shell:
 * the header importing `planner` would close an import cycle.
 *
 * The key carries NO exercise id, on purpose: the endpoint takes no exercise parameter (the
 * scope is server-resolved, COR-001) and switching exercise reloads the whole console (#856).
 *
 * World: STAFF. Pure data — no UI.
 */

/** The chrome settings read's query key. */
export const CHROME_SETTINGS_QUERY_KEY = ['staff', 'chrome-settings'] as const
