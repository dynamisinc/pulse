# PLATFORM-ADMIN — the Dynamis platform scope above organizations

**Status:** **DECIDED (Tier-2, Tom, 2026-12-16): all §13 decisions D1–D14 accepted as recommended.** Merge of the design PR waits for Tom's go-ahead. Nothing here is built. · **Date:** 2026-12-16 · **Issue:** #896
**Amends:** [`ADMIN-IDENTITY-MODEL.md`](ADMIN-IDENTITY-MODEL.md) §1.2 (session kinds), §7 (route families,
provisioning) and §8.2 (role matrix). That doc links here; where the two disagree, this doc wins for the
platform scope only.
**Decision being implemented:** Tom, 2026-12-15, #896 option 2: a new Dynamis-staff role above organizations,
so organizations are created and managed from a screen instead of the bootstrap-secret ops route. The ops
routes stay as break-glass.
**Stories:** [`docs/features/platform-admin/`](../features/platform-admin/feature.md).
**Reviews folded:** the `code-review` agent, a Sonnet cold review, and the Sonnet re-reviews of the folds, all 2026-12-16 (§12).
**Decisions:** §13 (all accepted, Tom, 2026-12-16).

> **How to read this.** §1 says what exists today. §2 to §10 each make a decision and give the reason.
> §11 is the threat model and §12 the review record. §13 lists what Tom still has to decide, each with a
> recommendation. Tom accepted every recommendation on 2026-12-16, so the text, which was written assuming
> them, stands as decided.

---

## 0. The rule in one paragraph

A **platform admin** is a Dynamis employee who administers the *set of customer organizations*: lists them,
creates one with its first org admin, re-issues that first admin's invite while the organization has never
been used, and disables or re-enables an organization. **The role grants nothing inside an organization.** A
platform admin cannot read or change an organization's people directory (beyond the list of its org admins),
its exercises, or anything inside an exercise, and cannot become an org admin or enroll in an exercise through
the platform role. If Dynamis staff need to help a customer inside their organization, the customer's org
admin invites them as an ordinary `Person` in that organization (§6.3). The platform role is a separate
identity, a separate session kind, a separate host and a separate route family. **Every existing guard is
made to refuse the new kind explicitly (§2.3)**; none is trusted to refuse it by accident.

---

## 1. Where we start (current code, mapped 2026-12-16)

| Concern | Today | Ref |
|---|---|---|
| Creating an organization | `POST /api/ops/organizations {name, adminEmail, adminDisplayName?}`, pre-auth, gated by `X-Bootstrap-Secret` (constant-time, fail closed, bare 404 on a wrong or unset secret), 10/min per-IP limiter, `no-store`. One transaction: `Organization` + slug, first org-admin `Person` (no password) + `StaffUser` facet, 7-day invite token. | `Features/Ops/Organizations/OpsOrganizationService.cs`, #844 |
| Re-issuing an admin invite | `POST /api/ops/organizations/{slug}/admin-invite {adminEmail}`, same gate. Matches **any** org admin of that org with that email who has no password and a Pulse-local subject (not only the provisioned first admin). Refuses `already-active` and `person-disabled`. | `OpsOrganizationService.cs:332-365`, #847 |
| Invite link delivery | CR-001: while no mailer is configured the link comes back in the response; once one is, it is emailed only. Staff email through ACS is #895. UAT has no mailer today. | `CredentialTokenService.cs`, #895 |
| Default-deny | The authorization fallback policy is `RequireAuthenticatedUser()` only: **any** live session passes it, whatever its kind; each handler's own checks do the rest. | `SessionAuthorizationExtensions.cs:74` |
| Session standing | `SessionHolderStanding.HolderPermits` treats `ExerciseId == null` as org scope and **refuses** a session with no person holder. `SessionDto` projects `scope: 'org'` for any null exercise; `SessionIssuer.WorldOf` maps every non-staff kind to `participant`. | `SessionHolderStanding.cs:94-116`, `SessionDto.cs:102`, `SessionIssuer.cs:237` |
| Realtime | `ExerciseRealtimeHub` sends a `staff` principal down the session branch and **every other principal** down the host-resolved participant branch. | `ExerciseRealtimeHub.cs:180-195` |
| Hosts | Exercise resolution is by `Request.Host`. Forwarded headers honour only `X-Forwarded-For`/`-Proto` (not `-Host`). Exercise hostnames are chosen by planners and org admins; no host is reserved. | `ExerciseResolutionMiddleware.cs:65`, `PulseForwardedHeadersExtensions.cs:166`, `ExerciseCreationService.cs:127` |
| Audit | `OrgAuditEvent` (`IOrganizationScoped`). The ops create writes `org.organization.created` and `org.invite.issued` with **no actor**. | `Data/Entities/OrgAuditEvent.cs` |
| Organization state | `Organization` has `Id`, `Name`, `Slug`, `CreatedAt`. **No disabled state.** | `Data/Entities/Organization.cs` |
| Identity providers | Pulse password (default) and the Dynamis config allowlist (break-glass). **No SSO, no OIDC library, no MFA.** | `Features/Identity/Providers/` |
| Other ops routes | `seed-engine-content` and `bind-participant-persona` use the same bootstrap secret, write **inside** a customer exercise, and have **no production gate** (only the org-admin seeder has one). | `Features/Ops/EngineContentSeed/`, `Features/Ops/Bootstrap/ParticipantPersonaBindingService.cs`, `OrgAdminSeedGate.cs` |
| Hosting | Split origin on UAT. Same-origin is #322; the staff console host is #836. Neither has shipped. | #322, #836 |

---

## 2. The platform scope and role

### Decision 2.1 — a third tier above the organization, with its own principal

```
Platform (Dynamis)                          ← NEW: no row; it is the deployment
  └── PlatformAdmin*  (NEW table; NOT IOrganizationOwned, NOT IExerciseScoped)
Organization (customer tenant)              ← unchanged; gains DisabledAt (§6.4)
  └── Person ── OrgRole? ── Enrollment* ── Account?     ← unchanged
        └── Exercise ── (everything IExerciseScoped)    ← unchanged
```

- **`PlatformAdmin` is not a `Person`.** Own table, no organization, no `StaffUser` facet, no `Enrollment`, no
  `OrgRole`, no password. Columns: `Id`, `EntraTenantId`, `EntraObjectId` (**unique together**),
  `DisplayName`, `Email` (display only; never a lookup key), `CreatedAt`, `LastSignInAt?`, `DisabledAt?`,
  `DisabledByKind?`, `DisabledByPlatformAdminId?`, `DisabledReason?`.
- **Why not `Person.OrgRole = "platformAdmin"` in a "Dynamis" org?** Every guard since A1 treats `Person` as an
  org-owned resolution root. A platform admin row inside an org would be found by slugless sign-in, appear in
  that org's directory, and could be enrolled by that org's admin. A separate table rules all of that out.

### Decision 2.2 — a new session kind, `platform`

