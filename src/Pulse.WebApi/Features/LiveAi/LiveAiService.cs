namespace Pulse.WebApi.Features.LiveAi;

using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Pulse.Core.Features.Generation.Models;
using Pulse.Core.Features.Generation.Services;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseLifecycleAdmin;
using Pulse.WebApi.Features.Identity.Staff;

/// <summary>
/// Reads and writes the two live-AI switches (autonomy-safety story 08). Scoped. A <c>null</c> result means the scope,
/// tenant or row did not resolve, and the endpoint fails closed.
/// </summary>
/// <remarks>
/// A write that changes a switch records exactly one audit row in the same unit of work: an <see cref="OrgAuditEvent"/>
/// for the organization, a <see cref="TelemetryEvent"/> (XC-004) for the exercise. A write that changes nothing records
/// nothing.
/// </remarks>
public sealed class LiveAiService
{
    /// <summary>The organization switch's audit kind.</summary>
    public const string OrgLiveAiUpdatedKind = "org.live_ai.updated";

    /// <summary>The exercise switch's telemetry event type.</summary>
    public const string ExerciseLiveAiUpdatedEventType = "exercise.live_ai.updated";

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly StaffCallerContext _callers;
    private readonly ICurrentStaffSessionAccessor _staffSession;
    private readonly TimeProvider _timeProvider;
    private readonly bool _available;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The request's unit of work.</param>
    /// <param name="exerciseContext">The server-resolved exercise, the only source of "which exercise" (COR-001).</param>
    /// <param name="callers">The server-resolved staff caller and tenant, the only source of "which organization".</param>
    /// <param name="staffSession">The acting staff person, for the audit.</param>
    /// <param name="timeProvider">The server clock.</param>
    /// <param name="options">The startup generation configuration.</param>
    public LiveAiService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        StaffCallerContext callers,
        ICurrentStaffSessionAccessor staffSession,
        TimeProvider timeProvider,
        IOptions<GenerationOptions> options)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(callers);
        ArgumentNullException.ThrowIfNull(staffSession);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(options);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _callers = callers;
        _staffSession = staffSession;
        _timeProvider = timeProvider;
        _available = OfflineOnlyLiveAiPolicy.IsLiveProvider(options.Value);
    }

    /// <summary>Reads, or with <paramref name="enabled"/> sets, the caller's own organization's switch.</summary>
    /// <param name="enabled">The value to store, or <c>null</c> to read only.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The resulting state, or <c>null</c> when the tenant did not resolve.</returns>
    public async Task<OrgLiveAiDto?> OrganizationAsync(bool? enabled, CancellationToken cancellationToken = default)
    {
        if (await _callers.ResolveAsync(cancellationToken) is not { } caller)
        {
            return null;
        }

        // org-scope-exempt(TenantRoot): a by-id lookup of the caller's OWN organization, resolved by the server from their
        // staff session and never named by the request.
        var organization = await _dbContext.Organizations
            .FirstOrDefaultAsync(o => o.Id == caller.OrganizationId, cancellationToken);
        if (organization is null)
        {
            return null;
        }

        if (enabled is { } requested && organization.LiveAiEnabled != requested)
        {
            organization.LiveAiEnabled = requested;
            _dbContext.OrgAuditEvents.Add(new OrgAuditEvent
            {
                Id = Guid.NewGuid(),
                OrganizationId = organization.Id,
                Kind = OrgLiveAiUpdatedKind,
                Outcome = "success",
                ActorPersonId = caller.StaffUserId,
                Payload = JsonSerializer.Serialize(new { enabled = requested }),
                OccurredAt = _timeProvider.GetUtcNow(),
            });
            await _dbContext.SaveChangesAsync(cancellationToken);
        }

        return new OrgLiveAiDto { Enabled = organization.LiveAiEnabled, Available = _available };
    }

    /// <summary>Reads, or with <paramref name="enabled"/> sets, the server-resolved exercise's switch.</summary>
    /// <param name="enabled">The value to store, or <c>null</c> to read only.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The resulting state, or <c>null</c> when the exercise did not resolve.</returns>
    public async Task<ExerciseLiveAiDto?> ExerciseAsync(bool? enabled, CancellationToken cancellationToken = default)
    {
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return null;
        }

        // org-scope-exempt(ResolvedScope): exerciseId comes from IExerciseContext, never the request, so this read and
        // write stay inside the caller's own exercise and therefore their own tenant.
        var exercise = await _dbContext.Exercises.FirstOrDefaultAsync(e => e.Id == exerciseId, cancellationToken);
        if (exercise is null)
        {
            return null;
        }

        if (enabled is { } requested && exercise.LiveAiEnabled != requested)
        {
            exercise.LiveAiEnabled = requested;
            var staff = await _staffSession.GetCurrentStaffSessionAsync(cancellationToken);
            var now = _timeProvider.GetUtcNow();
            _dbContext.TelemetryEvents.Add(new TelemetryEvent
            {
                EventId = Guid.NewGuid().ToString(),
                SchemaVersion = "v0",
                ExerciseId = exerciseId,
                EventType = ExerciseLiveAiUpdatedEventType,
                Channel = "system",
                Actor = new TelemetryActor
                {
                    Kind = "system",
                    ActingHumanId = staff?.StaffUserId.ToString(),
                    SessionId = staff?.SessionId.ToString(),
                },
                WallClockTime = now,
                ScenarioTime = exercise.CurrentScenarioTime ?? now,
                TimeZone = exercise.TimeZone,
                Target = new TelemetryTarget { EntityType = "exercise", EntityId = exerciseId.ToString() },
                Payload = JsonSerializer.Serialize(new { enabled = requested }),
                EmittedAt = now,
            });
            await _dbContext.SaveChangesAsync(cancellationToken);
        }

        // org-scope-exempt(TenantRoot): a by-id probe of the OWN organization of the server-resolved exercise above;
        // only its yes/no is returned.
        var allowedByOwner = await _dbContext.Organizations
            .AnyAsync(o => o.Id == exercise.OrganizationId && o.LiveAiEnabled, cancellationToken);

        return new ExerciseLiveAiDto
        {
            ExerciseId = exerciseId.ToString(),
            Enabled = exercise.LiveAiEnabled,
            AllowedByOwner = allowedByOwner,
            Available = _available,
            Effective = _available && allowedByOwner && exercise.LiveAiEnabled,
        };
    }
}
