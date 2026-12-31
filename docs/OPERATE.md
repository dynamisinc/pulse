# Operate (UAT)

> **Production:** first launch and later deployments are in [`PRODUCTION-LAUNCH.md`](PRODUCTION-LAUNCH.md).

> This file is about UAT.
> Companion to [`ORCHESTRATION_MECHANICS.md`](ORCHESTRATION_MECHANICS.md) (the build/gate loop).

## Gate order

Quality gates run **pre-merge** in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) (Gate 0).
Deploy **assumes-green** and runs only after merge to `main`. A lint/test regression is caught on the PR,
never first on `main`.

## Deploy

- **Frontend:** automatic on push to `main` touching `src/frontend/**`
  ([`deploy-frontend.yml`](../.github/workflows/deploy-frontend.yml)) → Azure Static Web App
  (`stapp-pulse-uat`).
- **Backend:** automatic on push to `main` touching `src/Pulse.WebApi/**`, `src/Pulse.Core/**`,
  `global.json` or `pulse.slnx` ([`deploy-backend.yml`](../.github/workflows/deploy-backend.yml)) →
  App Service (`app-pulse-api-uat-dynamis`), applying the EF migration to `sqldb-pulse-uat` as an
  idempotent script **before** the new code is published. Its first post-deploy smoke polls
  `GET /api/build` (anonymous, returns only `{"commit":"<sha>"}`) for 30 attempts (~5 min, up to ~10 worst
  case) until it reports the run's own commit, so a green deploy means the **new** build is serving, not just
  that `/health` answers. This assumes the single-instance plan: if the App Service scales out, one matching
  answer proves only the instance that served it.
- **Infrastructure:** manual `workflow_dispatch`
  ([`deploy-infrastructure.yml`](../.github/workflows/deploy-infrastructure.yml)), with `what_if` preview.

### ⚠ Frontend-before-backend, for any change to a fail-closed contract

The two deploy workflows both trigger on `push: main` with **disjoint path filters and separate
concurrency groups** — so a commit touching both halves fires them **concurrently, in no guaranteed
order**. That is normally harmless, but it is not when a change widens a value the frontend validates
fail-closed.

The live case is `ExerciseScope.status`: `isExerciseStatus` (`core/exerciseContext/exerciseContextResolver.ts`)
rejects unknown values, and `ExerciseContextProvider` returns `null` on a rejected scope — which blanks
the participant world *and* the staff shell rather than raising a visible error. If the backend deploy
wins the race, it rewrites rows to a vocabulary the currently-served bundle does not know.

**Rule:** when a change both widens a server-emitted value and widens the client guard that accepts it,
the **frontend must be serving before the backend applies the migration**. Client guards are widened
additively (they accept the old and new vocabularies at once) precisely so this ordering is safe — but
only in that one direction.

You cannot achieve it by "running the frontend first", because a single merge commit touching both
halves auto-fires **both** workflows on the push and neither can be held. Do one of these instead:

- **Cancel and re-dispatch** (works after the fact). In Actions, cancel the auto-triggered *Deploy
  Backend* run immediately, let *Deploy Frontend* finish, confirm the new bundle is serving, then
  re-dispatch *Deploy Backend*. Cancelling is safe **only before its deploy job starts**: the migration script
  is applied in a single transaction, so a run cancelled before the migration leaves the schema untouched, and
  re-running it is idempotent. Once the deploy job has started, let it finish. Cancelling after the migration has
  committed leaves the new schema under the old code.
- **Split the merge** (works by construction, preferred when you control the merge). Land the additive
  client-guard change as its own commit to `main` first — it touches `src/frontend/**` only, so only
  *Deploy Frontend* fires — then merge the backend half.

**Rollback reverses the rule.** Once the database holds the new vocabulary, rolling the frontend bundle
back to a narrow guard re-creates the blank world. A rollback must therefore go **backend/schema first,
frontend second** — the exact opposite of promotion.

Left unmanaged the failure is **transient and self-healing** — both workflows complete, so UAT blanks
only for the window between them — but a tab holding the old bundle stays blank until a hard reload.

#### A3 — participant-facing name + setup-content columns (exercise-build-golive/09, #670)

**#670 is order-independent.** Either workflow may finish first; there is no cancel and re-dispatch race.

- A frontend that ships **before** the backend tolerates an old backend: the settings response guard accepts
  an absent `participantName` and reads it as `null`. The `participant-name` readiness item renders whatever
  the server sends. In that window a planner's saved participant name is ignored by the old backend and the
  field comes back empty; re-enter it after the backend deploys (fails safe).
