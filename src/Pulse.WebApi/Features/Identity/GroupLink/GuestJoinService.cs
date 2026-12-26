namespace Pulse.WebApi.Features.Identity.GroupLink;

using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Roster;
using Pulse.WebApi.Features.Identity.Sessions;

/// <summary>
/// <c>POST /api/auth/guest { token, displayName, joinKey }</c> (easy-login/15): the one anonymous route that creates an
/// account, an exception to COR-011 that is off unless <see cref="EasyLoginOptions.GroupLinkEnabled"/>. Scoped, matching
/// the <see cref="PulseDbContext"/> unit of work.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (always-Critical, COR-001).</b> The exercise is ONLY <see cref="IExerciseContext.CurrentExerciseId"/>,
/// from host resolution. The link, accounts and personas are read under the central filter, so exercise B's token on A's
/// host is an unknown token, and a name is only ever compared with A's people.
/// </para>
/// <para>
/// <b>What a refusal may say.</b> A token is 128 random bits, so whoever holds one was given it: a link that exists may
/// say it is closed, full, expired or that the exercise is not open. A token that matches nothing (wrong, replaced, or
/// another exercise's) is one bodyless refusal, because the server cannot tell those apart and must not try.
/// </para>
/// <para>
/// <b>The limit, and why joins queue.</b> A join first takes a place with one conditional <c>UPDATE</c> inside the
/// transaction that creates the account. That holds the link's row until the commit, so joins of one exercise run one
/// at a time: the limit cannot be passed, two guests cannot take one name, and a double tap cannot make two accounts.
/// Every refusal after it rolls the place back.
/// </para>
/// <para>
/// <b>A lost answer.</b> The browser sends the same random <c>joinKey</c> until it is signed in. A key this exercise
/// has already seen signs that account in again for <see cref="ReplayWindow"/>, even on a link that has since filled up.
/// </para>
/// <para>
/// <b>Never an existing persona.</b> A new citizen persona (<c>verified: false</c>) is always made;
/// <see cref="RosterService.StageGuestAsync"/> refuses anything that would match a person already there.
/// </para>
/// </remarks>
public sealed class GuestJoinService
{
    /// <summary>How long after the account was made its browser may repeat the join.</summary>
    public static readonly TimeSpan ReplayWindow = TimeSpan.FromMinutes(15);

    /// <summary>The longest <c>joinKey</c> hashed.</summary>
    public const int MaxJoinKeyLength = 128;

    /// <summary>The shortest <c>joinKey</c> accepted: a shorter one could be guessed.</summary>
    public const int MinJoinKeyLength = 22;

    private const int MaxTokenLength = 256;
    private const int MaxAttempts = 3;
    private const int DuplicateKeyErrorNumber = 2601;
    private const int UniqueConstraintErrorNumber = 2627;
    private const int DeadlockErrorNumber = 1205;

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly ISessionIssuer _sessionIssuer;
    private readonly RosterService _roster;
    private readonly ExerciseFactsReader _factsReader;
    private readonly TimeProvider _timeProvider;
    private readonly EasyLoginOptions _options;
    private readonly IExerciseClock? _exerciseClock;

