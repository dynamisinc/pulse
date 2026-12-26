namespace Pulse.WebApi.Features.Identity.GroupLink;

using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.LinkCards;
using Pulse.WebApi.Features.Identity.Staff;

/// <summary>The group link's numbers and words, shared by the staff side and the join.</summary>
public static class GroupLinkRules
{
    /// <summary>The limit a new link starts with.</summary>
    public const int DefaultMaxGuests = 60;

    /// <summary>The highest limit staff may set.</summary>
    public const int HighestMaxGuests = 200;

    /// <summary>The exercise is still being built.</summary>
    public const string NotOpenYet = "notOpenYet";

    /// <summary>The exercise has ended or is archived.</summary>
    public const string Ended = "ended";

    /// <summary>Why an exercise in <paramref name="status"/> admits no guest, or <c>null</c> when it does.</summary>
    /// <param name="status">The stored lifecycle state.</param>
    /// <returns><see cref="NotOpenYet"/>, <see cref="Ended"/> or <c>null</c>.</returns>
    public static string? ExerciseBlock(string? status) =>
        ExerciseLifecycleStates.IsParticipantAccessible(status) ? null
        : ExerciseLifecycleStates.TryParse(status, out var state) && state == ExerciseLifecycleStates.Build ? NotOpenYet
        : Ended;
}

/// <summary>
/// The staff side of the group link (easy-login/15): read, create, replace, close, reopen and set the limit. The
/// exercise is only the server-resolved scope and every read runs through the central filter. Scoped lifetime.
/// </summary>
/// <remarks>
/// Each change saves once with its one <c>group.link.*</c> event. The tracked saves write only the columns that changed,
/// so none of them can overwrite <see cref="ExerciseGroupLink.JoinedCount"/>, which the joins move at the same time.
/// </remarks>
public sealed class GroupLinkStaffService
{
    /// <summary>The 400 for a limit outside the range.</summary>
    public static readonly string LimitMessage = FormattableString.Invariant(
        $"The limit must be a whole number from 1 to {GroupLinkRules.HighestMaxGuests}.");

    /// <summary>The 400 for a body that changes nothing.</summary>
    public const string NothingToChangeMessage = "Send open, maxGuests or both.";

    private const int DuplicateKeyErrorNumber = 2601;
    private const int UniqueConstraintErrorNumber = 2627;

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly ICurrentStaffSessionAccessor _staffSession;
    private readonly ExerciseFactsReader _factsReader;
    private readonly IParticipantLinkTokenProtector _protector;
    private readonly JoinUrlBuilder _joinUrlBuilder;
    private readonly QrSvgRenderer _qrRenderer;
    private readonly TimeProvider _timeProvider;
    private readonly EasyLoginOptions _options;
    private readonly IExerciseClock? _exerciseClock;

