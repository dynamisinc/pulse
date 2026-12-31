namespace Pulse.WebApi.Features.EngineRuntime;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.Core.Features.Autonomy.Models;
using Pulse.Core.Features.Generation.Services;
using Pulse.WebApi.Features.BackgroundWork;
using Pulse.WebApi.Features.EngineRuntime.Review;
using Pulse.WebApi.Features.EngineRuntime.Usage;
using Pulse.WebApi.Features.Identity.Enrollments;
using Pulse.WebApi.Features.Identity.RoleMatrix;
using Pulse.WebApi.Features.Identity.Staff;

/// <summary>
/// The controller review-cockpit API (story 02) on <c>/api/engine</c>: the exercise-scoped queue GET plus the
/// approve / edit / veto / re-roll / batch-approve review actions and the swamped-mode + kill-switch + restore
/// autonomy controls, plus the engine-settings GET + the autonomy-default / tier-policy POSTs (autonomy-safety
/// story 05) and the generation-provider cut/restore egress lever (autonomy-safety story 07).
/// Minimal-API extension methods (the <c>Add*</c>/<c>Map*</c> convention) — the orchestrator wires
/// the single <see cref="AddEngineReview"/> / <see cref="MapEngineReview"/> pair into <c>Program.cs</c> AFTER
/// this story is Gate-2 clean (paired with the mock→live flip of <c>useReviewQueue</c>, a SEPARATE step); no
/// builder edits <c>Program.cs</c>.
/// </summary>
/// <remarks>
/// STAFF world (COBRA cockpit). The handlers stay thin — parse, call <see cref="EngineReviewService"/>, map
/// the result to a status. Scope comes ONLY from <see cref="Pulse.WebApi.Data.IExerciseContext"/> inside the
/// service (COR-001); an unresolved scope FAILS CLOSED with <c>401</c>, never a default/empty-200/unscoped
/// result. Every response is the frozen <see cref="Review.EngineReviewItemDto"/> shape the cockpit consumes.
/// </remarks>
public static class EngineReviewEndpoints
{
    /// <summary>
    /// Registers the review-cockpit services: <see cref="EngineReviewService"/> (Scoped, matching the
    /// <c>PulseDbContext</c> unit of work), the SignalR push <see cref="IEngineReviewBroadcaster"/> (Scoped),
    /// the per-exercise <see cref="EngineAutonomyRegistry"/> (Singleton), the non-request-bound auto-HOLD
    /// <see cref="EngineReviewTickHost"/> (hosted), and the host-wide degraded-mode
    /// <see cref="EngineAutonomyProviderHealthListener"/> — which REPLACES the generation core's no-op
    /// <see cref="IProviderHealthListener"/> so a provider circuit trip clamps every active exercise to Suggest
    /// (§3.5) — and the per-exercise <see cref="EngineTierPolicyRegistry"/> (Singleton, TryAdd — shared with
    /// <c>AddReactionLoopHost</c>). Plus, since engine-telemetry-tuning story 03a, the read-only
    /// <see cref="EngineUsageService"/> (Scoped) and its config-bound
    /// <see cref="EngineUsagePricingOptions"/> price table.
    /// </summary>
    /// <remarks>
    /// <b>Wire this AFTER <c>AddEngineGeneration</c>.</b> Two things depend on that order: the
    /// <see cref="IProviderHealthListener"/> replacement above, and <see cref="EngineReviewService"/>'s
    /// <see cref="IGenerationProvider"/> + <c>IOptions&lt;GenerationOptions&gt;</c> dependencies, which
    /// <c>GET /api/engine/settings</c> reads (read-only — nothing here ever mutates governed generation config).
    /// </remarks>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection, for chaining.</returns>
    public static IServiceCollection AddEngineReview(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        services.AddScoped<EngineReviewService>();

        // #618: records the swamped-mode / kill-switch / restore levers in its own DI scope (never the request's
        // unit of work). TryAdd so a test can substitute it.
        services.TryAddSingleton<IEngineSteeringLeverRecorder, EngineSteeringLeverRecorder>();
        services.AddScoped<IEngineReviewBroadcaster, EngineReviewBroadcaster>();
        services.AddSingleton<EngineAutonomyRegistry>();

        // engine-telemetry-tuning story 03a — the read-only AI-usage rollup behind GET /api/engine/usage, and
        // the config-sourced per-model price table it costs against. BindConfiguration (not an IConfiguration
        // parameter on this method) deliberately: it resolves IConfiguration from the container at
        // options-build time, so this slice's ALREADY-WIRED Add*/Map* pair needs no signature change and the
        // orchestrator-owned Program.cs needs no edit at all. The section is Generation:Pricing — a SEPARATE
        // options class from GenerationOptions on purpose (AddEngineGeneration runs an NFR-005 startup
        // governance gate over that object; pricing data must not be entangled with it), and an
        // absent/empty section binds to an empty table, which renders every model as explicitly "unpriced"
        // rather than a silently-wrong $0.
        services.AddOptions<EngineUsagePricingOptions>()
            .BindConfiguration(EngineUsagePricingOptions.SectionName);
        services.AddScoped<EngineUsageService>();

        // The per-exercise model-tier-policy store (story 05). TryAdd so this and AddReactionLoopHost converge on
        // ONE singleton whichever is wired first — the load-bearing shared-instance point: the settings POST and
        // the loop's per-burst read MUST see the same dictionary or a tier choice would never reach generation.
        services.TryAddSingleton<EngineTierPolicyRegistry>();

        // ambient-chatter story 01 — the per-exercise ambient policy (third sibling, TryAdd so this and
        // AddReactionLoopHost converge on ONE singleton the POST writes and the loop reads) and the governed
        // Generation:Governance:AmbientAutonomyAuthorized flag (AC0; false unless the §8 signer sets it).
        EngineAmbientGovernanceOptions.Register(services);
        services.TryAddSingleton<EngineAmbientPolicyRegistry>();

        // The degraded-mode bridge (NFR-003 / ADP-042): replace the generation core's no-op listener so a
        // provider circuit trip fans DegradeToSuggest out to every active exercise (only ever LOWERS, §8.2).
        services.RemoveAll<IProviderHealthListener>();
        services.AddSingleton<IProviderHealthListener, EngineAutonomyProviderHealthListener>();

        // The tick sleeps while nothing counts down; countdown-starting writes wake it (see EngineReviewTickSignal).
        services.AddWakeSignal<EngineReviewTickSignal>(wakeOnClockChange: true);
        services.AddHostedService<EngineReviewTickHost>();

        return services;
    }