    /// <summary>Creates the service over its collaborators.</summary>
    /// <param name="dbContext">The request's persistence context.</param>
    /// <param name="exerciseContext">The host-resolved exercise scope.</param>
    /// <param name="sessionIssuer">Mints the participant session, as every sign-in does.</param>
    /// <param name="roster">The roster rules a new person is made by.</param>
    /// <param name="factsReader">The exercise's state, zone and scenario time.</param>
    /// <param name="timeProvider">The server clock.</param>
    /// <param name="options">The easy-login options.</param>
    /// <param name="exerciseClock">The native exercise clock, when the host has one.</param>
    public GuestJoinService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        ISessionIssuer sessionIssuer,
        RosterService roster,
        ExerciseFactsReader factsReader,
        TimeProvider timeProvider,
        IOptions<EasyLoginOptions> options,
        IExerciseClock? exerciseClock = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(sessionIssuer);
        ArgumentNullException.ThrowIfNull(roster);
        ArgumentNullException.ThrowIfNull(factsReader);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(options);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _sessionIssuer = sessionIssuer;
        _roster = roster;
        _factsReader = factsReader;
        _timeProvider = timeProvider;
        _options = options.Value;
        _exerciseClock = exerciseClock;
    }

    /// <summary>Makes a guest's account and signs it in, or says why not.</summary>
    /// <param name="request">The body. Its token and key are never logged.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The session, or the refusal.</returns>
    public async Task<GuestJoinResult> JoinAsync(GuestJoinRequestBody? request, CancellationToken cancellationToken = default)
    {
        var token = request?.Token;
        if (string.IsNullOrWhiteSpace(token))
        {
            return GuestJoinResult.Refused(GuestJoinOutcome.TokenMissing);
        }

        if (!_options.GroupLinkEnabled
            || token.Length > MaxTokenLength
            || _exerciseContext.CurrentExerciseId is not { } exerciseId
            || exerciseId == Guid.Empty
            || await _factsReader.GetAsync(exerciseId, cancellationToken) is not { } facts)
        {
            return GuestJoinResult.Refused(GuestJoinOutcome.LinkNotRecognized);
        }

        var now = _timeProvider.GetUtcNow();
        var time = EasyLoginEventTime.For(exerciseId, facts, _exerciseClock, now);
        var tokenHash = ParticipantLinkTokens.Hash(token);

        if (!await _dbContext.ExerciseGroupLinks.AsNoTracking().AnyAsync(l => l.TokenHash == tokenHash, cancellationToken))
        {
            return await RefuseAsync(GuestJoinOutcome.LinkNotRecognized, exerciseId, time, cancellationToken);
        }

        // Archived and build admit nobody. Completed still serves people who were there, but takes no new guest.
        if (!ExerciseLifecycleStates.IsParticipantAccessible(facts.Status))
        {
            return await RefuseAsync(
                GroupLinkRules.ExerciseBlock(facts.Status) == GroupLinkRules.NotOpenYet
                    ? GuestJoinOutcome.ExerciseNotOpen
                    : GuestJoinOutcome.ExerciseEnded,
                exerciseId,
                time,
                cancellationToken);
        }

        // Checked after the token, so a wrong link is never answered with advice about the name.
        if (!GuestDisplayName.TryNormalize(request!.DisplayName, out var name, out var nameError))
        {
            return GuestJoinResult.NameInvalid(nameError);
        }

        // A caller that sends no usable key still gets an account; it just cannot repeat the request.
        var joinKey = request.JoinKey;
        var keyHash = SessionTokens.Hash(
            joinKey is { Length: >= MinJoinKeyLength and <= MaxJoinKeyLength } ? joinKey : ParticipantLinkTokens.Generate());

        for (var attempt = 1; ; attempt++)
        {
            try
            {
                return await TryJoinAsync(exerciseId, tokenHash, keyHash, name, now, time, cancellationToken);
            }
            catch (Exception exception) when (attempt < MaxAttempts && IsLostRace(exception))
            {
                // Staff added someone with the same derived handle at the same moment, or SQL chose us in a deadlock.
                // The transaction is rolled back: judge the request again from fresh state.
                _dbContext.ChangeTracker.Clear();
            }
        }
    }

    private async Task<GuestJoinResult> TryJoinAsync(
        Guid exerciseId,
        string tokenHash,
        string keyHash,
        string name,
        DateTimeOffset now,
        EasyLoginEventTime time,
        CancellationToken cancellationToken)
    {
        Account account;
        await using (var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken))
        {
            // Take a place. Holds the row, so every other join of this exercise waits here until we commit or roll back.
            var placed = await _dbContext.ExerciseGroupLinks
                .Where(l => l.TokenHash == tokenHash && l.ClosedAt == null && l.ExpiresAt > now && l.JoinedCount < l.MaxGuests)
                .ExecuteUpdateAsync(s => s.SetProperty(l => l.JoinedCount, l => l.JoinedCount + 1), cancellationToken);

            if (await FindReplayAsync(keyHash, now, cancellationToken) is { } earlier)
            {
                await transaction.RollbackAsync(cancellationToken);
                return await SignInAsync(earlier, exerciseId, time, cancellationToken);
            }

            if (placed == 0)
            {
                await transaction.RollbackAsync(cancellationToken);
                return await RefuseAsync(await WhyNoPlaceAsync(tokenHash, now, cancellationToken), exerciseId, time, cancellationToken);
            }

            if (await IsNameTakenAsync(exerciseId, name, cancellationToken)
                || await _roster.StageGuestAsync(exerciseId, name, now, cancellationToken) is not { } staged)
            {
                await transaction.RollbackAsync(cancellationToken);
                return GuestJoinResult.Refused(GuestJoinOutcome.NameTaken);
            }

            account = staged;

            // The key belongs to an account it may no longer sign in (older than the window, or disabled), and is
            // unique. This is a new person, so store a key nobody holds: the join works, but cannot be repeated.
            account.GuestJoinKeyHash = await _dbContext.Accounts.AnyAsync(a => a.GuestJoinKeyHash == keyHash, cancellationToken)
                ? SessionTokens.Hash(ParticipantLinkTokens.Generate())
                : keyHash;
            var linkId = await _dbContext.ExerciseGroupLinks.AsNoTracking()
                .Where(l => l.TokenHash == tokenHash).Select(l => l.Id).SingleAsync(cancellationToken);
            _dbContext.TelemetryEvents.Add(EasyLoginTelemetry.GuestJoined(exerciseId, account.Id, linkId, time));
            await _dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }

        return await SignInAsync(account, exerciseId, time, cancellationToken);
    }

    /// <summary>The account this browser already made, while it may still repeat the request.</summary>
    private Task<Account?> FindReplayAsync(string keyHash, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var since = now - ReplayWindow;
        return _dbContext.Accounts
            .Include(a => a.Enrollment)
            .Where(a => a.GuestJoinKeyHash == keyHash && a.CreatedAt > since && a.DisabledAt == null)
            .FirstOrDefaultAsync(cancellationToken);
    }

    /// <summary>
    /// Whether the name is already somebody: a persona (name or handle, archived ones included) or a person, staff
    /// included. Sign-in names are private, so they are not compared; the new one just steps around them.
    /// </summary>
    private async Task<bool> IsNameTakenAsync(Guid exerciseId, string name, CancellationToken cancellationToken)
    {
        var key = GuestDisplayName.Key(name);

        var personas = await _dbContext.Personas.AsNoTracking()
            .Select(p => new { p.DisplayName, p.Handle }).ToListAsync(cancellationToken);
        if (personas.Any(p => GuestDisplayName.Key(p.DisplayName) == key || GuestDisplayName.Key(p.Handle) == key))
        {
            return true;
        }

        var people = await _dbContext.Accounts.AsNoTracking().Select(a => a.DisplayName).ToListAsync(cancellationToken);

        var enrolledIds = _dbContext.Enrollments.Active().Where(e => e.ExerciseId == exerciseId).Select(e => e.PersonId);

        // org-scope-exempt(ResolvedScope): only people enrolled in the host-resolved exercise (Enrollment is
        // exercise-scoped), so no other tenant's person can be compared. Nothing of theirs leaves this method.
        var staff = await _dbContext.People.AsNoTracking()
            .Where(p => enrolledIds.Contains(p.Id))
            .Select(p => p.DisplayName)
            .ToListAsync(cancellationToken);

        return people.Concat(staff).Any(other => GuestDisplayName.Key(other) == key);
    }

    /// <summary>Why a link that existed a moment ago gave no place.</summary>
    private async Task<GuestJoinOutcome> WhyNoPlaceAsync(string tokenHash, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var link = await _dbContext.ExerciseGroupLinks.AsNoTracking()
            .FirstOrDefaultAsync(l => l.TokenHash == tokenHash, cancellationToken);

        return link is null ? GuestJoinOutcome.LinkNotRecognized
            : link.ClosedAt is not null ? GuestJoinOutcome.LinkClosed
            : link.ExpiresAt <= now ? GuestJoinOutcome.LinkExpired
            : GuestJoinOutcome.LinkFull;
    }

    private async Task<GuestJoinResult> SignInAsync(
        Account account,
        Guid exerciseId,
        EasyLoginEventTime time,
        CancellationToken cancellationToken)
    {
        // Exactly the session every participant sign-in mints; the issuer commits it.
        var issued = await _sessionIssuer.IssueAsync(ParticipantSessionRequests.For(account, exerciseId), cancellationToken);

        // Both callers have ended their transaction, so the issuer cut the connections itself and this has nothing left
        // to do. It keeps a later change that signs in before the commit from leaving a revoked session connected.
        await _sessionIssuer.CutDeferredConnectionsAsync(issued, cancellationToken);

        account.LastLoginAt = time.WallClock;
        _dbContext.TelemetryEvents.Add(
            EasyLoginTelemetry.LoginSucceeded(exerciseId, account.Id, EasyLoginMethod.GroupLink, time));
        await _dbContext.SaveChangesAsync(cancellationToken);

        return GuestJoinResult.SignedIn(issued);
    }

    private async Task<GuestJoinResult> RefuseAsync(
        GuestJoinOutcome outcome,
        Guid exerciseId,
        EasyLoginEventTime time,
        CancellationToken cancellationToken)
    {
        _dbContext.TelemetryEvents.Add(EasyLoginTelemetry.GroupLinkLoginFailed(exerciseId, time));
        await _dbContext.SaveChangesAsync(cancellationToken);
        return GuestJoinResult.Refused(outcome);
    }

    private static bool IsLostRace(Exception exception) =>
        (exception as SqlException ?? exception.InnerException as SqlException) is
        {
            Number: DuplicateKeyErrorNumber or UniqueConstraintErrorNumber or DeadlockErrorNumber,
        };
}

