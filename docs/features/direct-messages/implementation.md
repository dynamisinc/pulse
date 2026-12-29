# Implementation: Direct messages

> Backend, social frontend and staff console exist; DMs are new code on those seams. Participant DMs are
> private between two personas and observable by controllers and evaluators. Text only, 1:1.

## Flags for the orchestrator

- **EF migration: story 01 only** (`DirectMessages`). **Needs product-owner sign-off.** It creates every
  table and column the later stories use, so no second migration is planned.
- **Switch:** `DirectMessages:Enabled` (server configuration, default `false`; every DM route 404s when
  off). The participant UI hides itself on 404. No participant config endpoint or shell change.
- **Review tier:** 01 is isolation and security critical (human sign-off).

## Data model (story 01)

All three implement `IExerciseScoped`, so `PulseDbContext`'s central filter and write guard apply.

| Entity | Columns | Index |
|--------|---------|-------|
| `DmConversation` | Id, ExerciseId, PersonaLowId, PersonaHighId, LastSequence, CreatedScenarioTime, LastMessageWallClock | unique (ExerciseId, PersonaLowId, PersonaHighId) |
| `DmMessage` (`ISoftDeletable`) | Id, ExerciseId, ConversationId, SenderPersonaId, Sequence, Body, ClientMessageId, Origin, ActingHumanId, CreatedScenarioTime, CreatedWallClock, DeletedAt | unique (ConversationId, Sequence); unique (ConversationId, SenderPersonaId, ClientMessageId) |
| `DmReadState` | Id, ExerciseId, ConversationId, PersonaId, LastReadSequence | unique (ConversationId, PersonaId) |

The filter isolates exercises only. **Membership is a second check in code**, in one place
(`DmAccess`), used by every participant query.

## Contract (the seam)

| Route | Caller | Returns |
|-------|--------|---------|
| `GET /api/dms/conversations` | participant | `[{id, counterpart{personaId, handle, displayName, verified, avatarUrl}, lastMessage{preview, scenarioTime, fromSelf}, unreadCount}]` |
| `GET /api/dms/conversations/{id}/messages?before=&limit=` | member | `[{id, conversationId, sequence, senderPersonaId, fromSelf, body, scenarioTime}]` |
| `POST /api/dms/messages` `{recipientPersonaId, body, clientMessageId}` | participant | the message: `{id, conversationId, sequence, senderPersonaId, fromSelf, body, scenarioTime}`. A retry with the same `clientMessageId` returns the stored message; if that message was removed, 409 `{"reason":"message-removed"}` |
| `POST /api/dms/conversations/{id}/read` `{upToSequence}` | member | 204 |
| `GET /api/staff/dms/conversations?needsReply=&personaId=&before=&limit=` | controller, evaluator | `{items: [{id, personas: [{personaId, handle, displayName, verified, participantHeld}] (low, high), lastMessage{preview, senderPersonaId, origin, scenarioTime, wallClockTime}, needsReply}], nextBefore}`; newest first; `before` is the previous page's opaque `nextBefore` (a malformed one is 400 `{error}`); `limit` 1-100, default 50 (outside is 400). A conversation with no live message is not listed. "Held" = a live enrollment naming the persona, or a participant session carrying it that is not revoked and whose access OR refresh window is still open |
| `GET /api/staff/dms/conversations/{id}/messages?before=&limit=` | controller, evaluator | `[{id, conversationId, sequence, senderPersonaId, body, scenarioTime, origin, actingHumanId, wallClockTime}]`, oldest first within the page; `before` is a sequence (exclusive, at least 1); `limit` 1-100, default 50 (outside is 400). Unknown or another exercise's id is 404; a conversation with no live message is 200 `[]` |
| `POST /api/staff/dms/messages` `{senderPersonaId, recipientPersonaId, body, clientMessageId}` | controller | the message in the staff shape above. 409 `{"reason":"participant-held-persona"}` for a sender a participant holds (same "held" rule as the list). An unknown, another exercise's or an archived sender gets one byte-identical 400 (for an archived or since-held sender, an idempotent retry of a staff send replays instead) `{"error":"The sender persona is not in this exercise."}`; a bad recipient gets story 01's recipient 400 |

Participant DTOs are separate types from staff DTOs; never one DTO with nullable staff fields.

## Per-story tech notes

| Story | Approach | Key files (owns) | Exports |
|-------|----------|------------------|---------|
| 01 | Own slice with `AddDirectMessages()` / `MapDirectMessages()`. `IDmIdentityResolver` returns the session's persona set (today one, from `ICurrentSessionPersonaAccessor`, kind `participant`, exercise re-checked). One `DmMessageWriter` for all sends: sanitize, `IExerciseClock` scenario time, sequence, telemetry, one `SaveChanges` with a retry on sequence conflict. | `Features/DirectMessages/{DirectMessagesExtensions, DmEndpoints, DmAccess, DmIdentityResolver, DmMessageWriter, DmReadService, DmDtos, DmTelemetry, DmRateLimiterPolicy}.cs`; empty `Staff/StaffDmSendEndpoints.cs`, `Staff/StaffDmReadEndpoints.cs`; `Data/Entities/Dm*.cs`; migration | writer, access check, routes, staff mapping stubs |
| 02 | Fill the send stub. `EngineCockpitStaffAuthorizationFilter` + `ExerciseRoleFilter.ControllerOnly`; refuse a sender persona bound by `Enrollment.PersonaId`. | `Staff/StaffDmSendEndpoints.cs`, `Staff/StaffDmSendDtos.cs` | staff send route |
| 03 | Fill the read stub; paged queries; `needsReply` derived, not stored. | `Staff/StaffDmReadEndpoints.cs`, `Staff/StaffDmReadService.cs`, `Staff/StaffDmReadDtos.cs` | staff read routes |
| 04 | React Query polling; availability = the list query (404 off, 403 not eligible). Message button on profiles. Right rail hidden on `/messages`. | `features/social/messages/*` (not `DmDisclosure`); edits listed below | `useDmAvailability()`, unread count |
| 05 | COBRA two-column page. | `features/controller/directMessages/*`; `docs/guide/controller-guide.md` | `StaffDirectMessagesRoute` |
| 06 | Standalone skinned component and guide page. | `features/social/messages/DmDisclosure.{tsx,module.css,test.tsx}`; `docs/guide/ground-rules.md` | `<DmDisclosure />` |
| 07-10 | Later; see each story. | — | — |
| 11 | Soft-delete DM messages in the clear script, with manifest restore. | `scripts/uat/Clear-DemoContent.ps1` and `.Tests.ps1` | — |

