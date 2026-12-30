namespace Pulse.WebApi.Features.Ops.Bootstrap;

using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.ExerciseLifecycleAdmin;
using Pulse.WebApi.Features.ExerciseResolution;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Accounts;
using Pulse.WebApi.Features.Identity.Providers;
using Pulse.WebApi.Features.Identity.SharedAccess;
using Pulse.WebApi.Features.Ops.Organizations;
using Pulse.WebApi.Features.Social.PersonaAdmin;

/// <summary>
/// The guarded, idempotent UAT bootstrap service behind <c>POST /api/ops/bootstrap-exercise</c> (story login/05).
/// It is the ONLY path that can seed a fresh, empty database: it creates the FIRST <see cref="Exercise"/> (host-
/// bound so <c>ExerciseResolutionMiddleware</c> can later resolve it) and — optionally — the first
/// <see cref="Enrollment"/> (unblocking staff login for an allowlisted identity), the exercise's first
/// <see cref="SharedCredential"/> (the gap story 06/07 never closed — only rotate/revoke exist), and one
/// participant <see cref="Account"/>. Scoped lifetime, matching the <see cref="PulseDbContext"/> unit of work.
/// </summary>
/// <remarks>
/// <para>
/// <b>Secret-gated + fail closed (NFR-009).</b> Every call is gated by <see cref="BootstrapSecretGate"/>: an
/// unconfigured (empty) secret disables the endpoint entirely and a mismatch is rejected — both surface as a 404
/// (the endpoint does not confirm its own existence to an unauthorized caller). The secret is compared in
/// constant time and never logged. There is no session / exercise-scope middleware in front of this endpoint —
/// the header secret is the only gate by design (no session can exist yet in an empty database).
/// </para>
/// <para>
/// <b>Isolation (always-Critical, COR-001).</b> This endpoint has no resolved request scope, so the injected
/// <see cref="PulseDbContext"/> is bound to the fail-closed <see cref="System.Guid.Empty"/> filter. Every scoped
/// row it writes (<see cref="Account"/>, <see cref="SharedCredential"/>, <see cref="TelemetryEvent"/>) is stamped
/// with the NEWLY-CREATED (or resolved-by-hostname) exercise's OWN id — never a client-supplied id for any other
/// exercise — so the write-guard is satisfied (a non-empty <c>ExerciseId</c>). Idempotency reads of scoped
/// entities use <c>IgnoreQueryFilters()</c> and an explicit <c>ExerciseId</c> predicate precisely because the
/// captured scope is empty; the read is still confined to the one target exercise by that explicit predicate.
/// </para>
/// <para>
/// <b>Idempotent &amp; non-clobbering.</b> A hostname that already resolves to an exercise reuses it; an already-
/// provisioned <see cref="Enrollment"/> / <see cref="SharedCredential"/> / <see cref="Account"/> is reused,
/// never duplicated or overwritten (so a re-run never rotates a live shared password out from under existing
/// access). Server-authoritative: one wall-clock read stamps every <c>CreatedAt</c> and the telemetry. Reuses —
/// never reimplements — <see cref="AccountFieldRules"/> (sanitization/validation), <see cref="ExerciseHostName"/>
/// via the account path, <see cref="ISharedCredentialHasher"/> + <see cref="SharedCredentialPasswordGenerator"/>,
/// <see cref="ParticipantPasswordHasher"/>, and <c>DynamisIdentityProviderOptions</c> (allowlist resolution).
/// </para>
/// <para>
/// <b>Persona binding (story identity-auth-roles/10).</b> The participant sub-request may name a persona (by handle, or by id)
/// to bind onto <see cref="Account.PersonaId"/> — the value <c>ParticipantLoginService</c> already carries onto
/// <c>Session.personaId</c>, which is what makes the participant composer available. The binding is resolved
/// through the shared <see cref="OpsPersonaResolver"/>, confined to the target exercise (COR-001): an unknown or
/// cross-exercise persona is a 400 that writes nothing. Reused accounts follow the non-clobbering contract — an
/// absent binding is filled, a differing one is preserved (see <c>ProvisionAccountAsync</c>).
/// </para>
/// </remarks>
public sealed class BootstrapService
{
    private const string DefaultTimeZone = "UTC";
    private const int MaxTimeZoneLength = 128;
    private const string SystemActorKind = "system";
    private const string SystemChannel = "system";
    private const string SchemaVersion = "v0";
    private const string BootstrapActorId = "bootstrap";
    private const string BootstrappedEventType = "exercise.bootstrapped";
    private const string ExerciseEntityType = "exercise";

    /// <summary>
    /// The COR-032 lifecycle literal a bootstrapped exercise is seeded with (exercise-configuration story
    /// 01a, Option B). Verbatim from <c>implementation.md</c> → "Lifecycle string literals"; <c>live</c>
    /// replaces the legacy <c>active</c>.
    /// </summary>
    private const string LiveStatus = "live";

    /// <summary>
    /// The staff roles a bootstrapped <see cref="Enrollment"/> may carry, keyed case-insensitively to their
    /// canonical frozen lowercase value so a request that says <c>Controller</c> stores <c>controller</c> (the
    /// exact <c>Session.role</c> vocabulary), mirroring <see cref="AccountFieldRules"/>'s participant-role map.
    /// </summary>
    /// <remarks>
    /// <c>orgAdmin</c> (COR-010/COR-076) is here so a real deployment has a path to its FIRST organization
    /// administrator. Nothing else can mint one: staff login requires a pre-existing <see cref="Enrollment"/>,
    /// exercise creation copies the creator's role, and the zero-config seeder
    /// (<c>Features/Ops/OrgAdminSeed</c>) is non-production by design. Without this entry the OrgAdmin surface is
    /// reachable only by hand-inserting a row — see the deploy note on PR #411.
    /// <para>
    /// The canonical value MUST stay exactly <c>orgAdmin</c> (camelCase), which is why it is taken from
    /// <see cref="ExerciseAdminRoles.OrgAdmin"/> rather than restated as a literal. It is stored verbatim onto
    /// <c>Session.Role</c>, and the frontend's <c>isExerciseRole()</c> guard tests EXACT membership of the frozen
    /// six-role vocabulary (<c>core/auth/roles.ts</c>) — so a lowercase <c>"orgadmin"</c> would authorize fine
    /// server-side (both role sets compare case-insensitively) and then fail closed to /login in the UI, which is
    /// exactly the kind of split-brain that is hard to diagnose from either side alone.
    /// </para>
    /// </remarks>
    private static readonly Dictionary<string, string> CanonicalStaffRoles =
        new(StringComparer.OrdinalIgnoreCase)
        {
            ["controller"] = "controller",
            ["evaluator"] = "evaluator",
            ["planner"] = "planner",
            [ExerciseAdminRoles.OrgAdmin] = ExerciseAdminRoles.OrgAdmin,
        };

