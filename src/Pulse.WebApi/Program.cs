using Microsoft.AspNetCore.Diagnostics.HealthChecks;
using Pulse.Core.Core.Extensions;
using Pulse.WebApi.Data.Extensions;
using Pulse.WebApi.Features.CadenceLink;
using Pulse.WebApi.Features.Diagnostics;
using Pulse.WebApi.Features.DirectMessages;     // direct-messages 01
using Pulse.WebApi.Features.DeviceCheck;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.EngineRuntime.Persistence;
using Pulse.WebApi.Features.EngineRuntime.Scenario;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.ExerciseConfiguration;
using Pulse.WebApi.Features.ExerciseConfiguration.Chrome;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Features.ExerciseConfiguration.PracticeMode;
using Pulse.WebApi.Features.ExerciseConfiguration.SignInMethods;
using Pulse.WebApi.Features.ExerciseResolution;
using Pulse.WebApi.Features.Identity.Accounts;
using Pulse.WebApi.Features.Identity.Credentials;    // #576
using Pulse.WebApi.Features.LiveAi;
using Pulse.WebApi.Features.Org.PeopleDirectory;             // #574
using Pulse.WebApi.Features.Identity.DayWord;        // easy-login 05
using Pulse.WebApi.Features.Identity.EasyLogin;      // easy-login 01
using Pulse.WebApi.Features.Identity.Enrollments;    // identity-auth-roles/16
using Pulse.WebApi.Features.Identity.GroupLink;      // easy-login 15
using Pulse.WebApi.Features.Identity.LinkCards;      // easy-login 04
using Pulse.WebApi.Features.Identity.LinkEmail;      // easy-login 13
using Pulse.WebApi.Features.Identity.PersonalLinks;  // easy-login 03
using Pulse.WebApi.Features.Identity.Roster;         // easy-login 02
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Identity.SharedAccess;
using Pulse.WebApi.Features.Identity.Sso;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Injects;
using Pulse.WebApi.Features.Injects.Import;         // demo-feedback 03
using Pulse.WebApi.Features.Exports;                // demo-feedback 02
using Pulse.WebApi.Features.Evaluation;             // evaluation-timeline 05
using Pulse.WebApi.Features.Social.Pins;            // demo-feedback 04
using Pulse.WebApi.Features.WhiteNoise;             // demo-feedback 05
using Pulse.WebApi.Features.Channels;               // channels-foundation 01
using Pulse.WebApi.Features.Press;                  // press-room 01
using Pulse.WebApi.Features.Weather;                // weather-source 01
using Pulse.WebApi.Features.Portal;                 // exercise-portal 03
using Pulse.WebApi.Features.Portal.Resources;       // exercise-portal 04
using Pulse.WebApi.Features.News;                   // news-network 01
using Pulse.WebApi.Features.ExerciseLifecycleAdmin;
using Pulse.WebApi.Features.Media; // demo-polish BM
using Pulse.WebApi.Features.Ops.Build;            // #617
using Pulse.WebApi.Features.Ops.Bootstrap;
using Pulse.WebApi.Features.Ops.Organizations; // #575b
using Pulse.WebApi.Features.Ops.EngineContentSeed;
using Pulse.WebApi.Features.Ops.OrgAdminSeed;
using Pulse.WebApi.Features.OrganizationResolution;
using Pulse.WebApi.Features.ParticipantShell;
using Pulse.WebApi.Features.ReadyScenarios;
using Pulse.WebApi.Features.Realtime;
using Pulse.WebApi.Features.Social;
using Pulse.WebApi.Features.Social.Moderation; // demo-polish B6
using Pulse.WebApi.Features.Social.PersonaAdmin; // demo-polish PE-BE
using Pulse.WebApi.Features.Social.Reactions;  // demo-polish B3
using Pulse.WebApi.Features.Social.Editing;
using Pulse.WebApi.Features.TrustedProxy; // identity-auth-roles/18 (#480)

// Pulse.WebApi — the first runtime for the Pulse.Core engine (docs/BACKEND_ROADMAP.md §4, Phase B0).
// This composition root is orchestrator-owned from here on: only a story that adds a *new* DI
// registration (e.g. story 02's AddPulsePersistence) may add a line here, serially, between waves.
// Endpoint-only additions (a new [ApiController]) need no edit at all — AddControllers()/
// MapControllers() are registered once, below.

const string FrontendCorsPolicy = "FrontendCors";

var builder = WebApplication.CreateBuilder(args);

// #1013: a console nobody is reading must never stop a request.
builder.Services.AddNonBlockingConsoleLogging();
builder.Services.AddApiCompression();

// The engine's existing composition root (Pulse.Core, unmodified) — prompt assembler, tier policy,
// and the config-selected generation provider. The committed default is Fake (see appsettings.json),
// so CI/tests never reach a live endpoint. Story 04 (#288, Tier-2): the Fake->AzureOpenAI "flip" is a
// GOVERNED-CONFIG action in the deployed environment (Generation:Provider=AzureOpenAI + the governance
// keys, sourced from ai.bicep outputs — see appsettings.Generation.Example.json / PROVIDER-GOVERNANCE.md),
// NOT a committed code change: AddEngineGeneration fails closed at startup on ungoverned config, so
// committing AzureOpenAI here would (correctly) break the keyless CI build. Provider is config, not code.
builder.Services.AddEngineGeneration(builder.Configuration);

// Engine-runtime foundations (feature/engine-runtime) — orchestrator-wired between waves, each behind its
// own extension (this file never gains engine logic). Wave 1: AddExerciseClock (#287) registers the native
// per-exercise IExerciseClock (StartEx + freeze + discrete jump) and adapts the engine's IScenarioClock onto
// it (one clock); AddEngineRuntimeSeams (Wave-0 seam-freeze) registers the shared IEngineTelemetryEmitter +
// IEngineReviewStore that stories 01 (produces review items + telemetry) and 02 (serves the queue) consume.
builder.Services.AddExerciseClock();
builder.Services.AddEngineRuntimeSeams();

builder.Services.AddControllers();
builder.Services.AddHealthChecks();

// Persistence (story 02, #269) — orchestrator-wired composition-root call. Registers PulseDbContext
// (ConnectionStrings:DefaultConnection) plus a readiness-only DbContext health check. Its own extension
// file owns the registration; this single line is the only Program.cs edit story 02 requires.
builder.Services.AddPulsePersistence(builder.Configuration);