    /// <summary>Maps the review-cockpit endpoints under <c>/api/engine</c>.</summary>
    /// <param name="endpoints">The route builder to map onto.</param>
    /// <returns>The same route builder, for chaining.</returns>
    public static IEndpointRouteBuilder MapEngineReview(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        // Every cockpit endpoint is STAFF-only and assigned-exercise-only (COR-005). One shared authorization
        // filter (EngineCockpitStaffAuthorizationFilter) gates the whole group BEFORE any handler — layered on
        // top of the service's COR-001 scope resolution, which is unchanged. The group carries an EMPTY prefix
        // so the absolute route templates stay exactly as before (the orchestrator wires the same paths).
        var cockpit = endpoints
            .MapGroup(string.Empty)
            .AddEndpointFilter<EngineCockpitStaffAuthorizationFilter>();

        // #297: every MUTATING cockpit route additionally requires the caller's StaffAssignment.Role to be
        // 'controller' (EngineCockpitControllerRoleFilter — a SIBLING of the staff filter above, composed with it,
        // never a second auth mechanism). An evaluator/planner assigned to the exercise may WATCH the cockpit
        // (both GETs below stay on the read-only group) but may not steer it: no approve/veto/re-roll, no kill
        // switch, no settings change. The sub-group carries an EMPTY prefix so route templates are unchanged.
        var steering = cockpit
            .MapGroup(string.Empty)
            .AddEndpointFilter<EngineCockpitControllerRoleFilter>();

        cockpit.MapGet("/api/engine/review-queue", GetQueueAsync);
        cockpit.MapGet("/api/engine/settings", GetSettingsAsync);

        // engine-telemetry-tuning story 03a — the AI-usage read. On the READ-ONLY cockpit group beside the two
        // GETs above, deliberately NOT on the `steering` sub-group: that group's extra controller-role gate
        // exists for MUTATIONS, and a spend/volume read is observability an assigned evaluator may watch.
        cockpit.MapGet("/api/engine/usage", GetUsageAsync);

        steering.MapPost("/api/engine/review/{draftId:guid}/approve", ApproveAsync);
        steering.MapPost("/api/engine/review/{draftId:guid}/edit", EditAsync);
        steering.MapPost("/api/engine/review/{draftId:guid}/veto", VetoAsync);
        steering.MapPost("/api/engine/review/{draftId:guid}/re-roll", ReRollAsync);
        steering.MapPost("/api/engine/review/batch-approve", BatchApproveAsync);
        // identity-auth-roles/17 (ADMIN-IDENTITY-MODEL §12, Option A): the autonomy RAISES additionally need the
        // LEAD controller (LeadControllerRaiseFilter, read live); lowering — swamped off, autonomy down, the kill switch,
        // cut-to-fake — stays open to any controller. For autonomy-default and tier-policy the filter is a cheap first
        // line: the service re-judges the raise atomically with its compare-and-set write (Gate-1 WR-001).
        steering.MapPost("/api/engine/autonomy/swamped-mode", SetSwampedModeAsync)
            .AddEndpointFilter(LeadControllerRaiseFilter.SwampedMode);
        steering.MapPost("/api/engine/autonomy/kill-switch", EngageKillSwitchAsync);
        steering.MapPost("/api/engine/autonomy/restore", RestoreAsync)
            .AddEndpointFilter(LeadControllerRaiseFilter.AlwaysRaise);
        steering.MapPost("/api/engine/autonomy/restore-to-suggest", RestoreToSuggestAsync)
            .AddEndpointFilter(LeadControllerRaiseFilter.AlwaysRaise);
        steering.MapPost("/api/engine/settings/autonomy-default", SetAutonomyDefaultAsync)
            .AddEndpointFilter(LeadControllerRaiseFilter.AutonomyDefault);
        steering.MapPost("/api/engine/settings/tier-policy", SetTierPolicyAsync)
            .AddEndpointFilter(LeadControllerRaiseFilter.TierPolicy);

        // ambient-chatter story 01 (AC2) — on the SAME controller-role steering group as every other engine mutation.
        // identity-auth-roles/17 (Option A): raising ambient toward unreviewed output (AmbientPolicyRaise.IsRaise) is
        // lead-only; lowering it to off/review is open to any controller. Deliberately NOT a LeadControllerRaiseFilter:
        // the handler passes the caller's live lead flag (ExerciseCallerRole.IsLead) into
        // EngineReviewService.SetAmbientPolicyAsync, which judges the raise INSIDE its compare-and-set loop against the
        // snapshot TrySet compares with (WR-5) — so a concurrent change between check and write cannot slip a raise
        // through. A non-lead raise is 403 with nothing mutated.
        steering.MapPost("/api/engine/settings/ambient-policy", SetAmbientPolicyAsync);

        // autonomy-safety story 07 (ADP-042) — the runtime EGRESS lever. Two routes, on the same controller-role
        // steering group as every other engine mutation. Deliberately a BINARY pair and not one route taking a
        // provider name: there is no route, field, or literal anywhere here that selects a provider, so the wire
        // shape itself cannot become a chooser by a later, smaller change (NFR-005 / ADP-025).
        steering.MapPost("/api/engine/generation-provider/cut-to-fake", CutGenerationToFakeAsync);
        steering.MapPost("/api/engine/generation-provider/restore", RestoreGenerationProviderAsync)
            .AddEndpointFilter(LeadControllerRaiseFilter.AlwaysRaise);

        return endpoints;
    }