    private readonly PulseDbContext _dbContext;
    private readonly BootstrapOptions _options;
    private readonly DynamisIdentityProviderOptions _staffAllowlist;
    private readonly ISharedCredentialHasher _sharedCredentialHasher;
    private readonly ParticipantPasswordHasher _participantPasswordHasher;
    private readonly OpsPersonaResolver _personaResolver;
    private readonly PersonaCastSwitch _castSwitch;
    private readonly ExerciseBaseDomain _baseDomain;
    private readonly IExerciseSiteDirectory? _sites;
    private readonly JoinUrlBuilder? _joinUrls;
    private readonly StartClockOnLiveObserver? _liveClockStarter;
    private readonly TimeProvider _timeProvider;

    /// <summary>Creates the bootstrap service over its collaborators.</summary>
    /// <param name="dbContext">The persistence context every seed row is written through in one unit of work.</param>
    /// <param name="options">The bound bootstrap options (the fail-closed secret gate).</param>
    /// <param name="staffAllowlist">The Phase-1 staff allowlist a named staff identity's external subject is resolved from.</param>
    /// <param name="sharedCredentialHasher">The slow-KDF hasher the shared password is hashed with (NFR-009).</param>
    /// <param name="participantPasswordHasher">The slow-KDF hasher an optional participant password is hashed with (NFR-009).</param>
    /// <param name="personaResolver">The shared, exercise-confined persona resolver an optional account persona binding is resolved through (story identity-auth-roles/10, COR-001).</param>
    /// <param name="castSwitch">Takes a newly bound persona out of the AI cast (persona-management 07, #971).</param>
    /// <param name="baseDomain">The base domain rule the address-conflict check uses.</param>
    /// <param name="sites">The held list of exercise sites, when this host answers CORS itself.</param>
    /// <param name="joinUrls">Holds addresses for join links.</param>
    /// <param name="liveClockStarter">
    /// Starts the scenario clock of an exercise this call creates already live (F4), by the rule going live uses. The real
    /// host always supplies it (<c>AddExerciseClock</c>); it is optional only for test hosts that have no clock.
    /// </param>
    /// <param name="timeProvider">
    /// The server wall clock every row is stamped from, the same source the scenario clock starts from, so
    /// <c>FirstLiveAt</c> and minute 0 agree. Defaults to <see cref="TimeProvider.System"/>.
    /// </param>
    public BootstrapService(
        PulseDbContext dbContext,
        IOptions<BootstrapOptions> options,
        IOptions<DynamisIdentityProviderOptions> staffAllowlist,
        ISharedCredentialHasher sharedCredentialHasher,
        ParticipantPasswordHasher participantPasswordHasher,
        OpsPersonaResolver personaResolver,
        PersonaCastSwitch castSwitch,
        ExerciseBaseDomain baseDomain,
        IExerciseSiteDirectory? sites = null,
        JoinUrlBuilder? joinUrls = null,
        StartClockOnLiveObserver? liveClockStarter = null,
        TimeProvider? timeProvider = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(options);
        ArgumentNullException.ThrowIfNull(staffAllowlist);
        ArgumentNullException.ThrowIfNull(sharedCredentialHasher);
        ArgumentNullException.ThrowIfNull(participantPasswordHasher);
        ArgumentNullException.ThrowIfNull(personaResolver);
        ArgumentNullException.ThrowIfNull(castSwitch);

        _dbContext = dbContext;
        _options = options.Value ?? new BootstrapOptions();
        _staffAllowlist = staffAllowlist.Value ?? new DynamisIdentityProviderOptions();
        _sharedCredentialHasher = sharedCredentialHasher;
        _participantPasswordHasher = participantPasswordHasher;
        _personaResolver = personaResolver;
        _castSwitch = castSwitch;
        _baseDomain = baseDomain ?? throw new ArgumentNullException(nameof(baseDomain));
        _sites = sites;
        _joinUrls = joinUrls;
        _liveClockStarter = liveClockStarter;
        _timeProvider = timeProvider ?? TimeProvider.System;
    }