// Read-side exercise scoping (exercise-isolation/01, #44) — orchestrator-wired. Registers the scoped
// IExerciseContext that PulseDbContext's global query filter reads; it starts UNSET (fail-closed: an
// unresolved scope matches zero rows). Later stories (host/auth/staff-switch) populate it per request.
builder.Services.AddExerciseScoping();

// Host → exercise resolution (exercise-isolation/08, #51, Phase B2 Wave 1) — orchestrator-wired.
// Registers the host→exercise resolver that UseExerciseResolution() (below) uses to set the pre-auth
// participant scope from the request Host header. Fail-closed on an unknown host (scope stays unset).
builder.Services.AddExerciseResolution();

// Staff identity (identity-auth-roles/05, #62) + Sessions (identity-auth-roles/03, #60) — Phase B2 Wave 2.
// AddStaffIdentity registers DynamisIdentityProvider (behind IIdentityProvider) + the staff
// login/assignments/active-exercise services + the staff-login rate-limiter policy, and TryAdds the
// fail-closed NullCurrentStaffSessionAccessor. AddSessions registers ISessionIssuer→SessionIssuer,
// SessionService, the opaque-bearer auth scheme + the session-endpoints rate-limiter policy, and Replace()s
// the staff-session accessor with the real CurrentStaffSessionAccessor (order-independent via Replace, but
// AddStaffIdentity is listed first as the intended order). Both AddRateLimiter calls accumulate distinct
// named policies under the single app.UseRateLimiter() below.
builder.Services.AddStaffIdentity(builder.Configuration);
// identity-auth-roles/18 (#480): trusted-proxy forwarded headers. A no-op unless ForwardedHeaders:KnownNetworks/KnownProxies are set.
builder.Services.AddPulseForwardedHeaders(builder.Configuration);
builder.Services.AddSessions(builder.Configuration);
builder.Services.AddEnrollments();   // identity-auth-roles/16: Enrollment service + lead-controller route

// Per-exercise configuration (E1 exercise-configuration, story 01b). REQUIRED, not optional: the six
// participant-shell config GETs mapped by MapParticipantShellEndpoints() below now resolve
// ParticipantShellConfigService, which only this call registers — omit it and those previously-working
// routes fail on an unresolvable handler dependency and blank the participant shell (the #310/#317
// composition-root failure mode). Placed after AddStaffIdentity for readability — the staff settings
// endpoints reuse the staff-session authorization filter, which resolves from HttpContext.RequestServices
// at request time, so there is no DI ordering dependency. It also TryAdd()s the constant-preserving
// defaults for the three wave-3 projection seams (IChromeConfigProjection / IShellVariantProjection /
// IOverlayStateProjection). A contributor — stories 02/03/04 — MUST override with services.Replace(),
// which works from either side of this line. Never TryAdd: against an already-registered default that is
// a silent no-op leaving the constant serving. (A bare AddScoped would in fact still win, last-descriptor;
// the trap is copying THIS line's TryAdd idiom.) Guarded by ExerciseConfiguration/CompositionRootWiringTests.
builder.Services.AddExerciseConfiguration();

// E1 exercise-configuration WAVE 3 — the three contributor slices, each shipping its own Add*/Map* pair from
// its own extensions file (no builder edits this one). All three override an AddExerciseConfiguration()
// TryAdd()ed default with services.Replace(), which is ORDER-INDEPENDENT — so listing them after the line
// above is this feature's CONVENTION for readability, not a correctness requirement. (The convention exists
// so the mistaken TryAdd idiom can never appear to work: a TryAdd here would silently stand down and leave
// 01b's constant serving.) Practice mode is the one seam with NO fail-safe default anywhere — deliberately,
// so a missing AddPracticeMode() is a loud GetRequiredService throw rather than a silent "everything is
// eligible" that would leak rehearsal data into an AAR. Guarded by
// ExerciseConfiguration/CompositionRootWiringTests.
builder.Services.AddComplianceChromeConfig();   // story 02 — per-exercise COR-031 chrome + the NFR-008 guard
builder.Services.AddPracticeMode();             // story 04 — COR-033 practice flag + IEvaluationEligibility
builder.Services.AddSignInMethods();            // identity-auth-roles 22 — per-exercise participant sign-in methods
builder.Services.AddExerciseLifecycle();        // story 03 — COR-032 state machine + shell/overlay projections
// ⚠ The order-independence note above stops being true one line further down: world-steering #351
// (AddPauseParticipantOverlay, below) Replace()s the SAME IOverlayStateProjection this line does, to decorate
// it. Between two Replace()s of one seam, last writer wins — so #351 MUST stay below this line. See the
// ⚠ block at that call site; the constraint is asserted by SteeringCompositionRootWiringTests.

// Default-deny session gate (identity-auth-roles/11, #361 — the fix for #359) — orchestrator-wired.
// Registers a RequireAuthenticatedUser FALLBACK policy plus the result handler that writes the 401/403 and
// emits the XC-004 access.rejected audit event. Before this, every endpoint asked only "is an exercise scope
// resolved" — a COR-001 isolation question that UseExerciseResolution answers for an ANONYMOUS caller from
// the bare Host header — so 12 routes and the SignalR hub were reachable with no credential at all. The
// fallback policy applies to every endpoint that declares no authorization metadata of its own: minimal
// APIs, MVC controllers (POST /api/telemetry) and hub endpoints alike, which an IEndpointFilter could not
// have covered. The ONLY exceptions are the thirteen routes in PreAuthAllowlist, each marked
// .AllowAnonymousPreAuth() at its own mapping call site.
builder.Services.AddSessionAuthorization();

// Participant login methods (Phase B2 Wave 3). AddParticipantAccounts (identity-auth-roles/02) registers the
// participant credential-login + staff account-provisioning services + the "participant-login" rate-limiter
// policy. AddSharedReadOnly (identity-auth-roles/06) registers the shared view-only login + the read-only
// write-denial probe/filter + the "shared-login" rate-limiter policy. All policies accumulate under the single
// app.UseRateLimiter() above; each policy name is distinct (participant-login / shared-login / staff-login /
// session-endpoints). Both depend on the ISessionIssuer (03) already registered above.
builder.Services.AddParticipantAccounts();
builder.Services.AddSharedReadOnly();

// Shared-credential lifecycle (identity-auth-roles/07, #64, Phase B2 Wave 4) — staff-only rotate/revoke +
// rotation-grace + brute-force lockout over story 06's SharedCredential. Reuses 06's "shared-login"
// rate-limiter policy (registers no new limiter); staff endpoints are gated by ICurrentStaffSessionAccessor.
builder.Services.AddSharedCredentialLifecycle();