| Session kind | Minted from | `ExerciseId` | `PersonId` | `PlatformAdminId` (NEW) | Role | Host binding |
|---|---|---|---|---|---|---|
| `participant` | `Account` | host's exercise | when person-linked | null | `Enrollment.Role` | host exercise (as today) |
| `readonly` | view-only code | host's exercise | null | null | `participant` | host exercise (as today) |
| `staff` (exercise) | `Person` + staff `Enrollment` | selected exercise | set | null | `Enrollment.Role` | none (as today) |
| `staff` (org) | `Person` with `OrgRole` | null | set | null | `orgAdmin` | none (as today) |
| **`platform`** | **Entra ID token for a live `PlatformAdmin` (§4)** | **null** | **null** | **set** | **`platformAdmin`** | **the platform host only (§5.2)** |

- `Session.PlatformAdminId` is a new nullable FK. A check constraint enforces the shape: `Kind = 'platform'` ⇔
  `PlatformAdminId IS NOT NULL`, and a platform row has null `ExerciseId`, `PersonId`, `StaffUserId`,
  `AccountId`, `PersonaId` and `RefreshTokenHash`. `PrincipalId` and `ActingHumanId` are
  `platform|{PlatformAdmin.Id:N}`, a prefix no person or account id can take, so attribution can never confuse
  a platform admin with a person.
- **`platformAdmin` is neither an `ExerciseRole` nor an `OrgRole`.** The frozen `SessionDto` union gains a third
  arm: `{ world: 'platform', scope: 'platform', role: 'platformAdmin' }` (§9).
- **60-minute absolute lifetime, no refresh token, one live session per admin.** Renewal is a new exchange with
  a fresh Entra token (§4). A successful exchange revokes that admin's earlier platform sessions; a filtered
  unique index on `Sessions(PlatformAdminId) WHERE PlatformAdminId IS NOT NULL AND RevokedAt IS NULL` makes "one"
  a database guarantee, so two racing exchanges cannot both leave a live session. (The `IS NOT NULL` term matters:
  SQL Server treats NULLs as equal in a unique index, so without it every customer session would collide.) The
  revoke runs before the insert in the same transaction and stamps **every** unrevoked platform row of that
  admin, expired ones included (natural expiry does not set `RevokedAt`);
  the losing racer's unique violation maps to `409 platform-session-conflict` (its `uti` consumption rolls back,
  so the client simply retries).
- **No path between scopes.** No route switches a platform session into org or exercise scope, and no customer
  session can become a platform session. Changing scope means a separate sign-in on a separate host.

### Decision 2.3 — every existing guard refuses the new kind explicitly

The reviews showed that today's guards would **not** refuse a platform session by accident; some would
mislabel it, and one would put it in a live exercise group (§12, CR-001, H-1). So the new kind is designed in
as **closed by default**, in these places:

1. **Fallback and default authorization policies.** Both become `RequireAuthenticatedUser()` **plus** the
   session-kind claim in `{staff, participant, readonly}` (the default policy too, so a future bare
   `RequireAuthorization()` or `[Authorize]` is covered). A new kind therefore fails closed on every endpoint,
   controller and hub that does not opt in. Two named policies opt in: **`PlatformSession`** (kind `platform`
   only) on the `/api/platform` route group, and **`AnySessionKind`** (all four kinds) on `GET /api/session`.
   `POST /api/auth/logout` **stays anonymous** (`AllowAnonymousPreAuth`, as today, so an expired token can still
   log out idempotently); it revokes whatever token it is given, from any host, which is harmless. A
   **route-table test** asserts every mapped endpoint uses the fallback, names a policy on the allow-list, or is
   on `PreAuthAllowlist`.
   **`GET /api/session` reads the raw token through `SessionService.GetCurrentAsync`**, which has its own
   `HolderPermits` call and no host binding; story 01 updates that path too (kind branch, and a platform token on
   a non-platform host → 401).