    /// <summary>
    /// Bootstraps (or idempotently re-resolves) an exercise and its optional seed rows. Fails closed: an
    /// unauthorized secret → <see cref="BootstrapOutcome.Rejected"/> (the endpoint returns 404); an invalid body
    /// → <see cref="BootstrapOutcome.Invalid"/> (400). On success, emits exactly one XC-004
    /// <c>exercise.bootstrapped</c> event in the same unit of work as the seed rows.
    /// </summary>
    /// <param name="request">The bootstrap request (may be <c>null</c> — a missing body is a 400).</param>
    /// <param name="presentedSecret">The secret from the <c>X-Bootstrap-Secret</c> header (never logged).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A result the endpoint maps to a status.</returns>
    public async Task<BootstrapResult> BootstrapAsync(
        BootstrapExerciseRequest? request,
        string? presentedSecret,
        CancellationToken cancellationToken = default)
    {
        // 1. The gate runs FIRST, before any body inspection: an unauthorized caller learns nothing (404),
        //    including whether a body was well-formed. Fail closed on an unconfigured/wrong secret.
        if (!BootstrapSecretGate.IsAuthorized(_options.Secret, presentedSecret))
        {
            return BootstrapResult.Rejected();
        }

        if (request is null)
        {
            return BootstrapResult.Invalid("A JSON bootstrap body is required.");
        }

        // 2. Validate the host (required) via the SAME normalizer the resolution path uses (COR-008 / NFR-004).
        if (!ExerciseHostName.TryNormalize(request.Hostname, out var host))
        {
            return BootstrapResult.Invalid("hostname is required and must be a valid DNS hostname.");
        }

        // 3. Resolve any existing exercise for this host (Exercise is unscoped → this by-host read is unfiltered).
        //    Tracked so it can be reused as-is; it is never mutated (idempotent, non-clobbering).
        // org-scope-exempt(ResolutionRoot): the by-HOSTNAME read that establishes which exercise (and hence
        // which tenant) this bootstrap is about. There is no tenant to bound by until it resolves.
        var exercise = await _dbContext.Exercises
            .FirstOrDefaultAsync(e => e.Hostname == host, cancellationToken);
        var exerciseCreated = exercise is null;

        // 4. Validate the remaining inputs BEFORE any write, so an invalid request never partially seeds. The
        //    exercise name is required only when creating the exercise (a re-run ignores it, never clobbers).
        string? exerciseName = null;
        var timeZone = NormalizeTimeZone(request.TimeZone);
        if (exerciseCreated)
        {
            // #322: another exercise may answer to this host without having it as its Hostname (its BrandedDomain, or a label
            // under the base domain). A second exercise on it would make it resolve to neither.
            if (await _dbContext.IsAddressTakenAsync(_baseDomain, host, cancellationToken))
            {
                return BootstrapResult.Invalid(
                    "another exercise already answers to this address; use that exercise's own hostname.");
            }

            if (!AccountFieldRules.TryNormalizeDisplayName(request.ExerciseName, out exerciseName, out var nameError))
            {
                return BootstrapResult.Invalid($"exerciseName {nameError}");
            }
        }

        var staffValidation = ValidateStaff(request.Staff);
        if (staffValidation.Error is { } staffError)
        {
            return BootstrapResult.Invalid(staffError);
        }

        var accountValidation = ValidateAccount(request.ParticipantAccount);
        if (accountValidation.Error is { } accountError)
        {
            return BootstrapResult.Invalid(accountError);
        }

        var provisionSharedCredential = request.SharedCredential is not null && request.SharedCredential.Enabled != false;

        // 5. All inputs valid — perform every write in ONE unit of work, with a one-shot recovery for the
        //    concurrent-first-bootstrap hostname race (resolve→insert is not atomic).
        try
        {
            return await RunProvisioningAsync(
                exercise, exerciseCreated, host, exerciseName, timeZone,
                staffValidation, accountValidation, provisionSharedCredential, cancellationToken);
        }
        catch (DbUpdateException) when (exerciseCreated)
        {
            // We attempted to CREATE the exercise but the commit failed. The overwhelmingly likely cause is a
            // concurrent first-bootstrap of the SAME hostname winning the race and tripping the
            // Exercises.Hostname unique index (the resolve at step 3 and the insert here are not atomic). Discard
            // our rolled-back changes and re-resolve: if the hostname now resolves to an exercise, honor the
            // idempotent-by-hostname contract by re-running provisioning against the winner (exerciseCreated:
            // false — the provision helpers re-query and reuse, so this is safe). If it does NOT resolve, the
            // failure was something else — rethrow rather than mask a genuine error as a 200.
            _dbContext.ChangeTracker.Clear();

            // org-scope-exempt(ResolutionRoot): the same by-HOSTNAME resolution, re-run after a unique-index
            // race, to find the exercise the concurrent bootstrap won with. Still pre-tenant by construction.
            var winner = await _dbContext.Exercises
                .FirstOrDefaultAsync(e => e.Hostname == host, cancellationToken);
            if (winner is null)
            {
                throw;
            }

            return await RunProvisioningAsync(
                winner, exerciseCreated: false, host, exerciseName, timeZone,
                staffValidation, accountValidation, provisionSharedCredential, cancellationToken);
        }
    }