// Easy participant login (feature easy-login, #465; docs/features/easy-login/implementation.md). 01's
// AddEasyLoginFoundation registers the shared kernel (options + startup check, Data Protection for the reprintable
// link copy, token protector, join-URL builder, exercise-facts reader) and a fail-closed null link issuer that 03's
// AddPersonalLinks REPLACES with the real one, whichever runs first. 02 roster provisioning, 04 link cards + QR and
// 05 the day word add their own slices; 03 and 05 each add one named rate-limit policy (easy-login-join /
// easy-login-word) under the single app.UseRateLimiter() above. 06's day-long participant sessions live inside
// AddSessions (above) and need no line here. All depend on AddStaffIdentity, AddSessions and AddExerciseClock.
// 13 (email the personal link) is additive and DARK until Email:Endpoint + Email:SenderAddress are usable: without
// them the mailer is the fail-closed null one, POST /api/staff/roster/email-links answers 503 and the roster reports
// capabilities.emailLinks: false. Keyless (the App Service's managed identity); no middleware, no migration.
builder.Services.AddEasyLoginFoundation();
builder.Services.AddRoster();
builder.Services.AddPersonalLinks();
builder.Services.AddLinkCards();
builder.Services.AddDayWord();
builder.Services.AddGroupLink(); // 15: off unless Authentication:EasyLogin:GroupLinkEnabled is true
builder.Services.AddLinkEmail();

// Exercise lifecycle administration (E1 exercise-lifecycle-admin, COR-074/075/076) — the ORGANIZATION-tier
// staff slice: POST/GET /api/org/exercises and GET /api/org/staff-assignments. Registers the slice's three
// scoped services plus the shared StaffCallerContext, which resolves the caller's identity, role and CUSTOMER
// tenant from the server-issued session alone. Placed after AddStaffIdentity/AddSessions: StaffCallerContext
// resolves ICurrentStaffSessionAccessor (a Replace()d registration, so this is a readability convention
// rather than a hard order) and reads the tenant off the IOrganizationContext that AddExerciseScoping
// registers. Its pipeline half — app.UseOrganizationResolution(), below — IS order-critical.
builder.Services.AddExerciseLifecycleAdmin();
builder.Services.AddLiveAiControls();   // autonomy-safety/08: org + exercise live-AI switches (replaces the fail-closed default)
builder.Services.AddCredentials();   // #576 CredentialToken lifecycle, password policy, no-op IPulseMailer, password reset
builder.Services.AddOrgPeople();     // #574 org directory: people list, org-admin grant/revoke, disable/enable

// UAT bootstrap seam (feature login/05, #308/#310) — the secret-gated, idempotent seed endpoint that
// creates the FIRST Exercise/StaffAssignment/SharedCredential/Account in an empty database (no other
// endpoint can, since they all require an already-authenticated staff session). The slice ships its own
// Add/Map extensions and never edits this file itself; this is the orchestrator-owned one-line wiring
// (implementation.md "Integration seam"). Disabled by default — fails closed to 404 unless
// Authentication:Bootstrap:Secret is configured. No middleware/ordering constraint: the header secret is
// the only gate, reusing the single app.UseRateLimiter() below.
builder.Services.AddOpsBootstrap(builder.Configuration);
builder.Services.AddOpsOrganizations(builder.Configuration); // #575b POST /api/ops/organizations (secret-gated org provisioning)

// NON-PRODUCTION orgAdmin startup seeder — the missing half of the org tier. orgAdmin shipped as a real
// server-side role with its own authorization filter and endpoints (Features/ExerciseLifecycleAdmin), but
// nothing could PROVISION the first one: BootstrapService accepts only controller/evaluator/planner, staff
// login requires a pre-existing StaffAssignment, and exercise creation copies the creator's role — so the
// org-admin surface was reachable only by hand-inserting a row. This registers a one-shot IHostedService that
// re-checks on every boot and grants the configured allowlist account orgAdmin if the organization has none.
// It maps NO route and adds NO middleware, so there is no pipeline-ordering constraint.
// In Production AddOrgAdminSeed registers NOTHING AT ALL (OrgAdminSeedGate) — passing builder.Environment is
// what makes that structural rather than a flag the seeder consults, and an unset ASPNETCORE_ENVIRONMENT
// defaults to Production, so the fail-closed direction is the default one. It is additionally inert unless
// Authentication:StaffIdentity carries an entry (with a secret) for the target account.
builder.Services.AddOrgAdminSeed(builder.Environment, builder.Configuration);

// Social API (Phase B1, feature/social-api) — orchestrator-wired composition root. Each story exposes its
// own Add*/Map* extension (never edits this file itself); the first four DI calls register the read/write
// services, the persona read, and the SignalR realtime host. AddSocialRealtimeHub also registers
// IFeedBroadcaster -> SignalRFeedBroadcaster (which PostIngestService calls after a successful persist) and
// AddSignalR(); it must be present alongside AddSocialPostWrite so the write path's broadcast resolves.
// demo-polish Wave 1b (orchestrator-wired at Gate 2) adds the four `// demo-polish …` lines after them: B6
// takedown, B2 threads + the REAL IReplyParentResolver, B3 reactions + the REAL IPostEngagementReader, and BM
// media + the REAL IMediaStore/IMediaUrlSigner. BP's AddSocialFeedRead/AddSocialPostWrite/AddSocialPersonaRead
// TryAdd fail-closed fallbacks for those three seams; B2/B3/BM register with a plain Add*, so the real
// implementations win in any order (Wave1bIntegrationTests asserts none of the fallbacks resolves on this host).
builder.Services.AddSocialFeedRead();      // #270 GET /api/feed (+ BP's projector and the seam fallbacks)
builder.Services.AddSocialPostWrite();     // #271 POST /api/posts (sanitize + stamp + telemetry + broadcast)
builder.Services.AddSocialPersonaRead();   // #273 GET /api/personas
builder.Services.AddSocialRealtimeHub();   // #272 exercise-grouped hub + IFeedBroadcaster impl
builder.Services.AddScenarioClockApi();    // fix/noise-new-posts-clock ScenarioClockChanged push (clock observer)
builder.Services.AddPostEditing();         // demo-feedback/19 edit own post (S-5; after the realtime hub)
builder.Services.AddSocialModeration();    // demo-polish B6
builder.Services.AddDeviceCheck();         // exercise-isolation/09 (needs AddMedia for the picture check)
builder.Services.AddSocialThreads();       // demo-polish B2
builder.Services.AddSocialReactions();     // demo-polish B3
builder.Services.AddMedia(builder.Configuration); // demo-polish BM
builder.Services.AddPersonaAdmin();       // demo-polish PE-BE