    /// <summary>Creates the service over its collaborators.</summary>
    /// <param name="dbContext">The request's persistence context.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope.</param>
    /// <param name="staffSession">The authenticated staff caller.</param>
    /// <param name="factsReader">The exercise's state, zone and scenario time.</param>
    /// <param name="protector">Encrypts the copy staff can see again.</param>
    /// <param name="joinUrlBuilder">Builds the address.</param>
    /// <param name="qrRenderer">Draws the QR code, as for the cards.</param>
    /// <param name="timeProvider">The server clock.</param>
    /// <param name="options">The easy-login options.</param>
    /// <param name="exerciseClock">The native exercise clock, when the host has one.</param>
    public GroupLinkStaffService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        ICurrentStaffSessionAccessor staffSession,
        ExerciseFactsReader factsReader,
        IParticipantLinkTokenProtector protector,
        JoinUrlBuilder joinUrlBuilder,
        QrSvgRenderer qrRenderer,
        TimeProvider timeProvider,
        IOptions<EasyLoginOptions> options,
        IExerciseClock? exerciseClock = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(staffSession);
        ArgumentNullException.ThrowIfNull(factsReader);
        ArgumentNullException.ThrowIfNull(protector);
        ArgumentNullException.ThrowIfNull(joinUrlBuilder);
        ArgumentNullException.ThrowIfNull(qrRenderer);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(options);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _staffSession = staffSession;
        _factsReader = factsReader;
        _protector = protector;
        _joinUrlBuilder = joinUrlBuilder;
        _qrRenderer = qrRenderer;
        _timeProvider = timeProvider;
        _options = options.Value;
        _exerciseClock = exerciseClock;
    }

    /// <summary>The link as it is now.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The status, or a refusal.</returns>
    public async Task<GroupLinkResult> GetAsync(CancellationToken cancellationToken = default)
    {
        var (caller, refusal) = await ResolveCallerAsync(cancellationToken);
        if (caller is null)
        {
            return GroupLinkResult.Refused(refusal);
        }

        var link = _options.GroupLinkEnabled
            ? await _dbContext.ExerciseGroupLinks.AsNoTracking().FirstOrDefaultAsync(cancellationToken)
            : null;
        return GroupLinkResult.Ok(ToStatus(caller, link));
    }

    /// <summary>Creates the link. When the exercise already has one, returns it unchanged.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The status, or a refusal.</returns>
    public async Task<GroupLinkResult> CreateAsync(CancellationToken cancellationToken = default)
    {
        var (caller, refusal) = await ResolveWriterAsync(cancellationToken);
        if (caller is null)
        {
            return GroupLinkResult.Refused(refusal);
        }

        var existing = await _dbContext.ExerciseGroupLinks.AsNoTracking().FirstOrDefaultAsync(cancellationToken);
        if (existing is not null)
        {
            return GroupLinkResult.Ok(ToStatus(caller, existing));
        }

        var token = ParticipantLinkTokens.Generate();
        var link = new ExerciseGroupLink
        {
            Id = Guid.NewGuid(),
            ExerciseId = caller.ExerciseId,
            TokenHash = ParticipantLinkTokens.Hash(token),
            ProtectedToken = _protector.Protect(token),
            Generation = 1,
            IssuedAt = caller.Time.WallClock,
            IssuedByStaffUserId = caller.StaffUserId,
            ExpiresAt = ExpiryFrom(caller.Time.WallClock),
            MaxGuests = GroupLinkRules.DefaultMaxGuests,
        };
        _dbContext.ExerciseGroupLinks.Add(link);
        Record(EasyLoginTelemetry.GroupLinkCreatedEventType, caller, link);

        try
        {
            await _dbContext.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException exception) when (
            exception.InnerException is SqlException { Number: DuplicateKeyErrorNumber or UniqueConstraintErrorNumber })
        {
            // Another staff member created it at the same moment: theirs is the exercise's link.
            _dbContext.ChangeTracker.Clear();
            link = await _dbContext.ExerciseGroupLinks.AsNoTracking().FirstAsync(cancellationToken);
        }

        return GroupLinkResult.Ok(ToStatus(caller, link));
    }

    /// <summary>Gives the link a new token and opens it. The old address stops working; the guest count stays.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The status, or a refusal.</returns>
    public async Task<GroupLinkResult> ReplaceAsync(CancellationToken cancellationToken = default)
    {
        var (caller, refusal) = await ResolveWriterAsync(cancellationToken);
        if (caller is null)
        {
            return GroupLinkResult.Refused(refusal);
        }

        var link = await _dbContext.ExerciseGroupLinks.FirstOrDefaultAsync(cancellationToken);
        if (link is null)
        {
            return GroupLinkResult.Refused(GroupLinkOutcome.NotFound);
        }

        var token = ParticipantLinkTokens.Generate();
        link.TokenHash = ParticipantLinkTokens.Hash(token);
        link.ProtectedToken = _protector.Protect(token);
        link.Generation += 1;
        link.IssuedAt = caller.Time.WallClock;
        link.IssuedByStaffUserId = caller.StaffUserId;
        link.ExpiresAt = ExpiryFrom(caller.Time.WallClock);
        link.ClosedAt = null;
        Record(EasyLoginTelemetry.GroupLinkReplacedEventType, caller, link);
        await _dbContext.SaveChangesAsync(cancellationToken);

        return GroupLinkResult.Ok(ToStatus(caller, link));
    }

    /// <summary>Closes or reopens the link, and changes its limit. Reopening an expired link starts its days again.</summary>
    /// <param name="body">What to change.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The status, or a refusal.</returns>
    public async Task<GroupLinkResult> UpdateAsync(GroupLinkUpdateBody? body, CancellationToken cancellationToken = default)
    {
        var (caller, refusal) = await ResolveWriterAsync(cancellationToken);
        if (caller is null)
        {
            return GroupLinkResult.Refused(refusal);
        }

        if (body is null || (body.Open is null && body.MaxGuests is null))
        {
            return GroupLinkResult.Invalid(NothingToChangeMessage);
        }

        if (body.MaxGuests is < 1 or > GroupLinkRules.HighestMaxGuests)
        {
            return GroupLinkResult.Invalid(LimitMessage);
        }

        var link = await _dbContext.ExerciseGroupLinks.FirstOrDefaultAsync(cancellationToken);
        if (link is null)
        {
            return GroupLinkResult.Refused(GroupLinkOutcome.NotFound);
        }

        var now = caller.Time.WallClock;
        if (body.MaxGuests is { } maxGuests && maxGuests != link.MaxGuests)
        {
            link.MaxGuests = maxGuests;
            Record(EasyLoginTelemetry.GroupLinkLimitChangedEventType, caller, link);
        }

        if (body.Open is false && link.ClosedAt is null)
        {
            link.ClosedAt = now;
            Record(EasyLoginTelemetry.GroupLinkClosedEventType, caller, link);
        }
        else if (body.Open is true && (link.ClosedAt is not null || link.ExpiresAt <= now))
        {
            link.ClosedAt = null;
            if (link.ExpiresAt <= now)
            {
                link.ExpiresAt = ExpiryFrom(now);
            }

            Record(EasyLoginTelemetry.GroupLinkReopenedEventType, caller, link);
        }

        await _dbContext.SaveChangesAsync(cancellationToken);
        return GroupLinkResult.Ok(ToStatus(caller, link));
    }

    private DateTimeOffset ExpiryFrom(DateTimeOffset now) => now.AddDays(_options.GroupLinkValidDays);

    private void Record(string eventType, Caller caller, ExerciseGroupLink link) =>
        _dbContext.TelemetryEvents.Add(EasyLoginTelemetry.GroupLinkChanged(
            eventType, caller.ExerciseId, caller.Actor, link.Id, link.MaxGuests, caller.Time));

    private GroupLinkStatusDto ToStatus(Caller caller, ExerciseGroupLink? link) => new()
    {
        Enabled = _options.GroupLinkEnabled,
        JoinLinksAvailable = _joinUrlBuilder.IsAvailableFor(caller.ExerciseId),
        ExerciseBlock = GroupLinkRules.ExerciseBlock(caller.Status),
        Link = link is null ? null : ToDto(link, caller.Time.WallClock),
    };

    private GroupLinkDto ToDto(ExerciseGroupLink link, DateTimeOffset now)
    {
        // As for a personal link: a copy that no longer matches the hash is not this link's token.
        var token = _protector.Unprotect(link.ProtectedToken);
        var readable = token is not null
            && string.Equals(ParticipantLinkTokens.Hash(token), link.TokenHash, StringComparison.Ordinal);
        var joinUrl = readable ? _joinUrlBuilder.BuildGroup(link.ExerciseId, token!) : null;

        return new GroupLinkDto
        {
            State = link.ClosedAt is not null ? "closed" : link.ExpiresAt <= now ? "expired" : "open",
            JoinUrl = joinUrl,
            QrSvgDataUri = joinUrl is null ? null : _qrRenderer.RenderDataUri(joinUrl),
            NeedsReplace = readable ? null : true,
            JoinedCount = link.JoinedCount,
            MaxGuests = link.MaxGuests,
            IssuedAt = EasyLoginWire.Instant(link.IssuedAt),
            ExpiresAt = EasyLoginWire.Instant(link.ExpiresAt),
        };
    }

    private async Task<(Caller? Caller, GroupLinkOutcome Refusal)> ResolveWriterAsync(CancellationToken cancellationToken)
    {
        var (caller, refusal) = await ResolveCallerAsync(cancellationToken);
        return caller is not null && !_options.GroupLinkEnabled ? (null, GroupLinkOutcome.NotFound) : (caller, refusal);
    }

    /// <summary>
    /// The staff caller, their role on the RESOLVED exercise and its facts, failing closed (defense in depth behind
    /// <see cref="RosterStaffRoleFilter"/>, as in the day word).
    /// </summary>
    private async Task<(Caller? Caller, GroupLinkOutcome Refusal)> ResolveCallerAsync(CancellationToken cancellationToken)
    {
        var current = await _staffSession.GetCurrentStaffSessionAsync(cancellationToken);
        if (current is null || _exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return (null, GroupLinkOutcome.Unauthorized);
        }

        var role = await _dbContext.Enrollments
            .Active()
            .AsNoTracking()
            .Where(e => e.PersonId == current.StaffUserId && e.ExerciseId == exerciseId)
            .Select(e => e.Role)
            .FirstOrDefaultAsync(cancellationToken);
        if (!RosterStaffRoleFilter.IsAdmittedRole(role))
        {
            return (null, GroupLinkOutcome.Forbidden);
        }

        if (await _factsReader.GetAsync(exerciseId, cancellationToken) is not { } facts)
        {
            return (null, GroupLinkOutcome.Unauthorized);
        }

        var time = EasyLoginEventTime.For(exerciseId, facts, _exerciseClock, _timeProvider.GetUtcNow());
        return (
            new Caller(exerciseId, current.StaffUserId, new EasyLoginStaffActor(current.StaffUserId, role), facts.Status, time),
            GroupLinkOutcome.Ok);
    }

    private sealed record Caller(
        Guid ExerciseId, Guid StaffUserId, EasyLoginStaffActor Actor, string Status, EasyLoginEventTime Time);
}

