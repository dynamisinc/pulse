namespace Pulse.WebApi.Features.ExerciseConfiguration.SignInMethods;

using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Staff;

/// <summary>What a sign-in-methods read or write came to.</summary>
public enum SignInMethodsOutcome
{
    /// <summary>Read or saved.</summary>
    Ok,

    /// <summary>A required field is missing (400).</summary>
    Invalid,

    /// <summary>It would switch off the last method while participants exist (409).</summary>
    LastMethod,

    /// <summary>No server-resolved exercise (401).</summary>
    ScopeUnresolved,

    /// <summary>The resolved exercise has no row (404).</summary>
    NotFound,
}

/// <summary>An outcome, and the state when it is <see cref="SignInMethodsOutcome.Ok"/>.</summary>
/// <param name="Outcome">What happened.</param>
/// <param name="State">The stored state after the call.</param>
public sealed record SignInMethodsResult(SignInMethodsOutcome Outcome, SignInMethodsDto? State = null);

/// <summary>
/// Reads and changes which participant sign-in methods an exercise allows (identity-auth-roles/22, #577;
/// ADMIN-IDENTITY-MODEL §3.4). The sign-in services enforce the stored value; people already signed in stay signed in.
/// The view-only code is a separate switch and is not touched here.
/// </summary>
/// <remarks>
/// <b>Isolation (COR-001).</b> The exercise is only ever the server-resolved <see cref="IExerciseContext"/>; no method takes
/// an exercise id.
/// </remarks>
public sealed class SignInMethodsService
{
    /// <summary>The XC-004 event a change records.</summary>
    public const string UpdatedEventType = "exercise.sign_in_methods.updated";

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly ICurrentStaffSessionAccessor _currentStaffSession;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The database.</param>
    /// <param name="exerciseContext">The server-resolved exercise.</param>
    /// <param name="currentStaffSession">The acting staff member, for the event.</param>
    public SignInMethodsService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        ICurrentStaffSessionAccessor currentStaffSession)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(currentStaffSession);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _currentStaffSession = currentStaffSession;
    }

    /// <summary>The methods the resolved exercise allows, or <c>null</c> when there is no such exercise.</summary>
    /// <param name="cancellationToken">Cancels the read.</param>
    /// <returns>The stored methods.</returns>
    public async Task<ExerciseSignInMethods?> ReadAsync(CancellationToken cancellationToken = default)
    {
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return null;
        }

        // org-scope-exempt(ResolvedScope): exerciseId is the server-resolved scope, never a request field, so the row read
        // is the caller's own exercise.
        return await _dbContext.Exercises
            .AsNoTracking()
            .Where(e => e.Id == exerciseId)
            .Select(e => (ExerciseSignInMethods?)e.SignInMethods)
            .FirstOrDefaultAsync(cancellationToken);
    }

    /// <summary>The staff view of the setting.</summary>
    /// <param name="cancellationToken">Cancels the read.</param>
    /// <returns>The state, or why there is none.</returns>
    public async Task<SignInMethodsResult> GetAsync(CancellationToken cancellationToken = default)
    {
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return new SignInMethodsResult(SignInMethodsOutcome.ScopeUnresolved);
        }

        return await ReadAsync(cancellationToken) is { } methods
            ? Ok(exerciseId, methods, await HasParticipantAccountsAsync(exerciseId, cancellationToken))
            : new SignInMethodsResult(SignInMethodsOutcome.NotFound);
    }

    /// <summary>Stores the three switches, with one event in the same save when something changed.</summary>
    /// <param name="request">The three switches, all required.</param>
    /// <param name="cancellationToken">Cancels the write.</param>
    /// <returns>The stored state, or why nothing was saved.</returns>
    public async Task<SignInMethodsResult> UpdateAsync(
        UpdateSignInMethodsRequest request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return new SignInMethodsResult(SignInMethodsOutcome.ScopeUnresolved);
        }

        if (request is not { PersonalLink: { } personalLink, DayWord: { } dayWord, Password: { } password })
        {
            return new SignInMethodsResult(SignInMethodsOutcome.Invalid);
        }

        // org-scope-exempt(ResolvedScope): exerciseId is the server-resolved scope, never the request body (which carries
        // only the three switches), so this write stays inside the caller's own tenant.
        var exercise = await _dbContext.Exercises.FirstOrDefaultAsync(e => e.Id == exerciseId, cancellationToken);
        if (exercise is null)
        {
            return new SignInMethodsResult(SignInMethodsOutcome.NotFound);
        }

        var requested = (personalLink ? ExerciseSignInMethods.PersonalLink : ExerciseSignInMethods.None)
            | (dayWord ? ExerciseSignInMethods.DayWord : ExerciseSignInMethods.None)
            | (password ? ExerciseSignInMethods.Password : ExerciseSignInMethods.None);

        // An account added after this read is not refused: go-live readiness reports it as an open, blocking item.
        var hasAccounts = await HasParticipantAccountsAsync(exerciseId, cancellationToken);
        if (requested == ExerciseSignInMethods.None && hasAccounts)
        {
            return new SignInMethodsResult(SignInMethodsOutcome.LastMethod);
        }

        if (exercise.SignInMethods != requested)
        {
            exercise.SignInMethods = requested;
            await AddUpdatedEventAsync(exercise, cancellationToken);
            await _dbContext.SaveChangesAsync(cancellationToken);
        }

        return Ok(exerciseId, requested, hasAccounts);
    }

    private static SignInMethodsResult Ok(Guid exerciseId, ExerciseSignInMethods methods, bool hasAccounts) =>
        new(SignInMethodsOutcome.Ok, SignInMethodsDto.From(exerciseId, methods, hasAccounts));

    /// <summary>The same accounts go-live readiness counts: enabled participants and PIOs.</summary>
    private Task<bool> HasParticipantAccountsAsync(Guid exerciseId, CancellationToken cancellationToken) =>
        _dbContext.Accounts
            .AsNoTracking()
            .AnyAsync(
                a => a.ExerciseId == exerciseId
                    && a.DisabledAt == null
                    && (a.Enrollment.Role == EnrollmentRoles.Participant || a.Enrollment.Role == EnrollmentRoles.Pio),
                cancellationToken);

    private async Task AddUpdatedEventAsync(Exercise exercise, CancellationToken cancellationToken)
    {
        var now = DateTimeOffset.UtcNow;
        var staff = await _currentStaffSession.GetCurrentStaffSessionAsync(cancellationToken);

        _dbContext.TelemetryEvents.Add(new TelemetryEvent
        {
            EventId = Guid.NewGuid().ToString(),
            SchemaVersion = "v0",
            ExerciseId = exercise.Id,
            EventType = UpdatedEventType,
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
            Target = new TelemetryTarget { EntityType = "exercise", EntityId = exercise.Id.ToString() },
            Payload = JsonSerializer.Serialize(new
            {
                personalLink = exercise.SignInMethods.HasFlag(ExerciseSignInMethods.PersonalLink),
                dayWord = exercise.SignInMethods.HasFlag(ExerciseSignInMethods.DayWord),
                password = exercise.SignInMethods.HasFlag(ExerciseSignInMethods.Password),
            }),
            EmittedAt = now,
        });
    }
}