// Engine runtime — Wave 2 (feature/engine-runtime), orchestrator-wired. AddReactionLoopHost (#285)
// registers the in-process reaction-loop BackgroundService + the IEnginePublishService publish funnel
// (publishes through B1's PostIngestService as origin:'engine', reusing IFeedBroadcaster). AddEngineReview
// (#286) registers the review-cockpit service + endpoints + the SignalR broadcaster (reusing the B1
// ExerciseRealtimeHub — no second hub) + the auto-HOLD scenario tick, and REPLACES the generation NoOp
// IProviderHealthListener with the degrade-only autonomy fan-out listener — so it MUST run after
// AddEngineGeneration (above). Both consume AddExerciseClock + AddEngineRuntimeSeams.
// Demo feedback Wave 4, seam S-5 (orchestrator-wired). AddExerciseRuntimePersistence registers the startup
// rehydrator, which MUST be the first ticking hosted service so a restored pause tier, clock and holding page are
// in place before the reaction loop, review tick, burst runner or noise pacer run (demo-feedback/18, DF-24..DF-28).
builder.Services.AddExerciseRuntimePersistence(); // demo-feedback/18 restart-proof pause tier, clock, overlay
builder.Services.AddScenario();                // engine-content-seed/04 + engine-runtime/07: GET/PUT /api/staff/scenario; safety state and AI story back before the loop ticks
builder.Services.AddReadyScenarios();          // exercise-build-golive/13 GET /api/staff/ready-scenarios, POST .../{key}/load
builder.Services.AddReactionLoopHost();    // #285 reaction-loop host + IEnginePublishService
builder.Services.AddEngineReview();        // #286 review queue API + autonomy/safety wiring + SignalR push

// Engine content seed (feature engine-content-seed, #324/#327) — orchestrator-wired. AddEngineContentSeed
// registers the secret-gated POST /api/ops/seed-engine-content ops endpoint that seeds the persona cast +
// a canned starter storyline and calls IReactionLoopRegistry.Register (the previously-unbuilt production
// drive path #324 traced). Placed AFTER AddReactionLoopHost/AddEngineReview: it depends on
// IReactionLoopRegistry being registered and shares AddEngineReview's EngineAutonomyRegistry SINGLETON via
// GetOrCreate (the load-bearing shared-instance correctness point — a detached autonomy state would
// desynchronize the loop from the cockpit's kill-switch/swamped-mode). Tolerant of DI order via TryAdd. It
// reuses Authentication:Bootstrap:Secret (same X-Bootstrap-Secret header) — no new secret/infra; fails
// closed to 404 when unconfigured. No middleware/ordering constraint (same as MapBootstrapEndpoints).
builder.Services.AddEngineContentSeed(builder.Configuration);

// World steering — Wave 2 (feature/world-steering-wave2), orchestrator-wired. AddPauseTierSteering (#350)
// registers the per-exercise PauseTierRegistry + the pause-tier endpoints; entering the `freeze` tier calls
// the ALREADY-BUILT IExerciseClock.Freeze (started first from the Exercise row if the loop has never ticked)
// and VERIFIES it took, so a tier is only ever recorded against a genuinely frozen clock. It TryAdds a no-op
// IPauseOverlayPublisher. AddPauseParticipantOverlay (#351) then REPLACES that no-op (RemoveAll + AddSingleton)
// with the real publisher, which writes OverlayStateService and pushes OverlayStateChanged over the B1
// ExerciseRealtimeHub (no second hub). The swap is ORDER-INDEPENDENT by construction — #350 TryAdds its
// default and #351 does RemoveAll + AddSingleton, so either order converges on the real publisher (both
// directions are asserted by tests). It is listed after #350 as a readability CONVENTION, not a
// correctness requirement (Copilot review, PR #386). It does genuinely need AddSocialRealtimeHub (above)
// for IHubContext. Without this line GET /api/overlay-state silently serves the
// pre-story `none` constant and a Freeze is invisible to participants (it now logs a warning once, and
// CompositionRootWiringTests asserts the real publisher resolves). AddStorylineSteering (#352) registers the
// GET/POST pair that reaches the live Storyline objects the reaction loop ticks off IReactionLoopRegistry —
// no EF entity, so it converges on AddReactionLoopHost's registry via TryAdd.
builder.Services.AddPauseTierSteering();        // #350 POST/GET /api/steering/pause-tier
// ⚠ ORDER IS LOAD-BEARING HERE — this is the ONE exception to the Replace-is-order-independent note on
// AddExerciseConfiguration above. That note holds against a TryAdd()ed FLOOR; it does NOT hold between two
// contributors that both Replace() the SAME seam, where last-writer-wins. AddExerciseLifecycle() (above)
// and AddPauseParticipantOverlay() (next line) both Replace(IOverlayStateProjection): #351 contributes a
// DECORATOR that wraps the lifecycle projection so a Freeze is only participant-visible inside a running
// world (Tom's precedence ruling — endex > pre-start > pause > none). Reversed, the decorator is silently
// EVICTED: the host still builds, resolves, throws nothing and logs nothing, and Freeze goes invisible to
// participants again. Verified silent by experiment, and caught by
// SteeringCompositionRootWiringTests.ProgramCs_ResolvesTheSteeringPauseOverlayProjection_NotTheLifecycleProjectionAlone.
// The publisher swap on the same line (#351 over #350's no-op) IS order-independent — that one is a TryAdd
// floor. Two different guarantees on one line; don't generalize either.
builder.Services.AddPauseParticipantOverlay();  // #351 REPLACES #350's no-op publisher AND decorates the
                                                //      lifecycle overlay projection (MUST follow #103)
builder.Services.AddStorylineSteering();        // #352 storyline target GET/POST
builder.Services.AddInjects();                  // #452 scripted-post queue + InjectBurstRunner (needs the pause tier + post funnel above)

