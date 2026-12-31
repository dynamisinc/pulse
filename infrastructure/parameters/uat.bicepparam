using '../main.bicep'

// ============================================================================
// UAT / Shared SandBox Environment Parameters
// Subscription:   Shared SandBox (2a127d53-c9bf-471a-8196-3155eae6cb1b)
// Resource Group: rg-pulse-uat-centralus
// ============================================================================
//
// Cost posture: Phase B0's backend (Pulse.WebApi + PulseDbContext) has landed, so this now deploys the
// App Service host (app-pulse-api-uat), Azure SQL (sqldb-pulse-uat), and App Insights alongside the
// Free-tier Static Web App. Storage (keyless blob media, demo-polish/01) is on for the demo;
// Communication (keyless email: participant personal links, easy-login/13, and staff invites/resets, #895) is ON. Before running the Deploy
// Infrastructure workflow, ensure the SQL_ADMIN_PASSWORD, JWT_SECRET_KEY, and (for login go-live,
// story login/06) BOOTSTRAP_SECRET + STAFF_IDENTITY_ACCOUNTS_JSON GitHub secrets are set on the uat
// environment.
// ============================================================================

param environment = 'uat'
param location = 'centralus'

// --- Cost / feature toggles ---------------------------------------------------
// Backend on (Phase B0 landed): App Insights + Azure SQL + App Service host now deploy.
// Storage on (demo-polish/01): stpulseuat with the PRIVATE post-media container, KEYLESS
// (allowSharedKeyAccess: false — no connection string or account key exists), and the App Service's
// managed identity granted Storage Blob Data Contributor at account scope. The grant needs the deploy
// SP's role-assignment write (already required by deployAi) and takes minutes to propagate — do not
// smoke-test media uploads in the first ~10 minutes after the deploy.
// Communication ON (#895, Tom 2026-12-15: UAT uses the Azure-managed sender, so no DNS work; a custom domain can
// come later through emailCustomDomain). It was OFF until after the 10/20 demo (Tom, 2026-10-14). Now on: acs-pulse-uat + email-pulse-uat with the Azure-managed sender
// domain (DoNotReply@<guid>.azurecomm.net, no DNS work), KEYLESS (disableLocalAuth: no connection string
// or access key exists), and the App Service's managed identity granted "Communication and Email Service
// Owner" on the Communication Service. Same deploy-SP role-assignment prerequisite and the same ~10 minute
// propagation wait as storage. The app settings Email__Endpoint + Email__SenderAddress switch the roster's
// "Email links" on AND the staff mailer (#895): staff invites, admin resets and the ops first-admin invite (and forgot
// password, once #576 lands) are then emailed, and re-invites / invite-this-person / the ops routes stop returning the link (CR-001).
// Email__SupportAddress (webapp.bicep default) is the footer of every credential email. Azure-managed domains are capped at 5 emails/minute and 10/hour per subscription (not
// raisable): fine for UAT testers, not for a real StartEx (that needs a verified custom domain + quota).
param deployMonitoring = true
param deployStorage = true
param deployDatabase = true
param deployBackend = true
param deployCommunication = true
// Flip to true when social-api/03-signalr-feed-host (B1 real-time) lands; bump signalRSkuName to
// Standard_S1 for real exercise load (Free_F1 caps at 20 connections / 20k msgs/day).
param deploySignalR = false

// --- E8 engine generation provider (engine-runtime/05, NFR-005 / ADP-025) ----
// deployAi = true stands up aif-pulse-uat (Cognitive Services / AIServices) with the `standard`
// (gpt-5.4) and `ambient` (gpt-5.4-mini) model deployments, keyless (disableLocalAuth), and grants the
// App Service's system-assigned identity "Cognitive Services OpenAI User" on it. This is PROVISIONING
// ONLY: with generationProviderLive = false below, the App Service still resolves
// Generation:Provider = Fake, so no application code can reach the endpoint and NOTHING egresses.
// Idempotent — re-running the deploy neither fails nor duplicates the deployments.
param deployAi = true

// ⚠ THE LIVE-TRAFFIC GATE (TIER-2, NFR-005 / ADP-025). Deliberately SEPARATE from deployAi: flipping
// this — and only this — points the engine's generate stage at the live governed model
// (Generation:Provider = AzureOpenAI), i.e. real LLM egress of world/persona content.
//
// DO NOT set this true until docs/features/engine-runtime/PROVIDER-GOVERNANCE.md §8 is SIGNED (all five
// boxes ticked, signer + date entered) for this environment. §8 carries the four evidence items
// (governance contract, fail-closed gate green in CI, measured p95 vs the 10s degraded-mode threshold,
// InjectionRedTeam 10/10 live). The startup gate (GenerationGovernance.Validate) is the mechanical
// backstop; this toggle is the contractual one. Both must hold.
//
// Cost, once live: ~$0.61/exercise-hour at the measured Ambient rate while a storyline is active
// (MEASURED-RESULTS.md). Cheap, not free — flip it back to false after a verification pass rather than
// leaving it on indefinitely.
//
// SIGNED 2026-10-16 (Tom Bull) — PROVIDER-GOVERNANCE.md §8, uat / Ambient; Suggest default,
// Delayed-auto + swamped mode authorized: lead-only to turn on, any controller to turn off
// (§8 "Authorized autonomy" amendment).
param generationProviderLive = true

