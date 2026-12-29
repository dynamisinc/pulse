# Story: Server-authored takedown record (optional)

**Feature:** Evaluation timeline & replay foundation  ·  **Epic:** E10  ·  **Phase:** 4 (pulled forward; build only after 05 and 06, open decision 7)  ·  **Status:** Not Started
**Requirements:** EVL-001, COR-018, XC-004, CTL-025  ·  **Design decisions:** none  ·  **Issue:** —

## Context
A takedown stores only `Post.DeletedAt`. Who did it and why exist only in a log line and a
client-sent `steering_action`, which can be lost or forged. This adds a server-written
`post_taken_down` event so the timeline can name the person. It reverses the "no telemetry" choice
documented on `PostTakedownService` (DP-9, double-counting); update that remark.

## Acceptance Criteria
- [ ] Given a controller takes a post down, then exactly one `post_taken_down` event is committed
      atomically with `DeletedAt`, carrying acting staff user, category, post target, scenario time
      equal to `DeletedAt`, wall clock and exercise time zone; a repeat or losing race writes none
      (XC-004).
- [ ] Given any session posts `post_taken_down` to the telemetry endpoint, then it is refused
      (added to `ServerOwnedTelemetryEventTypes`).
- [ ] Given such an event, when the timeline is read, then the `takedown` row shows the acting
      human and category; an event is used only if its target and scenario time match the post's
      `DeletedAt`. Older takedowns keep a blank name.
- [ ] Isolation (XC-001): the event is stamped with the resolved exercise and another exercise's post
      id writes nothing and returns the existing not-found.
- [ ] Given participants, then `PostRemoved` and feed responses are unchanged: no actor or category
      reaches them (XC-002).

## Out of Scope
Backfill; removing the client `steering_action`.

## Technical Notes
Posts hidden by a content retraction go through the same service (`IPairedPostTakedown`, category
`other`, staff id may be null), so they get the event too.

The takedown is an `ExecuteUpdate`, not a `SaveChanges`, so "atomically" needs an explicit
transaction around both (mind the SQL retry execution strategy). Touches the shared server-owned
telemetry list. Check that no existing count of takedowns would now include both events.

**Files owned:** `Features/Social/Moderation/PostTakedownService.cs`;
shared: `Telemetry/ServerOwnedTelemetryEventTypes.cs`, `Features/Evaluation/**` and their tests.

## Dependencies
Story 05.

## Tests
- Integration (SQL Server): one event per takedown, none on repeat or race, rollback leaves neither.
- Integration: HTTP refusal of the type; timeline row shows the name; cross-exercise 404.
