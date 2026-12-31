/** TEST-ONLY: one active alert raised by a news article. */
import type { StaffAlert } from './staffAlertsService'

export function makeStaffAlert(overrides: Partial<StaffAlert> = {}): StaffAlert {
  return {
    id: 'alert-1',
    severity: 'advisory',
    message: 'Bridge closed',
    scenarioTime: '2033-09-04T13:00:00Z',
    expiresScenarioTime: null,
    sourceChannel: 'news',
    contentId: 'item-1',
    contentHeadline: 'Route 9 bridge closed',
    origin: 'controller',
    actingHumanId: 'nobody-known',
    ...overrides,
  }
}