- A backend that ships **before** the frontend is tolerated by the old (post-#669) bundle: the resolver and
  the card-sheet guard accept `exerciseName: null`.

1. **Precondition: #669 is deployed to UAT.** It is merged to `main`; verify its *Deploy Frontend* run is
   green. Without it the serving bundle's guard rejects a null `exerciseName`, which blanks the participant
   world and staff shell once the new backend emits one.
2. **The NavRail participant-name rendering ships separately as PR-4c.** Merge it **only after #670's
   *Deploy Backend* run is green**, including the *Smoke test — the NEW build is serving (commit matches)*
   step (`/api/build` commit equals the run's SHA) and the *Smoke test — an exercise-scoped read works*
   step (`/api/exercise-context`). Reason: against an old backend `exerciseName` is the internal `Name`, which
   the NavRail would show to participants (#376 leak). The participant-guide sentence about the name in the
   side menu moves to PR-4c with it.
3. **Re-scaffold the migration against `main` before merging** (2026-10-30: Tom ordered A3 to land before #655 and #665, so
   its id moved to `20261030173000`, after `20261029174012_Channels_M1_ContentFoundation`; #655 and #665 re-timestamp after it).
   `ef migrations add` cannot set the id, so:
   0. Install the CI-pinned tool: `dotnet tool install --global dotnet-ef --version 10.0.10` (the repo has no
      local tool manifest; `deploy-backend.yml` pins 10.0.10).
   1. Merge `main` into the branch; let `ModelSnapshot` merge textually.
   2. From the repo root: `dotnet ef migrations add TmpA3Model --project src/Pulse.WebApi/Pulse.WebApi.csproj`.
   3. Copy the body of `BuildTargetModel` from the generated `*_TmpA3Model.Designer.cs` into
      `20261030173000_A3SetupContentParticipantName.Designer.cs` (keep that file's class/attribute header).
   4. **Check that the generated `*_TmpA3Model.cs` has EMPTY `Up()` and `Down()`.** If it does not, the merged
      snapshot or the A3 migration is missing schema: stop and fix that; do not paper over it. Then delete the
      `*_TmpA3Model` `.cs` and `.Designer.cs`, and keep the snapshot exactly as the textual merge left it
      (revert anything the Tmp run wrote to it).
   5. `dotnet ef migrations has-pending-model-changes --project src/Pulse.WebApi/Pulse.WebApi.csproj` must report none.
   6. Run `A3SetupContentParticipantNameMigrationTests` and `IdempotentMigrationScriptTests`. The test
      constants `MigrationUnderTest`, `PreviousMigration` (A3 tests) and `BeforeA3` (script tests) pin the
      migration ids; update both predecessor constants if the predecessor on `main` changed, or A3's `Down`
      test also rolls back the migrations between them.
4. **Rollback: no workflow runs a `Down`.** *Deploy Backend* has no ref input (its only input is the
   environment), so roll back the backend with a **revert PR**. Reverting the code without a `Down` is
   safe: the new columns are additive (a nullable column, and `bit NOT NULL DEFAULT 0`) and the old
   model ignores them. A schema `Down` is optional and manual. It drops the three columns, and the
   planner-entered participant names and the setup/conduct split are lost (a replayed Up re-derives
   them from `WorldName` and the lifecycle telemetry). Generate the script **from a checkout that still contains
   the A3 migration** (the #670 merge commit, before the revert; on post-revert `main` it reports
   "migration not found") and apply it to `sqldb-pulse-uat` by hand:
   `dotnet ef migrations script 20261030173000_A3SetupContentParticipantName 20261029174012_Channels_M1_ContentFoundation --project src/Pulse.WebApi/Pulse.WebApi.csproj`
   (adjust the "to" migration to whichever migration precedes A3 on `main` at that time). If PR-4c has
   shipped, revert it first so nothing renders the name.
5. **After deploy, reload open staff consoles.** The settings PUT is a full replace. An old tab's PUT omits
   `participantName` and clears it. That fails safe (no name shows, and the `participant-name` readiness item
   blocks staging again), but the planner must re-enter the name.
6. **Backfill cost and locks.** The column adds are metadata-only (a nullable column, and a `bit NOT NULL
   DEFAULT 0`). The `IsSetupContent` backfill aggregates the lifecycle events **once per exercise**: one scan
   of `TelemetryEvents` (there is no `EventType` index, so this is the largest read), then one join against
   `Posts` and one against `Follows`. At UAT size this takes seconds. The deploy script runs in one
   transaction, so the schema locks on `Exercises`, `Posts` and `Follows` are held until it commits. Reads and
   writes to those tables wait for that time; expect a short stall in the window, not errors. Run it in the
   agreed UAT window, not during an exercise.

## Easy login (participant sign-in)

Decided by Tom on 2026-10-14 (#486, Tier-2 items 3, 4 and 7):

- **Join links are built from `Authentication__FrontendBaseUrl`**, unless the exercise has its own site (next bullet). Infra sets it from `frontendUrl` in
  `infrastructure/parameters/uat.bicepparam` (`https://pulse-uat.cobrasoftware.com`); the 2026-10-09
  infra deploy applied it. Without it, the roster reports `joinLinksAvailable: false` and shows no links.
- **An exercise with its own site address (#938)** is listed in `Authentication__ExerciseSites`, as comma-separated
  `<exercise id>=https://<site>` pairs (`exerciseSites` in `uat.bicepparam`). Its participants' join, card, email and
  password-reset links then open that site. Empty by default; staff links never change. A listed exercise with a bad
  address has **no** participant links, and the API logs a warning at startup. A mistyped exercise **id** is worse: the
  intended exercise keeps links to the shared site, with a warning only if the id is not a GUID. So always copy a join
  link from the roster and check where it points. The setting never decides which exercise
  a request belongs to. Changing it restarts the API. Steps:
  [`SECOND-EXERCISE-ADDRESS-RUNBOOK.md`](features/exercise-isolation/SECOND-EXERCISE-ADDRESS-RUNBOOK.md).
- **The reprint keys** (ASP.NET DataProtection, under `/home/ASP.NET/DataProtection-Keys` on the App
  Service) are stored unencrypted. That is accepted for UAT. Post-demo, protect them with Key Vault.
- **If that key ring is lost** (the app is recreated, or moved to another region), printed cards and
  links **still work**, because sign-in matches the token's hash. They just can't be **reprinted**. To
  get a new card, use **Reissue** on the roster. That voids the old card, so hand out the new one.
- **Shared devices: tap Sign out.** A participant session ends at midnight in the exercise time zone.
  A **View-only code** session also persists, but is not day-capped (accepted for the demo).

## Email (Azure Communication Services, #895)

**UAT sends email** from #895 on (`deployCommunication = true` in `infrastructure/parameters/uat.bicepparam`). Tom
decided on 2026-12-15 to use the Azure-managed sender (`DoNotReply@<guid>.azurecomm.net`), so no DNS work is needed;
a custom domain can come later through the `emailCustomDomain` parameter.

**What is emailed.** One keyless ACS client (the App Service's managed identity, no connection string or key) sends:

- participant personal links (the roster's **Email links**, easy-login/13);
- the staff invite (**Invite person**, the directory's **Invite** / **Send invite**);
- the ops first-admin invite (`POST /api/ops/organizations` and its re-issue, #847);
- the admin reset link (the directory's **Reset link**);
- forgot password (#576, once it lands).

Each credential email names the **organization only**, never an exercise (#376), and ends with
`Email__SupportAddress` (`webapp.bicep` default `pulse-support@cobrasoftware.com`). Confirm that mailbox is monitored
before turning email on. The forgot-password wording names no product, and a mail marked participant-world
(`CredentialMail.ParticipantWorld`) also drops the support footer, so a participant reset keeps the fiction.

**The switch.** A host is "configured" when `Email__Endpoint` is an absolute `https` URL and `Email__SenderAddress` is
a bare address (the participant mailer's rule). Bicep sets both only when `deployCommunication = true`. With either
missing or unusable, the host falls back to the no-op mailer: nothing is sent and every link comes back to whoever made
it. A misconfigured value is named once at startup (`Link email is requested but not usable: check …`).

**What changes for people once it is on (CR-001, accepted by Tom 2026-11-20).** The link is **emailed only**, and
not returned, for:

- **Invite person** when it re-invites someone already in the directory;
- the directory's **Invite** and **Send invite** (by id);
- the ops provisioning call and its re-issue;
- the directory's **Reset link** (`POST /api/org/people/{id}/password-reset`: `{ resetUrl: null, emailed }`). Tom
  extended CR-001 to it on 2026-12-16 (#895, "option A"), so once email is on an admin never holds a credential for
  someone else's account. If the send is not confirmed, the admin is told to try again; a new link voids the old one.
  A person with no email on file is refused with `409 person-has-no-email` before anything is issued (add their email
  first).

**Invite person** for a brand-new person still returns the link and also emails it. The participant roster's reset
link (planner/controller, #576) is not under CR-001: it still shows the link once and also emails it. Anyone testing
on UAT needs a real inbox at the address they invite.

**Limits and failures.** Azure-managed domains allow **5 emails a minute and 10 an hour per subscription** (not
raisable), shared by participant and staff mail. A throttled or refused send is reported to the admin as not sent or not
confirmed (`emailed: false`). On the CR-001 paths the link was not returned either, so send a new invite later (a brand-new
**Invite person** still shows its link). The App Service
identity's send role takes about 10 minutes to propagate after the first deploy; until then every send fails with a
`credential` status in the log.

**Forgot password under throttling (accepted, follow-up tracked).** Each forgot-password request issues a new link and
voids the earlier one. A person who presses it several times while the sender is throttled can be left with no working
link: the earlier emails were voided and the last one was not sent. It is bounded: forgot-password allows **3 requests
per email per 15 minutes**, so the worst case is a wait of up to 15 minutes, then one more request.
The admin **Reset link** is no fallback here: it is email-only too while email is on, and draws on the same ACS
sending limit (5 a minute, 10 an hour). A guard (do not re-issue while a recent unexpired link exists) is a follow-up.

**Logs.** A failed send logs the template and the outcome (`Credential email not sent (template StaffInvite, outcome
RateLimited)`) and the transport's status (`Link email send failed: acs-email-send -> 429`). Never the recipient, the
subject, the body, the link or the token.

**Turning it on (post-merge, Tom's go-ahead).**

1. Check that UAT holds no real people's addresses that should not receive mail. Mail is sent only on an explicit
   action (an invite, a reset, a forgot-password request, **Email links**), never in bulk on deploy.
2. Re-run **Deploy Infrastructure** for `uat`. It creates `acs-pulse-uat` + `email-pulse-uat` and grants the send role.
   ⚠ It also **re-applies every Bicep-owned app setting**, so any value changed by hand in the portal is reset to the
   Bicep value.
3. Check that the settings are populated:
   `az webapp config appsettings list -g <rg> -n app-pulse-api-uat --query "[?starts_with(name,'Email__')].{n:name,v:value}" -o table`
   (`Email__Endpoint` and `Email__SenderAddress` non-empty).
4. Wait about 10 minutes, then send a test invite to a real inbox you control (**People → Invite person**) and confirm
   it arrives (check junk: the managed sender looks untrusted to some providers).

**Turning it off.** Set `deployCommunication = false` and re-run **Deploy Infrastructure**: the email settings go empty,
the app falls back to the no-op mailer, and links come back to the admin again.

## Adding staff (invite, #575b)

Staff are added **in the app**, not through secrets. An org admin opens **People → Invite person**, enters the email
and name. Where email is on (UAT from #895) Pulse emails the invite; elsewhere the admin hands the one-time link to the
person. See [Email](#email-azure-communication-services-895). The person sets a password at `/staff/invite`; a planner or org admin then assigns them on the exercise's
**Staff** tab (or before they redeem — then the invite signs them straight in). No secret edit, infra deploy or
`bootstrap-exercise` call is needed.

**`STAFF_IDENTITY_ACCOUNTS_JSON` is break-glass only** (ADMIN-IDENTITY-MODEL §1.3). Keep `controller1`'s entry as it
is; do not add new people to it. A person who has a Pulse password is never signed in by the allowlist.
The old secret-based steps remain in
[login/06 → Adding test staff accounts](features/login/06-uat-goLive-config-runbook.md#adding-test-staff-accounts-role-smoke)
for break-glass use only.

## Provisioning a customer organization (`POST /api/ops/organizations`, #575b)

The one platform action Dynamis performs for a new customer (§7.6). Gated by the same `X-Bootstrap-Secret` as the other
ops routes (`Authentication__Bootstrap__Secret`); a wrong or unconfigured secret is a bare `404`. Needs
`Authentication__FrontendBaseUrl` (else `503 invite-link-unavailable`).

```bash
curl -sS -X POST "$API/api/ops/organizations" \
  -H "X-Bootstrap-Secret: $BOOTSTRAP_SECRET" -H "Content-Type: application/json" \
  -d '{"name":"Lantern County OEM","adminEmail":"admin@lantern.example","adminDisplayName":"Avery Admin"}'
```

`201 { name, slug, adminPersonId, inviteUrl, emailed }` (no organization id: the tenant id never reaches the wire).
`inviteUrl` is returned **only while email is off**; once a mailer is configured it is `null` and the invite goes to the
admin's address by email only (CR-001, accepted by Tom 2026-11-20) — **even if the send fails**: with a mailer
configured, `emailed: false` means the org and admin exist (the name is now taken) but the invite was not confirmed as sent (it may not have
gone out) and the link is not returned; re-issue it (below). It creates the organization (slug from the
name, `-2`, `-3`… on a collision), its first org admin (with the staff facet) and a 7-day invite. **The `inviteUrl` is
shown once** and is a bearer credential: send it to the admin over a private channel, never paste it in a ticket or
chat log. The admin sets a password and is signed in to the (empty) organization. Until the org sign-in page ships
(story 27 / #835, `/o/{slug}`) that automatic sign-in is their only UI way in while the organization has no exercise. `409 organization-exists` when the
name is taken. Re-running the call for an organization that already exists is always that `409`; to replace an
expired or undelivered first-admin invite, re-issue it.

### Re-issuing the first admin's invite (`POST /api/ops/organizations/{slug}/admin-invite`, #847)

Use this when the first admin's invite **expired unused** or was **never delivered** (with a mailer configured, the
provisioning answered `emailed: false`). Same `X-Bootstrap-Secret` gate, rate limit and no-store as the provisioning
call; needs `Authentication__FrontendBaseUrl` (else `503 invite-link-unavailable`). The organization is addressed by
its **slug** (from the provisioning's 201), and `adminEmail` names its org admin.

```bash
curl -sS -X POST "$API/api/ops/organizations/lantern-county-oem/admin-invite" \
  -H "X-Bootstrap-Secret: $BOOTSTRAP_SECRET" -H "Content-Type: application/json" \
  -d '{"adminEmail":"admin@lantern.example"}'
```

`200 { slug, adminPersonId, inviteUrl, emailed }` (no organization id). It issues a new 7-day invite and **voids the
earlier one**, so an old link stops working. The CR-001 rule is unchanged: `inviteUrl` is returned **only while email is
off**; with a mailer configured it is `null` and the invite goes to the admin's address by email only (if `emailed` is
`false`, the send was not confirmed: try again). Treat a returned `inviteUrl` exactly like the provisioning's: shown
once, a bearer credential, private channel only.

- **`404`** (bare, no body): a wrong or unconfigured secret, an unknown slug, or an email that is not an org admin of
  that organization. These three are identical on the wire, so without the secret nobody can tell a real slug from a
  made-up one. With a valid secret, the `409`s below do tell an existing admin apart from an unknown one; only a
  secret holder can see that.
- **`409 already-active`**: that admin is already active: they have set a Pulse password, or they sign in through the
  Dynamis allowlist. They do not need an invite (they can sign in, or reset their own password), and the re-issue
  never lets the secret holder set the password of a live account.
- **`409 person-disabled`**: that admin is disabled. A link would not work.
- **`400 invalid-admin-email`**: `adminEmail` is missing or not an email address.

### Accepted risk while email is off: whoever holds an invite link can redeem it (#862)

This applies to any host without a mailer (UAT has one from #895: see [Email](#email-azure-communication-services-895)).
Until a mailer is configured, every invite link is handed to a person rather than emailed: the ops caller for the
first admin (above), and the org admin for **Invite person** and the directory's **Invite** / **Send invite** row
actions (`POST /api/org/people/{id}/invite`). Whoever holds the link can set that person's password, including the
admin or operator who made it. Tom accepted this on 2026-11-20 for the email-off period, and the planner guide tells
org admins.

Once `IPulseMailer.IsConfigured` is true, the link is emailed to the person's address only and `inviteUrl` is `null`
(CR-001) on:
- the ops routes;
- the by-id invite;
- **Invite person** (`POST /api/org/people/invite`) when it re-invites a person already in the directory
  (`created: false`).

**Invite person** for a brand-new person still returns its link, and emails it too.

**Residual risk, accepted (#862 F2).** For a person with no email on file, the by-id invite saves and sends to the
address the org admin types. **An org admin can set a legacy person's email to any address they control** and receive
the link, even with a mailer configured. Org admins already control everyone in their organization (Tom's principle on
#849), so this is accepted. The planner guide tells admins to check the address.

## Demo reset and the AI cast (#971)

Binding a persona to a participant or PIO now takes it out of the AI cast (`Castable = false`, audited as
`org.persona.castable-changed` with reason `binding`), so the AI never posts as someone a person is posting as. The
roster, `POST /api/ops/bind-participant-persona` and `POST /api/ops/bootstrap-exercise` all do this and return a
warning: "@{handle} was taken out of the AI cast because a participant now posts as it."

`scripts/uat/Reset-DemoState.ps1` re-binds the PIO to `@KestrelCoEM`, so after a reset `@KestrelCoEM` is **out of
the AI cast**. That is intended: the PIO posts as it, and the starter storyline's silence test still waits for its
official statement. The reset output's `personasCastableClosed` is always 0 now; the seed no longer closes anything.

The reset also sets the channels, unschedules scheduled items, clears Weather leftovers and checks that personas made
in the console are unchanged (#945): see
[`scripts/uat/README-seed.md`](../scripts/uat/README-seed.md#the-exercises-set-up-945).

## Timeout auto-send (swamped mode): single instance only

`uat` authorizes timeout auto-send (`generationTimeoutAutoSendAuthorized = true` in
`infrastructure/parameters/uat.bicepparam`, PROVIDER-GOVERNANCE §8 Phase 2).

- **Keep `uat` single-instance (B1, capacity 1) while that flag is true.** Swamped mode and the rest of the engine's
  autonomy state are held **in memory, per process**. With two instances, one could be swamped (auto-sending expired
  drafts) while the other is not, and a lead's ON or OFF would reach only one of them.
- **Before scaling out** (more instances, or a plan with autoscale), set the flag back to `false` and re-run **Deploy
  Infrastructure**. Expired countdowns then always hold.
- **A restart turns swamped mode off.** After an app restart or deploy, swamped mode is off until the lead turns it on
  again.

## Cadence connection (#529)

Cadence can send its social media injects to an exercise's run sheet and fire them. It is **off** by default. For UAT,
`cadenceLinkEnabled` in `infrastructure/parameters/uat.bicepparam` sets it, and **Deploy Infrastructure** applies it:

| App setting | Meaning |
|---|---|
| `CadenceLink__Enabled` | `true` lets controllers make a Cadence key and lets Cadence use it. Default `false` |

- **To connect:** a controller opens the run sheet, chooses **Connect Cadence**, makes a key and pastes it into the
  exercise's settings in Cadence. The key is shown once; Pulse stores only its SHA-256.
- **What a key can do:** send and fire injects, and freeze and resume, in that one exercise, and read who answered them and what was posted. It never
  gets withdrawn text or which member of staff posted as a persona. Its actions are recorded under the controller who made
  it. It stops working if that person is disabled or is no longer a controller there, or when someone chooses
  **Disconnect** or makes a new key.
- **Pausing in Cadence freezes this exercise too**, and resuming there lifts the freeze. Players see "EXERCISE PAUSED". It goes
  back to how it was, so AI carries on, or stays paused if a controller had chosen **Pause engine**. It works one way: a
  freeze made here never pauses Cadence.
  - A freeze chosen by a controller here is not lifted from Cadence. Resume it here.
  - Any pause or resume chosen here while Cadence holds the freeze takes over from Cadence. Choosing **Freeze world** again
    keeps it frozen when Cadence resumes.
  - It is refused until the exercise is live and after it has ended.
  - Completing the exercise in Cadence while it is paused leaves this one frozen: resume or end it here.
- **Setting it back to `false`** stops every key at once. The keys are kept and work again when it is turned back on.
- **The Cadence server needs** `Pulse__BaseUrl` set to this API's address.
- **After a rehearsal, reset both apps.** An item that has fired here is not posted again, so resetting the inject only in
  Cadence and firing it again shows it as published and posts nothing. `Invoke-DemoReset.ps1` archives the items; then
  reset the injects in Cadence and send them again.
- **Already imported from a spreadsheet?** Cadence identifies its injects by their permanent id, a spreadsheet by Inject #.
  Delete the imported items before sending from Cadence, or each inject is on the run sheet twice.

### Opening Pulse from Cadence without signing in again

Staff can choose **Open in Pulse** on a connected exercise in Cadence and arrive signed in. It needs `CadenceLink__Enabled`.
Turn it on in Azure Cloud Shell (Bash) with [`scripts/open-in-pulse.sh`](../scripts/open-in-pulse.sh). It restarts both APIs, so
do it at a quiet time, never during an exercise:

```bash
bash open-in-pulse.sh uat
bash open-in-pulse.sh production <production subscription id>
```

It makes a key pair, a separate one for each environment, and never shows the private key. It changes the app settings below and
the matching ones in Cadence. It also saves the public key as the `CADENCE_SIGN_ON_PUBLIC_KEY` variable of this repository's
GitHub environment and the private key as the `PULSE_SIGN_ON_PRIVATE_KEY` secret of Cadence's. **Deploy Infrastructure** reads
those, so it keeps the feature on. After a deployment, `check` at the end of the command shows whether both apps still have it on,
and changes nothing.

| App setting | Meaning |
|---|---|
| `CadenceSignOn__Enabled` | `true` accepts sign-ins from Cadence. Default `false` |
| `CadenceSignOn__PublicKeys__0` | The public half of the key Cadence signs with. Not a secret, but whoever can change it can sign in as any staff member |
| `CadenceSignOn__PublicKeys__1` | A second public key, only while the key is being replaced |

- **Who gets in:** a person who is already staff on that exercise in Pulse, under the same email address as their Cadence
  account, which Cadence must have verified. Their role is the one they hold in Pulse. No account is ever created.
- **What the session can do:** everything their role allows in that one exercise. It cannot switch exercise or manage the
  organization, its exercise list or its persona library; for that, sign in to Pulse directly. It ends after 12 hours at most.
- **Replace the key:** run the script again. Both APIs are stopped and started, one after the other, so that no
  old process keeps the old key.
- **If the private key may have leaked:** run the script with `off` at the end. It stops and starts Pulse first, and
  from then on the key is refused. Run it again without `off` for a new key.
  Sessions already open continue until they end; disable a person to end theirs.
- **Signing out of Cadence does not sign out of Pulse.** On a shared computer, sign out of both.
- **Every attempt** on a known exercise is a `login` event with `"method": "cadence"`. Its `reference` is the same number that
  Cadence writes to its own audit log. A refusal carries the real reason, which the person is not shown. When the statement
  itself was not valid, or the setting is off, the event has the reason only, because nothing in the statement can be trusted.

## Signing in with a work account

Staff can sign in with the account their employer gives them, next to email and password. It is off until an environment has
the settings below. It works without Cadence, which has the same feature with its own copy of the code.

- **Who gets in:** a person who is already enabled staff in Pulse under the same email address, with
  the role they hold there. Nothing about roles or groups is read from the work account.
- **Somebody new** from a listed organization gets no access, but is listed on the People page as **Waiting for access** until an
  administrator gives them a role. They wait in the organization that has an administrator in the same email domain. If several
  organizations do, they must start at their organization's own address (`/o/...`), and if none does they are told to ask their
  administrator.
- **Whose accounts:** the customer's tenant must be listed, together with the email domains it may speak for. Both must match
  exactly, and a subdomain needs its own entry. List a domain only after confirming that the customer owns it. Guests in a
  customer's tenant and personal Microsoft accounts are refused.
- **After the first time,** the person is recognized by the permanent id of their work account and not by email. The connection
  ends if their email in Pulse changes. Disabling and enabling them on the People page also ends it, so that a new work account
  can be connected.
- **Somebody leaves:** disable them in Pulse, which ends their sessions. Disabling them at Microsoft stops new sign-ins only.
  A session lasts 12 hours at most.
- **Players** are not affected. They keep their links, cards and passwords.

**Turn it on** in Azure Cloud Shell (Bash) with [`scripts/work-accounts.sh`](../scripts/work-accounts.sh), which does Pulse and
Cadence together. It restarts both APIs, so do it at a quiet time, never during an exercise:

```bash
bash work-accounts.sh uat on 'tenant-id=agency.gov,sub.agency.gov; other-tenant-id=city.org'
bash work-accounts.sh production <production subscription id> on '...'
```

- It registers one app for Pulse and one for Cadence, for each environment, that can only sign people in: they cannot read
  anything in a customer's directory. It then writes the settings below in both web apps and both repositories.
- The registrations may live in any Microsoft directory you can register apps in, because customers sign in from their own. If
  registering is refused, ask that directory's administrator for the Application Developer role.
- It gives each app its own name and icon (`scripts/icons/`) on Microsoft's approval screen. Microsoft shows "unverified" there
  until the publisher is verified, which needs a verified Microsoft AI Cloud Partner account and is done in the Entra admin
  center.
- To add or remove a customer, run it again with the whole list. A customer finds their tenant id in the Microsoft Entra admin
  center, on the Overview page.
- `check` shows who is trusted and when the client secrets end, `renew` replaces them (they last a year), and `off` turns it off.
- **A customer's first time:** many organizations let only their IT approve a new app. Until then their staff see "Need admin
  approval" or "Request sent". `on` prints one approval link per app for each customer: send them to an administrator there
  (Cloud Application Administrator or higher), who needs no account in Pulse or Cadence. The approval is per environment and
  covers their whole organization. Nobody but the customer can give it.
- **US government clouds:** a customer on `login.microsoftonline.us` (GCC High or DoD) needs a registration made in that cloud
  and its own `Authority`. The script and the infrastructure files do not do that yet.

| GitHub environment secret | App setting | Value |
|---|---|---|
| `SSO_MICROSOFT_CLIENT_ID` | `Sso__Providers__microsoft__ClientId` | Application (client) id. The feature is on when this is set |
| `SSO_MICROSOFT_CLIENT_SECRET` | `Sso__Providers__microsoft__ClientSecret` | Client secret. It expires: replace it before then |
| `SSO_MICROSOFT_TRUSTED` | `Sso__Providers__microsoft__Trusted` | `tenant-id=agency.gov,sub.agency.gov; other-tenant-id=city.org` |

**Deploy Infrastructure** writes the app settings, with `Sso__Enabled` and `Sso__CallbackUrl`
(`https://<api host>/api/auth/sso/callback`, which must match the registration exactly). There is no admin page for them on
purpose: whoever can change them can sign in as any staff member in the listed domains. If they are wrong, work accounts stay
off, the log says why, and everything else runs as usual.

Another OpenID Connect provider takes the same settings under its own key, with `Entra` set to `false`, its `Authority` and
`DisplayName`, and `Trusted` as a plain list of domains. It must send `email` and `email_verified`. The infrastructure files
carry only the Microsoft one so far.

## Trusted proxy (forwarded headers, #480)

Behind App Service every request arrives from the platform front end, so without forwarded headers every
per-IP rate limiter (staff login, join link, day word, ...) shares **one** bucket — a 100-person StartEx can
lock everyone out. `UsePulseForwardedHeaders()` restores the client IP (`X-Forwarded-For`) and the original
scheme (`X-Forwarded-Proto`), but **only from peers you configure**:

| App setting | Meaning |
|---|---|
| `ForwardedHeaders__KnownNetworks__0`, `__1`, ... | Trusted proxy networks, CIDR (e.g. `10.0.0.0/8`) |
| `ForwardedHeaders__KnownProxies__0`, `__1`, ... | Trusted proxy addresses (e.g. `10.0.0.4`) |
| `ForwardedHeaders__ForwardLimit` | Hops honored, right to left. Default `1` (the single front end); leave it |

- **Unset = trust no one.** With no entries the middleware is not added at all, so the limiter keeps the
  proxy-collapsed behavior. Do not leave UAT unset before a large exercise.
- **App Service (Linux):** the front end's internal addresses are not published. Microsoft's guidance for
  Linux App Service is to trust the private ranges the platform uses: `10.0.0.0/8`, `172.16.0.0/12`,
  `192.168.0.0/16`. This is safe here because the worker is reachable only through the front end; a client
  cannot connect from those ranges directly. If the app is ever put behind another hop (Front Door, App
  Gateway), add that hop and revisit `ForwardLimit`.
- **Keep `ASPNETCORE_FORWARDEDHEADERS_ENABLED=false`** (pinned in `webapp.bicep`). When true, that framework switch adds
  its own forwarded-headers middleware that trusts **every** peer. App Service on Linux can set it on the platform
  side, so the host does **not** refuse to start: it removes that framework middleware, honors only the trust list
  above, and logs a critical warning naming the key. (An earlier version refused to start; that took UAT down with a
  503 on 2026-10-17.)
- `X-Forwarded-Host` is never honored. The exercise comes from the site a request names (`X-Pulse-Site`, #322), or from
  `Host` when it names none. Both are the client's choice; the session check, not the address, keeps exercises apart.
- **Check it worked:** after a deploy, two people on different networks should each get their own staff-login
  limit (10 failed attempts per minute). If one person's failures lock out the other, the networks are not
  configured.
- **Shared networks still share a limit.** The limiters partition on the client's **public** IP. Everyone behind
  one NAT (venue Wi-Fi, an agency VPN, a corporate proxy) is one client to Pulse. For a large single-site exercise,
  raise the per-policy permits ahead of StartEx without a deploy. Every sign-in limiter is a fixed 1-minute window
  per public IP. The "100 people" column is what `webapp.bicep` sets for UAT (#934):

  | App setting | Routes | Default | 100 people, one address |
  |---|---|---|---|
  | `Authentication__EasyLogin__JoinPermitPerMinute` | `POST /api/auth/join` (personal link / QR) | 30 | **200** |
  | `Authentication__EasyLogin__GuestJoinPermitPerMinute` | `POST /api/auth/guest` (group link, off by default) | 100 | 200 (not set) |
  | `Authentication__EasyLogin__WordPermitPerMinute` | `POST /api/auth/word` (day word) | 10 | **100** |
  | `Authentication__RateLimits__ParticipantLoginPerMinute` | `POST /api/auth/login`, participant forgot-password | 10 | **100** |
  | `Authentication__RateLimits__SharedLoginPerMinute` | `POST /api/auth/shared` (view-only code) | 5 | **100** |
  | `Authentication__RateLimits__SessionPerMinute` | `GET /api/session`, `POST /api/auth/refresh`, `/logout` | 60 | **600** |
  | `Authentication__RateLimits__StaffLoginPerMinute` | `POST /api/auth/staff/login`, staff forgot-password, password reset | 10 | 10 (not set) |

  A missing, non-integer or non-positive value keeps the default, so a typo never disables a limiter. Changing an
  app setting restarts the App Service worker, which interrupts every exercise for a moment and turns off automatic
  sending, swamped mode and ambient chatter. Do it at least 30 minutes before StartEx, never during play.

  **Where the numbers come from.** Two minutes is two windows, so a limit admits twice its value in that time.
  - *Sign-in:* one request per person on every route. 100 a minute admits everyone in the first window if nobody
    mistypes, and lets everyone try twice in two minutes. Personal links get 200 because people re-tap and re-scan.
  - *Session:* one request per page load after sign-in, one per reload, one per token refresh (each person, about
    every 60 minutes) and one per sign-out. A page load with no session is refused before the limiter and costs
    nothing; one with an expired access token costs two (the refresh, then the repeated read). Allowing five each is
    500 in one minute.
  - *Past the limit* the person sees "Too many tries" (link, word), a general failure message (password, view-only
    code) or the "Reconnecting" screen with a Try again button (session). Sign-ins and
    page loads are never retried automatically. An open page whose token refresh was refused tries again no sooner
    than 15 seconds later, so a full window does not start a retry storm.
  - *A temporary password* also spends one password-reset request, limited to 10 a minute per address. Staff issue
    those one person at a time, so do not plan a whole room around them.

  **What still stops guessing from one address.** Raising a limit raises what one address can try, so only the
  participant limits go up:

  | Credential | Per-account protection (unchanged) | Per address, per minute |
  |---|---|---|
  | Personal link | 128-bit random token, not guessable | 200 |
  | Group link | 128-bit random token, not guessable; a leaked one is bounded by its guest limit | 100 |
  | View-only code | The code locks for 15 minutes after 10 wrong tries in a row (see below) | 100 |
  | Staff password | Person locked after 5 failures, 15 minutes and doubling | 10 |
  | Day word | **None, by design** (a lockout would let one script shut everyone out) | 100 |
  | Participant password | **None** | 100 |

  The view-only lock is on the exercise's one code, not on a person: ten wrong tries in a row from anyone stop every
  new viewer for 15 minutes, unless staff rotate the code. Guesses sent in parallel can be under-counted, so the lock
  can trip late; that is acceptable because Pulse always generates the code (16 random characters).

  For the last two rows the per-address limit is the only brake. Let Pulse generate the day word (about 3.6 million
  combinations, valid one day) rather than typing a common one, and put `WordPermitPerMinute` and
  `ParticipantLoginPerMinute` back to the defaults after the event (the other three can stay). The next Deploy
  Infrastructure run sets the `webapp.bicep` values again, so change them there too if the lower ones should last.

## Retire the PWA service worker

To retire the PWA service worker: copy `src/frontend/public/sw-killswitch.js` over `src/frontend/public/sw.js`
and deploy. Every installed client unregisters on its next visit and reloads uncached (the kill switch
deletes all `pulse-shell-*` caches, unregisters itself and reloads open windows). Keep it deployed for at
least 30 days so infrequent devices also pick it up.

## Rollback

**Frontend (deploy-only):**

1. Find the last-good workflow run (green CI, working UAT).
2. Open that run and use **Re-run jobs** — SWA overwrites with the prior build. (Redeploy = rollback.)
   Note `workflow_dispatch` takes a **branch or tag ref**, not an arbitrary SHA, so re-running the old
   run is the way to target a specific commit.
3. Append an incident line below.

**Backend:** redeploying an earlier commit rolls back the *code*, but **not the schema** — the migration
script is idempotent-forward only and is never auto-reversed. A schema rollback means generating a
**down script** and applying it to `sqldb-pulse-uat` by hand (`Down` is C#; it is not something you run
directly):

```bash
dotnet ef migrations script <migration-to-undo> <target-migration> --idempotent --project src/Pulse.WebApi
```

where `<target-migration>` is the one you want to land back on. The arguments are **from, then to**: a down script
goes *from* the migration being undone *to* the one before it, so name the **newest** migration first. (Naming
the older one first generates an *up* script instead.)

Note that a `Down` is not guaranteed loss-free: where a migration widens a vocabulary, `Down` maps the
new values back onto the narrower legacy set, so distinctions collapse (and a `Down` **then** re-`Up` is
not identity-preserving — it silently reclassifies). Read the specific migration's `Down` before relying
on it. UAT is a disposable playground: for anything non-trivial, re-seeding from a clean database is
faster and more honest than unwinding a migration.

### AdminIdentityFoundation (A1b): deploy order and rollback

This migration replaces `StaffAssignments` with `People` + `Enrollments`. It also changes what a session
can carry: an org-admin session has `exerciseId: null`, and the role is a union of exercise and org roles.

**Deploy in a quiet window.** Pick a time with no live exercise. While the backend deploy runs, expect about 5 minutes
of failures on sign-in, staff assignments, the roster and exports:
- the migration takes schema locks while it applies;
- for about 3 minutes the old process runs on the new schema before the new code starts.
Everyone with an `orgAdmin` session must sign in again afterwards, because the migration revokes those sessions.

**Order: either works; backend first or both together is simplest.** The new bundle's session and staff-assignment
parsers accept both shapes:
- **The pre-A1 shape** (no `scope`, `world`, `isLead` or `personId`). The missing fields default to an exercise
  session, the world implied by the role, not lead, and no person.
- **The legacy exercise-scoped `orgAdmin` session and `orgAdmin` assignment row.** The bundle reads these as
  `planner`, which is what A1 migrates such people to; the old backend still authorizes them on the server.
- **The A1 shape.**

The old bundle ignores the new fields, so it keeps working against the new backend too, **except for org admins**:
it requires an exercise on every session, so org admins cannot use the console from the moment the backend lands until
the new bundle is serving. Do **not** cancel *Deploy
Backend* once its deploy job has started (see the cancel-and-re-dispatch rule above).

**Staff and participants on one origin: use separate browser profiles.** A1 enforces one world per browser. Signing in
as a participant signs out every staff tab in the same browser profile, and the reverse. On UAT, staff and participant
share one origin. For demos and testing, open the staff console and the participant views in **separate browser
profiles** (or one in a private window).

**Before the backend deploy, note the time.** Write down the UTC time just before *Deploy Backend* starts its deploy
job. That is the point-in-time-restore (PITR) target if a rollback is needed.

**Rollback order of preference:**

1. **Forward-fix.** Preferred. Most problems after this deploy are code problems, not data problems, and a fix on
   `main` redeploys in minutes without touching the data.
2. **PITR to the noted time.** If the data is wrong, restore `sqldb-pulse-uat` to the time noted above (Azure portal
   → the database → *Restore*, as a new database, then swap the connection string). Then redeploy the backend and
   frontend from the commit before the merge, **backend first, frontend second**. Anything written after the noted
   time is lost. Both bundles read the restored pre-A1 session shape, so the order of the two redeploys does not
   matter; org-scope sign-in simply stops working once the old backend is back.
3. **The migration's `Down`.** Last resort. It is reversible but **not loss-free**:
   - `StaffAssignments` come back with the same ids, and `Accounts.Role` / `PersonaId` are restored from enrollments.
   - A person who was both a planner and an org admin comes back as `orgAdmin` only.
   - Org-scope sessions are deleted (they have no exercise to point at).
   - A person who holds an `OrgRole` but has no enrollments loses admin access entirely: the pre-A1 schema keeps
     org-admin access only on per-exercise rows. Re-grant it by hand after `Down` if needed.
   - Everything that exists only from A1 on is dropped: people's emails and passwords, org audit events, login
     choices, organization slugs, `FirstLiveAt`.

### A2CredentialFoundation (#576): pre-check, deploy order and rollback

This migration adds the `CredentialTokens` table (invite and reset links, stored as SHA-256 hashes only), three
schema-only columns (`People.AvatarBlobName`, `Exercises.SignInMethods` defaulting to 7 = all three participant sign-in
methods, `MediaAssets.UploadedByAccountId`), and `Enrollments.DeletedAt`: removing a staff member from an exercise now
keeps the row as history instead of deleting it. No existing row changes meaning, and nothing is backfilled.

**Pre-check (read-only, run against the target database before the deploy).** Each query must return what its comment
says; anything else means the database is not at the expected post-A3 shape, so stop and investigate:

```sql
SELECT TOP 1 [MigrationId] FROM [__EFMigrationsHistory] ORDER BY [MigrationId] DESC;
-- expect 20261030173000_A3SetupContentParticipantName (A3, #670, is applied first)
SELECT OBJECT_ID('CredentialTokens') AS CredentialTokens,
       COL_LENGTH('Enrollments', 'DeletedAt') AS DeletedAt,
       COL_LENGTH('Exercises', 'SignInMethods') AS SignInMethods;
-- expect NULL, NULL, NULL
SELECT [ExerciseId], [PersonId], COUNT(*) FROM [Enrollments] WHERE [PersonId] IS NOT NULL
GROUP BY [ExerciseId], [PersonId] HAVING COUNT(*) > 1;
-- expect no rows (already enforced by the A1 unique index; the A2 index only loosens it)
SELECT [ExerciseId], COUNT(*) FROM [Enrollments] WHERE [IsLead] = 1 GROUP BY [ExerciseId] HAVING COUNT(*) > 1;
-- expect no rows
```

**Deploy order: after A3 (#670) is applied, in a quiet window; backend and frontend from the same merge.** A2's migration
sorts after A3's (`20261030173000_A3SetupContentParticipantName`); deploy it only once A3 is on UAT. Existing routes keep
their wire shapes, but the admin reset link points at the new `/staff/reset` page, so the frontend must be serving
before any org admin issues a link (a backend-only deploy hands out links that land on the SPA fallback). The
migration takes brief schema locks on `Enrollments`, `Exercises`, `People` and `MediaAssets`. The new routes are
`POST /api/auth/password/reset` (pre-auth) and `POST /api/org/people/{personId}/password-reset` (org admin). Email is
not sent anywhere yet: the admin reset returns the link once, for the admin to hand over.

**Rollback.** Forward-fix is preferred. The migration's `Down` is reversible but **not loss-free**: every issued invite
and reset link stops working (the table is dropped), staff avatar names and upload attribution are dropped, and every
removed (soft-deleted) enrollment row is hard-deleted first, which is what removal did before A2. EF generates a
rollback script when the FROM migration is newer than the TO migration:
`dotnet ef migrations script 20261106153923_A2CredentialFoundation 20261030173000_A3SetupContentParticipantName --project src/Pulse.WebApi`.

### PersonSoftDelete (#885): deploy and rollback

Adds one nullable column, `People.DeletedAt`, for the org admin's **Delete** of a person (a soft delete).

**Deploy in a quiet window.** The column add is metadata-only, but the migration takes a brief schema lock on
`People`, which every sign-in, refresh and session check reads. Expect a stall of a few seconds while it applies, and
about 3 minutes of the old process on the new schema (harmless: the old code ignores the column). Backend and
frontend from the same merge, in either order: an old bundle simply has no **Delete** button, and a new bundle
against the old backend shows an error on **Delete** (the old backend has no such route) until the backend deploys.

**Rollback.** Forward-fix is preferred. `Down` drops the column. It is **not loss-free**: every deleted person
becomes an ordinary disabled person with no email or password (they still cannot sign in, and their enrollments stay
removed), and they reappear in the People directory. EF generates the rollback script with
`dotnet ef migrations script 20261214142356_PersonSoftDelete 20261106153923_A2CredentialFoundation --project src/Pulse.WebApi`.

### EasyLogin_GroupLink (easy-login/15): deploy, switch on and rollback

Adds the `ExerciseGroupLinks` table and one nullable column with a filtered unique index,
`Accounts.GuestJoinKeyHash`. Existing rows are unchanged. The migration takes a brief schema lock on `Accounts`, so
deploy outside play. Backend and frontend in either order: against an older backend the new frontend shows no panel.

**It ships switched off.** It lets guests create their own accounts, an exception to COR-011 approved on 2026-12-26.

| App setting | Default | Meaning |
|---|---|---|
| `Authentication__EasyLogin__GroupLinkEnabled` | off | `true` switches it on; anything else is off |
| `Authentication__EasyLogin__GuestJoinPermitPerMinute` | 100 | Joins a minute from one public address |
| `Authentication__EasyLogin__GroupLinkValidDays` | 30 | Days a new or replaced link lasts (1 to 90) |

- **Switch on** by setting it on the App Service. That restarts the API and drops the engine's in-memory state, so do
  it at least 30 minutes before StartEx. `webapp.bicep` does not set it: add it there too, or the next Deploy
  Infrastructure run may remove it.
- **For a group behind one address** also check `Authentication__RateLimits__SessionPerMinute` (600 on UAT). Its
  default of 60 is too low for 50 people arriving together.
- **Stop new guests at once:** **Close link** on the Participants page, no restart. Setting it back to off stops every
  exercise's link (with a restart). Neither signs out guests who are in; use **Disable** on the roster for that.

**Rollback.** Switching it off is enough. An older backend also runs on the new schema, as it ignores both additions.
`Down` drops the table and the column: links and the "Joined by group link" mark are lost, while guests keep their
accounts and posts. EF generates the script with
`dotnet ef migrations script 20261226152557_EasyLogin_GroupLink 20261225024247_CadenceLinkKeys --project src/Pulse.WebApi`
(if another migration has landed between them, name that one instead).

### AccountTemporaryPassword (#576): deploy and rollback

Adds one nullable column, `Accounts.TemporaryPasswordExpiresAt` (`datetimeoffset`), for the planner's or controller's
one-time **temporary password** for a participant with no email (story 21, decision 8). No existing row changes meaning
and nothing is backfilled: every existing account reads `NULL` and signs in exactly as before.

**Deploy in a quiet window.** The column add is metadata-only, but the migration takes a brief schema lock on
`Accounts`, which every participant password, link and day-word sign-in reads. Expect a stall of a few seconds while it
applies, and about 3 minutes of the old process on the new schema (harmless: the old code ignores the column). Backend
and frontend from the same merge, backend first: the new routes are `POST /api/auth/password/forgot` and
`POST /api/auth/participant/password/forgot` (pre-auth, always `202`), `POST /api/staff/roster/{id}/password-reset` and
`POST /api/staff/roster/{id}/temporary-password` (planner / controller), and `POST /api/auth/password/reset` now also
redeems participant links. An old bundle simply has no forgot / reset / temporary-password screens; a new bundle against
the old backend gets `404` from the new routes until the backend deploys.

**Email.** With no credential mailer configured (UAT today), both forgot-password routes answer `202` and issue nothing
(decision 6); the admin and participant resets are copy-link only. Real delivery arrives with #895. The forgot-password
wall-clock floor is `Authentication:ForgotPasswordTiming:FloorMilliseconds` (default 1000; never set it to 0 outside
tests).

**Rollback.** Forward-fix is preferred. `Down` drops the column. It is **not loss-free**: an outstanding temporary
password stops being treated as temporary and becomes an ordinary password (it keeps working past its 72 hours and no
longer forces a change). If that matters, have staff issue a fresh reset link or temporary password after the rollback.
EF generates the rollback script with
`dotnet ef migrations script 20261215185524_AccountTemporaryPassword 20261214142356_PersonSoftDelete --project src/Pulse.WebApi`.

### PersonaCreatedByStaffUser (#55): deploy and rollback

Adds one nullable column, `Personas.CreatedByStaffUserId` (`uniqueidentifier`, no foreign key, no index), recording which
staff user created a persona through the new `POST /api/staff/personas` (persona-management story 03). Nothing is
backfilled: every existing persona (seeded cast, roster citizens, ops-bound) reads `NULL`, so its handle stays
immutable exactly as before.

**Deploy in a quiet window.** The column add is metadata-only, but the migration takes a brief schema lock on
`Personas`, which every feed, profile and composer read touches. Expect a stall of a few seconds while it applies, and
about 3 minutes of the old process on the new schema (harmless: the old code ignores the column). Backend and frontend
from the same merge, backend first: an old bundle simply has no **New persona** action or Settings → **Personas**
section; a new bundle against the old backend gets `405` from the create route and a `400` (unknown field) on a handle
edit until the backend deploys.

**Rollback.** Forward-fix is preferred. `Down` drops the column. It is loss-free for content (every persona, post and
reference stays), but staff-created personas lose their "created by staff" mark: their handles become immutable and the
Settings list shows them as **Built in**. EF generates the rollback script with
`dotnet ef migrations script 20261216182921_PersonaCreatedByStaffUser 20261215185524_AccountTemporaryPassword --project src/Pulse.WebApi`.

### PersonaTemplatesAndArchive (#53): deploy and rollback

Gives `PersonaTemplates` (the organization persona library, persona-management story 01) its authoring columns: `Kind`,
`PersonaType`, `Verified`, `AudienceBand`, `Bio`, `VoiceNotes`, `Backstory`, `ArchivedAt`, `CreatedAt`, `UpdatedAt`,
`CreatedByStaffUserId`. It narrows `PersonaTemplates.Handle` to `nvarchar(256)` and adds the unique index
`IX_PersonaTemplates_OrganizationId_Handle` (a handle is unique per organization, case-insensitive under the database
collation). It adds three nullable columns to `Personas`: `VoiceNotes`, `Backstory`, `ArchivedAt`. Existing template rows
are backfilled by column defaults: `human` / `citizen` / unverified / `nano` / voice notes `(none yet)` / both timestamps
the migration time. Existing personas read `NULL` for all three new columns. Nothing is archived. The next engine seed
writes the catalog voice notes onto seeded personas that have none.

**Pre-flight.** Before it changes anything, the migration throws if any organization has two template rows with the same
handle, or if any template handle is longer than 256 characters. Either case fails the deploy with nothing changed.
Run this against the target database first, and rename or remove any rows it returns:
`SELECT OrganizationId, Handle, COUNT(*) FROM PersonaTemplates GROUP BY OrganizationId, Handle HAVING COUNT(*) > 1`.

**Deploy in a quiet window.** The migration takes a brief schema lock on `Personas` (every feed, profile and composer
read touches it) and on `PersonaTemplates`. Expect a stall of a few seconds. The old process on the new schema is
harmless: it ignores the new columns, and its template inserts get the column defaults. Deploy the backend first, then
the frontend from the same merge. An old bundle has no library or archive actions. A new bundle against the old backend
gets `404` from the library and archive routes, and `400` (unknown field) when it sends `templateId`, `voiceNotes` or
`backstory`.

**Rollback.** Forward-fix is preferred. `Down` drops the new columns and the unique index, and widens the handle again.
Content is kept: every template's name and handle, and every persona, post and reference. You lose template authoring
(type, band, verification, bio, voice notes, backstory), template and persona archive state, and staff-authored persona
voice notes and backstories. Archived personas come back as active, and the engine can cast them again on the next seed.
EF generates the rollback script with
`dotnet ef migrations script 20261216210733_PersonaTemplatesAndArchive 20261216182921_PersonaCreatedByStaffUser --project src/Pulse.WebApi`.

### PersonaTemplateAvatars (#57): deploy and rollback

Template avatars (persona-management story 05). Creates the table `OrganizationMediaAssets` (organization-owned images:
today only template avatars, with a unique `BlobName` and an index on `OrganizationId`). Adds two nullable columns to
`PersonaTemplates`: `AvatarLibraryId` (`nvarchar(128)`, a bundled-library id such as `citizen/citizen-curly-teal`) and
`AvatarOrganizationMediaId` (a foreign key to `OrganizationMediaAssets`, Restrict). The check constraint
`CK_PersonaTemplates_OneAvatarSource` allows at most one of the two. Additive only: every existing template reads `NULL`
for both, so it has no avatar, exactly as before. Nothing is backfilled.

Template uploads are stored in the same private media container as exercise media, under the prefix
`org/{organizationId}/templates/`. The App Service's managed identity already has the rights it needs there, so there is
no infrastructure change. A persona created from a template gets a COPY of the template's avatar in its exercise's media,
so participants only ever read ordinary exercise media.

**Deploy.** The migration takes a brief schema lock on `PersonaTemplates`, which only the staff library reads. The
old process on the new schema is harmless: it ignores the new table and columns. Deploy the backend first, then the
frontend from the same merge. An old bundle has no avatar library or template avatar field. A new bundle against the old
backend gets `404` from `/api/staff/avatar-library` and `POST /api/staff/persona-templates/avatar`, and `400` (unknown
field) when it sends `avatarLibraryId` or `avatarOrganizationMediaId`.

**Rollback.** Forward-fix is preferred. `Down` drops the foreign key, the check constraint, both columns and the
`OrganizationMediaAssets` table. Templates lose their avatars and render initials again. Personas keep theirs: each one is
an ordinary exercise image. The uploaded template images stay in the container under `org/` with no row pointing at
them; they are harmless and can be deleted by hand. EF generates the rollback script with
`dotnet ef migrations script 20261217142550_PersonaTemplateAvatars 20261216210733_PersonaTemplatesAndArchive --project src/Pulse.WebApi`.

### PersonaCasts (#54): deploy and rollback

Casts (persona-management story 02). Creates two tables. `PersonaCasts` holds an organization's named casts (unique
`IX_PersonaCasts_OrganizationId_Name`, case-insensitive under the database collation, archived casts included).
`PersonaCastMembers` holds each cast's templates in order (key `CastId` + `PersonaTemplateId`; both foreign keys
Restrict, the house rule, because casts and templates are only archived, never deleted). Additive only: no existing table, column or row
changes, and nothing is backfilled. New routes: `GET/POST /api/staff/persona-casts`, `GET/PATCH
/api/staff/persona-casts/{id}`, `POST /api/staff/persona-casts/{id}/archive` and `/restore`, and the exercise-scoped
`POST /api/staff/personas/seed-cast` (build and staged only). A seed writes one `org.persona.cast-seeded` org-audit row,
plus one `org.persona.castable-changed` row (reason `seed`) per persona put into the AI cast.

**Deploy.** The migration only creates the two tables, so it takes no lock on any existing table. The old process on
the new schema is harmless: it ignores both tables. Deploy the backend first, then the frontend from the same merge. A
new bundle against the old backend gets `404` from the cast routes and the seed route.

**Rollback.** Forward-fix is preferred. `Down` drops both tables, so every cast is lost; templates are untouched.
Personas already seeded stay as ordinary exercise personas (they point only at their template, never at a cast). EF
generates the rollback script with
`dotnet ef migrations script 20261217225739_PersonaCasts 20261217142550_PersonaTemplateAvatars --project src/Pulse.WebApi`.

### Avatar library drop-in folder (#57)

The bundled avatar library ships with the API in `AvatarLibrary/{personaType}/` next to the app (in the repo,
`src/Pulse.WebApi/AvatarLibrary/`). The type folders are the persona types: `agency`, `news-outlet`,
`weather-scientific` and `business` hold organization marks; `citizen`, `influencer` and `bad-actor` hold
head-and-shoulders portraits. The API reads the folder once, at startup.

- **Add images.** Put `.png`, `.jpg`/`.jpeg` or `.webp` files in a type folder and deploy. No code change. The file name
  without its extension becomes the id, so it must be lower-case letters, digits and hyphens, 64 characters at most
  (`citizen/flood-volunteer-02`). Each file must really be a PNG, JPEG or WebP (the contents are checked, not the
  extension) and at most 5 MB.
- **Labels.** Optionally add `library.json` to a type folder: `[{ "file": "flood-volunteer-02.png", "label": "Volunteer
  in a rain jacket" }]`. Without it, the label comes from the file name (`flood-volunteer-02` reads "Flood Volunteer 02").
- **Re-running the generator.** The folder is shared with `npm --prefix src/frontend run avatars:render`. The generator
  only removes files it lists in that folder's `.generated.json` and merges its labels into `library.json`, so your own
  files and label entries survive a re-run. Do not edit `.generated.json`, and do not delete a folder to "reset" it:
  the generated files come back on the next run. The API ignores dotfiles in these folders.
- **Replace the generated set.** Delete the generated PNGs from a folder and add the licensed ones. A template that named a
  removed image keeps the id, and a persona created from it starts without an avatar (the API logs a warning). Personas that
  already copied the image keep their copy.
- **Problems.** A file that breaks a rule is skipped and never served; the startup log names it ("Avatar library file
  citizen/x.png skipped: …"). An unknown folder is skipped the same way. A missing `AvatarLibrary` folder is an empty
  library, with a warning. The location can be changed with the `AvatarLibrary__Path` app setting (relative to the app
  folder); the default is `AvatarLibrary`.

## Warm SQL pool and load metrics (#1013)

SqlClient opens connections one at a time, so a pool that must grow under load makes requests queue. When 10 or more live
connections are open, the API opens 50 SQL connections in the background and only then uses them. It closes them about 5
minutes after the crowd leaves, so the serverless database can still auto-pause.

- **Check it.** The log line `SQL pool warmed: 50 connections opened in … ms` should appear shortly after the tenth person
  connects. Let it appear before starting a burst.
- **Change or turn it off.** App setting `Database__WarmPool__Size`; `0` turns it off. Changing it restarts the API.
- **Close the tabs afterwards.** What counts is open connections, not activity: ten or more tabs left open overnight keep
  the database awake, and billing, until fewer than ten remain.
- **After a database failover or resize.** Those cut the open connections, and the API does not warm the pool again by
  itself: it refills under load, slowly. If that happens before a burst, restart the API and wait for the log line.
- **Metrics.** While anyone is connected the API sends these to Application Insights (`customMetrics`) every 10 s. Sampling
  does not drop them:

| Metric | Points to a problem when |
|---|---|
| `pulse.sql.hard-connects` | above 0 during load, after the pool is warm: the pool is growing. Do not add readings up; one can repeat |
| `pulse.sql.active-hard-connections` | near 100: a pool may be full. It is the total for the default and warm pools, each limited to 100 (`Max Pool Size`) |
| `pulse.threadpool.delay_ms`, `pulse.threadpool.queue_length` | rising together: requests are waiting for a thread |
| `pulse.gc.pause_total_ms` | jumping between readings (it is a running total) |
| `pulse.server.cpu_worst_second_pct` | near 100: the whole server ran out of processor for a second or more, which one-minute averages hide |
| `pulse.server.steal_worst_second_pct` | well above 0: Azure withheld processor time from this server |

## Incident log

<!-- One dated line per incident: date · symptom · SHA · action taken. -->

_(none yet)_