    /// <summary>
    /// Performs the mutation half of a bootstrap in ONE unit of work: create-or-reuse the exercise, provision the
    /// optional staff / shared-credential / account rows, add the single XC-004 event, and one
    /// <c>SaveChangesAsync</c>. Kept separate so <see cref="BootstrapAsync"/> can re-run it against the race-winning
    /// exercise after a hostname unique-index conflict. One wall-clock read stamps every row + the telemetry.
    /// </summary>
    private async Task<BootstrapResult> RunProvisioningAsync(
        Exercise? existingExercise,
        bool exerciseCreated,
        string host,
        string? exerciseName,
        string timeZone,
        StaffValidation staffValidation,
        AccountValidation accountValidation,
        bool provisionSharedCredential,
        CancellationToken cancellationToken)
    {
        var now = _timeProvider.GetUtcNow();

        // exercise-isolation/11 (COR-010): every Exercise and StaffUser belongs to exactly one customer
        // Organization, and the write-guard refuses an empty one — so the tenant must be resolved BEFORE any
        // owned row is staged. Bootstrap is the single-customer seed path, so it uses the same well-known
        // DEFAULT organization the OrganizationTenantBoundary migration backfills existing data onto.
        var organizationId = await ResolveDefaultOrganizationAsync(now, cancellationToken);

        var exercise = existingExercise;
        if (exercise is null)
        {
            exercise = new Exercise
            {
                Id = Guid.NewGuid(),
                OrganizationId = organizationId,
                Name = exerciseName!,
                Hostname = host,
                TimeZone = timeZone,
                // COR-032 vocabulary (Option B — exercise-configuration story 01a): the bootstrap seed marks
                // a RUNNING exercise, so the legacy "active" becomes "live" (StartEx has effectively
                // occurred), matching the data migration's legacy→new mapping for existing rows.
                Status = LiveStatus,

                // identity-auth-roles/16: created directly in live, so it is live from this instant.
                FirstLiveAt = now,
            };
            _dbContext.Exercises.Add(exercise);
        }

        var exerciseId = exercise.Id;

        // A REUSED exercise keeps its own tenant — never re-homed onto the default (non-clobbering, and the
        // safe direction: silently moving a customer's exercise between tenants is the worst thing this
        // endpoint could do). Any staff user provisioned below joins THAT exercise's organization.
        var exerciseOrganizationId = exercise.OrganizationId;

        var staffResult = staffValidation.Resolved is { } staff
            ? await ProvisionStaffAsync(exerciseId, exerciseOrganizationId, staff, now, cancellationToken)
            : null;

        var sharedCredentialResult = provisionSharedCredential
            ? await ProvisionSharedCredentialAsync(exerciseId, now, cancellationToken)
            : null;

        BootstrapAccountResult? accountResult = null;
        if (accountValidation.Resolved is { } account)
        {
            var provisioned = await ProvisionAccountAsync(exerciseId, account, now, cancellationToken);
            if (provisioned.Error is { } accountError)
            {
                // A persona binding that does not resolve WITHIN this exercise (unknown, or belonging to another
                // exercise — COR-001) is a terminal 400. Returning BEFORE the single SaveChangesAsync below means
                // nothing is committed, preserving "a validation failure writes nothing at all"; the request-scoped
                // context is discarded with the staged inserts still uncommitted.
                return BootstrapResult.Invalid(accountError);
            }

            accountResult = provisioned.Result;
        }

        // #971: when the account ends this call bound to the persona it asked for (a new binding, a filled-in one, or
        // the idempotent repeat), a castable persona is switched out of the AI cast with its audit record, in this unit
        // of work. A preserved DIFFERENT binding (PersonaHandle null) is not this call's binding and is left alone.
        Guid? boundPersonaId = accountResult is { PersonaId: { } accountPersonaId, PersonaHandle: not null } ? accountPersonaId : null;
        var warnings = new List<string>(1);
        if (boundPersonaId is { } castPersonaId
            && await _castSwitch.SwitchOffForBindingAsync(
                exerciseId,
                castPersonaId,
                new PersonaCastExercise(exercise.OrganizationId, exercise.CurrentScenarioTime),
                actorPersonId: null,
                cancellationToken) is { } castWarning)
        {
            warnings.Add(castWarning);
        }

        // Exactly one XC-004 audit event per successful call (COR-001-stamped with the exercise's own id).
        _dbContext.TelemetryEvents.Add(BuildBootstrapTelemetry(
            exercise, now, exerciseCreated, staffResult, sharedCredentialResult, accountResult));

        // One SaveChanges — the write-guard runs here; every scoped row carries the non-empty exercise id.
        await _dbContext.SaveChangesAsync(cancellationToken);
        if (exerciseCreated)
        {
            // As in ExerciseCreationService: the new address counts at once.
            _sites?.Invalidate();
            _joinUrls?.Invalidate();

            // F4: the exercise was created live with no lifecycle transition, so no observer started its scenario clock;
            // without one, scheduled content never publishes and the staff header has no scenario time. Start it now,
            // after the commit, by the same rule a transition into live uses (persisted to ExerciseRuntimeStates, so it is
            // restored after a restart). Only the clock: the other transition observers (the AI story loop, the overlay
            // push) are not part of creating an exercise. A REUSED exercise is never touched, and the clock start never
            // restarts a clock that already runs. Never throws.
            _liveClockStarter?.TryStartForLiveExercise(exercise);
        }

        // After the commit: a running loop stops voicing the bound persona on its next tick.
        if (boundPersonaId is { } liveExcluded)
        {
            _castSwitch.ExcludeLive(exerciseId, liveExcluded);
        }

        return BootstrapResult.Provisioned(
            exerciseId, host, exerciseCreated, staffResult, sharedCredentialResult, accountResult, warnings);
    }

    /// <summary>
    /// Resolves — creating on first use — the well-known DEFAULT <see cref="Organization"/> every
    /// bootstrap-seeded exercise and staff user is homed onto (exercise-isolation/11, COR-010).
    /// </summary>
    /// <remarks>
    /// Idempotent by construction, exactly like the rest of this service: the lookup is by the FIXED
    /// <see cref="Organization.DefaultOrganizationId"/>, which the <c>OrganizationTenantBoundary</c>
    /// migration also inserts — so on any migrated database this is a pure read and a re-run can never mint
    /// a second "default" tenant. The create branch exists only for a database whose <c>Organizations</c>
    /// row was removed, and it stages the insert into the SAME unit of work as everything else (one
    /// <c>SaveChangesAsync</c>), so a failed bootstrap leaves no orphan tenant behind.
    /// </remarks>
    private async Task<Guid> ResolveDefaultOrganizationAsync(DateTimeOffset now, CancellationToken cancellationToken)
    {
        // Organization is the tenant scope root — it carries no query filter, so this read is unfiltered
        // (the same reason the by-hostname Exercise read above is).
        // org-scope-exempt(TenantRoot): a lookup of the TENANT ROOT table by the FIXED, well-known
        // Organization.DefaultOrganizationId — there is no outer scope to bound it by, and it enumerates
        // nothing: it can only ever return the one deterministic row the migration also seeds.
        var existing = await _dbContext.Organizations
            .FirstOrDefaultAsync(o => o.Id == Organization.DefaultOrganizationId, cancellationToken);

        if (existing is not null)
        {
            return existing.Id;
        }

        _dbContext.Organizations.Add(new Organization
        {
            Id = Organization.DefaultOrganizationId,
            Name = Organization.DefaultOrganizationName,
            Slug = await OrganizationSlugAllocator.UniqueAsync(_dbContext, Organization.DefaultOrganizationName, cancellationToken),
            CreatedAt = now,
        });

        return Organization.DefaultOrganizationId;
    }

    /// <summary>Normalizes the requested time zone: trimmed, bounded, defaulting to <c>UTC</c> when blank.</summary>
    private static string NormalizeTimeZone(string? raw)
    {
        var trimmed = raw?.Trim();
        if (string.IsNullOrEmpty(trimmed) || trimmed.Length > MaxTimeZoneLength)
        {
            return DefaultTimeZone;
        }

        return trimmed;
    }