// The two §2 governance attestations, asserted HERE BY A HUMAN — deliberately not derived from deployAi,
// so GenerationGovernance.Validate remains an independent startup gate that can actually fire rather than
// a restatement of "did we deploy the account".
//
// LEFT FALSE until PROVIDER-GOVERNANCE.md §8 is signed: the signer sets these to true in the SAME
// reviewed commit as generationProviderLive. Nothing is attested yet. Until then, a stray flip of
// generationProviderLive alone fails startup by design (GenerationConfigurationException) instead of
// egressing unattested content — pre-typing them here would disarm exactly that backstop.
//
// The justification for setting them TRUE at signing time (not a claim that they are true now) is
// §8 evidence item (i):
//   - TenantBounded:      aif-pulse-uat is a single-tenant Cognitive Services account with
//                         disableLocalAuth (keyless Entra only, no API key exists) and no
//                         shared/public inference.
//   - NoTrainingAttested: Azure OpenAI Service does not use customer prompts/completions to train
//                         models (Microsoft product terms).
// Both also default to FALSE in main.bicep, so any other/future environment parameter file that omits
// them asserts nothing (fail closed). Harmless today: with generationProviderLive = false the App Service
// resolves Generation:Provider = Fake, whose in-process posture is compliant by construction and never
// runs the governance gate.
// Attested by the §8 signer (Tom Bull, 2026-10-16) after verifying evidence (i) against Azure.
param generationTenantBounded = true
param generationNoTrainingAttested = true

// ⚠ Autonomous ambient chatter (ambient-chatter story 01, AC0) — App Service setting
// Generation__Governance__AmbientAutonomyAuthorized. When false, the engine settings POST rejects ambient mode
// `autonomous` with a 400 (review mode still works). Stated explicitly rather than left to the main.bicep default.
// AUTHORIZED for uat by PROVIDER-GOVERNANCE §8 amendment 2 (signed: Tom Bull, 2026-10-19; #593). Raising an exercise to
// `autonomous` is lead-controller only (A1c). Set back to false to withdraw the authorization.
param generationAmbientAutonomyAuthorized = true

// ⚠ Timeout auto-send (swamped mode) — App Service setting Generation__Governance__TimeoutAutoSendAuthorized. When
// false, turning swamped mode ON is refused with a 400 and an expired Delayed-auto countdown always holds for a human.
// Phase 2 (PROVIDER-GOVERNANCE §8 amendment 1): AUTHORIZED. A1c's lead-controller gate is on main (#615, smoke passed
// 2026-10-19) and the console toggle now drives the server. Only the lead may turn swamped mode on; any controller may
// turn it off; the kill switch, degraded mode and cut-to-Fake all hold expired countdowns. Revert to false to withdraw.
// ⚠ SINGLE-INSTANCE ASSUMPTION: swamped mode (and the rest of the autonomy state) is held in memory per process. uat must
// stay single-instance (App Service plan B1, capacity 1; appserviceplan.bicep) while this is true. Scaling out would let
// instances disagree about swamped mode. Before adding instances, set this back to false (see docs/OPERATE.md).
param generationTimeoutAutoSendAuthorized = true

// Flip to true (with deployAi) to also deploy the Claude-on-Foundry tiers for the E8 provider
// comparison. Requires a Claude-eligible subscription; the Anthropic Marketplace offer is auto-accepted
// from the attestation below. Set the org name to the real entity using the model.
param deployClaude = false
param claudeOrganizationName = 'Dynamis'

// --- Static Web App (participant/staff SPA host) ------------------------------
param repositoryUrl = 'https://github.com/dynamisinc/pulse'
// Custom domain bound to stapp-pulse-uat. Requires the GoDaddy CNAME
// pulse-uat -> lively-river-0ce317010.7.azurestaticapps.net (registrar-side).
// The clean pulse.cobrasoftware.com is reserved for a future prod environment.
param staticWebAppCustomDomain = 'pulse-uat.cobrasoftware.com'

// --- Hosting (only used once deployBackend = true) ----------------------------
param hostingModel = 'webapi'
// UAT was moved from B1 to P1v3 by hand on 2026-12-24 for the load test and demo (#935). Declared here so an infrastructure
// run does not put it back. To go back to B1, remove these two lines and redeploy; that restarts the API.
param appServicePlanSkuName = 'P1v3'
param appServicePlanSkuTier = 'PremiumV3'
param frontendUrl = 'https://pulse-uat.cobrasoftware.com'

// #941 (JD-16): End is turned off for the demo exercise(s), so a stray End cannot lose them (an ended exercise cannot
// be reopened). Comma-separated exercise ids; add the second demo exercise's id once it exists. Remove an id to allow
// End again. Changing this restarts the API, which drops every exercise's in-memory engine state: change it only at a
// quiet time, never during a run.
param endLockedExerciseIds = 'a72df119-81f2-48e3-acf6-c5d07a7682eb'

