namespace Pulse.WebApi.Features.Identity.Credentials;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Providers;
using Pulse.WebApi.Features.Identity.Staff;

/// <summary>
/// The participant "forgot password" request (identity-auth-roles/21 AC "Participant forgot"; decisions 6 and 9):
/// <c>POST /api/auth/participant/password/forgot {email}</c>, served on an exercise host. Like the staff route it always
/// answers 202 with an empty body after the same wall-clock floor, so it never reveals whether the email is on the roster.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (always-Critical).</b> The exercise is ONLY the host-resolved <see cref="IExerciseContext"/>; an
/// unresolved host sends nothing. The accounts are read under the central exercise filter, and the exercise row is
/// joined <see cref="OrganizationScope.InOrganization{TEntity}"/> to the resolved exercise's own organization, so an
/// email on another exercise's roster is invisible here.
/// </para>
/// <para>
/// <b>When something is sent.</b> Only when the email is email-shaped, the per-email limiter admits it, the mailer is
/// configured (decision 6: otherwise NO token), a frontend base URL is configured, the exercise allows the
/// <see cref="ExerciseSignInMethods.Password"/> method (decision 9, story 22), and ENABLED accounts of the exercise carry
/// that email (at most <see cref="OrgStaffLoginService.MaxCandidates"/>). Each gets a self-delivered, account-keyed
/// <c>reset</c> token (null issuer, to the account's OWN email) and one XC-004 event in the exercise, in one transaction;
/// then ONE email lists one link per account (<c>{FrontendBaseUrl}/reset#token=…</c>), labelled with its sign-in name.
/// </para>
/// <para>
/// <b>Never logged or recorded:</b> the email, the token or the link (the event carries the account id only).
/// </para>
/// </remarks>
public sealed partial class ParticipantForgotPasswordService
{
    /// <summary>The XC-004 event type of a forgot-password request that issued a reset link for an account.</summary>
    public const string ResetRequestedEventType = "participant.password.reset-requested";

