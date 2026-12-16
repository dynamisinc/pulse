namespace Pulse.WebApi.Features.Identity.Credentials;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Providers;
using Pulse.WebApi.Features.Identity.Staff;

/// <summary>
/// The staff "forgot password" request (identity-auth-roles/21 AC "Forgot", ADMIN-IDENTITY-MODEL §3.3; decisions 6 and 9):
/// <c>POST /api/auth/password/forgot {email, orgSlug?}</c>. Whatever happens, the caller learns nothing: the endpoint
/// answers 202 with an empty body, after the same wall-clock floor, for every JSON body.
/// </summary>
/// <remarks>
/// <para>
/// <b>When something is sent.</b> Only when (1) the email is email-shaped, (2) the per-email limiter
/// (<see cref="ForgotPasswordEmailLimiter"/>) admits it, (3) <see cref="IPulseMailer.IsConfigured"/> (decision 6: with no
/// mailer NO token is issued, because issuing one voids an admin-copied reset link and anyone could trigger it), and
/// (4) a frontend base URL is configured. The candidates are then the ENABLED, not-deleted people with that email who
/// hold a staff facet, capped at <see cref="OrgStaffLoginService.MaxCandidates"/>, and only in the slug's organization
/// when a slug is given (an unknown slug matches nobody). Each gets a self-delivered <c>reset</c> token (null issuer, to
/// the person's OWN email: <see cref="CredentialTokenService.StageIssueAsync"/>'s null-issuer rule) and an
/// <see cref="OrgAuditEvent"/> <see cref="ForgotRequestedKind"/> in its organization, in ONE transaction; then ONE email
/// lists one link per organization, labelled with its name.
/// </para>
/// <para>
/// <b>No person lock.</b> Issuing takes none, exactly like <see cref="AdminPasswordResetService"/>: the token only lets
/// its holder REACH the reset, which takes the person lock and re-checks everything.
/// </para>
/// <para>
/// <b>Never logged:</b> the email, the token or the link. The no-mailer case writes one structured line carrying a
/// 12-character hash handle of the email (<see cref="ForgotPasswordEmailLimiter.LogHandle"/>).
/// </para>
/// </remarks>
public sealed partial class StaffForgotPasswordService
{
    /// <summary>The org-audit kind of a forgot-password request that issued a token in that organization.</summary>
    public const string ForgotRequestedKind = "org.credential.forgot-requested";

    /// <summary>The per-email limiter scope of this route.</summary>
    public const string LimiterScope = "staff";

    private readonly PulseDbContext _dbContext;
    private readonly CredentialTokenService _tokens;
    private readonly JoinUrlBuilder _urls;
    private readonly IPulseMailer _mailer;
    private readonly ForgotPasswordEmailLimiter _limiter;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<StaffForgotPasswordService> _logger;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The request-scoped persistence context (one unit of work).</param>
    /// <param name="tokens">The credential-token lifecycle.</param>
    /// <param name="urls">The validated <c>Authentication:FrontendBaseUrl</c>.</param>
    /// <param name="mailer">The credential mailer.</param>
    /// <param name="limiter">The in-memory per-email limiter.</param>
    /// <param name="timeProvider">The server wall clock.</param>
    /// <param name="logger">Structured log (hash handles and outcomes only).</param>
    public StaffForgotPasswordService(
        PulseDbContext dbContext,
        CredentialTokenService tokens,
        JoinUrlBuilder urls,
        IPulseMailer mailer,
        ForgotPasswordEmailLimiter limiter,
        TimeProvider timeProvider,
        ILogger<StaffForgotPasswordService>? logger = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(tokens);
        ArgumentNullException.ThrowIfNull(urls);
        ArgumentNullException.ThrowIfNull(mailer);
        ArgumentNullException.ThrowIfNull(limiter);
        ArgumentNullException.ThrowIfNull(timeProvider);

        _dbContext = dbContext;
        _tokens = tokens;
        _urls = urls;
        _mailer = mailer;
        _limiter = limiter;
        _timeProvider = timeProvider;
        _logger = logger ?? NullLogger<StaffForgotPasswordService>.Instance;
    }

    /// <summary>Handles one request. Returns how many reset links were emailed (0 in every "nothing sent" case).</summary>
    /// <param name="request">The lenient request body.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The number of links sent; the endpoint answers 202 regardless.</returns>
    public async Task<int> RequestAsync(ForgotPasswordRequest request, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        var email = PulsePasswordIdentityProvider.NormalizeEmail(request.Email);
        if (email is null)
        {
            return 0;
        }

        var slug = request.OrgSlug?.Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(slug))
        {
            slug = null;
        }
        else if (slug.Length > Organization.MaxSlugLength)
        {
            return 0;
        }

        // Keyed per org slug as well, so requests naming a wrong slug cannot spend the budget of the person's real one.
        var limiterScope = slug is null ? LimiterScope : $"{LimiterScope}:{slug}";
        if (!_limiter.TryAcquire(ForgotPasswordEmailLimiter.KeyFor(limiterScope, email)))
        {
            return 0;
        }

        if (!_mailer.IsConfigured)
        {
            // Decision 6: no mailer, no token (a token would void an admin-copied link, and no one would receive it).
            if (_logger.IsEnabled(LogLevel.Information))
            {
                var emailHandle = ForgotPasswordEmailLimiter.LogHandle(email);
                LogNoMailer(emailHandle);
            }
            return 0;
        }

