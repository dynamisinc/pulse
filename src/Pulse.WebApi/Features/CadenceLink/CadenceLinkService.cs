namespace Pulse.WebApi.Features.CadenceLink;

using System.Text.Json;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Injects;

/// <summary>Makes, reports on and revokes the exercise's Cadence key (#529). The routes admit controllers only.</summary>
public sealed class CadenceLinkService
{
    /// <summary>The event for a new key, first or replacement.</summary>
    public const string CreatedEventType = "cadence.link.created";

    /// <summary>The event for a revoked key.</summary>
    public const string RevokedEventType = "cadence.link.revoked";

    private const string TargetEntityType = "cadenceLink";

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly ICurrentStaffSessionAccessor _staffSession;
    private readonly ExerciseFactsReader _factsReader;
    private readonly IExerciseClock _exerciseClock;
    private readonly TimeProvider _timeProvider;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The exercise-scoped persistence context.</param>
    /// <param name="exerciseContext">The server-authoritative exercise scope.</param>
    /// <param name="staffSession">The acting staff user.</param>
    /// <param name="factsReader">Reads the exercise's own row.</param>
    /// <param name="exerciseClock">The scenario clock, for event times.</param>
    /// <param name="timeProvider">The wall clock.</param>
    public CadenceLinkService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        ICurrentStaffSessionAccessor staffSession,
        ExerciseFactsReader factsReader,
        IExerciseClock exerciseClock,
        TimeProvider timeProvider)
    {
        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _staffSession = staffSession;
        _factsReader = factsReader;
        _exerciseClock = exerciseClock;
        _timeProvider = timeProvider;
    }

    /// <summary>Whether the exercise has a key, who made it and when it was last used.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The status, or <c>null</c> when no exercise or staff user is resolved.</returns>
    public async Task<CadenceLinkStatusDto?> GetStatusAsync(CancellationToken cancellationToken = default)
    {
        if (await ResolveAsync(cancellationToken) is not { } caller)
        {
            return null;
        }

        var link = await _dbContext.CadenceLinkKeys
            .AsNoTracking()
            .SingleOrDefaultAsync(row => row.ExerciseId == caller.ExerciseId, cancellationToken);
        var createdByName = link is null
            ? null
            : await _dbContext.StaffUsers
                .AsNoTracking()
                .InOrganization(caller.Facts.OrganizationId)
                .Where(user => user.Id == link.CreatedByStaffUserId)
                .Select(user => user.DisplayName)
                .FirstOrDefaultAsync(cancellationToken);

        return new CadenceLinkStatusDto
        {
            Enabled = true,
            Linked = link is not null,
            CreatedAt = link?.CreatedAt,
            CreatedByName = createdByName,
            LastUsedAt = link?.LastUsedAt,
        };
    }

    /// <summary>Makes a key. An earlier one stops working.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>
    /// The key, shown this once; a conflict when someone else made or removed one at the same moment; or <c>null</c> when no
    /// exercise or staff user is resolved.
    /// </returns>
    public async Task<CadenceKeyOutcome?> CreateAsync(CancellationToken cancellationToken = default)
    {
        if (await ResolveAsync(cancellationToken) is not { } caller)
        {
            return null;
        }

        var key = SessionTokens.Generate();
        var link = await _dbContext.CadenceLinkKeys
            .SingleOrDefaultAsync(row => row.ExerciseId == caller.ExerciseId, cancellationToken);
        var replaced = link is not null;
        if (link is null)
        {
            link = new CadenceLinkKey { Id = Guid.NewGuid(), ExerciseId = caller.ExerciseId, KeyHash = string.Empty };
            _dbContext.CadenceLinkKeys.Add(link);
        }

        link.KeyHash = SessionTokens.Hash(key);
        link.CreatedAt = _timeProvider.GetUtcNow();
        link.CreatedByStaffUserId = caller.StaffUserId;
        link.LastUsedAt = null;

        AddEvent(caller, CreatedEventType, link.Id, JsonSerializer.Serialize(new { replaced }));
        try
        {
            await _dbContext.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException exception) when (exception is DbUpdateConcurrencyException || IsUniqueViolation(exception))
        {
            // Not retried: that would silently stop the key the other person has just been shown.
            return new CadenceKeyOutcome(null);
        }

        return new CadenceKeyOutcome(new CadenceLinkKeyDto { Key = key });
    }

    /// <summary>Revokes the key, if there is one.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns><c>false</c> when no exercise or staff user is resolved.</returns>
    public async Task<bool> RevokeAsync(CancellationToken cancellationToken = default)
    {
        if (await ResolveAsync(cancellationToken) is not { } caller)
        {
            return false;
        }

        var link = await _dbContext.CadenceLinkKeys
            .SingleOrDefaultAsync(row => row.ExerciseId == caller.ExerciseId, cancellationToken);
        if (link is not null)
        {
            _dbContext.CadenceLinkKeys.Remove(link);
            AddEvent(caller, RevokedEventType, link.Id, "{}");
            try
            {
                await _dbContext.SaveChangesAsync(cancellationToken);
            }
            catch (DbUpdateConcurrencyException)
            {
                // Someone else revoked it at the same moment, and recorded it.
            }
        }

        return true;
    }

    private static bool IsUniqueViolation(DbUpdateException exception) =>
        exception.InnerException is SqlException { Number: 2601 or 2627 };

    private async Task<Caller?> ResolveAsync(CancellationToken cancellationToken)
    {
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId
            || await _staffSession.GetCurrentStaffSessionAsync(cancellationToken) is not { } staff
            || await _factsReader.GetAsync(exerciseId, cancellationToken) is not { } facts)
        {
            return null;
        }

        return new Caller(exerciseId, staff.StaffUserId, facts);
    }

    private void AddEvent(Caller caller, string eventType, Guid linkId, string payload)
    {
        var time = EasyLoginEventTime.For(caller.ExerciseId, caller.Facts, _exerciseClock, _timeProvider.GetUtcNow());
        _dbContext.TelemetryEvents.Add(new TelemetryEvent
        {
            EventId = Guid.NewGuid().ToString(),
            SchemaVersion = "v0",
            ExerciseId = caller.ExerciseId,
            EventType = eventType,
            Channel = InjectTelemetry.Channel,
            Actor = new TelemetryActor { Kind = InjectTelemetry.ActorKind, ActingHumanId = caller.StaffUserId.ToString() },
            WallClockTime = time.WallClock,
            ScenarioTime = time.ScenarioTime,
            TimeZone = time.TimeZone,
            Target = new TelemetryTarget { EntityType = TargetEntityType, EntityId = linkId.ToString() },
            Payload = payload,
            EmittedAt = time.WallClock,
        });
    }

    private sealed record Caller(Guid ExerciseId, Guid StaffUserId, ExerciseFacts Facts);
}

/// <summary>The outcome of making a key.</summary>
/// <param name="Key">The key, or <c>null</c> when someone else changed the connection at the same moment.</param>
public sealed record CadenceKeyOutcome(CadenceLinkKeyDto? Key);
