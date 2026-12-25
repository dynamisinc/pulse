namespace Pulse.WebApi.Features.CadenceLink;

using System.Text.Json;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Identity.Staff;

/// <summary>
/// Signs staff in from Cadence, in two steps. Cadence's server exchanges a signed statement for a one-time code
/// (<see cref="IssueAsync"/>), and the person's browser exchanges the code for a session (<see cref="RedeemAsync"/>).
/// </summary>
/// <remarks>
/// Cadence only says who the person is. They must already be staff in the exercise, and their role is the one they hold
/// here. The session stays in that exercise and never reaches organization scope, even for an org admin (see
/// <see cref="Session.SignInMethod"/>). Every attempt that names an exercise is a <c>login</c> event there, with the
/// statement's id as the reference that Cadence records too, once the statement has been believed.
/// </remarks>
public sealed partial class CadenceSignOnService
{
    /// <summary>The page that exchanges the code. The code is the fragment, so it is never sent to a server in a URL.</summary>
    public const string PagePath = "/staff/sign-on";

    /// <summary>A session from Cadence ends this long after sign-in, however often it is renewed.</summary>
    public static readonly TimeSpan MaxSessionLength = TimeSpan.FromHours(12);

    private const int MaxCodeLength = 256;

    // Longer than a statement can stay valid, so that a repeated one is always recognized.
    private static readonly TimeSpan KeepCodesFor = TimeSpan.FromHours(1);

    private readonly PulseDbContext _dbContext;
    private readonly ExerciseFactsReader _facts;
    private readonly JoinUrlBuilder _siteUrls;
    private readonly ISessionIssuer _sessionIssuer;
    private readonly IOptionsMonitor<CadenceSignOnOptions> _options;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<CadenceSignOnService> _logger;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The persistence context.</param>
    /// <param name="facts">Reads the exercise's own row.</param>
    /// <param name="siteUrls">Knows the site address that staff links use.</param>
    /// <param name="sessionIssuer">Issues the session.</param>
    /// <param name="options">The switch.</param>
    /// <param name="timeProvider">The clock.</param>
    /// <param name="logger">Logs attempts that name no exercise.</param>
    public CadenceSignOnService(
        PulseDbContext dbContext,
        ExerciseFactsReader facts,
        JoinUrlBuilder siteUrls,
        ISessionIssuer sessionIssuer,
        IOptionsMonitor<CadenceSignOnOptions> options,
        TimeProvider timeProvider,
        ILogger<CadenceSignOnService> logger)
    {
        _dbContext = dbContext;
        _facts = facts;
        _siteUrls = siteUrls;
        _sessionIssuer = sessionIssuer;
        _options = options;
        _timeProvider = timeProvider;
        _logger = logger;
    }

    /// <summary>Makes a one-time code for the person a statement names.</summary>
    /// <param name="exerciseId">The exercise of the Cadence key.</param>
    /// <param name="statement">The checked statement.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The address to open, or why not.</returns>
    public async Task<CadenceSignOnOutcome> IssueAsync(
        Guid exerciseId, CadenceStatement statement, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(statement);

        if (await _facts.GetAsync(exerciseId, cancellationToken) is not { } facts)
        {
            return CadenceSignOnOutcome.Refused(CadenceSignOnRefusals.NotStaff);
        }

        var now = _timeProvider.GetUtcNow();
        if (!_siteUrls.TryGetBase(out var siteUrl))
        {
            return await RefuseAsync(CadenceSignOnRefusals.NoAddress, "no-site-address", null);
        }

        var person = await _dbContext.People
            .AsNoTracking()
            .InOrganization(facts.OrganizationId)
            .FirstOrDefaultAsync(row => row.Email == statement.Email, cancellationToken);
        if (person is null)
        {
            return await RefuseAsync(CadenceSignOnRefusals.NotStaff, "unknown-email", null);
        }

        // Cadence hears one answer for all of these. The event says which.
        if (StaffSignInLockout.IsBlocked(person, now))
        {
            return await RefuseAsync(CadenceSignOnRefusals.NotStaff, person.DisabledAt is null ? "locked-out" : "disabled", person.Id);
        }

        if (await FindStaffRoleAsync(person.Id, exerciseId, facts.OrganizationId, cancellationToken) is null)
        {
            return await RefuseAsync(CadenceSignOnRefusals.NotStaff, "not-staff-here", person.Id);
        }

        var oldest = now - KeepCodesFor;
        await _dbContext.CadenceSignOnCodes.Where(row => row.ExpiresAt < oldest).ExecuteDeleteAsync(cancellationToken);

        var code = SessionTokens.Generate();
        var row = new CadenceSignOnCode
        {
            Id = Guid.NewGuid(),
            CodeHash = SessionTokens.Hash(code),
            StatementId = statement.StatementId,
            ExerciseId = exerciseId,
            PersonId = person.Id,
            Email = statement.Email,
            CadenceUserId = statement.CadenceUserId,
            ExpiresAt = now + CadenceSignOnCode.Lifetime,
        };
        _dbContext.CadenceSignOnCodes.Add(row);
        try
        {
            await _dbContext.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException exception) when (exception.InnerException is SqlException { Number: 2601 or 2627 })
        {
            _dbContext.Entry(row).State = EntityState.Detached;
            return await RefuseAsync(CadenceSignOnRefusals.BadStatement, "statement-reused", person.Id);
        }

        return CadenceSignOnOutcome.Opened($"{siteUrl}{PagePath}#{code}");

        async Task<CadenceSignOnOutcome> RefuseAsync(string refusal, string reason, Guid? personId)
        {
            AddEvent(exerciseId, facts, now, role: null, personId, statement.StatementId, statement.CadenceUserId, reason);
            await _dbContext.SaveChangesAsync(cancellationToken);
            return CadenceSignOnOutcome.Refused(refusal);
        }
    }

