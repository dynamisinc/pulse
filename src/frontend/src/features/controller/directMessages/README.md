# Staff direct messages (`/staff/messages`)

Direct messages story 05. Staff world (COBRA). Controllers read and send; evaluators read only;
planners and org admins do not get the page.

## Offering it

Two switches, both needed:

1. `core/config/offeredFeatures.ts`: remove `'direct-messages'` from the hidden list (hidden until
   sign-off).
2. The server's `DirectMessages:Enabled`. While it is off the staff list answers 404, and the
   page and its launcher entry are absent (`useStaffDmAvailability`).

## Sign-off order

1. Deploy the frontend with `'direct-messages'` removed from the hidden list. The page stays
   absent while the server answers 404, so this is safe on its own.
2. Then set `DirectMessages:Enabled` to `true` on the server.

## Behaviour notes

- Polls every 10 s. Each poll re-reads the loaded pages starting from page 1.
- Unconfirmed text and its sender are kept per conversation (and for New message) while the page
  is open (`draftStore.ts`).
- A `clientMessageId` is reused, so the server replays instead of duplicating, only when the same
  sender, recipient and text as an unconfirmed attempt are sent again from the same conversation
  (or again from New message) while the page stays open. Changed text, sender or recipient gets
  its own id; going back to an earlier unconfirmed one reuses that one's id. An id is not reused
  after moving between New message and the conversation; after a reload, leaving the page or
  switching exercise; or after the server answers `message-removed`.
- A sender the server refused as held stays blocked until a reload. A send still awaiting
  confirmation from a sender who has since become held cannot be completed from the page.
- Once the server has answered, the page stays through a 401, network error or 5xx (no draft is
  lost to a failed token refresh). A 403 or 404 removes it until the list answers again.
- "Needs reply" rows are lifted to the top of the LOADED rows; the "Needs reply only" filter asks
  the server, so it also finds older ones.
- "Held by a participant" is known only from conversation rows, so the new-message sender list can
  offer a held persona with no conversation yet; the server refuses the send (409) and the page
  then stops offering it. A held-status listing from the server is a follow-up.
- `dmStaffProbe.ts` is in the entry chunk (the registry reaches it): keep it free of the service
  and the mock.

## Viewing on mock data

Remove `'direct-messages'` from the hidden list in `offeredFeatures.ts`, and in `core/auth/mockSession.ts` set `world: 'staff'`
and `role: 'controller'` (or `'evaluator'`). Open `/staff/messages`. Revert both before
committing. `dmStaffMock.ts` lists the words that force each send refusal.