// Demo feedback cut (#496), orchestrator seam S-2. All four use TryAdd, so the order among them is free; they sit
// here because pins need the reactions, realtime hub and clock above, and import + white noise need AddInjects
// (and, through it, the pause tier and the post funnel). White noise's pacer waits FirstSweepDelay (5 s) before its
// first sweep, so WebApplicationFactory<Program> hosts do not hit the database the moment they start.
builder.Services.AddPostExport();               // demo-feedback 02 GET /api/staff/exports/posts.xlsx
builder.Services.AddExerciseReport();           // demo-feedback 29 GET /api/staff/exports/report
builder.Services.AddEvaluation();               // evaluation-timeline 05 GET /api/evaluation/timeline
builder.Services.AddInjectImport();             // demo-feedback 03 POST /api/injects/import
builder.Services.AddWorkAccountSignIn(builder.Configuration); // staff sign in with their employer's account (off unless Sso__Enabled)
builder.Services.AddCadenceLink(builder.Configuration); // #529 Cadence sends and fires injects (off unless CadenceLink__Enabled)
builder.Services.AddPostPins();                 // demo-feedback 04 personal + exercise pins, GET /api/feed/pinned
builder.Services.AddWhiteNoise();               // demo-feedback 05 noise pool + pacer, /api/staff/noise*

// December channels release (channels-foundation, FC-9.10): the one channels DI seam. Story 01 registers nothing (its
// schema rides AddPulsePersistence's PulseDbContext); later foundation stories fill AddChannels() without editing here.
builder.Services.AddChannels();
builder.Services.AddWeather();                  // weather-source (E6): kind descriptors (01), zones (02); read, delivery follow
builder.Services.AddPortalResources();          // exercise-portal 04: Resources shelf service + sanitizer profile
builder.Services.AddPress();                    // press-room (E5): release kind, seam defaults, org newsrooms (01)
builder.Services.AddNewsChannel();              // news-network (E4): article kind descriptor + article-rich body profile (01)
builder.Services.AddPortal();                   // exercise-portal 03: portal config service (04 resources keep AddPortalResources above)
builder.Services.AddDirectMessages();           // direct-messages 01: DM slice (02/03 fill its staff stubs); dark until DirectMessages:Enabled

// CORS: allow exactly the configured frontend origin (Authentication__FrontendBaseUrl — the same app
// setting infrastructure/modules/webapp.bicep provisions for the Static Web App's URL). Fail closed
// (no cross-origin access at all) when the key is unset/empty rather than falling open.
var frontendBaseUrl = builder.Configuration["Authentication:FrontendBaseUrl"];

builder.Services.AddCors(options =>
{
    options.AddPolicy(FrontendCorsPolicy, policy =>
    {
        if (!string.IsNullOrWhiteSpace(frontendBaseUrl))
        {
            // Content-Disposition is exposed so the console can read the post export's file name
            // cross-origin (demo-feedback 02/09); without it the browser hides the header from script.
            policy.WithOrigins(frontendBaseUrl).AllowAnyHeader().AllowAnyMethod()
                .WithExposedHeaders("Content-Disposition");
        }
        else
        {
            policy.WithOrigins(Array.Empty<string>());
        }
    });
});
// #322: when Cors:AppOwned is true, also allow each provisioned exercise's own https site address (a request that names
// it), so a new exercise needs no deploy. Off by default: the fixed policy above is then the whole answer.
builder.Services.AddExerciseSiteCors(builder.Configuration);

// Reads APPLICATIONINSIGHTS_CONNECTION_STRING from configuration; a missing/absent connection string
// (local development) is a documented no-throw no-op here, never a startup failure.
// The SDK also swallows its OWN registration failures: 2.22.0 hit keyed services from the live generation
// provider's resilience handler and silently registered nothing (UAT blackout from 2026-10-19).
// ApplicationInsightsRegistrationTests pins this call against the live provider config; keep it green.
builder.Services.AddApplicationInsightsTelemetry();
builder.Services.AddSingleton<Microsoft.ApplicationInsights.Extensibility.ITelemetryInitializer, Pulse.WebApi.Telemetry.SessionTokenTelemetryInitializer>();

var app = builder.Build();

// identity-auth-roles/18 (#480): MUST be the first middleware — before CORS, exercise resolution, session
// authentication and the rate limiter — so every per-IP partition sees the real client, not the front end.
app.UsePulseForwardedHeaders();

// Outside everything that writes an answer, so refusals and lists alike are compressed.
app.UseApiCompression();

app.UseCors(FrontendCorsPolicy);

// Exercise scope resolution (exercise-isolation/08) — MUST run BEFORE any auth/session middleware
// (Phase B2 Wave 2, story 03) so an authenticated session's scope write takes precedence over the host's
// provisional one (the precedence model: session > host > unset → fail-closed zero rows). Maps the site
// the request names (X-Pulse-Site, #322), or the request Host when it names none, to an Exercise and sets
// ExerciseContext.CurrentExerciseId for anonymous/pre-auth participant requests; an unknown, malformed or
// omitted address leaves the scope unset (fail-closed), and a bad named site never falls back to Host.
// Scoped OFF the /health path (UseWhen): resolution runs a DB lookup, and the liveness probe
// (/health) is deliberately DB-independent — a DB hang must never delay the liveness 200 into an
// instance recycle. (Middleware-vs-endpoint order is not governed by map order, so excluding the
// path here is what actually keeps liveness DB-free.)
// Also scoped OFF the bare root "/": nothing is mapped there (the default-deny fallback answers it), and App Service AlwaysOn pings
// it every few minutes — resolving the exercise for each ping was a database query that alone kept
// the serverless database from ever auto-pausing.
app.UseWhen(
    context => !IsExerciseResolutionExempt(context.Request.Path),
    branch => branch.UseExerciseResolution());

// Session authentication (identity-auth-roles/03) — MUST run AFTER UseExerciseResolution so an
// authenticated session's scope write OVERRIDES the host's provisional one (precedence: session > host >
// unset). For a token-bearing request it resolves the live session via a throwaway scope (so the
// request-scoped PulseDbContext is constructed only AFTER the higher-precedence scope is written), and for
// a participant session fails closed (403) when the session's exercise != the host-resolved exercise. It
// does no DB work for a request without a bearer token (health probes carry none), so it needs no /health
// exclusion. Getting this order wrong is a correctness break: session-before-host 403s all participants;
// host-after-session inverts precedence (shows the wrong exercise) — keep it exactly here.
app.UseSessionAuthentication();

// #529: signs in Cadence's calls to /api/integrations/cadence by the exercise's key. AFTER session authentication, so the
// key alone decides the exercise; BEFORE organization resolution, which reads the principal this sets, and before anything
// builds the request's PulseDbContext.
app.UseCadenceLink();

