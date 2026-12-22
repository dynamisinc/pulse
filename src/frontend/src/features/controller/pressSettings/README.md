# pressSettings (staff)

Press approval-gate settings: press-room story 14, API from story 06 (`GET|PUT /api/press/settings`).

- `PressApprovalPanel`: the panel. Renders nothing while Press is switched out of the staff UI.
- `PressApprovalRoute`: `/staff/press-approval` (registry entry only while Press is offered).
- Mock-first: `pressSettingsMock.ts` runs while `USE_MOCK_DATA` is true.
- The server admits a controller only, for both routes. The view-only rendering needs the GET to
  admit the other staff roles.