    /// <summary>
    /// Records an attempt refused before its statement could be believed. Nothing the statement claims is recorded.
    /// </summary>
    /// <param name="exerciseId">The exercise of the Cadence key.</param>
    /// <param name="reason">The <see cref="CadenceSignOnRefusals"/> code.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A task that ends when the event is saved.</returns>
    public async Task RecordRefusalAsync(Guid exerciseId, string reason, CancellationToken cancellationToken = default)
    {
        if (await _facts.GetAsync(exerciseId, cancellationToken) is not { } facts)
        {
            return;
        }

        AddEvent(
            exerciseId, facts, _timeProvider.GetUtcNow(), role: null, personId: null, statementId: null, cadenceUserId: null, reason);
        await _dbContext.SaveChangesAsync(cancellationToken);
    }

    /// <summary>Uses a code up and signs its person in.</summary>
    /// <param name="code">The code from the page's address.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The session, or <c>null</c> for every refusal.</returns>
    public async Task<CadenceSignOnSession?> RedeemAsync(string? code, CancellationToken cancellationToken = default)
    {
        code = code?.Trim();
        if (!_options.CurrentValue.Enabled || string.IsNullOrEmpty(code) || code.Length > MaxCodeLength)
        {
            return null;
        }

        var codeHash = SessionTokens.Hash(code);
        var row = await _dbContext.CadenceSignOnCodes
            .AsNoTracking()
            .FirstOrDefaultAsync(candidate => candidate.CodeHash == codeHash, cancellationToken);
        if (row is null || await _facts.GetAsync(row.ExerciseId, cancellationToken) is not { } facts)
        {
            LogUnknownCode();
            return null;
        }

        // Used up before anything else is checked, in one statement: a code never signs in twice.
        var now = _timeProvider.GetUtcNow();
        var consumed = await _dbContext.CadenceSignOnCodes
            .Where(candidate => candidate.Id == row.Id && candidate.ConsumedAt == null && candidate.ExpiresAt > now)
            .ExecuteUpdateAsync(set => set.SetProperty(candidate => candidate.ConsumedAt, now), cancellationToken);
        if (consumed != 1)
        {
            return await RefuseAsync(row.ConsumedAt is null && row.ExpiresAt <= now ? "code-expired" : "code-reused");
        }

        var person = await _dbContext.People
            .AsNoTracking()
            .InOrganization(facts.OrganizationId)
            .FirstOrDefaultAsync(candidate => candidate.Id == row.PersonId, cancellationToken);
        if (person is null || StaffSignInLockout.IsBlocked(person, now))
        {
            return await RefuseAsync("account-changed");
        }

        // As for every staff sign-in: lock the person, then read their enrollment, so that a removal or a disable at the
        // same moment either refuses this session or ends it (see PersonSessionLock).
        await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);
        if (!await PersonSessionLock.TryLockForMintAsync(
                _dbContext, person.Id, facts.OrganizationId, person.PasswordHash, row.Email, requireOrgAdmin: false, cancellationToken))
        {
            await transaction.RollbackAsync(cancellationToken);
            return await RefuseAsync("account-changed");
        }

        if (await FindStaffRoleAsync(person.Id, row.ExerciseId, facts.OrganizationId, cancellationToken) is not { } enrollment)
        {
            await transaction.RollbackAsync(cancellationToken);
            return await RefuseAsync("not-staff-here");
        }

        await _dbContext.StaffUsers
            .InOrganization(facts.OrganizationId)
            .Where(user => user.Id == person.Id)
            .ExecuteUpdateAsync(set => set.SetProperty(user => user.LastLoginAt, now), cancellationToken);
        AddEvent(row.ExerciseId, facts, now, enrollment.Role, person.Id, row.StatementId, row.CadenceUserId, refusal: null);
        await _dbContext.SaveChangesAsync(cancellationToken);