// CUSTOMER-tenant resolution (exercise-isolation/11 + exercise-lifecycle-admin, COR-010) — the PRODUCTION
// writer of IOrganizationContext, which nothing populated before this: the org-axis global query filter
// matched Guid.Empty on every request, so every IOrganizationScoped read (the PersonaTemplate library)
// returned zero rows — fail-closed and harmless only while nothing read templates, and load-bearing the
// moment the org-admin endpoints do.
//
// ORDER IS LOAD-BEARING, in BOTH directions, and each mistake is silent:
//   * It MUST run AFTER UseSessionAuthentication(), which is what assigns HttpContext.User. Earlier, the
//     principal is still anonymous, no tenant is ever resolved, and every /api/org/* route 401s while every
//     template read quietly returns zero rows — a tenant tier that looks wired and is inert.
//   * It MUST run BEFORE anything constructs the REQUEST-SCOPED PulseDbContext, which captures BOTH scopes
//     once, in its constructor. Nothing between UseExerciseResolution() and here builds that context (the
//     host resolver and the session authenticator both use their own throwaway scopes) — which is exactly
//     why this slot works and a later one would not. This middleware follows the same discipline for its own
//     lookup.
// It reads only the authenticated staff caller's own StaffUser.OrganizationId — never a body, route or query
// value — and leaves the tenant UNSET for anonymous/participant/read-only callers (XC-002). It cannot widen
// the exercise axis: the two axes cover disjoint entity sets.
app.UseOrganizationResolution();

// Default-deny authorization (identity-auth-roles/11) — MUST be called EXPLICITLY, and MUST sit exactly here:
// immediately after UseSessionAuthentication, which is what populates HttpContext.User for a live session.
// WebApplication auto-inserts UseAuthorization() ahead of ALL user middleware when it is never called
// explicitly; that placement would evaluate the fallback policy before the principal exists. The failure would
// be SILENT and nastier than a total outage: the thirteen allowlisted routes keep working (IAllowAnonymous
// short-circuits the middleware wherever it sits), so login still succeeds — and then every authenticated call
// after it 401s. Calling it here is load-bearing, not stylistic — the same class of ordering constraint as
// host-resolution-before-session-authentication above. From this line on, an endpoint is reachable without a
// live session ONLY if it carries .AllowAnonymousPreAuth() (PreAuthAllowlist).
//
// It runs BEFORE UseExerciseLifecycleGating() below, deliberately. Both middlewares document "immediately
// after the session scope is final", and both constraints hold with authorization first — this one reads
// HttpContext.User and writes no scope, so the lifecycle gate still sees the same resolved scope it would
// have. Ordering them the other way would answer an UNAUTHENTICATED request to a participant route with the
// lifecycle gate's 403, disclosing the exercise's lifecycle state to a caller who has not proven it may know
// anything at all. Default-deny is the outermost gate; "may this caller have any data" is answered before
// "is this world currently being served".
app.UseAuthorization();

// COR-032 participant lifecycle gating (exercise-configuration story 03) — in build/completed/archived the
// participant-world routes are NOT SERVED (403); staff sessions and every un-listed route pass through.
// ORDER IS LOAD-BEARING, and this is the ONLY middleware-ordering constraint wave 3 introduces: it MUST run
// AFTER both UseExerciseResolution() (host → provisional scope) and UseSessionAuthentication() (session
// scope, higher precedence) above, because it decides from the RESOLVED scope. Wired any earlier it reads an
// unset scope on every request, finds no lifecycle to check, and passes everything through — a SILENT, TOTAL
// no-op: a gate that looks wired, breaks no test, and lets /api/feed hand a participant an archived world's
// posts. It sits before UseRateLimiter() only because that is where "immediately after the scope is final"
// falls; the limiter's policies are per-endpoint, so no gated route's behaviour depends on that adjacency.
// The mis-ordering itself is caught by ExerciseConfiguration/LifecycleGatingPipelineOrderTests' real-SQL 403
// probe, the only test that can see it (a slice-composed host fixes its own scope, so it cannot).
app.UseExerciseLifecycleGating();

// Rate limiting (identity-auth-roles/05 staff-login + /03 session-endpoints policies). The per-IP partitions see
// the real client because UsePulseForwardedHeaders() runs first and trusts ONLY the configured platform ranges
// (identity-auth-roles/18, #480); clients behind one NAT still share a bucket (docs/OPERATE.md). Separately, the always-on session middleware's per-request token lookup is not covered
// by these per-endpoint policies — a global per-IP limiter / edge-WAF is a /security-review item too.
app.UseRateLimiter();

// Liveness — no checks run (Predicate false), so it stays free of any DB/dependency coupling: the host
// is "up" regardless of database reachability (story 01 AC). Readiness (/health/ready) runs every
// registered check, including story 02's DbContext check, for deploy/orchestration probes.
// PRE-AUTH (identity-auth-roles/11, PreAuthAllowlist): platform liveness/readiness probes present no
// credential by construction, and a probe that 401s reads as an unhealthy instance to the orchestrator.
app.MapHealthChecks("/health", new HealthCheckOptions { Predicate = _ => false }).AllowAnonymousPreAuth();
app.MapHealthChecks("/health/ready").AllowAnonymousPreAuth();
app.MapBuildInfoEndpoints(); // #617 GET /api/build

// Attribute-routed controllers. POST /api/telemetry is the only one today, and it inherits the default-deny
// fallback policy above — the surface a minimal-API endpoint filter could never have gated (identity-auth-
// roles/11 decision 1). Server-side authority over its exerciseId/actor claims is story 13 (#362).
app.MapControllers();

// Social API endpoints + realtime hub (Phase B1) — the orchestrator-owned endpoint mappings paired with the
// DI registrations above. Provenance is projected out server-side (XC-002) inside each endpoint; scope comes
// only from the resolved IExerciseContext (COR-001), never a client-supplied exerciseId. The demo-polish
// Wave 1b mappings are tagged: B3's participant reaction WRITES sit inside DenyReadOnlySessions() (COR-015);
// B6's takedown and BM's staff library carry their own staff filters; BM's POST /api/media applies
// DenyReadOnlySessions() inside its own Map extension.
app.MapSocialFeedEndpoints();     // #270 GET /api/feed
app.MapSocialThreadEndpoints();   // #270 GET /api/threads/{postId}
// #271 POST /api/posts — the one existing sim WRITE. Wrapped in a DenyReadOnlySessions() group
// (identity-auth-roles/06) so a shared read-only session is refused (403) before the handler runs — the
// server-side realization of the read-only-never-writes guarantee (COR-015). Opt-in per sim-write by design
// (a verb-blanket would wrongly block read-only's legitimate writes to /api/telemetry, /auth/refresh,
// /auth/logout, SignalR negotiate). Every participant sim-write applies the same guard: replies ride POST
// /api/posts; reactions (demo-polish B3) are the next line; follows and BM's POST /api/media apply it inside
// their own Map extensions. Any FUTURE sim-write (e.g. DMs) must do the same.
app.MapGroup(string.Empty).DenyReadOnlySessions().MapSocialPostEndpoints();
// demo-feedback/19 (S-5): NOT inside DenyReadOnlySessions — the PATCH carries its own deny filter and the history
// GET must stay readable by view-only sessions.
app.MapPostEditing();
app.MapGroup(string.Empty).DenyReadOnlySessions().MapSocialReactionEndpoints(); // demo-polish B3