    /// <summary>The SPA route of the participant reset page; the token follows in the fragment.</summary>
    public const string ParticipantResetPath = "/reset";

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly ExerciseFactsReader _factsReader;
    private readonly CredentialTokenService _tokens;
    private readonly JoinUrlBuilder _urls;
    private readonly IPulseMailer _mailer;
    private readonly ForgotPasswordEmailLimiter _limiter;
    private readonly TimeProvider _timeProvider;
    private readonly IExerciseClock? _exerciseClock;
    private readonly ILogger<ParticipantForgotPasswordService> _logger;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The request-scoped persistence context (one unit of work).</param>
    /// <param name="exerciseContext">The host-resolved exercise scope (the only scoping source).</param>
    /// <param name="factsReader">The exercise facts (organization, zone, scenario instant).</param>
    /// <param name="tokens">The credential-token lifecycle.</param>
    /// <param name="urls">The validated <c>Authentication:FrontendBaseUrl</c> (the participant SPA origin).</param>
    /// <param name="mailer">The credential mailer.</param>
    /// <param name="limiter">The in-memory per-email limiter.</param>
    /// <param name="timeProvider">The server wall clock.</param>
    /// <param name="exerciseClock">The native exercise clock for scenario time, when the host has one.</param>
    /// <param name="logger">Structured log (hash handles and outcomes only).</param>
    public ParticipantForgotPasswordService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        ExerciseFactsReader factsReader,
        CredentialTokenService tokens,
        JoinUrlBuilder urls,
        IPulseMailer mailer,
        ForgotPasswordEmailLimiter limiter,
        TimeProvider timeProvider,
        IExerciseClock? exerciseClock = null,
        ILogger<ParticipantForgotPasswordService>? logger = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(factsReader);
        ArgumentNullException.ThrowIfNull(tokens);
        ArgumentNullException.ThrowIfNull(urls);
        ArgumentNullException.ThrowIfNull(mailer);
        ArgumentNullException.ThrowIfNull(limiter);
        ArgumentNullException.ThrowIfNull(timeProvider);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _factsReader = factsReader;
        _tokens = tokens;
        _urls = urls;
        _mailer = mailer;
        _limiter = limiter;
        _timeProvider = timeProvider;
        _exerciseClock = exerciseClock;
        _logger = logger ?? NullLogger<ParticipantForgotPasswordService>.Instance;
    }

    /// <summary>The participant reset link: <c>{FrontendBaseUrl}/reset#token={token}</c>.</summary>
    /// <param name="baseUrl">The validated frontend base (no trailing slash).</param>
    /// <param name="rawToken">The raw token.</param>
    /// <returns>The link.</returns>
    public static string BuildResetUrl(string baseUrl, string rawToken)
    {
        ArgumentException.ThrowIfNullOrEmpty(baseUrl);
        ArgumentException.ThrowIfNullOrEmpty(rawToken);
        return $"{baseUrl}{ParticipantResetPath}#token={Uri.EscapeDataString(rawToken)}";
    }

    /// <summary>Handles one request. Returns how many reset links were emailed (0 in every "nothing sent" case).</summary>
    /// <param name="request">The lenient request body.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The number of links sent; the endpoint answers 202 regardless.</returns>
    public async Task<int> RequestAsync(ForgotPasswordRequest request, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        var scope = _exerciseContext.CurrentExerciseId;
        if (scope is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return 0;
        }

        var email = PulsePasswordIdentityProvider.NormalizeEmail(request.Email);
        if (email is null || email.Length > Account.MaxEmailLength)
        {
            return 0;
        }

        if (!_limiter.TryAcquire(ForgotPasswordEmailLimiter.KeyFor($"participant:{exerciseId:N}", email)))
        {
            return 0;
        }

        if (!_mailer.IsConfigured)
        {
            if (_logger.IsEnabled(LogLevel.Information))
            {
                var emailHandle = ForgotPasswordEmailLimiter.LogHandle(email);
                LogNoMailer(emailHandle);
            }
            return 0;
        }

        if (!_urls.TryGetParticipantBase(exerciseId, out var baseUrl))
        {
            return 0;
        }

        var facts = await _factsReader.GetAsync(exerciseId, cancellationToken);
        if (facts is null)
        {
            return 0;
        }

        // The central filter confines the accounts to the resolved exercise; the exercise join (bounded by that exercise's
        // own organization) carries the Password sign-in-method bit, so an exercise that does not allow passwords matches
        // no account at all.
        var accounts = await (
            from account in _dbContext.Accounts.AsNoTracking()
            join exercise in _dbContext.Exercises.AsNoTracking().InOrganization(facts.OrganizationId) on account.ExerciseId equals exercise.Id
            where account.ExerciseId == exerciseId
                && account.Email == email
                && account.DisabledAt == null
                && (exercise.SignInMethods & ExerciseSignInMethods.Password) == ExerciseSignInMethods.Password
            orderby account.CreatedAt, account.Id
            select new { account.Id, account.Email, account.Username })
            .Take(OrgStaffLoginService.MaxCandidates)
            .ToListAsync(cancellationToken);
        if (accounts.Count == 0)
        {
            return 0;
        }

        var now = _timeProvider.GetUtcNow();
        var time = EasyLoginEventTime.For(exerciseId, facts, _exerciseClock, now);
        var links = new List<CredentialMailLink>(accounts.Count);

        await using (var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken))
        {
            foreach (var account in accounts)
            {
                var issued = await _tokens.StageIssueAsync(
                    CredentialTokenPurposes.Reset,
                    CredentialSubject.ForAccount(account.Id),
                    facts.OrganizationId,
                    issuedByPersonId: null,
                    now,
                    deliverToEmail: account.Email,
                    cancellationToken);

                _dbContext.TelemetryEvents.Add(ParticipantCredentialTelemetry.ResetRequested(exerciseId, account.Id, time));
                links.Add(new CredentialMailLink(account.Username, BuildResetUrl(baseUrl, issued.RawToken)));
            }

            await _dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }

        try
        {
            await _mailer.SendCredentialLinkAsync(
                new CredentialMail
                {
                    Purpose = CredentialTokenPurposes.Reset,
                    Template = CredentialMailTemplate.PasswordReset,
                    ParticipantWorld = true, // #895: no product name, no Pulse support footer (the fiction).
                    RecipientAddress = email,
                    Link = links[0].Link,
                    Links = links,
                },
                cancellationToken);
        }
        // Only the request's own cancellation escapes: a provider timeout is an OperationCanceledException too, and a
        // 500 that only a known email can reach would be an enumeration oracle.
        catch (Exception exception) when (!cancellationToken.IsCancellationRequested)
        {
            LogMailerFailed(exception.GetType().Name);
        }

        return links.Count;
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Information,
        Message = "Participant forgot-password request for email handle {EmailHandle}: email is not configured on this host, so no reset link was issued.")]
    private partial void LogNoMailer(string emailHandle);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Warning,
        Message = "The participant forgot-password email failed after its reset links were issued ({ExceptionType}).")]
    private partial void LogMailerFailed(string exceptionType);
}
