# Story: Group link: one link, type your name, you are in

**Feature:** Easy participant login  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Built, off by default
**Requirements:** COR-001, COR-012, COR-018, NFR-001, NFR-004, NFR-009, XC-001, XC-004; **exception to COR-011**  ·  **Issue:** none yet
**Stack:** full stack  ·  **Review:** Tier-2 (new anonymous route, migration)  ·  **Priority:** Could  ·  **Effort:** L

> **This is an exception to COR-011, and it is not approved yet.** COR-011 says participant accounts are created by
> staff, never by the participant. Here a guest creates their own account, on an anonymous route, by typing a name.
> **Tom has to approve that.** Until he does, `Authentication:EasyLogin:GroupLinkEnabled` stays unset, and then the
> route refuses everyone and the staff panel does not appear. To drop the story, leave it off or revert it; nothing
> else depends on it.

## Context

On 12 January up to 50 people join a hands-on demo from their own phones and laptops. There is no roster in advance and
no training, and Pulse can email only 10 people an hour. Staff would have to type in everyone and get a personal link
to each of them during the meeting. Instead staff paste one link in the meeting chat; a guest opens it, types a name
and is in the feed.

**What keeps it bounded.** Staff must create the link (it is 128 random bits), it has a guest limit, it expires, staff
can close or replace it at any moment, and it admits people only while the exercise is staged, live or paused. A guest
is always a new, unverified citizen, never an existing persona or person.

## Acceptance Criteria

### Staff
- [x] **Given** a controller or planner on **Participants** and the feature switched on, **then** a **Group link** panel
      offers **Create group link**. No link exists until someone does. Evaluators and other exercises' staff get 403.
- [x] **Given** a link, **then** the panel shows the address with **Copy link**, a QR code (the card renderer), the
      state in words with its expiry in the exercise time zone, and "12 of 60 joined", re-read every 10 seconds.
- [x] **Given** a new limit from 1 to 200 (default 60), **then** it applies to the next join. A limit below the number
      already in removes nobody.
- [x] **Given** **Close link**, **then** nobody new gets in and people already in are unaffected; **Reopen link** makes
      the same address work again (and restarts the days if it had expired).
- [x] **Given** **Replace link**, **then** a new address works and the old one is dead. The count carries over: it is
      the exercise's number of guests, not the address's.
- [x] **Given** the exercise is still in build, or has ended, **then** the panel says the link does not work and why.
- [x] **Given** a guest, **then** they are on the roster like anyone else, marked **Joined by group link**, and staff
      can disable them or issue them a personal link. They are left out of the "with no link" count.

### Guest
- [x] **Given** the link on a phone, **then** there is one field and one button, and joining lands on the feed signed
      in for the day, with the same envelope and session as every other participant sign-in.