app.MapSocialPersonaEndpoints();  // #273 GET /api/personas
app.MapSocialRealtimeHub();       // #272 SignalR hub at /hubs/exercise
app.MapScenarioClockEndpoints();  // fix/noise-new-posts-clock GET /api/clock (any live session; 401 unresolved)
app.MapSocialModerationEndpoints(); // demo-polish B6
app.MapMedia(); // demo-polish BM
app.MapDeviceCheck(); // exercise-isolation/09 anonymous device check (echo + test hub)
app.MapPersonaAdminEndpoints(); // demo-polish PE-BE (staff + controller + read-only gates inside)

// Participant-shell config reads — the six GET endpoints the frozen frontend shell seams call
// (shell-state, chrome-config, brand-tokens, channel-nav-config, alerts, overlay-state). Fixes the UAT
// bug where these 404'd with mock data OFF: the shell-state 404 forced the fail-closed readOnly variant,
// which disabled the realtime feed stream + "new posts" pill so the participant feed never updated live.
// Story 01b replaced the fixed Phase-1 constants with PER-EXERCISE config read through
// ParticipantShellConfigService (registered by AddExerciseConfiguration above) behind the SAME frozen
// wire shapes, so no frontend consumer or runtime type-guard changed. Scope comes only from the resolved
// IExerciseContext (COR-001), fail-closed 401 on an unresolved scope. GET reads a read-only/observer
// session must still receive — NOT under DenyReadOnlySessions().
app.MapParticipantShellEndpoints();

// Staff per-exercise settings (E1 exercise-configuration, story 01b): GET/PUT /api/staff/exercise-settings.
// Staff-gated (XC-002) and exercise-scoped from the server-resolved scope — the route takes no exercise id
// in any form, so there is no IDOR surface. The other half of the required line-pair above.
app.MapExerciseConfigurationEndpoints();

// E1 exercise-configuration WAVE 3 staff surfaces — the endpoint half of the three DI lines above. All three
// are staff-gated (XC-002) and take the exercise from the server-resolved scope alone: no route, query or
// body carries an exercise id, so none of them has an IDOR surface. None of them maps a PARTICIPANT route —
// /api/chrome-config, /api/shell-state and /api/overlay-state stay on MapParticipantShellEndpoints() above;
// wave 3 only changed what backs them (the Replace()d projections).
app.MapComplianceChromeEndpoints();     // story 02 — GET/PUT /api/staff/chrome-settings
app.MapPracticeModeEndpoints();         // story 04 — GET/PUT /api/staff/practice-mode
app.MapSignInMethodsEndpoints();        // identity-auth-roles 22 — GET/PUT /api/staff/sign-in-methods + the pre-auth read
app.MapExerciseLifecycleEndpoints();    // story 03 — GET /api/staff/exercise-lifecycle, POST .../transition

// E1 exercise-lifecycle-admin (COR-074/075/076) — the ORGANIZATION-tier staff surface, the endpoint half of
// AddExerciseLifecycleAdmin() above. Deliberately /api/org/* rather than /api/staff/*: every /api/staff/*
// route is scoped to the ONE server-resolved exercise, while these span the caller's whole customer tenant.
// No route, query or body carries an organization id in any form — the tenant is always the caller's own,
// resolved by app.UseOrganizationResolution() — so there is no IDOR surface on the org axis. Role-gated by
// OrgAdminAuthorizationFilter: planner, orgAdmin OR controller (DF-20) on the two exercise routes, orgAdmin ALONE on the
// staff-assignment read (COR-076 — orgAdmin is its own authorization family, not a bigger staff role).
app.MapLiveAiEndpoints();  // autonomy-safety/08 GET/PUT /api/org/live-ai, /api/staff/live-ai
app.MapExerciseLifecycleAdminEndpoints();  // COR-074/075/076 POST+GET /api/org/exercises, GET /api/org/staff-assignments

// Identity + exercise-resolution endpoints (Phase B2 Waves 1–3). Scope comes only from the resolved
// IExerciseContext (COR-001); /exercise-context and /session read the resolved scope, never a client
// exerciseId. Staff auth endpoints require the live-session accessor (story 03) now that it is wired.
app.MapExerciseContextEndpoints();  // #51 GET /api/exercise-context (frozen ExerciseScope; 404 on unknown host)
app.MapSessionEndpoints();          // #60 GET /api/session, POST /api/auth/refresh, POST /api/auth/logout
app.MapStaffAuthEndpoints();        // #62 POST /api/auth/staff/login, GET /api/staff/assignments, POST /api/staff/active-exercise
app.MapEnrollmentEndpoints();       // identity-auth-roles/16 PUT /api/staff/enrollments/{id}/lead
app.MapCredentialEndpoints();       // #576 POST /api/auth/password/reset (pre-auth), POST /api/org/people/{personId}/password-reset (org admin)
app.MapOrgPeopleEndpoints();        // #574 GET /api/org/people, GET+PATCH /api/org/people/{personId} (org admin)
app.MapSharedReadOnlyEndpoints();          // #63 POST /api/auth/shared (view-only session + ephemeral identity)
app.MapAccountEndpoints();                 // #59 POST /api/auth/login, POST /api/staff/accounts[/import]
app.MapSharedCredentialLifecycleEndpoints(); // #64 POST /api/staff/shared-credential/{rotate,revoke}
app.MapPersonalLinkEndpoints();            // easy-login 03 POST /api/auth/join (pre-auth), POST /api/staff/roster/{id}/{link/reissue,link/revoke,disable,enable}
app.MapDayWordEndpoints();                 // easy-login 05 POST /api/auth/word (pre-auth), GET/PUT/DELETE /api/staff/day-word
app.MapGroupLinkEndpoints();               // easy-login 15 POST /api/auth/guest (pre-auth), GET/POST/PUT /api/staff/group-link, POST …/replace
app.MapRosterEndpoints();                  // easy-login 02 GET/POST /api/staff/roster, POST /api/staff/roster/import
app.MapLinkCardEndpoints();                // easy-login 04 POST /api/staff/roster/cards
app.MapLinkEmailEndpoints();               // easy-login 13 POST /api/staff/roster/email-links (503 until email is configured)
app.MapOpsOrganizationEndpoints();        // #575b POST /api/ops/organizations (secret-gated org + first-admin invite; 404 when unconfigured)
app.MapBootstrapEndpoints();               // #308 POST /api/ops/bootstrap-exercise (secret-gated seed; 404 when unconfigured)
app.MapEngineContentSeedEndpoints();       // #327 POST /api/ops/seed-engine-content (secret-gated engine drive path; 404 when unconfigured)