    /// <summary>Validates the optional staff sub-request, resolving the allowlisted identity's external subject.</summary>
    private StaffValidation ValidateStaff(BootstrapStaffRequest? staff)
    {
        if (staff is null)
        {
            return StaffValidation.Absent;
        }

        var username = staff.Username?.Trim();
        if (string.IsNullOrEmpty(username) || username.Length > 256)
        {
            return StaffValidation.Invalid("staff.username is required (1-256 characters).");
        }

        if (string.IsNullOrEmpty(staff.Role) || !CanonicalStaffRoles.TryGetValue(staff.Role.Trim(), out var role))
        {
            return StaffValidation.Invalid(
                "staff.role must be a staff role (controller, evaluator, planner, or orgAdmin).");
        }

        // Resolve against the SAME Phase-1 allowlist staff login authenticates against — only an entry with a
        // non-empty external subject (something to map a StaffUser to) can be bootstrapped.
        var allowlistEntry = _staffAllowlist.Accounts.FirstOrDefault(a =>
            !string.IsNullOrEmpty(a.ExternalSubject)
            && string.Equals(a.Username, username, StringComparison.OrdinalIgnoreCase));

        if (allowlistEntry is null)
        {
            return StaffValidation.Invalid(
                $"staff.username '{username}' is not in the configured staff allowlist (Authentication:StaffIdentity).");
        }

        // The allowlist entry MUST have a configured secret. Staff login (DynamisIdentityProvider) fails closed on
        // an empty-secret entry, so bootstrapping an assignment for one would create a StaffAssignment that can
        // NEVER authenticate — silently defeating this story's "unblocks staff login" purpose. Fail the staff step
        // rather than persist a dead assignment.
        if (string.IsNullOrEmpty(allowlistEntry.Secret))
        {
            return StaffValidation.Invalid(
                $"staff.username '{username}' has no configured secret in the staff allowlist (Authentication:StaffIdentity) — " +
                "staff login requires one, so bootstrapping this assignment would create one that can never authenticate.");
        }

        return StaffValidation.Ok(new ResolvedStaff(
            allowlistEntry.ExternalSubject,
            string.IsNullOrEmpty(allowlistEntry.DisplayName) ? username : allowlistEntry.DisplayName,
            string.IsNullOrEmpty(allowlistEntry.Username) ? username : allowlistEntry.Username,
            role));
    }

    /// <summary>Validates the optional participant-account sub-request via the shared account-field rules.</summary>
    private static AccountValidation ValidateAccount(BootstrapParticipantAccountRequest? account)
    {
        if (account is null)
        {
            return AccountValidation.Absent;
        }

        if (!AccountFieldRules.TryNormalizeUsername(account.Username, out var username, out var usernameError))
        {
            return AccountValidation.Invalid($"participantAccount.username {usernameError}");
        }

        if (!AccountFieldRules.TryNormalizeDisplayName(account.DisplayName, out var displayName, out var displayNameError))
        {
            return AccountValidation.Invalid($"participantAccount.displayName {displayNameError}");
        }

        if (!AccountFieldRules.TryNormalizeRole(account.Role, out var role, out var roleError))
        {
            return AccountValidation.Invalid($"participantAccount.role {roleError}");
        }

        if (!AccountFieldRules.TryValidatePassword(account.Password, out var password, out var passwordError))
        {
            return AccountValidation.Invalid($"participantAccount.password {passwordError}");
        }

        // Story identity-auth-roles/10: the optional persona binding is validated SYNTACTICALLY here (before any write); the
        // exercise-confined lookup happens in ProvisionAccountAsync, once the target exercise id is known.
        if (!OpsPersonaResolver.TryNormalizeHandle(account.PersonaHandle, out var personaHandle, out var handleError))
        {
            return AccountValidation.Invalid($"participantAccount.{handleError}");
        }

        if (!OpsPersonaResolver.TryParsePersonaId(account.PersonaId, out var personaId, out var personaIdError))
        {
            return AccountValidation.Invalid($"participantAccount.{personaIdError}");
        }

        return AccountValidation.Ok(new ResolvedAccount(username, displayName, role, password, personaId, personaHandle));
    }

    /// <summary>Provisions (or reuses) the <see cref="StaffUser"/> + <see cref="Enrollment"/> for the exercise.</summary>
    /// <remarks>
    /// The <paramref name="organizationId"/> is the TARGET EXERCISE's tenant (exercise-isolation/11): a
    /// newly-provisioned staff human joins the customer whose exercise they are being assigned to. An
    /// existing staff row's organization is never re-homed — the same non-clobbering rule this service
    /// applies to every other reused row, and the safe direction across a customer boundary.
    /// </remarks>
    private async Task<BootstrapStaffResult> ProvisionStaffAsync(
        Guid exerciseId, Guid organizationId, ResolvedStaff staff, DateTimeOffset now, CancellationToken cancellationToken)
    {
        // StaffUser is unscoped (spans exercises) — resolve/create by external subject, reusing a row a prior
        // failed login may already have auto-provisioned (never overwritten).
        // org-scope-exempt(ResolutionRoot): resolve-or-create by IdP subject — the identity resolution itself,
        // and the row that would CARRY the tenant, so it cannot be found through a tenant bound.
        var staffUser = await _dbContext.StaffUsers
            .FirstOrDefaultAsync(u => u.ExternalSubject == staff.ExternalSubject, cancellationToken);

        Person? newPerson = null;
        if (staffUser is null)
        {
            var newStaffUserId = Guid.NewGuid();

            // identity-auth-roles/16: the staff facet shares its Person's primary key.
            newPerson = new Person
            {
                Id = newStaffUserId,
                OrganizationId = organizationId,
                DisplayName = Person.BoundDisplayName(staff.DisplayName),
                CreatedAt = now,
            };
            staffUser = new StaffUser
            {
                Id = newStaffUserId,
                OrganizationId = organizationId,
                ExternalSubject = staff.ExternalSubject,
                DisplayName = staff.DisplayName,
                Username = staff.Username,
                CreatedAt = now,
                Person = newPerson,
            };
            _dbContext.StaffUsers.Add(staffUser);
        }

        // identity-auth-roles/16 (ADMIN-IDENTITY-MODEL §1.1): orgAdmin is the org-level grant Person.OrgRole, no longer
        // an exercise role — an orgAdmin bootstrap sets the grant and enrolls the human as PLANNER, exactly as the
        // AdminIdentityFoundation migration maps every pre-existing orgAdmin assignment.
        var isOrgAdmin = ExerciseAdminRoles.IsOrgAdmin(staff.Role);
        if (isOrgAdmin)
        {
            var person = newPerson
                ?? await _dbContext.People.InOrganization(staffUser.OrganizationId)
                    .FirstAsync(p => p.Id == staffUser.Id, cancellationToken);
            person.OrgRole = Person.OrgAdminRole;
        }

        // Enrollment replaces StaffAssignment — resolve/create by (person, exercise); an existing enrollment is reused
        // as-is (role never clobbered). The ops context has no exercise scope, so the central filter is bypassed and
        // the exercise is named explicitly (it is the exercise this very request resolved).
        // org-scope-exempt(ResolvedScope): exerciseId is the exercise this bootstrap request itself created or resolved
        // by host, and staffUser.Id the human it just resolved — no request value can point this at another tenant.
        var assignment = await _dbContext.Enrollments
            .IgnoreQueryFilters()
            .Active()
            .FirstOrDefaultAsync(a => a.PersonId == staffUser.Id && a.ExerciseId == exerciseId, cancellationToken);
        var assignmentCreated = assignment is null;

        if (assignment is null)
        {
            assignment = new Enrollment
            {
                Id = Guid.NewGuid(),
                PersonId = staffUser.Id,
                ExerciseId = exerciseId,
                Role = isOrgAdmin ? EnrollmentRoles.Planner : staff.Role,
                CreatedAt = now,
            };
            _dbContext.Enrollments.Add(assignment);
        }

        return new BootstrapStaffResult(staffUser.Id, assignment.Role, assignmentCreated);
    }