2. **Session standing (`SessionHolderStanding`).** `HolderPermits` branches on `Kind` **first**. The `platform`
   branch reads `PlatformAdmin.DisabledAt` **in the same statement as the session row** (the #839 pattern), so
   the kill switch applies on every authenticated request, everywhere. The `staff` and `participant`/`readonly`
   branches gain the organization's `DisabledAt` in the same statement (§6.4). No branch derives "org scope"
   from `ExerciseId is null` without also checking `Kind == "staff"`; a test enforces it.
3. **Exhaustive projections.** `SessionIssuer.WorldOf` and `SessionDto`'s `scope` projection become exhaustive
   switches over `Kind` that throw on an unknown kind (a 500 in tests, never a mislabelled session).
4. **Realtime hub.** Kinds are allow-listed: `staff` → the session branch; `participant` and `readonly` → the
   host branch; **no principal** → the host branch, as today; any other non-null kind → `Context.Abort()`.
5. **Reserved hosts.** Exercise hostname validation refuses `PlatformConsole:Host` and `StaffConsole:Host` (and
   their parent-domain forms); `HostExerciseResolver` resolves **nothing** for those hosts whatever the
   database holds; startup fails if an existing exercise already uses one.
6. **Frontend resolvers.** The staff and participant session resolvers reject a platform session.

### Decision 2.4 — who holds it

Dynamis employees whose job is customer onboarding, offboarding and support administration (two to five
people). Not engineers by default; an engineer who needs it for an incident gets it through the same
just-in-time path (§3.1, D3).

---

## 3. Provisioning and revocation

### Decision 3.1 — the grant lives in Entra; Pulse keeps a mirror and a local kill switch

- **Source of truth:** an Entra **app role** `Pulse.PlatformAdmin` on a single-tenant API app registration in
  the Dynamis tenant (one per environment), with `allowedMemberTypes: ["User"]` (no service principals) and
  **"assignment required"** on. Dynamis IT assigns the role to a security group, ideally PIM-eligible (D3).
- **Pulse mirror:** the first successful exchange creates the `PlatformAdmin` row keyed on `(tid, oid)` and
  writes **`platform.admin.created`**, which alerts (§8.3): a role granted by a compromised Entra admin shows up
  the moment it is used. Later exchanges update `DisplayName`, `Email`, `LastSignInAt`.
- **Why Entra:** offboarding already happens there, and MFA, conditional access and PIM come with it. Pulse has
  no MFA to reuse.

### Decision 3.2 — bootstrap

The first platform admin is whoever Dynamis IT assigns the role to. Until the Entra configuration is set,
**every platform route is a bare 404** and the ops routes keep working.

### Decision 3.3 — revocation, three levels

| Level | Who | Effect | Latency |
|---|---|---|---|
| **Entra** (normal) | Dynamis IT removes the role or disables the user | the next exchange is refused | ≤ 60 min after the last exchange (the session's lifetime). The exchange accepts only a freshly issued token (§4.1), so there is no extra window |
| **Pulse kill switch** | another platform admin (`POST /api/platform/admins/{id}/disable {reason}`), or ops (§8.1) | sets `DisabledAt`, revokes the admin's sessions, voids the unused invites they issued (§6.1); every later request by that admin fails the standing check (§2.3) | immediate for every new request; a request already past the check completes |
| **Break-glass** | ops (§8.1) | revoke every platform session; disable an admin by `(tid, oid)`, **including one who has never signed in** (a disabled stub row is created) | immediate |

- A platform admin cannot disable themselves (409 `cannot-disable-self`), so at least one enabled admin (the
  actor) always remains; at most **1 admin disable per actor per rolling hour** (429), counted atomically, with
  step-up. Under the update lock the service **re-reads the actor's own `DisabledAt`** and refuses with
  `409 actor-disabled` if it is set, so two admins disabling each other at once leave exactly one enabled. In a
  two-person team either admin can therefore cut off the other, which is the point of the kill switch; the price is that a compromised admin can cut off the honest one, and recovery is ops (D13, T20). Ops
  can do all of these. Every `platform.admin.disabled`
  pages the Dynamis ops group (§8.3); the response to an unexpected one is the ops re-enable in the runbook
  (story 09) and, if a takeover is suspected, ops disabling the actor.
- Re-enable: another platform admin with step-up (§10.2), or ops. Sessions are not restored.
- **Granting is never done in Pulse.** No route creates a platform admin (other than ops' disabled stub).

---

## 4. Sign-in

### Decision 4.1 — Entra ID (OIDC, authorization code + PKCE), exchanged for a Pulse session

1. The platform SPA signs the user in with MSAL (`@azure/msal-browser`, `cacheLocation: 'sessionStorage'`),
   authorization code + PKCE, for the scope `api://<platform-api>/platform.access`.
2. The SPA calls **`POST /api/auth/platform/exchange`** with that access token, obtained with
   `acquireTokenSilent({ forceRefresh: true })` (or interactively), so it is always freshly issued.
3. The API validates the token itself:
   - **signature**: RS256 only, keys from the tenant's OIDC metadata (cached; refreshed on an unknown `kid` at
     most once per 5 minutes);
   - **issuer**: `ver == "2.0"`, `iss` and `tid` equal the configured Dynamis tenant;
   - **audience and client**: `aud` = the platform API app id; `azp` = the platform SPA client id;
     `scp` contains `platform.access` (a delegated user token; `idtyp == "app"` or a missing `scp` is refused);
   - **member, not guest**: the optional claim `acct == 0`, configured in story 13 (a guest or B2B user is refused);
   - **role**: `roles` contains `Pulse.PlatformAdmin`;
   - **MFA**: `acrs` contains the configured MFA **authentication context** (primary check; conditional access
     enforces MFA, phishing-resistant if available, and a sign-in frequency of 8 hours for that context). A token
     without it is refused, so a conditional-access gap fails closed in Pulse;
   - **freshness**: `exp`/`nbf` with 2 minutes' skew, and `iat` within the last 5 minutes;
   - **single use**: the token's `uti` (unique token id) is inserted into **`ConsumedEntraTokens`** (`Uti` unique,
     `ExpiresAt` = the token's `exp` plus skew, purged only after that) in the same transaction that mints the
     session; a duplicate insert refuses the exchange, and a token with no `uti` is refused. A database table, not
     memory, so a restart or a second instance cannot replay it.
4. Upsert the `PlatformAdmin` mirror (§3.1); if disabled → refused.
5. Revoke the admin's earlier platform sessions, mint a new one (§2.2), return `{token, expiresAt}` with
   `no-store`. The Entra token is **not stored** and is never logged.

Every refusal returns the same `401 {"error":"platform-sign-in-refused"}`. The reason goes to the application
log (aggregated per source, §8.2), not the database, because this route is pre-authentication. The route is on
`PreAuthAllowlist`, host-bound (§5.2) and limited per IP (10/min).

**Why exchange rather than accept Entra tokens on every request:** every other Pulse route authorizes from a
revocable `Session` row with the role read from the row. Keeping that keeps the kill switch, revoke-all and
the standing check (§2.3) uniform.

### Decision 4.2 — the backend dependency

`Microsoft.IdentityModel.Protocols.OpenIdConnect` + `Microsoft.IdentityModel.JsonWebTokens`, called from the
exchange service. **No authentication scheme is registered**, so no other route can accept an Entra token.

### Decision 4.3 — sign-out

`POST /api/auth/logout` revokes the platform session (backend test in story 02). The SPA also clears MSAL's
local cache; it does not sign the user out of Entra globally.

---

## 5. Hosting

### Decision 5.1 — a separate origin: `platform.<platform-domain>`

The console is served on its own host, config `PlatformConsole:Host` (UAT name agreed with #836's). Not a path
on the staff console host (D5): on a separate origin, a script injected into an org console cannot read a
platform token from `sessionStorage`, and the CSP can be much stricter because the console renders almost no
customer content. It is a custom domain on the same Static Web App, with #322's linked `/api` backend.

### Decision 5.2 — the host is a binding, enforced in both directions

- **The API must see the real host, safely.** Forwarded headers today honour only `X-Forwarded-For`/`-Proto`.
  `X-Forwarded-Host` may be trusted **only** from a path a direct caller cannot reach, and the trust root must
  be a named, verified mechanism, not an assumed IP list (SWA linked backends publish none). Story 13 verifies
  on UAT, in this order of preference: (1) the SWA linked backend's own restriction of the App Service to calls
  from that static web app, if it gives the API an unforgeable signal; (2) Azure Front Door in front of both,
  with an App Service access restriction on the `AzureFrontDoor.Backend` service tag **plus** validation of
  `X-Azure-FDID` against this Front Door's id; (3) a private endpoint. The framework's forwarded-headers middleware
  trusts only by peer address, so story 03 adds a small **custom host middleware**, placed right after
  `UsePulseForwardedHeaders` (client address first) and before `UseCors`, exercise resolution, the platform-host
  middleware and session authentication. It applies to **every** host, because behind the SWA linked backend
  customer exercise hosts arrive the same way: when the verified signal is present it copies `X-Forwarded-Host`
  into `Request.Host`; when it is absent or wrong it **deletes** `X-Forwarded-Host`, so nothing downstream ever
  sees it. That makes `X-Forwarded-Host` a COR-001 scope input **only** behind the verified signal; the
  TrustedProxy slice's comment saying it is never honoured is updated with it, and a test shows customer exercise
  resolution is unchanged apart from where the host comes from. This matters only after #322: today the API is
  split-origin and no signal exists, so the middleware just strips the header. If no signal can be verified,
  customer hosts keep today's `Request.Host` behaviour and only the platform stays off. (`AllowedHosts` stays `*`: exercise hostnames are
  database-driven, so a static list would break every customer host.) **Fail closed at startup:** if
  `PlatformConsole:Host` is set and no trust signal is configured, the platform routes are forced to 404 and a
  startup error is logged; a test covers it (D12).
- **Platform routes answer only on the platform host,** and to anything but a live `platform` session they
  answer **exactly like an unmapped route** (bare 404). This is decided in a small middleware for the
  `/api/platform` and `/api/auth/platform` prefixes that runs **before** `UseAuthorization`, so the default-deny
  401 never reveals that the family exists. A test compares `/api/platform/organizations` and `/api/nonexistent`
  for anonymous, participant, staff and org-admin callers.
- **A platform session is valid only on the platform host.** `SessionAuthenticationMiddleware` treats a
  `platform` session on any other host as no session.
- **The platform host serves nothing else, by an allow-list.** Staff sessions are not host-bound today, so
  without one a staff bearer sent to the platform host would reach `/api/org/*`. A middleware therefore answers
  every request on `PlatformConsole:Host` with the bare 404 unless its path is `/api/platform/*`,
  `/api/auth/platform/exchange`, `/api/platform-config`, `GET /api/session` or `POST /api/auth/logout`. No
  exercise resolves there either (§2.3 item 5).
- **CORS:** none. The platform console works only after #322 (same origin), because before it the API never
  sees the platform host and every platform route is a 404. No CORS rule is added for the platform origin.
- **Middleware order:** `UsePulseForwardedHeaders` → trusted-host middleware → `UseCors` → **platform-host path
  allow-list** (with its own per-IP limiter, since `UseRateLimiter` runs after authorization) → exercise
  resolution (skipped on the platform host) → session authentication → `UseOrganizationResolution` (a no-op for
  a `platform` principal: it resolves only staff, so the tenant stays unset) → platform pre-authorization 404 →
  `UseAuthorization` → `UseExerciseLifecycleGating` (a no-op with no exercise scope) → `UseRateLimiter`; the
  existing middleware keep the order `Program.cs` has today (the gate deliberately sits before the limiter).
  Story 03's pipeline test pins the order and the two no-ops. The platform-host limiter allows 120 requests a
  minute per IP by default (configurable, `PlatformConsole:HostRateLimitPerMinute`) across the platform host
  (the exchange keeps its own 10/min); its 429 is answered before authentication and carries no body. (With no CORS for the platform origin
  there is no preflight to let through.)
- **Ordering.** The API stories are inert until `PlatformConsole:Host` is set; the console deploys only after
  #322 and the forwarded-host work.

---

## 6. What a platform admin can see and do

### Decision 6.1 — the capability list (and nothing else)

| # | Capability | Route | Notes |
|---|---|---|---|
| P1 | Who am I | `GET /api/platform/me` | display name, email, session expiry |
| P2 | List organizations | `GET /api/platform/organizations?search=&status=&page=` | name, slug, created, status, counts (§6.2) |
| P3 | Organization detail | `GET /api/platform/organizations/{slug}` | P2's fields + org admins (§6.2) + the last 20 platform actions on it |
| P4 | Create organization + first-admin invite | `POST /api/platform/organizations {name, adminEmail, adminDisplayName?}` | the same service as the ops route (§8.1); `inviteUrl` only while no mailer is configured (CR-001) |
| P5 | Re-issue the first admin's invite | `POST /api/platform/organizations/{slug}/admin-invite {adminEmail}` | **only while the organization has never been used** (below) |
| P6 | Disable an organization | `POST /api/platform/organizations/{slug}/disable {reason, confirmSlug}` | §6.4; step-up (§10.2) |
| P7 | Re-enable an organization | `POST /api/platform/organizations/{slug}/enable {reason}` | §6.4; step-up; refused if ops disabled it |
| P8 | Platform admins | `GET /api/platform/admins`, `POST …/{id}/disable {reason}`, `POST …/{id}/enable {reason}` | §3.3; step-up on both writes |
| P9 | Platform audit | `GET /api/platform/audit?org=&kind=&actor=&from=&to=` | §8; read-only |

**P5 is restricted to an unused organization (closes the take-over path, H-2).** Today's re-issue matches any
never-activated org admin, including one the customer's own admin invited last week, and while no mailer is
configured it returns the new link to the caller. P5 therefore succeeds only when the organization is
**unused**: it owns **no exercise** in any state, and **no `Person` in it is active** (has a password or a
non-Pulse subject). An organization with no exercises holds no exercise content, so a link that reaches the
wrong hands there exposes nothing but an empty tenant. The email must also name an org admin of it. Otherwise it returns `409 organization-in-use`, and the customer
re-invites through their own People page. The rule lives in the shared service, so **the ops route gets it
too** (D11). P4 and P5 on a disabled organization → `409 organization-disabled`.

**Invite authority.** A platform-issued invite records `CredentialToken.IssuedByPlatformAdminId` (new nullable
column; `IssuedByPersonId` stays null). Disabling that platform admin voids their unused invites in the same
transaction, as a person's reset links die with their authority (#858).

**Reasons.** Every `reason` is required, 1–500 characters, control characters stripped, stored and rendered as
plain text (NFR-004), because it appears in the customer's own audit view (§8.2).

All platform routes are `/api/platform/*`, platform-host-only, `PlatformSession`-policy only, `no-store`, and
rate-limited per **`PlatformAdminId`** (60/min reads, 10/min writes), so a re-exchange does not reset the limit.

### Decision 6.2 — what the reads disclose

- **Counts, never names, for anything inside an organization:** people, org admins, and exercises by lifecycle
  state. No exercise name, hostname, id or setting (an internal name can leak a scenario, #376).
- **Org admins only:** display name, email, status (`invited`, `active`, `disabled`), last sign-in time. Other
  people are counted, not listed.
- **No other sign-in or session details of customer users.**

### Decision 6.3 — what it must never do

Refused by construction (no route) **and** proved by a test (§7.3):
- read anything `IExerciseScoped`, or any exercise's name, hostname or settings;
- act inside an exercise (lifecycle, enrollments, roster, content, engine) — the only exception is ops' `force`
  disable (§8.1), which pauses as a system actor;
- read or change the people directory beyond P3's list; create, edit, disable, delete or reset any `Person`;
  grant or revoke `OrgRole`;
- add an org admin to an existing organization, or invite any address other than an org admin of an unused
  organization (P5, D2);
- sign in as, impersonate, or mint a session for any customer user;
- change a slug or delete an organization (D6); grant the platform role.

**Support access is by invitation, and it is a weaker identity.** When a customer wants hands-on help, their
org admin invites the Dynamis person as an ordinary `Person`, and removes them afterwards. That person signs in
with a Pulse password, **without MFA** until org-admin TOTP ships (ADMIN-IDENTITY-MODEL §3.2). Dynamis policy
(story 13's runbook): use a Dynamis email address, a unique password from the company password manager, and ask
the customer to remove the access when the job is done.

### Decision 6.4 — disabling an organization

**Columns:** `Organizations.DisabledAt?`, `DisabledReason?`, `DisabledByKind?` (`platformAdmin` | `opsSecret`),
`DisabledByPlatformAdminId?`.

**The primary control is a per-request check, not a sweep (H-3).** The session standing statement (§2.3 item 2)
joins the session to its organization (staff: the person's org; participant and read-only: the exercise's org)
and refuses it when that organization is disabled. So the moment `DisabledAt` commits, **every** existing
session of the organization stops working on its next request, whichever path minted it, and no sign-in race
can leave one alive. `ISessionIssuer` also refuses to mint for a disabled organization, as the single choke
point for every sign-in path (password, slugless and `choose`, org scope, active-exercise switch, personal
link, day word, view-only code, invite and reset redemption). The in-transaction revoke and the SignalR abort
remain as cleanup. No sign-in path takes an organization lock.

**Precondition (D4), without a race.** Disable takes an update lock on the `Organization` row, then counts
exercises in `live` or `paused`; any → `409 organization-has-active-exercise {count}`. Every lifecycle transition
**into** `live` takes the same update lock and refuses with `409 organization-disabled` when the organization
is disabled. Transitions are rare, so the lock serializes nothing that matters. Exercises in `staged` do not
block a disable; they cannot be started afterwards.

**Effects, in one transaction:** stamp the columns; revoke every live session of the organization; write the
platform and org audit events. After commit, abort those sessions' SignalR connections. Under scale-out the
connection registry is per instance, which is the existing revocation limitation; #860 (re-check open hub
connections) covers it for this case too.

**While disabled, fail closed everywhere:**
- every authenticated request of the organization's sessions → treated as no session (the standing check);
- every sign-in on any path above → the uniform 401; slugless staff sign-in drops the organization before
  verification, so the response equals "no such person there"; existing `LoginChoiceCandidate` rows for it are
  ignored;
- invite and reset redemption → the generic invalid-link response (tokens kept, still expiring on schedule);
  forgot-password → 202, nothing sent; outbound mail jobs skip the organization;
- `GET /api/exercise-context` on its exercise hosts → the bare 404 of an unknown host (XC-002);
- media and export routes need a session, so the standing check covers them;
- the engine, reaction loop and scheduled jobs check organization standing **on every tick**, not only at
  rehydrate.

**Re-enable** (P7, step-up): clears the columns, audited. **A console re-enable is refused when ops disabled the
organization** (`409 disabled-by-ops`): an abuse or legal suspension is lifted only through break-glass.
Sessions are not restored. **Data is kept**; deletion and export are out of scope (D6).

**Abuse cap:** at most 5 organization disables per platform admin per rolling hour (429), counted atomically.

---

## 7. Isolation

### Decision 7.1 — the gate

1. The pre-authorization middleware (§5.2): wrong host or no live `platform` session → the bare 404.
2. The `PlatformSession` policy on the route group (§2.3 item 1).
3. `PlatformAdminAuthorizationFilter`: re-reads the caller through `PlatformCallerContext` (session row only,
   memoized per request); services re-check it, so a route missing the filter is still refused.

The standing check (§2.3 item 2) has already refused a disabled admin before any of this runs.

### Decision 7.2 — the data boundary in code

- **`Features/Platform/*` is the only code that runs under a platform session.** Its cross-tenant reads use
  explicit `InOrganization(orgId)` with a new sweep exemption, **`org-scope-exempt(PlatformScope)`**, allowed
  only under `Features/Platform/`.
- **Architecture test:** no type in `Features/Platform/` references an `IExerciseScoped` entity, `Persona`,
  `Account`, `Enrollment`, `Post`, `MediaAsset`, `TelemetryEvent`, or a `DbSet` of any of them, or an
  `IOrganizationScoped` type other than `OrgAuditEvent`. **`Exercise`, `Person`, `StaffUser` and
  `CredentialToken` are allowed in exactly one named read model, `PlatformOrganizationReadModel`** (the counts,
  the org-admin list and the P5 "unused" check), and nowhere else in `Features/Platform/`. That read model
  projects only aggregates and org admins' name, email, status and last sign-in, never a hash, token or
  credential column, and never materializes an entity (tested). Its `org-scope-exempt(PlatformScope)` reads are
  the only org-filter bypass in the platform tier. The test reflects over the assembly, so new entities are
  covered automatically.
- **Projection DTOs only**, each with a field allow-list test.
- **Writing `OrgAuditEvent` with no org context:** the org write-guard needs a resolved tenant, which a platform
  request does not have. `PlatformAuditWriter` sets the target organization explicitly through a narrow,
  named write-guard exemption (`PlatformAuditTarget`), tested so it cannot write any other org-scoped type.

### Decision 7.3 — the role matrix gains a column

| Capability | **platformAdmin** | orgAdmin | planner | controller | evaluator | participant / pio | readonly |
|---|---|---|---|---|---|---|---|
| P1–P9 (`/api/platform/*`) | ✅ | 404 | 404 | 404 | 404 | 404 | 404 |
| `POST /api/auth/platform/exchange` | ✅ (Entra token) | 404 off the platform host; 401 on it | ← | ← | ← | ← | ← |
| Every existing row of §8.2 (org, staff, exercise, participant routes, hub) | **refused by the fallback policy (403) or 404 off-host** | as today | as today | as today | as today | as today | as today |
| `GET /api/session`, `POST /api/auth/logout` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `GET /api/staff/assignments`, `POST /api/staff/active-exercise` | — | ✅ | ✅ | ✅ | ✅ | — | — |
| `/api/me/*` (where it exists) | — (no person) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |

Plus explicit tests: a platform session on every non-platform route and the hub, on the platform host and on a
customer host; every other kind on every platform route; a person whose email equals a platform admin's; the
reserved-host refusal; P3 foreign-org; the DTO allow-lists; and the route-table policy test.

---

## 8. Audit and the ops routes

### Decision 8.1 — the ops routes stay, as break-glass, and share the services

- `POST /api/ops/organizations` and `…/{slug}/admin-invite` stay. Their logic moves into
  `OrganizationProvisioningService`, which takes an `Actor` (`OpsSecret` or `PlatformAdmin(id)`). Both families
  are thin callers, so the rules cannot drift; the P5 "unused organization" rule therefore applies to ops too
  (D11).
- **New break-glass routes**, gated by a **separate secret**, `Authentication:BreakGlass:Secret` (D9), and each
  requiring a `ticket` field (an out-of-band incident or ticket id, stored in the audit):
  - `POST /api/ops/platform-sessions/revoke-all`;
  - `POST /api/ops/platform-admins/{tid}/{oid}/disable {reason, ticket}` and `…/enable` — creates a disabled
    stub when the admin has never signed in; may disable the last admin;
  - `POST /api/ops/organizations/{slug}/disable {reason, confirmSlug, ticket, force?}` and `…/enable`. `force`
    is accepted **only here**: it first pauses each live exercise as a **system** actor (normal lifecycle
    telemetry, `reason: org-disabled`). `PulseDbContext` captures one exercise scope in its constructor, so the
    pauses run in **per-exercise contexts sharing one `DbConnection` and transaction** (`Database.UseTransaction`)
    with the disable; lifecycle telemetry and SignalR broadcasts are emitted **after commit**, so a rollback
    announces nothing.
- **The other in-tenant ops routes get an off switch: #911.** `bootstrap-exercise`, `seed-engine-content` and
  `bind-participant-persona` write inside customer exercises with only the bootstrap secret. An
  environment-name gate won't do, because UAT runs as `Production`. #911 adds an explicit fail-closed switch, off
  in customer deployments. **This design assumes #911 keeps the two provisioning routes available as
  break-glass** (on their own switch, or none) until the console is live (D14); if #911 turns them off too,
  organizations can't be created in a customer deployment until story 11 ships. The break-glass routes have their
  own secret and are not under #911's switch. Until #911 merges, the bootstrap secret still writes into customer
  exercises (T10).
- **Posture:** both secrets in Key Vault; an alert on every successful break-glass call and on bursts of
  wrong-secret attempts (logged and aggregated, not stored per request); rotate after each use. The ops limiter
  partitions on the client address, which is meaningful only once forwarded headers are configured (§5.2); the
  runbook says so.
- `docs/OPERATE.md` moves the ops recipes under "Break-glass" once the console ships.

### Decision 8.2 — two audit trails

- **`PlatformAuditEvent`** (not scoped; read only by `Features/Platform/`): `Id`, `Kind`, `Outcome`,
  `ActorKind` (`platformAdmin` | `opsSecret` | `system`), `ActorPlatformAdminId?`, `TargetOrganizationId?`,
  `TargetPlatformAdminId?`, `Ticket?`, `Payload` (JSON; never a token, link, secret or password), `IpHash`
  (salted), `CorrelationId`, `OccurredAt`.
- **Kinds:** `platform.signin.succeeded`, `platform.admin.created`, `platform.session.revoked`,
  `platform.session.revoked-all`, `platform.stepup.refused`, `platform.org.created`,
  `platform.org.invite-reissued`, `platform.org.disabled`, `platform.org.enabled`, `platform.org.refused` (a
  refused write, with the error code), `platform.admin.disabled`, `platform.admin.enabled`.
- **Not in the database:** refusals by anyone who is not a signed-in platform admin (exchange failures, other
  kinds probing platform routes, wrong ops secrets). They go to the application log, aggregated per source, so
  an unauthenticated caller cannot grow the table or drown the alerts.
- **Reads of customer data are audited:** P3 writes `platform.org.viewed` (one row per admin per org per hour).
- **Dual write:** every action that affects an organization is also written to that org's `OrgAuditEvent` in
  the same transaction, with `ActorPersonId = null` and payload `{actor: "dynamis", reason}`. The customer sees
  that **Dynamis** acted and why, not which employee (D10); the platform audit has the name.
- **Tamper resistance:** the migration `DENY`s `UPDATE` and `DELETE` on `PlatformAuditEvents` to the
  application's database principal, so the app cannot change history even if compromised. No route updates or
  deletes either table.

### Decision 8.3 — a copy outside the database, and alerts

Every audit row is also emitted to Application Insights (`PlatformAudit` category). Alerts (infra): any
`platform.admin.created`, `platform.admin.*abled`, `platform.org.disabled`, any break-glass call, bursts of
wrong ops secrets, and exchange refusals for a token from the right tenant (a real user being refused is a
signal; random noise is not).

---

## 9. Contract and schema changes the orchestrator must clear

| Kind | Item |
|---|---|
| **EF migration** `PlatformAdminFoundation` | `PlatformAdmins` (unique `(EntraTenantId, EntraObjectId)`); `Sessions.PlatformAdminId` + the shape check constraint; `PlatformAuditEvents` + `DENY UPDATE, DELETE` to the app principal; `Organizations.DisabledAt`, `DisabledReason`, `DisabledByKind`, `DisabledByPlatformAdminId`; `CredentialTokens.IssuedByPlatformAdminId`. Hand-written SQL in `EXEC`; reversible `Down`; no backfill |
| **Frozen shared type** | `SessionDto` / frontend `Session`: third arm `{world: 'platform', scope: 'platform', role: 'platformAdmin'}`; `isSessionRole` accepts it only in that combination. Posted on the feature issue before story 01 merges |
| **Guards** (§2.3) | fallback policy + `PlatformSession` policy; `HolderPermits` kind branch + org standing; exhaustive `WorldOf`/scope; hub kind allow-list; reserved hosts; `ISessionIssuer` org check |
| **EF migration** (cont.) | `ConsumedEntraTokens` (`Uti` unique, `ExpiresAt`); filtered unique index `Sessions(PlatformAdminId) WHERE PlatformAdminId IS NOT NULL AND RevokedAt IS NULL` |
| **Program.cs** | `AddPlatformAdmin()`, the platform-host path allow-list and the pre-authorization platform middleware (both before `UseAuthorization`), `MapPlatformGroup()`, the break-glass routes, forwarded-host settings; in the wiring commit |
| **App.tsx** | host switch: on the platform host mount only the platform tree |
| **Config** | `PlatformConsole:{Host, HostRateLimitPerMinute (default 120), Entra:TenantId, Entra:ApiAppId, Entra:SpaClientId, Entra:RequiredAppRole, Entra:MfaAuthContext, Entra:StepUpAuthContext}`, `Authentication:BreakGlass:Secret` (Key Vault), the host trust signal (D12: SWA signal, or Front Door id); frontend `VITE_PLATFORM_HOST` (checked against the backend's at startup through `GET /api/platform-config`, a host-bound public route returning only the host and client id), `VITE_PLATFORM_ENTRA_CLIENT_ID`, `VITE_PLATFORM_ENTRA_TENANT_ID`, `VITE_PLATFORM_API_SCOPE` |
| **Dependencies** | backend `Microsoft.IdentityModel.Protocols.OpenIdConnect`, `Microsoft.IdentityModel.JsonWebTokens`; frontend `@azure/msal-browser`, `@azure/msal-react` (pinned, lockfile-reviewed) |
| **Infra** | platform custom domain (after #322), DNS, App Service access restriction, Entra registrations and conditional-access policies (Dynamis IT), alert rules |

---

## 10. MFA, SSO and step-up

### Decision 10.1 — MFA is mandatory and enforced twice

1. **Conditional access** (Dynamis IT) on an **authentication context** (`c1`, "Pulse platform"): MFA
   (phishing-resistant: FIDO2 or Windows Hello where available), sign-in frequency 8 hours, and a compliant
   device if Dynamis has that policy for admin tools.
2. **Pulse requires `acrs` to contain that context** (§4.1). The `amr` values vary by method, so they are not the
   check.

### Decision 10.2 — step-up for destructive and restorative actions

P6, P7 and both P8 writes require a step-up token: an access token carrying a second authentication context
(`c2`, "Pulse platform step-up") whose conditional-access policy has **sign-in frequency "every time"**, so Entra
issues it only after a fresh interactive MFA. The SPA requests it with `claims` naming `c2` and sends it in
`X-Platform-Step-Up`. The API validates it as in §4.1, checks `acrs` contains `c2`, that its `oid` equals the
session's admin, that `iat` is within 5 minutes, and inserts its `uti` into `ConsumedEntraTokens` **in the same
transaction as the action**, so each step-up token authorizes exactly one action (a failed insert refuses it).
The header is scrubbed from logs like `Authorization`. Missing, stale, reused or mismatched → `401 step-up-required` and `platform.stepup.refused`. A
route-table test lists the step-up routes, so a handler cannot forget it.

### Decision 10.3 — SSO scope

SSO is for the platform role only. Customer staff sign-in is unchanged (COR-014).

---

## 11. Threat model

Assets: (1) the set of organizations and their availability; (2) becoming an org admin of any organization;
(3) customer exercise content and people data; (4) the platform audit trail.

| # | Threat | Vector | Controls | Residual |
|---|---|---|---|---|
| T1 | Platform admin account taken over | phished Dynamis credentials | conditional-access MFA on `c1`, Pulse `acrs` check, PIM (D3), `platform.admin.created` and refusal alerts | a live MFA'd attacker can act for the Entra sign-in frequency (8 h) through re-exchange; T2–T4 bound what they can do |
| T2 | **Taking over a customer org** | P5 to an attacker address; an "add org admin" | P5 only for an **unused** organization and only to an existing org-admin email; no route adds or changes an org admin; invites dual-audited to the customer; same rule on ops (D11) | a newly provisioned, never-used org before #895's mailer (CR-001); no production org is provisioned before the mailer (D1) |
| T3 | Reading customer content | any platform route | no route; architecture test; DTO allow-lists; counts not names; P3 reads audited | a future story adds a route; review and the arch test are the gate |
| T4 | Mass disable | compromised admin | live-exercise precondition, step-up per action (single-use), 5/hour cap, alert per disable, console cannot re-enable an ops disable but can re-enable its own | up to 5 idle or staged orgs per hour per admin until someone reacts |
| T5 | Confused deputy across scopes | platform session on customer routes or the hub | closed by default: fallback policy kind claim, hub allow-list, standing branch, host binding, reserved hosts (§2.3); route-table and matrix tests | — |
| T6 | Escalation into platform | org admin, XSS in the org console | separate table, kind, host and origin; grant by Entra `oid`, never email; platform family is a 404 to every other kind | — |
| T7 | Stolen platform session or MSAL cache | XSS on the platform host | 60-min session, no Pulse refresh token, one session per admin, host binding, strict CSP (story 10) on a near-content-free host, MSAL in `sessionStorage`, `no-store`, kill switch, revoke-all | XSS on the platform origin can use the MSAL cache to re-exchange within the Entra sign-in frequency (8 h); destructive actions still need a fresh interactive step-up |
| T8 | Forged, replayed or wrong-audience token | another tenant, app, client, guest or app-only token | §4.1: RS256, `iss`/`tid`/`ver`, `aud`/`azp`/`scp`, `acct`, `roles`, `acrs`, `iat`, `uti` single use; role assignable to users only | — |
| T9 | Offboarding lag | a leaver keeps access | Entra is the grant, checked at every exchange; fresh-token rule; kill switch | ≤ 60 min after the last exchange without the kill switch |
| T10 | Bootstrap or break-glass secret leak | config leak | two secrets with different reach (D9); in-tenant ops routes switched off in customer deployments (#911); ticket id required; alerts on use and on wrong-secret bursts; rotation after use | until #911 merges, the bootstrap-secret holder can still write inside customer exercises; after it, they can create orgs and re-invite in unused orgs; the break-glass holder can disable orgs and admins (alerted) |
| T11 | Audit tampering | DB access | `DENY UPDATE, DELETE` to the app principal; App Insights copy; dual write to the customer's log | a database administrator with rights to both stores |
| T12 | Disable race | a sign-in during a disable | per-request standing check (§6.4), mint-time check, lock between disable and StartEx | open SignalR connections on **another instance** keep receiving group broadcasts until #860 ships. Pulse runs one API instance; story 13 pins the App Service plan's maximum instance count to 1 in bicep with a comment referencing #860 |
| T13 | Enumeration | probing platform routes or slugs | pre-authorization 404 identical to an unmapped route; host binding; disabled orgs invisible to sign-in | — |
| T14 | Host squatting | a customer sets an exercise hostname equal to the platform or console host | reserved hosts in validation and in the resolver; startup check | — |
| T15 | Spoofed host | `Host` or `X-Forwarded-Host` from a direct caller | a verified trust root (D12); the custom host middleware deletes an untrusted `X-Forwarded-Host`; startup fails closed without a signal; spoof test | the platform stays disabled until a mechanism is verified |
| T16 | Audit and alert flooding | unauthenticated sprays | pre-auth refusals logged and aggregated, not stored; per-IP limiter; alerts on meaningful refusals | — |
| T17 | Entra-side compromise | a tenant admin grants the role | `platform.admin.created` alert on first use; PIM approval (D3) | an Entra global admin is trusted |
| T18 | Weaker support identity | Dynamis staff invited into a customer org | customer-controlled and visible; runbook policy (§6.3) | no MFA for staff passwords until TOTP ships |
| T20 | Lockout of the platform team | a compromised admin disables colleagues | no self-disable, 1/hour cap, step-up, page on every admin disable, ops re-enable and ops disable of the actor (runbook) | one colleague per hour until ops reacts (D13 chooses this over a dead kill switch in small teams) |
| T19 | Supply chain | `@azure/msal-*`, identity libraries | pinned versions, lockfile review, Dependabot | — |

---

## 12. Review record

**`code-review` agent (2026-12-16), on `bd84c6b7`: 1 Critical, 4 High, 7 Medium, 8 Low. All accepted and folded.**
- **CR-001** (a platform session passes default-deny; the hub's catch-all branch plus a squatted hostname would
  put it in a live exercise group) → §2.3 items 1, 4, 5; T5, T14.
- **H-1** (`HolderPermits` refuses platform sessions; `WorldOf`/scope mislabel them) → §2.3 items 2, 3.
- **H-2** (re-issue reaches any pending org admin: a take-over path while no mailer) → P5 "unused organization"
  rule, `IssuedByPlatformAdminId`, D11; T2.
- **H-3** (the org lock design matched nothing in the code and missed most mint paths) → per-request standing and
  `ISessionIssuer` check (§6.4).
- **H-4** (the API does not see the forwarded host) → §5.2 first bullet; T15.
- M-1 pre-auth 404 (§5.2) · M-2 fresh token via `forceRefresh` (§4.1) · M-3 delegated-only tokens (§4.1, §3.1) ·
  M-4 `acrs` contexts (§10) · M-5 re-enable step-up and `disabled-by-ops` (§6.4) · M-6 admin-disable cap (§3.3) ·
  M-7 refusals not stored; limits per admin (§8.2, §6.1).
- L-1 in-flight wording (§3.3) · L-2 `platform|` principal ids (§2.2) · L-3 disabled stub (§3.3) · L-4
  `organization-disabled` (§6.1) · L-5 reason rules (§6.1) · L-6 `(tid, oid)` (§2.1) · L-7 CSP styles and MSAL
  cache (story 10, §4.1) · L-8 guide lines in every story.
- Coverage gaps → story ACs (CORS, backend logout, revoke-all kind, host coupling check).

**Sonnet cold review (2026-12-16): 7 High, 11 Medium, 5 Low. All accepted and folded, except where noted.**
- #1, #2 (same as H-1, CR-001) → §2.3. #3 (disable relied on a sweep) → §6.4. #4 (in-tenant ops routes with no
  production gate) → §8.1 and #911 (filed separately: it affects shipped code); T10. #5 (MSAL refresh token outlives the 60-minute model) → T1/T7 residuals, 8-hour
  sign-in frequency, one session per admin; DPoP and cookie binding **not adopted** (no browser DPoP support in
  MSAL today; revisit). #6 (step-up `auth_time` unreliable, reusable) → `c2` context, single-use `uti`,
  route-table test. #7 (`azp`, `scp`, `idtyp`, `ver`, guests, metadata refresh) → §4.1.
- #8 replay → `uti` cache, one session per admin · #9 → `forceRefresh` · #10 offboarding latency → T9 · #11 TOCTOU
  → StartEx lock · #12 other paths and scale-out → §6.4 · #13 break-glass reach → second secret, ticket id,
  aggregated wrong-secret alerts · #14 tamper → `DENY` · #15 audit gaps → new kinds, P3 read audit,
  customer-facing actor "Dynamis" (D10) · #16 flooding → §8.2 · #17 host squatting and forwarded host → §2.3,
  §5.2 · #18 CSP → story 10.
- #19 kill-switch edges → stub, cap; "last admin" counting Pulse rows is accepted (Entra is the real grant) ·
  #20 two-person approval for disable → **not adopted** for v1 (step-up, cap and alerts instead; revisit if
  disables become routine) · #21 support identity → §6.3, T18 · #22 → T17, T19 · #23 mismatches → stories.

**Sonnet re-review of the fold commit `2644453b` (2026-12-16): 5 Medium, 6 Low, all accepted and folded.**
1 `PlatformSession` on `/api/session` would lock out customers → `AnySessionKind` (§2.3) · 2 in-memory `uti` →
`ConsumedEntraTokens` table in the action's transaction (§4.1, §10.2) · 3 forwarded-host trust root unnamed →
verified mechanism, D12 (§5.2) · 4 staff tokens answered on the platform host → path allow-list (§5.2) · 5
kill-switch lockout → "two must remain", 1/hour, T20 (§3.3) · 6 default policy (§2.3) · 7 hub null principal
(§2.3) · 8 cross-instance SignalR residual (T12) · 9 step-up header scrubbing (§10.2) · 10 one-session index
(§2.2) · 11 named read model in the arch test (§7.2).

**Sonnet re-review of `3d62a8c0` and `fba0deaa` (2026-12-16): 5 Medium, 6 Low, all accepted and folded.**
1 logout stays anonymous; `GET /api/session`'s raw-token path (§2.3) · 2 `AllowedHosts` stays `*` (§5.2) · 3
custom host middleware that deletes an untrusted `X-Forwarded-Host` (§5.2) · 4 startup fail-closed (§5.2) · 5
"two must remain" killed the kill switch in a two-person team → D13 (§3.3, T20) · 6 index race → 409 (§2.2) · 7
instance count pinned to 1 (T12) · 8 middleware order; pre-#322 CORS removed (§5.2) · 9 `uti` expiry, read-model
projection rule, lifecycle in the caller's transaction (§4.1, §7.2, story 09) · 10 stale T15, §9 and story 12
text · 11 #911 assumption → D14, T10 residual, `PreAuthAllowlist` entries (stories 02, 03, 09).

**Sonnet re-review of `98f79333` (2026-12-16): 3 Medium, 4 Low, all accepted and folded.** 1 the one-session index
needed `PlatformAdminId IS NOT NULL` (it would have broken every second customer session) and the revoke must
stamp expired rows (§2.2) · 2 `force` pauses in per-exercise contexts on one shared transaction, broadcasts
after commit (§8.1) · 3 the kill switch re-reads the actor under the lock, `actor-disabled` (§3.3) · 4 the
trusted-host middleware applies to all hosts and makes `X-Forwarded-Host` a scope input only behind the signal
(§5.2) · 5 exercise resolution skipped on the platform host; allow-list before it · 6 full middleware order ·
7 per-IP limiter on the platform-host middleware (§5.2).

**Sonnet re-review of `5d8369fc` (2026-12-16): clean (no High or Medium); 5 Low, folded as wording.** Story 03's
middleware placement; the full order with `UseOrganizationResolution` and `UseExerciseLifecycleGating` as no-ops;
`force`'s deferred-event seam, execution strategy and in-transaction listing (story 09); the limiter's numbers;
the all-hosts claim scoped to after #322, and the SWA overwrite check (story 13).

---

## 13. Decisions — record (Tom, 2026-12-16)

**All fourteen accepted as recommended.** Tom, 2026-12-16: "accept all the platform-admin recommendations"
(relayed by the orchestrating session; noted on #896). The *Recommendation* column below is therefore the
decision.

| # | Decision | Options | Recommendation (**accepted**, Tom, 2026-12-16) |
|---|---|---|---|
| **D1** | **Sign-in for platform admins** | (a) Entra ID SSO in the Dynamis tenant, MFA by conditional access, grant by app role; (b) Pulse password + mandatory TOTP, grant by a Pulse table; (c) keep the Dynamis allowlist provider | **(a).** Offboarding, MFA and PIM come from Entra; Pulse has no MFA to reuse. Needs Dynamis IT for registrations and two conditional-access policies per environment. **Also:** no production organization is provisioned through the console until #895's mailer is on |
| **D2** | **Recover an org with no working admin** | (a) no route in v1, console or ops; (b) in the console, only when no org admin is active, with reason, step-up and dual audit | **(a).** It is the action that lets a platform admin appoint an org admin of a used customer org, i.e. reach their content. Handle the first real case as its own story, with the customer's written request |
| **D3** | **PIM** | (a) role reachable only through a PIM-eligible group; (b) standing assignment | **(a)** if Dynamis has Entra ID P2; otherwise (b) with a quarterly access review |
| **D4** | **Disabling an org with a live or paused exercise** | (a) refuse in the console; ops `force` pauses them as a system actor; (b) allow in the console with typed confirmation; (c) always refuse | **(a)** |
| **D5** | **Platform host** | (a) separate origin; (b) `/platform` on the staff console host | **(a)**, provisioned alongside #836 |
| **D6** | **Rename, slug change, delete and export** | v1 or later | **Later.** Rename can be a small follow-up |
| **D7** | **Audit retention** | forever; or N years | **Forever** in the table (tens of rows a month) |
| **D8** | **Sequencing** | after #322 + #836 + #895, or in parallel | **API stories 01–09 in parallel now** (inert until configured); console stories 10–12 after #322 and the forwarded-host work on UAT; production use after #895 |
| **D9** | **A second secret for break-glass** | (a) `Authentication:BreakGlass:Secret` for the new platform ops routes; (b) reuse the bootstrap secret | **(a).** The bootstrap secret is used for routine provisioning today and has been handled more widely; the routes that can disable orgs and lock out platform admins deserve their own |
| **D10** | **What the customer's audit shows as the actor** | (a) "Dynamis" + reason; (b) "Dynamis (employee name)" | **(a).** Customers see that Dynamis acted and why; the platform audit names the person. Avoids publishing staff names to every customer |
| **D12** | **How the API learns the real host** (§5.2) | (1) SWA linked-backend restriction, if it yields an unforgeable signal; (2) Front Door with service-tag restriction + `X-Azure-FDID`; (3) private endpoint | **Verify (1) on UAT first** as part of #322; fall back to (2). (2) adds a Front Door to run and pay for. The platform console stays off until one is verified |
| **D13** | **Kill switch in a small team** | (a) an admin can disable any other admin (never themself), 1/hour, step-up, paged; recovery from abuse is ops; (b) "at least two must remain": no lockout, but with two admins only ops can cut off a compromised one | **(a).** The kill switch exists for a compromised colleague; making it unusable in a two-person team defeats it. A lockout is loud (paged) and ops reverses it |
| **D14** | **#911 and the ops provisioning routes** | (a) #911 keeps `POST /api/ops/organizations` and `…/admin-invite` available (own switch or none) until the console is live; (b) #911 turns them off with the rest | **(a).** Otherwise a customer deployment has no way to create an organization until story 11 ships. Record the answer on #911 |
| **D11** | **The P5 "unused organization" rule on the ops route too** | (a) yes, shared service; (b) ops keeps today's broader rule | **(a).** Otherwise the bootstrap secret remains a take-over path into a customer's org while no mailer is configured, which is the same hole on a different door |
