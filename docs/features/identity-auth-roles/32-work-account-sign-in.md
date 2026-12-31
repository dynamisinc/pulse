# Story: Staff sign-in with a work account

**Feature:** Identity, auth & roles  ·  **Epic:** E1  ·  **Status:** In Review
**Requirements:** COR-010, COR-018
**Stack:** fullstack  ·  **Review tier:** Tier-2 (isolation)  ·  **Follows:** 15 (organization sign-in), 20 (staff invite)

## Context
A customer's staff already have an account at work. This lets them use it, next to email and password. Microsoft Entra comes
first; the flow is standard OpenID Connect, so other providers need settings and no code. It is off by default and does not
depend on Cadence. Running it: [Signing in with a work account](../../OPERATE.md#signing-in-with-a-work-account).

## Acceptance Criteria
- [x] **Off by default.** Without settings no button shows and every route refuses. Wrong settings keep it off with an error
  in the log, and the rest of Pulse runs.
- [x] **The role is the one held in Pulse.** The work account's email must belong to a person who is enabled in Pulse.
  Somebody new gets no access either: see [33](33-waiting-for-access.md).
- [x] **Trusted organizations only.** Microsoft accounts count when their tenant is listed and their email domain is listed for
  that tenant. Guests, personal accounts and public email domains are refused.
- [x] **No takeover by email.** After the first sign-in the person is recognized by the provider's permanent id. A second work
  account with the same email is refused. Changing the person's email ends the connection.
- [x] **Same browser.** Only the browser that started can finish, so a link with somebody else's sign-in does nothing.
- [x] **Several organizations.** The person chooses, as with email and password. An `/o/:slug` address is remembered.
- [x] **Accessible.** Focus goes to the heading, problems are announced, and nothing depends on color.

## Technical notes
- `SsoFlow` explains each step: authorization code flow with PKCE and a nonce, `form_post`, and no server state in between.
- One callback address per environment, on the API's own host. The page to return to must be one of Pulse's own sites.
- The session is a normal organization sign-in session, 12 hours at most, with sign-in method `sso`.

## Out of scope
- Participants, and creating staff from a customer's directory.
- Signing out at the provider.
- An admin page for the settings: whoever can change them can sign in as anyone in the listed domains.