    /// <summary>Provisions the exercise's FIRST shared credential, or reuses an existing one (never clobbered).</summary>
    private async Task<BootstrapSharedCredentialResult> ProvisionSharedCredentialAsync(
        Guid exerciseId, DateTimeOffset now, CancellationToken cancellationToken)
    {
        // SharedCredential is IExerciseScoped and the captured scope is empty here, so ignore the global filter
        // and confine the idempotency read with an EXPLICIT ExerciseId predicate (still one exercise only).
        var existing = await _dbContext.SharedCredentials
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(c => c.ExerciseId == exerciseId, cancellationToken);

        if (existing is not null)
        {
            // Idempotent re-run: never clobber a live shared password (the plaintext is unrecoverable anyway).
            return new BootstrapSharedCredentialResult(Created: false, Password: null);
        }

        var password = SharedCredentialPasswordGenerator.Generate();
        _dbContext.SharedCredentials.Add(new SharedCredential
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            CurrentHash = _sharedCredentialHasher.Hash(password),
            IsEnabled = true,
            CreatedAt = now,
        });

        // The plaintext is returned to the caller exactly ONCE; only the hash is persisted (NFR-009).
        return new BootstrapSharedCredentialResult(Created: true, Password: password);
    }

    /// <summary>
    /// Provisions one participant account, or reuses an existing same-handle account (never duplicated), applying
    /// the story-07 persona binding when one was requested. Returns a terminal error instead of a result when the
    /// requested persona does not resolve within THIS exercise (unknown or cross-exercise — COR-001).
    /// </summary>
    /// <remarks>
    /// <b>Binding semantics on a reused account.</b> Bootstrap stays non-clobbering: an UNBOUND account has its
    /// binding filled in (completing provisioning — the one mutation a re-run makes, and the only way this
    /// endpoint can help an account created before its cast was seeded), an account already bound to the
    /// requested persona is a no-op success, and an account bound to a DIFFERENT persona is left untouched (the
    /// response reports <c>personaBound: false</c> plus the surviving binding; rebinding is
    /// <c>POST /api/ops/bind-participant-persona</c>'s explicit job).
    /// </remarks>
    private async Task<AccountProvisionOutcome> ProvisionAccountAsync(
        Guid exerciseId, ResolvedAccount account, DateTimeOffset now, CancellationToken cancellationToken)
    {
        // Story identity-auth-roles/10: resolve the optional persona binding FIRST, so an unresolvable one aborts before any row is
        // staged. The resolver confines the lookup to THIS exercise with IgnoreQueryFilters() + an explicit
        // ExerciseId predicate (the ops context has no ambient scope) — a cross-exercise persona is NotFound.
        var resolution = await _personaResolver.ResolveAsync(
            exerciseId, account.PersonaId, account.PersonaHandle, cancellationToken);

        switch (resolution.Outcome)
        {
            case PersonaBindingOutcome.Invalid when resolution.Archived:
                // persona-management 01 (#53): an archived persona is never bound; the text is a sentence, not a field error.
                return AccountProvisionOutcome.Failed($"participantAccount persona binding refused: {resolution.Error}");
            case PersonaBindingOutcome.Invalid:
                return AccountProvisionOutcome.Failed($"participantAccount.{resolution.Error}");
            case PersonaBindingOutcome.NotFound:
                return AccountProvisionOutcome.Failed(
                    "participantAccount persona binding did not resolve: no persona with that handle/id exists in "
                    + "this exercise (a persona from another exercise can never be bound, COR-001). Seed the cast "
                    + "first (POST /api/ops/seed-engine-content).");
            default:
                break;
        }

        var personaId = resolution.PersonaId;
        var personaHandle = resolution.Handle;

        // Account is IExerciseScoped and the captured scope is empty here — ignore the global filter and confine
        // the duplicate-handle read with an EXPLICIT ExerciseId predicate (CI collation makes the handle match
        // case-insensitively, matching the (ExerciseId, Username) unique index).
        var existing = await _dbContext.Accounts
            .IgnoreQueryFilters()
            .Include(a => a.Enrollment)
            .FirstOrDefaultAsync(a => a.ExerciseId == exerciseId && a.Username == account.Username, cancellationToken);

        if (existing is not null)
        {
            // Non-clobbering: fill an ABSENT binding, never overwrite a different existing one.
            // identity-auth-roles/16: the binding lives on the account's enrollment.
            var bound = personaId is not null && existing.Enrollment.PersonaId is null;
            if (bound)
            {
                existing.Enrollment.PersonaId = personaId;
            }

            // Only echo the resolved handle when it actually DESCRIBES the binding being reported. `personaId`
            // here is the SURVIVING binding, while `personaHandle` is the one the caller ASKED for — on the
            // non-clobber path those are two different personas, and pairing them would tell an operator that
            // the account ended up on a persona it did not. This is the one surface whose whole job is
            // confirming which persona an account is bound to, so it must not be ambiguous (CR WR-001).
            var handleDescribesTheBinding = bound || (personaId is not null && existing.Enrollment.PersonaId == personaId);

            return AccountProvisionOutcome.Ok(new BootstrapAccountResult(
                existing.Id,
                existing.Username,
                Created: false,
                existing.Enrollment.PersonaId,
                handleDescribesTheBinding ? personaHandle : null,
                bound));
        }

        var entity = new Account
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            Username = account.Username,
            DisplayName = account.DisplayName,
            CredentialHash = account.Password is null ? null : _participantPasswordHasher.Hash(account.Password),
            CreatedAt = now,

            // identity-auth-roles/16: the participant-role enrollment carries the role and the persona.
            Enrollment = new Enrollment
            {
                Id = Guid.NewGuid(),
                ExerciseId = exerciseId,
                Role = account.Role,
                PersonaId = personaId,
                CreatedAt = now,
            },
        };
        _dbContext.Accounts.Add(entity);

        return AccountProvisionOutcome.Ok(new BootstrapAccountResult(
            entity.Id, entity.Username, Created: true, personaId, personaHandle, personaId is not null));
    }

    /// <summary>
    /// Builds the single XC-004 <c>exercise.bootstrapped</c> event: <c>actor.kind: 'system'</c> with the fixed
    /// <c>bootstrap</c> acting-human id, <c>channel: 'system'</c>, target = the exercise. The opaque payload
    /// records what was created vs reused (audit trail, never parsed server-side).
    /// </summary>
    private static TelemetryEvent BuildBootstrapTelemetry(
        Exercise exercise,
        DateTimeOffset now,
        bool exerciseCreated,
        BootstrapStaffResult? staff,
        BootstrapSharedCredentialResult? sharedCredential,
        BootstrapAccountResult? account)
    {
        var payload = string.Create(
            CultureInfo.InvariantCulture,
            $"{{\"exerciseCreated\":{Bool(exerciseCreated)}," +
            $"\"staffAssignmentCreated\":{Bool(staff?.Created == true)}," +
            $"\"sharedCredentialCreated\":{Bool(sharedCredential?.Created == true)}," +
            $"\"participantAccountCreated\":{Bool(account?.Created == true)}," +
            $"\"participantPersonaBound\":{Bool(account?.PersonaBound == true)}," +
            // WHICH persona, not merely THAT one was bound (AC5 / XC-004). The `Accounts.PersonaId` column is
            // mutable — a later rebind overwrites it — so without this the audit trail cannot reconstruct the
            // identity a participant was provisioned as, which is the whole point of auditing the binding.
            $"\"participantPersonaId\":{Quote(account?.PersonaId?.ToString())}}}");

        return new TelemetryEvent
        {
            EventId = Guid.NewGuid().ToString(),
            SchemaVersion = SchemaVersion,
            ExerciseId = exercise.Id,
            EventType = BootstrappedEventType,
            Channel = SystemChannel,
            Actor = new TelemetryActor
            {
                Kind = SystemActorKind,
                ActingHumanId = BootstrapActorId,
            },
            WallClockTime = now,
            ScenarioTime = exercise.CurrentScenarioTime ?? now,
            TimeZone = exercise.TimeZone,
            Target = new TelemetryTarget { EntityType = ExerciseEntityType, EntityId = exercise.Id.ToString() },
            Payload = payload,
            EmittedAt = now,
        };
    }

    /// <summary>Renders a bool as its lowercase JSON literal for the opaque telemetry payload.</summary>
    private static string Bool(bool value) => value ? "true" : "false";

    /// <summary>
    /// Renders a nullable string as a JSON string literal, or the <c>null</c> literal when absent. Goes through
    /// <see cref="JsonSerializer"/> rather than hand-quoting so a value can never break out of the payload —
    /// these ids are server-generated GUIDs today, but the helper must not be the weak link if that changes.
    /// </summary>
    private static string Quote(string? value) =>
        value is null ? "null" : JsonSerializer.Serialize(value);

    /// <summary>The resolved allowlist staff identity + canonical role a bootstrap staff sub-request maps to.</summary>
    private sealed record ResolvedStaff(string ExternalSubject, string DisplayName, string Username, string Role);

    /// <summary>
    /// The validated participant-account fields a bootstrap account sub-request maps to, including the
    /// syntactically-validated (not yet resolved) story-07 persona binding.
    /// </summary>
    private sealed record ResolvedAccount(
        string Username,
        string DisplayName,
        string Role,
        string? Password,
        Guid? PersonaId,
        string? PersonaHandle);

    /// <summary>
    /// Internal carrier for the account-provisioning step: either the provisioned result, or a terminal error
    /// (an unresolvable persona binding) the caller surfaces as a 400 BEFORE any commit.
    /// </summary>
    private readonly struct AccountProvisionOutcome
    {
        private AccountProvisionOutcome(BootstrapAccountResult? result, string? error)
        {
            Result = result;
            Error = error;
        }

        public BootstrapAccountResult? Result { get; }

        public string? Error { get; }

        public static AccountProvisionOutcome Ok(BootstrapAccountResult result) => new(result, null);

        public static AccountProvisionOutcome Failed(string error) => new(null, error);
    }

    /// <summary>Internal carrier for the staff-validation step: either a resolved identity, a terminal error, or absent.</summary>
    private readonly struct StaffValidation
    {
        private StaffValidation(ResolvedStaff? resolved, string? error)
        {
            Resolved = resolved;
            Error = error;
        }

        public ResolvedStaff? Resolved { get; }

        public string? Error { get; }

        public static StaffValidation Absent => new(null, null);

        public static StaffValidation Ok(ResolvedStaff resolved) => new(resolved, null);

        public static StaffValidation Invalid(string error) => new(null, error);
    }

    /// <summary>Internal carrier for the account-validation step: either resolved fields, a terminal error, or absent.</summary>
    private readonly struct AccountValidation
    {
        private AccountValidation(ResolvedAccount? resolved, string? error)
        {
            Resolved = resolved;
            Error = error;
        }

        public ResolvedAccount? Resolved { get; }

        public string? Error { get; }

        public static AccountValidation Absent => new(null, null);

        public static AccountValidation Ok(ResolvedAccount resolved) => new(resolved, null);

        public static AccountValidation Invalid(string error) => new(null, error);
    }
}