- [x] **Given** a name, **then** it is trimmed and must be 2 to 50 characters: letters and digits of any script, spaces
      and `. , ' - ( )`. Control, zero-width, bidi and other invisible characters, symbols and mixed Latin with
      Greek or Cyrillic are refused (the gap #899 records for staff names).
- [x] **Given** a name that matches a persona's name or handle (archived ones too), a participant, or a member of the
      exercise's staff, **then** "That name is taken. Try adding an initial." Case, accents, spaces and punctuation do
      not make a name different. The guest is never bound to what it matched.
- [x] **Given** a double tap, a refresh mid-join or a lost answer, **then** one account: the browser repeats the same
      random `joinKey`, and the server signs the same account in again for 15 minutes.
- [x] **Given** a refresh before joining, **then** the page still has the link and the typed name (this tab's
      `sessionStorage`, removed on joining).
- [x] **Given** a browser already signed in to this exercise, **then** it offers **Continue as <name>** and **Join as
      someone else**. A staff session gets a warning that joining signs it out.
- [x] **Given** a link that is closed, full, expired, not open yet or over, **then** the page says which and what to do.

### Cross-cutting
- [x] **Isolation (COR-001):** the exercise is only the host-resolved one. Another exercise's token is unknown here;
      names, keys and counts are per exercise; `ExerciseGroupLink` is `IExerciseScoped`.
- [x] **The limit holds under concurrent joins.** A join takes its place with one conditional `UPDATE` inside the
      transaction that creates the account.
- [x] **What a refusal reveals.** Wrong, replaced and other-exercise tokens are one bodyless 401. Only a token the
      exercise knows learns that the link is closed or full; whoever holds one was given it.
- [x] **Secrets (NFR-009):** the token is stored as a hash plus an encrypted copy for staff, travels in the POST body,
      leaves the address bar at once, and is in no log or event. `/join/*` already sends no-referrer and no-store.
- [x] **Rate limit:** its own per-address policy, 100 a minute by default, which is 50 people behind one office or VPN
      address with a retry each.
- [x] **Telemetry (XC-004):** `group.link.created`, `.replaced`, `.closed`, `.reopened`, `.limit_changed`,
      `participant.guest_joined`, and `login` with method `groupLink`. No name, token or key. A name the guest has to
      retype is not recorded.
- [x] **Two worlds, NFR-001:** the guest page is the join page's skin (no MUI, no COBRA), 16px text, 44px targets,
      labelled field, errors tied to it and announced. The panel is COBRA. No state is colour-only.

## Contract

| Route | Body | Answers |
|---|---|---|
| `POST /api/auth/guest` (anonymous) | `{ token, displayName, joinKey? }` | 200 the `/auth/login` envelope · 400 `name-invalid` with `detail` · 401 no body · 409 `name-taken`, `link-closed`, `link-full`, `link-expired`, `exercise-not-open`, `exercise-ended` · 429 |
| `GET /api/staff/group-link` | none | `{ enabled, joinLinksAvailable, exerciseBlock?, link? }` |
| `POST /api/staff/group-link` | none | the same; returns the existing link if there is one |
| `PUT /api/staff/group-link` | `{ open?, maxGuests? }` | the same · 400 · 404 no link |
| `POST /api/staff/group-link/replace` | none | the same · 404 no link |

With the feature off, `GET` answers `enabled: false`, the staff writes 404 and the guest route 401.

## Design decisions

* **30 days, not 7.** A link made while preparing must still work on the day; 7 days would have expired before
  12 January. `GroupLinkValidDays` changes it (1 to 90).
* **Guests get no personal link by default.** A link nobody asked for is one more secret, and staff can issue one.
* **`Account.GuestJoinKeyHash`** marks a guest and makes a repeated join safe; one nullable column does both.

## Known limits

* **A guest can only come back in the same browser, and only until midnight in the exercise time zone**, when every
  participant session ends. After that, or on a second device, or in the iPhone home-screen app, their name is taken.
  Staff issue them a personal link from the roster. Issuing ends their live session (story 03), so they need the new
  link on the first device too.
* **Disabling a guest does not stop them joining again** under another name while the link is open. Close or replace it.
* The count never goes down: a disabled guest still counts.
* Anyone with the link can join, and nothing checks that the name is theirs. The name rules stop copies of people
  already there, not an official-sounding new one.
* A wrong link is only discovered after typing a name: the page does not ask the server about the token first.

## Out of Scope

Choosing a role, agency or persona when joining. More than one link per exercise. Approving guests one by one. Letting a
guest move to another device without staff.

## Dependencies

02 (roster rules), 03 (token and key-ring helpers), 04 (QR), 08 (join page skin and headers), 10 (roster screen).

## Tests

`GuestDisplayNameTests`, `GroupLinkHttpTests`, `GroupLinkConcurrencyTests` (real SQL Server, snapshot isolation as in
Azure SQL); `GuestJoinPage.test.tsx`, `currentIdentity.test.ts`, `GroupLinkPanel.test.tsx`; the pinned pre-auth
allowlist, role matrix, route wiring, scope sweep and query-filter tests.