    /// <summary>
    /// <c>GET /api/engine/review-queue</c> — the current exercise's review QUEUE (queued Suggest +
    /// counting-down Delayed-auto + auto-HELD; resolved items excluded), each item the frozen wire shape.
    /// Fails closed with <c>401</c> on an unresolved scope (COR-001).
    /// </summary>
    private static async Task<IResult> GetQueueAsync(EngineReviewService service, CancellationToken cancellationToken)
    {
        var result = await service.GetQueueAsync(cancellationToken);
        return result.Outcome == EngineReviewOutcome.Ok
            ? Results.Ok(result.Items)
            : Results.Unauthorized();
    }

    /// <summary>
    /// <c>GET /api/engine/usage</c> — the current exercise's AI-generation usage over a WALL-CLOCK window
    /// (engine-telemetry-tuning story 03a): call counts over time by provider and model with the four token
    /// categories kept distinct, latency, the guard-result mix, and a separately-labelled cost section priced
    /// from the <c>Generation:Pricing</c> table. Open to ANY assigned staff caller (an evaluator may watch);
    /// fails closed with <c>401</c> on an unresolved scope (COR-001).
    /// </summary>
    /// <param name="windowMinutes">
    /// Optional wall-clock window length; defaults to <see cref="EngineUsageAggregator.DefaultWindowMinutes"/>
    /// and is capped at <see cref="EngineUsageAggregator.MaxWindowMinutes"/> — out of range is a <c>400</c>,
    /// never a silent clamp to a window the caller did not ask for.
    /// </param>
    /// <param name="service">The usage service.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    private static async Task<IResult> GetUsageAsync(
        int? windowMinutes,
        EngineUsageService service,
        CancellationToken cancellationToken)
    {
        var result = await service.GetUsageAsync(windowMinutes, cancellationToken);
        return result.Outcome switch
        {
            EngineReviewOutcome.Ok => Results.Ok(result.Usage),
            EngineReviewOutcome.ScopeUnresolved => Results.Unauthorized(),
            EngineReviewOutcome.Invalid => Results.BadRequest(result.ValidationError),
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }

    /// <summary><c>POST /api/engine/review/{draftId}/approve</c> — publish the burst through the shared funnel (one decision per burst).</summary>
    private static async Task<IResult> ApproveAsync(
        Guid draftId,
        EngineReviewActionRequest? request,
        EngineReviewService service,
        HttpContext httpContext,
        CancellationToken cancellationToken)
    {
        if (request is null)
        {
            return Results.BadRequest("A JSON action body is required.");
        }

        // WR-2: attributed to the SESSION person, never the body actingHumanId (see AttributeToSessionAsync).
        if (await AttributeToSessionAsync(httpContext, request.ToInput()) is not { } input)
        {
            return Results.Unauthorized();
        }

        var result = await service.ApproveAsync(draftId, input, cancellationToken);
        return MapAction(result);
    }

    /// <summary><c>POST /api/engine/review/{draftId}/edit</c> — sanitize the new text (NFR-004) then publish through the same funnel.</summary>
    private static async Task<IResult> EditAsync(
        Guid draftId,
        EngineDraftEditRequest? request,
        EngineReviewService service,
        HttpContext httpContext,
        CancellationToken cancellationToken)
    {
        if (request is null)
        {
            return Results.BadRequest("A JSON edit body is required.");
        }

        // WR-2: attributed to the SESSION person, never the body actingHumanId (see AttributeToSessionAsync).
        if (await AttributeToSessionAsync(httpContext, request.ToInput()) is not { } input)
        {
            return Results.Unauthorized();
        }

        var result = await service.EditAsync(draftId, request.Text, input, cancellationToken);
        return MapAction(result);
    }

    /// <summary><c>POST /api/engine/review/{draftId}/veto</c> — mark Vetoed; NOTHING publishes.</summary>
    private static async Task<IResult> VetoAsync(
        Guid draftId,
        EngineReviewActionRequest? request,
        EngineReviewService service,
        HttpContext httpContext,
        CancellationToken cancellationToken)
    {
        if (request is null)
        {
            return Results.BadRequest("A JSON action body is required.");
        }

        // WR-2: attributed to the SESSION person, never the body actingHumanId (see AttributeToSessionAsync).
        if (await AttributeToSessionAsync(httpContext, request.ToInput()) is not { } input)
        {
            return Results.Unauthorized();
        }

        var result = await service.VetoAsync(draftId, input, cancellationToken);
        return MapAction(result);
    }

    /// <summary><c>POST /api/engine/review/{draftId}/re-roll</c> — return the burst to review; NOTHING publishes.</summary>
    private static async Task<IResult> ReRollAsync(
        Guid draftId,
        EngineReviewActionRequest? request,
        EngineReviewService service,
        HttpContext httpContext,
        CancellationToken cancellationToken)
    {
        if (request is null)
        {
            return Results.BadRequest("A JSON action body is required.");
        }

        // WR-2: attributed to the SESSION person, never the body actingHumanId (see AttributeToSessionAsync).
        if (await AttributeToSessionAsync(httpContext, request.ToInput()) is not { } input)
        {
            return Results.Unauthorized();
        }

        var result = await service.ReRollAsync(draftId, input, cancellationToken);
        return MapAction(result);
    }

    /// <summary><c>POST /api/engine/review/batch-approve</c> — approve several bursts, one decision each (never per post, CTL-034).</summary>
    private static async Task<IResult> BatchApproveAsync(
        EngineBatchApproveRequest? request,
        EngineReviewService service,
        HttpContext httpContext,
        CancellationToken cancellationToken)
    {
        if (request is null)
        {
            return Results.BadRequest("A JSON batch body is required.");
        }

        if (request.DraftIds is null || request.DraftIds.Count == 0)
        {
            return Results.BadRequest("draftIds is required and must be non-empty.");
        }

        var draftIds = new List<Guid>(request.DraftIds.Count);
        foreach (var raw in request.DraftIds)
        {
            if (!Guid.TryParse(raw, out var draftId))
            {
                return Results.BadRequest($"'{raw}' is not a valid draft id.");
            }

            draftIds.Add(draftId);
        }

        // WR-2: attributed to the SESSION person, never the body actingHumanId (see AttributeToSessionAsync).
        if (await AttributeToSessionAsync(httpContext, request.ToInput()) is not { } input)
        {
            return Results.Unauthorized();
        }

        var result = await service.BatchApproveAsync(draftIds, input, cancellationToken);
        return result.Outcome switch
        {
            EngineReviewOutcome.Ok => Results.Ok(result.Outcomes),
            EngineReviewOutcome.ScopeUnresolved => Results.Unauthorized(),
            EngineReviewOutcome.Invalid => Results.BadRequest(result.ValidationError),
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }

    /// <summary><c>POST /api/engine/autonomy/swamped-mode</c> — the lead-gated timeout auto-send toggle (an explicit human action; never self-set, §8.2).</summary>
    private static async Task<IResult> SetSwampedModeAsync(
        EngineSwampedModeRequest? request,
        EngineReviewService service,
        HttpContext httpContext,
        CancellationToken cancellationToken)
    {
        if (request is null)
        {
            return Results.BadRequest("A JSON swamped-mode body is required.");
        }

        if (request.Enabled is not { } enabled)
        {
            return Results.BadRequest("enabled is required.");
        }

        // WR-2: attributed to the SESSION person, never the body actingHumanId (see AttributeToSessionAsync).
        if (await AttributeToSessionAsync(httpContext, request.ToInput()) is not { } input)
        {
            return Results.Unauthorized();
        }

        // Tier-2 M-1: the session person, whose lead the service re-checks AFTER an ON lands.
        var caller = await ExerciseCallerRole.ResolveAsync(httpContext);
        var result = await service.SetSwampedModeAsync(enabled, input, caller.PersonId, cancellationToken);
        return MapAutonomy(result);
    }

    /// <summary><c>POST /api/engine/autonomy/kill-switch</c> — the manual kill switch (ADP-042); only ever LOWERS autonomy (§8.2).</summary>
    private static async Task<IResult> EngageKillSwitchAsync(
        EngineKillSwitchRequest? request,
        EngineReviewService service,
        HttpContext httpContext,
        CancellationToken cancellationToken)
    {
        if (request is null)
        {
            return Results.BadRequest("A JSON kill-switch body is required.");
        }

        if (!TryParseKillSwitchMode(request.Mode, out var mode))
        {
            return Results.BadRequest("mode must be one of 'drop-to-suggest' or 'full-stop'.");
        }

        // WR-2: attributed to the SESSION person, never the body actingHumanId (see AttributeToSessionAsync).
        if (await AttributeToSessionAsync(httpContext, request.ToInput()) is not { } input)
        {
            return Results.Unauthorized();
        }

        var result = await service.EngageKillSwitchAsync(mode, input, cancellationToken);
        return MapAutonomy(result);
    }

    /// <summary><c>POST /api/engine/autonomy/restore</c> — the controller UNDO for the kill switch / degraded clamp; resumes generation at the preserved base levels (§8.2 human-only raise).</summary>
    private static async Task<IResult> RestoreAsync(
        EngineRestoreRequest? request,
        EngineReviewService service,
        HttpContext httpContext,
        CancellationToken cancellationToken)
    {
        if (request is null)
        {
            return Results.BadRequest("A JSON restore body is required.");
        }

        // WR-2: attributed to the SESSION person, never the body actingHumanId (see AttributeToSessionAsync).
        if (await AttributeToSessionAsync(httpContext, request.ToInput()) is not { } input)
        {
            return Results.Unauthorized();
        }

        // Tier-2 M-1: the session person, whose lead the service re-checks AFTER a restore lands.
        var caller = await ExerciseCallerRole.ResolveAsync(httpContext);
        var result = await service.RestoreFromSafetyAsync(input, caller.PersonId, request.IfSafetyStamp, cancellationToken);
        return MapAutonomy(result);
    }

    /// <summary><c>POST /api/engine/autonomy/restore-to-suggest</c> — ends a full stop and keeps the Suggest-only clamp (#1103). Lead only, like the restore.</summary>
    private static async Task<IResult> RestoreToSuggestAsync(
        EngineRestoreRequest? request,
        EngineReviewService service,
        HttpContext httpContext,
        CancellationToken cancellationToken)
    {
        if (request is null)
        {
            return Results.BadRequest("A JSON restore body is required.");
        }

        if (await AttributeToSessionAsync(httpContext, request.ToInput()) is not { } input)
        {
            return Results.Unauthorized();
        }

        var caller = await ExerciseCallerRole.ResolveAsync(httpContext);
        return MapAutonomy(await service.RestoreToSuggestAsync(
            input, caller.PersonId, request.IfSafetyStamp, cancellationToken));
    }

    /// <summary>
    /// <c>GET /api/engine/settings</c> — the read-only "what is this exercise's engine actually running" view:
    /// active provider, the governed <c>Generation:Tiers:*</c> mapping (informational), the exercise's autonomy
    /// default + safety clamp, and its tier-policy mode. Open to ANY assigned staff caller (an evaluator may
    /// watch); fails closed with <c>401</c> on an unresolved scope (COR-001).
    /// </summary>
    private static async Task<IResult> GetSettingsAsync(EngineReviewService service, CancellationToken cancellationToken)
    {
        var result = await service.GetSettingsAsync(cancellationToken);
        return MapSettings(result);
    }

    /// <summary>
    /// <c>POST /api/engine/settings/autonomy-default</c> — sets the exercise's DEFAULT autonomy level
    /// (<c>suggest</c> / <c>delayed-auto</c>) on the SHARED autonomy state the loop reads, live for the next
    /// burst. Controller-role only. <c>auto</c> (v1.1) and any unknown literal are rejected <c>400</c>; a change
    /// never lifts an active safety clamp (§8.2).
    /// </summary>
    private static async Task<IResult> SetAutonomyDefaultAsync(
        EngineAutonomyDefaultRequest? request,
        EngineReviewService service,
        HttpContext httpContext,
        CancellationToken cancellationToken)
    {
        if (request is null)
        {
            return Results.BadRequest("A JSON autonomy-default body is required.");
        }

        // WR-2: attributed to the SESSION person, never the body actingHumanId (see AttributeToSessionAsync).
        if (await AttributeToSessionAsync(httpContext, request.ToInput()) is not { } input)
        {
            return Results.Unauthorized();
        }

        // Gate-1 WR-001: the raise is judged in the service, atomically with the write, on the live lead flag.
        var caller = await ExerciseCallerRole.ResolveAsync(httpContext);
        var result = await service.SetExerciseAutonomyDefaultAsync(
            request.Level, input, caller.IsLead, caller.PersonId, cancellationToken);
        return MapSettings(result);
    }

    /// <summary>
    /// <c>POST /api/engine/settings/tier-policy</c> — sets the exercise's model-tier policy mode
    /// (<c>standard</c> / <c>ambient</c> / <c>auto</c>, where <c>auto</c> clears the override). Controller-role
    /// only. Never sets which deployment/model a tier resolves to (that stays governed config, NFR-005).
    /// </summary>
    private static async Task<IResult> SetTierPolicyAsync(
        EngineTierPolicyRequest? request,
        EngineReviewService service,
        HttpContext httpContext,
        CancellationToken cancellationToken)
    {
        if (request is null)
        {
            return Results.BadRequest("A JSON tier-policy body is required.");
        }

        // WR-2: attributed to the SESSION person, never the body actingHumanId (see AttributeToSessionAsync).
        if (await AttributeToSessionAsync(httpContext, request.ToInput()) is not { } input)
        {
            return Results.Unauthorized();
        }

        // Gate-1 WR-001: the raise is judged in the service, atomically with the write, on the live lead flag.
        var caller = await ExerciseCallerRole.ResolveAsync(httpContext);
        var result = await service.SetTierPolicyModeAsync(request.Mode, input, caller.IsLead, caller.PersonId, cancellationToken);
        return MapSettings(result);
    }

    /// <summary>
    /// <c>POST /api/engine/settings/ambient-policy</c> — sets the exercise's ambient-chatter policy (mode, caps,
    /// allow-lists; ambient-chatter story 01). Controller-role only. <c>autonomous</c> is rejected <c>400</c> unless
    /// the deployment's governed <c>Generation:Governance:AmbientAutonomyAuthorized</c> flag is true.
    /// </summary>
    /// <remarks>
    /// The policy is attributed to the AUTHENTICATED staff user from the verified session token
    /// (<see cref="ExerciseCallerRole.PersonId"/>), never to the body's client-supplied <c>actingHumanId</c>
    /// (orchestrator review W-2). No resolvable staff session fails closed with 401. A RAISE toward unreviewed output
    /// needs the lead controller (identity-auth-roles/17): the caller's live <see cref="ExerciseCallerRole.IsLead"/> is
    /// passed to the service, which judges the raise inside its compare-and-set loop (WR-5); a non-lead raise is 403.
    /// </remarks>
    private static async Task<IResult> SetAmbientPolicyAsync(
        EngineAmbientPolicyRequest? request,
        EngineReviewService service,
        HttpContext httpContext,
        CancellationToken cancellationToken)
    {
        if (request is null)
        {
            return Results.BadRequest("A JSON ambient-policy body is required.");
        }

        var caller = await ExerciseCallerRole.ResolveAsync(httpContext);
        if (caller.Outcome == ExerciseCallerOutcome.NoStaffSession || caller.PersonId == Guid.Empty)
        {
            return Results.Unauthorized();
        }

        var result = await service.SetAmbientPolicyAsync(request, caller.PersonId, caller.IsLead, cancellationToken);
        return MapSettings(result);
    }

    /// <summary>
    /// <c>POST /api/engine/generation-provider/cut-to-fake</c> — cuts this exercise's generation to the offline
    /// <c>Fake</c> provider so it stops egressing, effective on the next burst (autonomy-safety story 07,
    /// ADP-042). Controller-role only. Takes ONLY <c>actingHumanId</c> (+ optional <c>timeZone</c>): the
    /// destination is not expressible, so this can never route generation to an unattested endpoint (NFR-005).
    /// Cutting when the configured provider is already <c>Fake</c> is an idempotent no-op reported as
    /// <c>alreadyFake: true</c>.
    /// </summary>
    private static async Task<IResult> CutGenerationToFakeAsync(
        EngineGenerationProviderRequest? request,
        EngineReviewService service,
        HttpContext httpContext,
        CancellationToken cancellationToken)
    {
        if (request is null)
        {
            return Results.BadRequest("A JSON cut-to-fake body is required.");
        }

        // WR-2: attributed to the SESSION person, never the body actingHumanId (see AttributeToSessionAsync).
        if (await AttributeToSessionAsync(httpContext, request.ToInput()) is not { } input)
        {
            return Results.Unauthorized();
        }

        var result = await service.CutGenerationToFakeAsync(input, cancellationToken);
        return MapSettings(result);
    }

    /// <summary>
    /// <c>POST /api/engine/generation-provider/restore</c> — returns this exercise's generation to the
    /// STARTUP-CONFIGURED provider and no other (§8.2 human-only raise, capped at the pre-existing baseline).
    /// Controller-role only. Restoring with no cut active is an idempotent no-op, not an error.
    /// </summary>
    private static async Task<IResult> RestoreGenerationProviderAsync(
        EngineGenerationProviderRequest? request,
        EngineReviewService service,
        HttpContext httpContext,
        CancellationToken cancellationToken)
    {
        if (request is null)
        {
            return Results.BadRequest("A JSON restore body is required.");
        }

        // WR-2: attributed to the SESSION person, never the body actingHumanId (see AttributeToSessionAsync).
        if (await AttributeToSessionAsync(httpContext, request.ToInput()) is not { } input)
        {
            return Results.Unauthorized();
        }

        // Tier-2 M-1: the session person, whose lead the service re-checks AFTER a restore lands.
        var caller = await ExerciseCallerRole.ResolveAsync(httpContext);
        var result = await service.RestoreGenerationProviderAsync(input, caller.PersonId, cancellationToken);
        return MapSettings(result);
    }

    /// <summary>
    /// WR-2 attribution: the service input for a request-bound engine action, with <c>ActingHumanId</c> set to the
    /// SESSION person (<see cref="ExerciseCallerRole.PersonId"/> — the verified staff session's person, the same
    /// identity <see cref="SetAmbientPolicyAsync"/> attributes to), never the client-supplied body value. The body
    /// field is still accepted and still required for wire compatibility (a missing one keeps the service's COR-018
    /// <c>400</c>), but its value is not trusted: a spoofed id is never what the decision, the autonomy state or the
    /// XC-004 audit event records. The time zone is the body's, unchanged. The verified session itself (person, role,
    /// session id) rides along as <see cref="EngineReviewActionInput.Session"/>, the actor the steering levers record
    /// (#618). A role the live read could not name is left null (null-omitted on the envelope), never invented.
    /// </summary>
    /// <param name="httpContext">The current request.</param>
    /// <param name="bodyInput">The input projected from the request body.</param>
    /// <returns>The session-attributed input, or <c>null</c> when no staff session resolved (the caller answers 401).</returns>
    private static async Task<EngineReviewActionInput?> AttributeToSessionAsync(HttpContext httpContext, EngineReviewActionInput bodyInput)
    {
        var caller = await ExerciseCallerRole.ResolveAsync(httpContext);
        if (caller.Outcome == ExerciseCallerOutcome.NoStaffSession || caller.PersonId == Guid.Empty)
        {
            return null;
        }

        var actingHumanId = string.IsNullOrWhiteSpace(bodyInput.ActingHumanId) ? null : caller.PersonId.ToString();
        return new EngineReviewActionInput(actingHumanId, bodyInput.TimeZone)
        {
            Session = new StaffChangeActor(caller.PersonId, caller.Role, caller.SessionId),
        };
    }

    /// <summary>Maps an engine-settings result to its HTTP status (fail closed).</summary>
    private static IResult MapSettings(EngineSettingsResult result) => result.Outcome switch
    {
        EngineReviewOutcome.Ok => Results.Ok(result.Settings),
        EngineReviewOutcome.ScopeUnresolved => Results.Unauthorized(),
        EngineReviewOutcome.Invalid => Results.BadRequest(result.ValidationError),
        EngineReviewOutcome.Forbidden => Results.StatusCode(StatusCodes.Status403Forbidden),
        _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
    };

    /// <summary>Maps a single-action result to its HTTP status (fail closed).</summary>
    private static IResult MapAction(EngineReviewActionResult result) => result.Outcome switch
    {
        EngineReviewOutcome.Ok => Results.Ok(result.Item),
        EngineReviewOutcome.ScopeUnresolved => Results.Unauthorized(),
        EngineReviewOutcome.Invalid => Results.BadRequest(result.ValidationError),
        EngineReviewOutcome.NotFound => Results.NotFound(),
        EngineReviewOutcome.ExerciseEnded => Results.Conflict("The exercise has ended, so this can no longer be published."),
        EngineReviewOutcome.AlreadyResolved => Results.Conflict("The review item is already resolved (published or vetoed)."),
        // WR-002/SG-001: the publish funnel did not fully reach the feed; the burst is NOT marked Published and
        // stays actionable. Surfaced as 502 (upstream publish failed), never a 2xx — the same fail-closed style.
        EngineReviewOutcome.PublishFailed => Results.StatusCode(StatusCodes.Status502BadGateway),
        _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
    };

    /// <summary>Maps an autonomy-control result to its HTTP status (fail closed).</summary>
    private static IResult MapAutonomy(EngineAutonomyResult result) => result.Outcome switch
    {
        EngineReviewOutcome.Ok => Results.Ok(result.State),
        EngineReviewOutcome.ScopeUnresolved => Results.Unauthorized(),
        EngineReviewOutcome.Invalid => Results.BadRequest(result.ValidationError),
        EngineReviewOutcome.Forbidden => Results.StatusCode(StatusCodes.Status403Forbidden),
        EngineReviewOutcome.Superseded => Results.Conflict("The engine was stopped again after this pause."),
        _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
    };

    /// <summary>Parses the kebab kill-switch mode literal to the built <see cref="KillSwitchMode"/>.</summary>
    private static bool TryParseKillSwitchMode(string? raw, out KillSwitchMode mode)
    {
        switch (raw)
        {
            case "drop-to-suggest":
                mode = KillSwitchMode.DropToSuggest;
                return true;
            case "full-stop":
                mode = KillSwitchMode.FullStop;
                return true;
            default:
                mode = KillSwitchMode.DropToSuggest;
                return false;
        }
    }
}

/// <summary>
/// The common review-action request body (camelCase JSON). Every scalar is nullable so a missing field is a
/// validation 400 (in the service), never a deserialization failure. Carries NO <c>exerciseId</c> — scope is
/// server-authoritative from <see cref="Pulse.WebApi.Data.IExerciseContext"/> (COR-001).
/// </summary>
public class EngineReviewActionRequest
{
    /// <summary>
    /// The individual controller behind the shared account (COR-018) — required for wire compatibility, but NOT trusted:
    /// the endpoint records the verified session's person instead (WR-2).
    /// </summary>
    public string? ActingHumanId { get; init; }

    /// <summary>The exercise IANA time zone for the XC-004 envelope (XC-008) — required (client-supplied stopgap until COR-050 metadata carries it).</summary>
    public string? TimeZone { get; init; }

    /// <summary>Projects the request to the service input.</summary>
    /// <returns>The action input.</returns>
    public EngineReviewActionInput ToInput() => new(ActingHumanId, TimeZone);
}

/// <summary>The restore request body (<c>autonomy/restore</c> and <c>autonomy/restore-to-suggest</c>).</summary>
public sealed class EngineRestoreRequest : EngineReviewActionRequest
{
    /// <summary>
    /// Optional: the <c>safetyStamp</c> of the kill-switch press to lift. When a newer press replaced it the restore
    /// answers 409 and changes nothing, so ending a pause never undoes a stop made during it (#1103).
    /// </summary>
    public string? IfSafetyStamp { get; init; }
}

/// <summary>The edit-action request body — the common action fields plus the new lead-post text (sanitized server-side, NFR-004).</summary>
public sealed class EngineDraftEditRequest : EngineReviewActionRequest
{
    /// <summary>The controller's edited lead-post text; sanitized before publishing.</summary>
    public string? Text { get; init; }
}

/// <summary>The batch-approve request body — the common action fields plus the draft ids to approve.</summary>
public sealed class EngineBatchApproveRequest : EngineReviewActionRequest
{
    /// <summary>The burst/draft ids to approve, as GUID strings.</summary>
    public IReadOnlyList<string>? DraftIds { get; init; }
}

/// <summary>The swamped-mode request body — the acting human (COR-018) plus the desired on/off state.</summary>
public sealed class EngineSwampedModeRequest
{
    /// <summary>The lead controller behind the shared account (COR-018) — required.</summary>
    public string? ActingHumanId { get; init; }

    /// <summary>Whether swamped mode (timeout auto-send) should be on — required.</summary>
    public bool? Enabled { get; init; }

    /// <summary>Projects the request to the service input (swamped mode needs no telemetry zone).</summary>
    /// <returns>The action input.</returns>
    public EngineReviewActionInput ToInput() => new(ActingHumanId, null);
}

/// <summary>
/// The autonomy-default request body (autonomy-safety story 05) — the acting human (COR-018) plus the requested
/// level literal. Carries NO <c>exerciseId</c>: scope is server-authoritative from
/// <see cref="Pulse.WebApi.Data.IExerciseContext"/> (COR-001), and a client-supplied one would be ignored.
/// Every field is nullable so a missing one is a validation <c>400</c>, never a deserialization failure.
/// </summary>
public sealed class EngineAutonomyDefaultRequest
{
    /// <summary>The controller behind the shared account (COR-018) — required.</summary>
    public string? ActingHumanId { get; init; }

    /// <summary>The requested exercise default level — <c>suggest</c> or <c>delayed-auto</c> (<c>auto</c> is v1.1 and rejected 400).</summary>
    public string? Level { get; init; }

    /// <summary>The exercise IANA time zone for the XC-004 envelope (XC-008) — optional; defaults to <c>UTC</c>.</summary>
    public string? TimeZone { get; init; }

    /// <summary>Projects the request to the service input.</summary>
    /// <returns>The action input.</returns>
    public EngineReviewActionInput ToInput() => new(ActingHumanId, TimeZone);
}

/// <summary>
/// The tier-policy request body (autonomy-safety story 05) — the acting human (COR-018) plus the requested mode.
/// The concrete deployment/model a tier resolves to is deliberately NOT expressible here (NFR-005 / ADP-025).
/// </summary>
public sealed class EngineTierPolicyRequest
{
    /// <summary>The controller behind the shared account (COR-018) — required.</summary>
    public string? ActingHumanId { get; init; }

    /// <summary>The requested tier-policy mode — <c>standard</c>, <c>ambient</c>, or <c>auto</c> (clears the override).</summary>
    public string? Mode { get; init; }

    /// <summary>The exercise IANA time zone for the XC-004 envelope (XC-008) — optional; defaults to <c>UTC</c>.</summary>
    public string? TimeZone { get; init; }

    /// <summary>Projects the request to the service input.</summary>
    /// <returns>The action input.</returns>
    public EngineReviewActionInput ToInput() => new(ActingHumanId, TimeZone);
}

/// <summary>
/// The request body for BOTH generation-provider lever routes (autonomy-safety story 07) — the acting human
/// (COR-018) plus the optional XC-008 telemetry zone, matching the existing settings convention.
/// </summary>
/// <remarks>
/// <b>The absence here is the contract (AC4).</b> This type deliberately has NO property that names, selects, or
/// hints at a provider — not on the cut, not on the restore. The lever is a binary between the
/// startup-configured provider and <c>Fake</c>, and "select any other provider" is a Tier-2 governance change
/// against <c>PROVIDER-GOVERNANCE.md</c> §8 (UNSIGNED), not a smaller version of this feature. An extra
/// provider-ish field posted by a client is unmapped and therefore IGNORED — never honoured — which
/// <c>EngineProviderCutEndpointsTests</c> asserts explicitly so the ignoring is proven rather than assumed.
/// Adding a selector property here would be the exact change review must refuse.
/// </remarks>
public sealed class EngineGenerationProviderRequest
{
    /// <summary>The controller behind the shared account (COR-018) — required.</summary>
    public string? ActingHumanId { get; init; }

    /// <summary>The exercise IANA time zone for the XC-004 envelope (XC-008) — optional; defaults to <c>UTC</c>.</summary>
    public string? TimeZone { get; init; }

    /// <summary>Projects the request to the service input.</summary>
    /// <returns>The action input.</returns>
    public EngineReviewActionInput ToInput() => new(ActingHumanId, TimeZone);
}

/// <summary>The kill-switch request body — the acting human (COR-018) plus the drop mode.</summary>
public sealed class EngineKillSwitchRequest
{
    /// <summary>The controller behind the shared account (COR-018) — required.</summary>
    public string? ActingHumanId { get; init; }

    /// <summary>The kill-switch mode literal — <c>drop-to-suggest</c> or <c>full-stop</c>.</summary>
    public string? Mode { get; init; }

    /// <summary>Projects the request to the service input (the kill switch needs no telemetry zone).</summary>
    /// <returns>The action input.</returns>
    public EngineReviewActionInput ToInput() => new(ActingHumanId, null);
}