// #529: Cadence can send social media injects to an exercise and fire them, once a controller there makes a key. Set to
// false to refuse every key at once (the keys are kept). Changing this restarts the API, which drops every exercise's
// in-memory engine state: change it only at a quiet time, never during a run, and run the demo reset afterwards.
param cadenceLinkEnabled = true

// #529: Open in Pulse, from Cadence. On when the GitHub environment has a CADENCE_SIGN_ON_PUBLIC_KEY variable, which
// scripts/open-in-pulse.sh makes, together with the private half in the Cadence repository. See docs/OPERATE.md.
param cadenceSignOnEnabled = !empty(readEnvironmentVariable('CADENCE_SIGN_ON_PUBLIC_KEY', ''))
param cadenceSignOnPublicKey = readEnvironmentVariable('CADENCE_SIGN_ON_PUBLIC_KEY', '')

// Signing in with a work account. Off until the GitHub environment has these three secrets. See docs/OPERATE.md.
param ssoMicrosoftClientId = readEnvironmentVariable('SSO_MICROSOFT_CLIENT_ID', '')
param ssoMicrosoftClientSecret = readEnvironmentVariable('SSO_MICROSOFT_CLIENT_SECRET', '')
param ssoMicrosoftTrusted = readEnvironmentVariable('SSO_MICROSOFT_TRUSTED', '')

// --- SQL (deployDatabase = true) ----------------------------------------------
// The App Service connects via SQL auth (sqlAdminLogin/password → ConnectionStrings__DefaultConnection),
// so this deploys without the Entra admin. Optionally set sqlEntraAdminObjectId to also configure an
// Entra (AAD) admin on the SQL server — recommended for keyless/least-privilege access in a later
// hardening pass, but NOT required for B1 go-live.
param sqlAdminLogin = 'sqladmin'
param sqlAdminPassword = readEnvironmentVariable('SQL_ADMIN_PASSWORD', '')
// Entra admin — note the tenant UPN is @dynamiscobra.com (tenantDefaultDomain), not @dynamis.com.
param sqlEntraAdminLogin = 'tbull@dynamiscobra.com'
param sqlEntraAdminObjectId = '2b210ee5-c558-4eef-92ce-79186cae6595'

// --- Secrets — sourced from environment variables (set in CI from GitHub secrets)
param jwtSecretKey = readEnvironmentVariable('JWT_SECRET_KEY', '')
// Login/06 go-live secrets (see docs/features/login/06-uat-goLive-config-runbook.md). Both default empty
// (fail closed): an unset BOOTSTRAP_SECRET disables the seed endpoint; an unset/empty allowlist lets no
// staff sign in. Set these as `uat` environment GitHub secrets before running Deploy Infrastructure.
param bootstrapSecret = readEnvironmentVariable('BOOTSTRAP_SECRET', '')
param staffIdentityAccountsJson = readEnvironmentVariable('STAFF_IDENTITY_ACCOUNTS_JSON', '')
// No email secret: email is keyless (easy-login/13). The former emailConnectionString param is gone.

// --- Provider alert rules (engine-telemetry-tuning/04, NFR-009) ---------------
// Push alerts on the live generation provider (errors/breaker, latency 5 s warn / 10 s trip, call-volume
// spend proxy), emailed to the provider owner. Read-only over appi-pulse-uat's `dependencies` rows for
// aif-pulse-uat; requires deployMonitoring + deployAi (both on above). TIER-2 infra: Tom signs off.
// The owner's address is NEVER typed here: it comes from the PULSE_ALERT_OWNER_EMAIL secret on the uat
// GitHub environment (threaded by deploy-infrastructure.yml). An unset secret with alerts on FAILS the
// deploy with a clear message.
//
// ON since the 10/17 go-live (#571): Tom created the PULSE_ALERT_OWNER_EMAIL secret on the uat environment. If that
// secret is ever removed, every UAT infra deploy fails with a clear message until it is restored or this is set false. Thresholds can be overridden here for a forced test
// fire (e.g. param providerAlertCallsPerHourThreshold = 1), then reverted; see infrastructure/README.md.
param deployProviderAlerts = true // ON for the Saturday go-live: PULSE_ALERT_OWNER_EMAIL added to the uat environment (Tom, 2026-10-17)
param alertOwnerEmail = readEnvironmentVariable('PULSE_ALERT_OWNER_EMAIL', '')

// Group join link (easy-login 15), approved by Tom on 2026-12-26 for the 12 Jan demo. Staff still have to create a link.
// Changing this restarts the API: deploy it at a quiet time.
param groupLinkEnabled = true

// #679: an address for every exercise, <name>.pulse-uat.cobrasoftware.com. Approved 31 Dec 2026. The stages, in
// order, are off, prepare, serve and live; each has steps to do first: docs/features/exercise-isolation/EXERCISE-SITES-RUNBOOK.md.
// Any stage but off also needs appOwnsCors = true: the API, not App Service, then says which sites may call it (#322).
param appOwnsCors = true
param exerciseBaseDomain = 'pulse-uat.cobrasoftware.com'
param exerciseSitesStage = 'prepare'