/// <summary>The outcome kind of a <see cref="BootstrapService.BootstrapAsync"/> call.</summary>
public enum BootstrapOutcome
{
    /// <summary>The exercise (and any requested seed rows) were provisioned — the endpoint returns 200 with the result.</summary>
    Provisioned,

    /// <summary>The request failed validation — the endpoint returns 400.</summary>
    Invalid,

    /// <summary>The bootstrap secret was unconfigured or wrong — the endpoint returns 404 (fail closed, no existence hint).</summary>
    Rejected,
}

/// <summary>The staff-assignment portion of a successful bootstrap result.</summary>
/// <param name="StaffUserId">The (created or reused) staff user id.</param>
/// <param name="Role">The assigned per-exercise role.</param>
/// <param name="Created">Whether the assignment was created (vs reused) on this call.</param>
public sealed record BootstrapStaffResult(Guid StaffUserId, string Role, bool Created);

/// <summary>The shared-credential portion of a successful bootstrap result.</summary>
/// <param name="Created">Whether the credential was created (vs reused) on this call.</param>
/// <param name="Password">The one-time plaintext when created; <c>null</c> on an idempotent re-run.</param>
public sealed record BootstrapSharedCredentialResult(bool Created, string? Password);

/// <summary>The participant-account portion of a successful bootstrap result.</summary>
/// <param name="AccountId">The (created or reused) account id.</param>
/// <param name="Username">The account login handle.</param>
/// <param name="Created">Whether the account was created (vs reused) on this call.</param>
/// <param name="PersonaId">The account's persona binding AFTER this call (story identity-auth-roles/10), or <c>null</c> when unbound.</param>
/// <param name="PersonaHandle">The stored handle of the persona resolved for this call, or <c>null</c> when no binding was requested.</param>
/// <param name="PersonaBound">Whether THIS call wrote the binding (<c>false</c> for a no-op or a preserved differing binding).</param>
public sealed record BootstrapAccountResult(
    Guid AccountId,
    string Username,
    bool Created,
    Guid? PersonaId = null,
    string? PersonaHandle = null,
    bool PersonaBound = false);

