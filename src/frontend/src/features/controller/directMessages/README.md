# Staff direct messages (`/staff/messages`)

Direct messages story 05. Staff world (COBRA). Controllers read and send; evaluators read only;
planners and org admins do not get the page.

## Offering it

Two switches, both needed:

1. `core/config/offeredFeatures.ts`: remove `'direct-messages'` from the hidden list (hidden until
   sign-off).
2. The server's `DirectMessages:Enabled`. While it is off the staff list answers 404, and the
   page and its launcher entry are absent (`useStaffDmAvailability`).

## Behaviour notes

- Polls every 10 s. Each poll re-reads the loaded pages starting from page 1.
- "Needs reply" rows are lifted to the top of the LOADED rows; the "Needs reply only" filter asks
  the server, so it also finds older ones.
- "Held by a participant" is known only from conversation rows, so the new-message sender list can
  offer a held persona with no conversation yet; the server refuses the send (409).

## Viewing on mock data

Remove `'direct-messages'` from the hidden list in `offeredFeatures.ts`, and in `core/auth/mockSession.ts` set `world: 'staff'`
and `role: 'controller'` (or `'evaluator'`). Open `/staff/messages`. Revert both before
committing. `dmStaffMock.ts` lists the words that force each send refusal.