/// <summary>How a staff group-link request ended.</summary>
public enum GroupLinkOutcome
{
    /// <summary>Done.</summary>
    Ok,

    /// <summary>A bad body.</summary>
    Invalid,

    /// <summary>No link to change, or group links are off on this server.</summary>
    NotFound,

    /// <summary>No staff session or no resolved exercise.</summary>
    Unauthorized,

    /// <summary>Neither controller nor planner here.</summary>
    Forbidden,
}

/// <summary>The result of a <see cref="GroupLinkStaffService"/> call.</summary>
/// <param name="Outcome">How it ended.</param>
/// <param name="Status">The link afterwards, when <see cref="GroupLinkOutcome.Ok"/>.</param>
/// <param name="Error">The readable reason, when <see cref="GroupLinkOutcome.Invalid"/>.</param>
public sealed record GroupLinkResult(GroupLinkOutcome Outcome, GroupLinkStatusDto? Status, string? Error)
{
    /// <summary>A completed call.</summary>
    /// <param name="status">The link afterwards.</param>
    /// <returns>The result.</returns>
    public static GroupLinkResult Ok(GroupLinkStatusDto status) => new(GroupLinkOutcome.Ok, status, null);

    /// <summary>A bad body.</summary>
    /// <param name="error">The reason.</param>
    /// <returns>The result.</returns>
    public static GroupLinkResult Invalid(string error) => new(GroupLinkOutcome.Invalid, null, error);

    /// <summary>Any other refusal.</summary>
    /// <param name="outcome">Why.</param>
    /// <returns>The result.</returns>
    public static GroupLinkResult Refused(GroupLinkOutcome outcome) => new(outcome, null, null);
}
