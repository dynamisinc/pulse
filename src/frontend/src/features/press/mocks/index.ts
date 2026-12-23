/**
 * features/press/mocks — PC-5 `mocks/` barrel (press-room story 01, #738):
 * org newsrooms and releases in every state, behind the shared axios client,
 * one flip point.
 */

export * from './fixtures'
// The public-read mock is NOT re-exported: `installPressPublicMock` loads it on demand, so it
// stays out of a live bundle. Tests import `./publicFixtures` / `./pressPublicMock` directly.
export {
  MOCK_DOCUMENT_MAX_BYTES,
  USE_MOCK_PRESS,
  getPressMockScenario,
  pressMockAdapter,
  resetPressMockScenario,
  setPressMockScenario,
  withPressMock,
} from './pressMock'
export {
  completeApprovalMockPublish,
  resetApprovalMock,
  setApprovalMockPublish,
  setApprovalMockViewer,
} from './approvalMock'
export {
  MOCK_CROSS_POST_TOO_LONG,
  MOCK_EMBARGO_PAST,
  setPublishMockRateLimit,
} from './publishMock'