/// <summary>How a guest's join ended.</summary>
public enum GuestJoinOutcome
{
    /// <summary>The account exists and a session was issued.</summary>
    SignedIn,

    /// <summary>No token was sent.</summary>
    TokenMissing,

    /// <summary>The token matches no link here: wrong, replaced, another exercise's, or group links are off.</summary>
    LinkNotRecognized,

    /// <summary>Staff closed the link.</summary>
    LinkClosed,

    /// <summary>The link's days are over.</summary>
    LinkExpired,

    /// <summary>The limit is reached.</summary>
    LinkFull,

    /// <summary>The exercise has not been staged.</summary>
    ExerciseNotOpen,

    /// <summary>The exercise has ended or is archived.</summary>
    ExerciseEnded,

    /// <summary>The name breaks a rule of <see cref="GuestDisplayName"/>.</summary>
    NameInvalid,

    /// <summary>The name is already a persona or a person here.</summary>
    NameTaken,
}

/// <summary>The result of <see cref="GuestJoinService.JoinAsync"/>.</summary>
public sealed class GuestJoinResult
{
    private GuestJoinResult(GuestJoinOutcome outcome, SessionIssueResult? issued, string? nameError)
    {
        Outcome = outcome;
        Issued = issued;
        NameError = nameError;
    }

    /// <summary>How it ended.</summary>
    public GuestJoinOutcome Outcome { get; }

    /// <summary>The session; only when <see cref="GuestJoinOutcome.SignedIn"/>.</summary>
    public SessionIssueResult? Issued { get; }

    /// <summary>The readable reason; only when <see cref="GuestJoinOutcome.NameInvalid"/>.</summary>
    public string? NameError { get; }

    /// <summary>A signed-in guest.</summary>
    /// <param name="issued">The issued session.</param>
    /// <returns>The result.</returns>
    public static GuestJoinResult SignedIn(SessionIssueResult issued) => new(GuestJoinOutcome.SignedIn, issued, null);

    /// <summary>A name that breaks a rule.</summary>
    /// <param name="error">The reason, which never quotes the name.</param>
    /// <returns>The result.</returns>
    public static GuestJoinResult NameInvalid(string error) => new(GuestJoinOutcome.NameInvalid, null, error);

    /// <summary>Any other refusal.</summary>
    /// <param name="outcome">Why.</param>
    /// <returns>The result.</returns>
    public static GuestJoinResult Refused(GuestJoinOutcome outcome) => new(outcome, null, null);
}