## Shared-file edits (each a line or two)

| File | Story | Edit |
|------|-------|------|
| `Pulse.WebApi/Program.cs` | 01 | `AddDirectMessages()` and `MapDirectMessages()`. Orchestrator-owned. |
| `Data/PulseDbContext.cs`, model snapshot | 01 | three DbSets and their configuration (more than two lines, unavoidable) |
| `Telemetry/ServerOwnedTelemetryEventTypes.cs` | 01 | add `dm` |
| `ExerciseConfiguration/Lifecycle/ExerciseLifecycleGatingMiddleware.cs` | 01 | add `/api/dms` to the gated paths |
| `appsettings.json` | 01 | `DirectMessages:Enabled: false` |
| `Identity/RoleMatrix/ExerciseRoleFilter.cs` | 03 | controller-or-evaluator set |
| `social/layout/{SocialRoutes, socialNavigation}` | 04 | `/messages` route; `messages` reserved segment |
| `social/layout/{NavRail, BottomTabBar}`, `social/SocialChannel.tsx`, `social/pages/Profile.tsx` | 04 | nav item, badge, Message button, layout |
| `features/staff/staffRouteRegistry.tsx` | 05 | one entry |
| `core/config/offeredFeatures.ts` | 05 | hide `direct-messages` until sign-off |
| `App.tsx` | none | — |

## Reuse map

- Isolation: `Data/IExerciseScoped.cs`, `PulseDbContext` central filter and write guard, `ISoftDeletable`
- Identity: `Social/Follows/CurrentSessionPersonaAccessor.cs`; read-only refusal `DenyReadOnlySessions()`;
  attribution pattern of `Social/PostAttributionResolver.cs` (do not reuse its post-specific types)
- Text: `Social/PostSanitizer.cs`; FE `features/social/services/sanitize.ts`
- Scenario time: `IExerciseClock` as `PostIngestService` uses it; FE `core/clock`
- Telemetry: `TelemetryEvent` + `TelemetryEnvelopeRules`, as in `Channels/Alerts/AlertTelemetry.cs`.
  The frontend emits no `dm` event
- Pause: `.RefuseWhenWritesPaused()` (`ParticipantWriteGate`)
- Staff auth: `EngineCockpitStaffAuthorizationFilter`, `ExerciseRoleFilter`
- Participant UI: `social/theme/SocialBrandScope`, `ParticipantTooltip`, `Avatar`, `VerifiedMark`,
  `NewPostsPill` pattern, `notifications/unreadBadge.ts`, `usePhoneLayout`
- Staff UI: `@/theme/styledComponents`, `controller/access/useCanControl`,
  `controller/components/{PersonaPicker, PersonaContextPanel}`, `controller/identity`
- HTTP and mocks: `core/services/api.ts`, `core/config/mockData.ts`, `core/auth/mockSession.ts`
- Later push: `core/realtime/connection.ts`, `Features/Realtime/ExerciseRealtimeHub.cs`

## Wave Plan (DAG-ready)

| Story | Stack | Files it owns | Depends-on | Can-run-with | Wave | Effort |
|-------|-------|---------------|------------|--------------|------|--------|
| 01 Data + API | backend | `Features/DirectMessages/` core, entities, migration | migration sign-off | 06 | 1 | L |
| 06 Disclosure | frontend | `DmDisclosure.*`, `ground-rules.md` | wording approval | 01 | 1 | S |
| 02 Staff send | backend | `Staff/StaffDmSend*` | 01 | 03, 04, 11 | 2 | S |
| 03 Staff read | backend | `Staff/StaffDmRead*`, role set | 01 | 02, 04, 11 | 2 | M |
| 04 Participant UI | frontend | `social/messages/*`, social edits, participant guide | 01 contract, 06 | 02, 03, 11 | 2 | L |
| 11 Demo reset | scripts | `Clear-DemoContent*` | 01 | 02, 03, 04 | 2 | S |
| 05 Staff page | frontend | `controller/directMessages/*`, registry, flag line | 02, 03 | — | 3 | M |
| 07 Realtime | fullstack | hub, DM broadcaster, client subscription | 01, 04, 05 | 10 | Later | M |
| 08 Notifications | frontend | `social/notifications/*` | 04 | 07, 10 | Later | S |
| 09 Org identities | fullstack | identity resolver, switcher | identity-auth-roles/09, 04 | 10 | Later | M |
| 10 Takedown + export | fullstack | DM moderation and export files | 03, 05 | 08 | Later | M |

07 edits files 04 and 05 own, so it runs after them.

### Integration seam (orchestrator-owned)

| Seam | File(s) | Rule |
|------|---------|------|
| Composition root | `src/Pulse.WebApi/Program.cs` | Two lines from story 01, applied serially between waves. |