// Engine-runtime endpoints (Wave 2) — REST only; the review push reuses the B1 ExerciseRealtimeHub mapped
// above (no second hub). Scope comes only from the resolved IExerciseContext (COR-001), never a client
// exerciseId — populated per-request by B2's UseExerciseResolution + UseSessionAuthentication above. The
// STAFF-ONLY review cockpit (#286) is additionally role-gated by EngineCockpitStaffAuthorizationFilter
// (wired inside MapEngineReview): a live STAFF session is required (401 otherwise) AND it must be assigned
// to the resolved exercise (403 NotAssigned, COR-005) — so a participant/read-only session cannot drive
// the safety-critical cockpit. Requires AddStaffIdentity (above) to precede AddEngineReview — it does.
// #297/#353: within that group the MUTATING routes carry an additional EngineCockpitControllerRoleFilter
// (StaffAssignment.Role == "controller"), so an assigned evaluator/planner can WATCH via the two GETs but
// cannot steer — including the kill switch. AddEngineReview must also follow AddEngineGeneration (above):
// GET /api/engine/settings resolves IGenerationProvider + IOptions<GenerationOptions>. It does.
app.MapEngineRuntime();   // #285 reaction-loop host runtime surface
app.MapEngineReview();    // #286 GET queue + approve/edit/veto/re-roll/batch + swamped-mode + kill-switch
                          // #353 + GET /api/engine/settings, POST settings/{autonomy-default,tier-policy}

// World-steering endpoints (Wave 2) — same COR-001 discipline as the cockpit above: scope comes only from the
// resolved IExerciseContext, never a client exerciseId, and both groups reuse EngineCockpitStaffAuthorizationFilter
// unmodified (401 unauthenticated/unscoped, 403 not-assigned).
// #297/#353, same two-tier shape as the /api/engine block above: within each group the MUTATING routes carry an
// additional EngineCockpitControllerRoleFilter, so an assigned evaluator or planner may WATCH via the two GETs
// but cannot steer — freezing the world and re-aiming the escalation are both more participant-visible than the
// kill switch #297 was filed to protect. This was NOT true when #350/#352 were written (they predate that
// decision) and the gap survived because the drift guard in EngineSettingsEndpointsTests filtered on
// /api/engine alone; it now derives from /api/engine AND /api/steering, so a new ungated mutating steering
// route reds the build.
// #351 maps NO route of its own: participants read through participant-shell's already-mapped
// GET /api/overlay-state and the push rides the already-mapped /hubs/exercise, so it is service-registration
// only (above).
app.MapPauseTierSteering();   // #350 pause tier (Freeze reaches the real clock)
app.MapRuntimeStateReset();   // demo-feedback/18 POST /api/steering/runtime-state/reset (S-5; controller only)
app.MapScenario();             // engine-content-seed/04 GET/PUT /api/staff/scenario
app.MapReadyScenarios();       // exercise-build-golive/13 /api/staff/ready-scenarios* (planner only)
app.MapStorylineSteering();   // #352 storyline actual/target read + target set
app.MapInjects();             // #452 /api/injects* (staff gate; mutations controller-only)
app.MapPortalResources();     // exercise-portal 04: /api/portal/resources*
app.MapChannels();             // channels-foundation 03+ (/api/outlets*, 10: /api/alerts*; later stories add routes inside MapChannels)
app.MapWeather();              // weather-source 02+ (/api/weather/zones*; later weather stories add routes inside MapWeather)
app.MapPress();                // press-room 04 (/api/press/orgs, /api/press/releases*, /api/press/documents)
app.MapPortal();               // exercise-portal 03: /api/portal, /api/portal/config (04's /api/portal/resources* is MapPortalResources above)
app.MapDirectMessages();       // direct-messages 01: /api/dms* (participant), /api/staff/dms* (02/03); gates inside; 404 while off

// Demo feedback cut (#496), seam S-2. Each slice carries its own gates inside its Map extension (staff filter, plus
// the controller-role filter on every mutation). MapPostPins() stays at TOP LEVEL on purpose: a view-only session
// must still read GET /api/feed/pinned; the personal pin rides the existing reaction route, which already sits
// inside DenyReadOnlySessions() above.
app.MapPostExport();          // demo-feedback 02 GET /api/staff/exports/posts.xlsx (any assigned staff)
app.MapExerciseReport();      // demo-feedback 29 GET /api/staff/exports/report (any assigned staff)
app.MapEvaluation();          // evaluation-timeline 05 GET /api/evaluation/timeline (evaluator, controller)
app.MapInjectImport();        // demo-feedback 03 POST /api/injects/import (controller)
app.MapWorkAccountSignIn();   // /api/auth/sso/* (pre-auth)
app.MapCadenceLink();         // #529 /api/staff/cadence-link (controller); /api/integrations/cadence* (Cadence's key)
app.MapPostPins();            // demo-feedback 04 GET /api/feed/pinned; PUT/DELETE /api/staff/posts/{id}/pin (controller)
app.MapWhiteNoise();          // demo-feedback 05 GET /api/staff/noise (any staff); PUT noise + noise/pool (controller)

app.Run();

// Reachable by WebApplicationFactory<Program> in Pulse.WebApi.Tests.
public partial class Program
{
    /// <summary>
    /// The paths that skip host-based exercise resolution (a database lookup): the liveness and readiness probes
    /// under <c>/health</c>, which must stay database-independent, and the bare root <c>/</c>, which maps no endpoint and is
    /// what App Service AlwaysOn pings every few minutes (resolving it kept the serverless database awake).
    /// </summary>
    /// <param name="path">The request path.</param>
    /// <returns><c>true</c> when the request must not trigger exercise resolution.</returns>
    public static bool IsExerciseResolutionExempt(PathString path) =>
        path.StartsWithSegments("/health") || path.Value is null or "" or "/";
}