/// <summary>
/// The result of a bootstrap attempt. <see cref="BootstrapOutcome.Provisioned"/> carries the exercise id/host +
/// the per-section results; <see cref="BootstrapOutcome.Invalid"/> carries a reason; <see cref="BootstrapOutcome.Rejected"/>
/// carries neither (an unauthorized caller learns nothing).
/// </summary>
public sealed class BootstrapResult
{
    private BootstrapResult(
        BootstrapOutcome outcome,
        string? error,
        Guid? exerciseId,
        string? hostname,
        bool exerciseCreated,
        BootstrapStaffResult? staff,
        BootstrapSharedCredentialResult? sharedCredential,
        BootstrapAccountResult? participantAccount,
        IReadOnlyList<string>? warnings = null)
    {
        Outcome = outcome;
        Error = error;
        ExerciseId = exerciseId;
        Hostname = hostname;
        ExerciseCreated = exerciseCreated;
        Staff = staff;
        SharedCredential = sharedCredential;
        ParticipantAccount = participantAccount;
        Warnings = warnings ?? [];
    }

    /// <summary>Which outcome occurred.</summary>
    public BootstrapOutcome Outcome { get; }

    /// <summary>The validation message — non-null only when <see cref="Outcome"/> is <see cref="BootstrapOutcome.Invalid"/>.</summary>
    public string? Error { get; }

    /// <summary>The bootstrapped exercise id — non-null only on <see cref="BootstrapOutcome.Provisioned"/>.</summary>
    public Guid? ExerciseId { get; }

    /// <summary>The host the exercise is bound to — non-null only on <see cref="BootstrapOutcome.Provisioned"/>.</summary>
    public string? Hostname { get; }

    /// <summary><c>true</c> when this call created the exercise; <c>false</c> on an idempotent re-run.</summary>
    public bool ExerciseCreated { get; }

    /// <summary>The staff-assignment result, or <c>null</c> when no staff sub-request was included.</summary>
    public BootstrapStaffResult? Staff { get; }

    /// <summary>The shared-credential result, or <c>null</c> when no shared-credential sub-request was included.</summary>
    public BootstrapSharedCredentialResult? SharedCredential { get; }

    /// <summary>The participant-account result, or <c>null</c> when no participant-account sub-request was included.</summary>
    public BootstrapAccountResult? ParticipantAccount { get; }

    /// <summary>
    /// Plain-words warnings about what the bootstrap also did (#971: the bound persona was taken out of the AI cast);
    /// empty when there is nothing to say.
    /// </summary>
    public IReadOnlyList<string> Warnings { get; }

    /// <summary>A successful bootstrap.</summary>
    /// <param name="exerciseId">The bootstrapped exercise id.</param>
    /// <param name="hostname">The bound host.</param>
    /// <param name="exerciseCreated">Whether the exercise was created on this call.</param>
    /// <param name="staff">The staff-assignment result, or <c>null</c>.</param>
    /// <param name="sharedCredential">The shared-credential result, or <c>null</c>.</param>
    /// <param name="participantAccount">The participant-account result, or <c>null</c>.</param>
    /// <param name="warnings">What the bootstrap also did, in words (#971), or <c>null</c> for none.</param>
    /// <returns>A provisioned result.</returns>
    public static BootstrapResult Provisioned(
        Guid exerciseId,
        string hostname,
        bool exerciseCreated,
        BootstrapStaffResult? staff,
        BootstrapSharedCredentialResult? sharedCredential,
        BootstrapAccountResult? participantAccount,
        IReadOnlyList<string>? warnings = null)
    {
        ArgumentException.ThrowIfNullOrEmpty(hostname);
        return new BootstrapResult(
            BootstrapOutcome.Provisioned, null, exerciseId, hostname, exerciseCreated,
            staff, sharedCredential, participantAccount, warnings);
    }

    /// <summary>A validation failure.</summary>
    /// <param name="error">The human-readable reason.</param>
    /// <returns>An invalid result.</returns>
    public static BootstrapResult Invalid(string error) =>
        new(BootstrapOutcome.Invalid, error, null, null, false, null, null, null);

    /// <summary>The fail-closed result for an unconfigured/wrong bootstrap secret.</summary>
    /// <returns>A rejected result.</returns>
    public static BootstrapResult Rejected() =>
        new(BootstrapOutcome.Rejected, null, null, null, false, null, null, null);
}