        if (!_urls.TryGetBase(out var baseUrl))
        {
            return 0;
        }

        var candidates = await FindCandidatesAsync(email, slug, cancellationToken);
        if (candidates.Count == 0)
        {
            return 0;
        }

        var now = _timeProvider.GetUtcNow();
        var links = new List<CredentialMailLink>(candidates.Count);

        // One transaction: every voiding statement, every new token and every audit record commit or roll back together.
        await using (var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken))
        {
            foreach (var candidate in candidates)
            {
                var issued = await _tokens.StageIssueAsync(
                    CredentialTokenPurposes.Reset,
                    CredentialSubject.ForPerson(candidate.PersonId),
                    candidate.OrganizationId,
                    issuedByPersonId: null,
                    now,
                    deliverToEmail: candidate.Email,
                    cancellationToken);

                _dbContext.OrgAuditEvents.Add(new OrgAuditEvent
                {
                    Id = Guid.NewGuid(),
                    OrganizationId = candidate.OrganizationId,
                    Kind = ForgotRequestedKind,
                    Outcome = PasswordResetService.SuccessOutcome,
                    ActorPersonId = null,
                    SubjectPersonId = candidate.PersonId,
                    ExerciseId = null,
                    Payload = "{\"purpose\":\"reset\",\"via\":\"forgot\"}",
                    OccurredAt = now,
                });

                links.Add(new CredentialMailLink(candidate.OrganizationName, AdminPasswordResetService.BuildResetUrl(baseUrl, issued.RawToken)));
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
            // The tokens are committed; the person can ask again (within the per-email budget). The type only: a provider
            // message could echo the recipient or the link.
            LogMailerFailed(exception.GetType().Name);
        }

        return links.Count;
    }

    /// <summary>
    /// The enabled, not-deleted people with <paramref name="email"/> who hold a staff facet, capped, each with its
    /// organization's name. With a slug, only that organization; an unknown slug matches nobody.
    /// </summary>
    private async Task<List<Candidate>> FindCandidatesAsync(string email, string? slug, CancellationToken cancellationToken)
    {
        List<Person> people;
        Dictionary<Guid, string> organizationNames;
        if (slug is not null)
        {
            // org-scope-exempt(ResolutionRoot): this read IS the resolution of the URL slug to its tenant (one row by its
            // unique slug), exactly the org sign-in's slug read, before any tenant is known; nothing about it is disclosed.
            var organization = await _dbContext.Organizations
                .AsNoTracking()
                .Where(o => o.Slug == slug)
                .Select(o => new { o.Id, o.Name })
                .FirstOrDefaultAsync(cancellationToken);
            if (organization is null)
            {
                return [];
            }

            people = await _dbContext.People
                .AsNoTracking()
                .InOrganization(organization.Id)
                .Where(p => p.Email == email && p.DisabledAt == null && p.DeletedAt == null)
                .Take(1)
                .ToListAsync(cancellationToken);
            organizationNames = new Dictionary<Guid, string> { [organization.Id] = organization.Name };
        }
        else
        {
            // org-scope-exempt(ResolutionRoot): a slugless forgot-password IS the resolution of which organizations this
            // email belongs to, before any tenant is known (the org sign-in's email-first read). Capped, and nothing is
            // disclosed to the caller: the links go only to the address itself.
            people = await _dbContext.People
                .AsNoTracking()
                .Where(p => p.Email == email && p.DisabledAt == null && p.DeletedAt == null)
                .OrderBy(p => p.CreatedAt)
                .ThenBy(p => p.Id)
                .Take(OrgStaffLoginService.MaxCandidates)
                .ToListAsync(cancellationToken);

            var organizationIds = people.Select(p => p.OrganizationId).Distinct().ToList();
            if (organizationIds.Count == 0)
            {
                return [];
            }

            // org-scope-exempt(TenantRoot): the names of ONLY the (at most five) organizations the matched people belong
            // to, by those known ids — never an enumeration — for the labels of an email sent to that same address.
            organizationNames = await _dbContext.Organizations
                .AsNoTracking()
                .Where(o => organizationIds.Contains(o.Id))
                .ToDictionaryAsync(o => o.Id, o => o.Name, cancellationToken);
        }

        var candidates = new List<Candidate>(people.Count);
        foreach (var person in people)
        {
            // A staff facet in the person's OWN organization (the shared key): the org sign-in can only ever sign in a
            // person who has one, so a reset link for anyone else would set a password nobody can use.
            var hasFacet = await _dbContext.StaffUsers
                .AsNoTracking()
                .InOrganization(person.OrganizationId)
                .AnyAsync(u => u.Id == person.Id, cancellationToken);
            if (hasFacet && person.Email is { Length: > 0 } ownEmail && organizationNames.TryGetValue(person.OrganizationId, out var name))
            {
                candidates.Add(new Candidate(person.Id, person.OrganizationId, ownEmail, name));
            }
        }

        return candidates;
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Information,
        Message = "Forgot-password request for email handle {EmailHandle}: email is not configured on this host, so no reset link was issued.")]
    private partial void LogNoMailer(string emailHandle);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Warning,
        Message = "The forgot-password email failed after its reset links were issued ({ExceptionType}).")]
    private partial void LogMailerFailed(string exceptionType);

    private sealed record Candidate(Guid PersonId, Guid OrganizationId, string Email, string OrganizationName);
}