        var issued = await _sessionIssuer.IssueAsync(
            new SessionIssueRequest
            {
                ExerciseId = row.ExerciseId,
                Kind = "staff",
                Role = enrollment.Role,
                PrincipalId = person.Id.ToString(),
                ActingHumanId = person.Id.ToString(),
                IsReadOnly = false,
                StaffUserId = person.Id,
                PersonId = person.Id,
                SignInMethod = Session.CadenceSignInMethod,
                EndsAt = now + MaxSessionLength,
            },
            cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        await _sessionIssuer.CutDeferredConnectionsAsync(issued, cancellationToken);

        return new CadenceSignOnSession(issued, enrollment.IsLead);

        async Task<CadenceSignOnSession?> RefuseAsync(string reason)
        {
            AddEvent(row.ExerciseId, facts, now, role: null, row.PersonId, row.StatementId, row.CadenceUserId, reason);
            await _dbContext.SaveChangesAsync(cancellationToken);
            return null;
        }
    }

    private Task<StaffRole?> FindStaffRoleAsync(
        Guid personId, Guid exerciseId, Guid organizationId, CancellationToken cancellationToken)
    {
        var staff = _dbContext.StaffUsers.InOrganization(organizationId);

        // org-scope-exempt(TenantChecked): a code is redeemed before any scope exists. The exercise is the one of the link
        // key or of the code, and the person must be staff of that exercise's own organization.
        return _dbContext.Enrollments
            .IgnoreQueryFilters()
            .Active()
            .AsNoTracking()
            .Where(EnrollmentRoles.IsStaffEnrollment)
            .Where(enrollment => enrollment.PersonId == personId && enrollment.ExerciseId == exerciseId)
            .Where(enrollment => staff.Any(user => user.Id == enrollment.PersonId))
            .Select(enrollment => new StaffRole(enrollment.Role, enrollment.IsLead))
            .FirstOrDefaultAsync(cancellationToken);
    }

    private void AddEvent(
        Guid exerciseId,
        ExerciseFacts facts,
        DateTimeOffset now,
        string? role,
        Guid? personId,
        Guid? statementId,
        string? cadenceUserId,
        string? refusal)
    {
        var payload = JsonSerializer.Serialize(new
        {
            outcome = refusal is null ? "success" : "failure",
            method = Session.CadenceSignInMethod,
            reason = refusal,
            cadenceUserId,
            reference = statementId,
        });
        _dbContext.TelemetryEvents.Add(StaffLoginService.BuildLoginTelemetry(
            exerciseId, role, personId?.ToString(), payload, now, facts.StoredScenarioTime ?? now, facts.TimeZone, personId));
    }

    [LoggerMessage(EventId = 1, Level = LogLevel.Warning, Message = "Refused an unknown Cadence sign-on code.")]
    private partial void LogUnknownCode();

    private sealed record StaffRole(string Role, bool IsLead);
}

/// <summary>A session issued for a code.</summary>
/// <param name="Issued">The session and its tokens.</param>
/// <param name="IsLead">Whether the person is the exercise's lead controller.</param>
public sealed record CadenceSignOnSession(SessionIssueResult Issued, bool IsLead);

/// <summary>What became of a request to open Pulse.</summary>
/// <param name="Url">The address to open, with its one-time code.</param>
/// <param name="Refusal">A <see cref="CadenceSignOnRefusals"/> code, when there is no address.</param>
public sealed record CadenceSignOnOutcome(string? Url, string? Refusal)
{
    /// <summary>The person can sign in.</summary>
    /// <param name="url">The address to open.</param>
    /// <returns>The outcome.</returns>
    public static CadenceSignOnOutcome Opened(string url) => new(url, null);

    /// <summary>They cannot.</summary>
    /// <param name="refusal">Why.</param>
    /// <returns>The outcome.</returns>
    public static CadenceSignOnOutcome Refused(string refusal) => new(null, refusal);
}

/// <summary>Why Pulse did not sign someone in, in the <c>code</c> of the answer, and how it is said to them.</summary>
public static class CadenceSignOnRefusals
{
    /// <summary>The switch is off here.</summary>
    public const string Off = "sign-on-off";

    /// <summary>The statement is forged, out of date, already used, or for another exercise.</summary>
    public const string BadStatement = "bad-statement";

    /// <summary>The person has no working staff account in the exercise.</summary>
    public const string NotStaff = "not-staff";

    /// <summary>The site address is not set up.</summary>
    public const string NoAddress = "no-address";

    /// <summary>What to tell the person.</summary>
    /// <param name="refusal">The code.</param>
    /// <returns>The message.</returns>
    public static string MessageFor(string refusal) => refusal switch
    {
        Off => "Pulse is not set up for sign-in from Cadence. Sign in to Pulse directly.",
        NotStaff => "You are not on the Pulse staff for this exercise under your Cadence email address. Ask a Pulse planner to add you.",
        NoAddress => "Pulse has no web address set up yet. Tell whoever runs Pulse.",
        _ => "Pulse could not confirm the request from Cadence. Try again, or sign in to Pulse directly.",
    };
}
