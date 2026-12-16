namespace Pulse.WebApi.Features.Ops.Organizations;

using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Credentials;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.LinkEmail;
using Pulse.WebApi.Features.Ops.Bootstrap;
using Pulse.WebApi.Features.Org.PeopleDirectory;

/// <summary>
/// Platform provisioning of a customer organization (identity-auth-roles/20 "Org admin platform provisioning", #575b;
/// ADMIN-IDENTITY-MODEL §7.6): <c>POST /api/ops/organizations {name, adminEmail, adminDisplayName?}</c>, gated by the
/// bootstrap secret. In ONE transaction it creates the <see cref="Organization"/> with a collision-safe slug
/// (<see cref="OrganizationSlugAllocator"/>, #602 L-5), its first org-admin <see cref="Person"/> (<c>OrgRole =
/// orgAdmin</c>, no password) WITH the shared-key <see cref="StaffUser"/> facet (the org sign-in mints only for a person
/// with a facet), and a 7-day single-use <c>invite</c> token. While no mailer is configured the invite link is returned
/// ONCE to the ops caller (copy-link); once one is, it is emailed to the admin's address only (CR-001, below).
/// Once the admin sets a password they sign in to the empty organization (an org-scope session needs no exercise).
/// </summary>
/// <remarks>
/// <para>
/// <b>Secret-gated, fail closed.</b> The <c>X-Bootstrap-Secret</c> is checked by <see cref="BootstrapSecretGate"/> before
/// the body is even validated, so a wrong or unconfigured secret is a bare 404 that discloses nothing. Unlike
/// <c>bootstrap-exercise</c> this is the production path for onboarding a customer (§7.6: "the only thing Dynamis does").
/// </para>
/// <para>
/// <b>The null issuer.</b> No person issues this invite (ops is not a Person), so the token carries
/// <c>IssuedByPersonId = null</c>. It is staged with <c>deliverToEmail</c> = the admin's address, after the person is
/// saved, and handed to <see cref="IPulseMailer"/> for that address. That is NOT the whole story while email is off: the
/// link is also returned to the ops caller (next paragraph), which is the one recorded exception to the null-issuer rule
/// (<see cref="CredentialTokenService.StageIssueAsync"/>). The redemption's W5 check skips a null issuer
/// (<see cref="PasswordResetService"/>); W5 guards against a PEER admin holding a link, and the ops caller is no peer.
/// </para>
/// <para>
/// <b>The CR-001 exception (accepted by Tom, 2026-11-20).</b> While this host has NO mailer
/// (<see cref="IPulseMailer.IsConfigured"/> false — every environment today), the link is returned in the 201 to the ops
/// caller for copy-link delivery, so whoever holds the bootstrap secret can set the first admin's password of each NEW
/// organization. That is the §7.6 design: the secret holder is the Dynamis operator provisioning the tenant, who could
/// equally create the org with an address they control, and it reaches only a tenant this very call created. Once a
/// mailer IS configured, the link goes to the admin's own address by email only and the 201's <c>inviteUrl</c> is
/// <c>null</c>.
/// </para>
/// <para>
/// <b>Audit.</b> Two <see cref="OrgAuditEvent"/>s in the new organization, in the same unit of work:
/// <see cref="OrganizationCreatedKind"/> and <see cref="OrgInviteService.InviteIssuedKind"/> (no actor: ops). Neither
/// carries the token or the link.
/// </para>
/// </remarks>
public sealed partial class OpsOrganizationService
{
    /// <summary>The org-audit kind of a provisioned organization.</summary>
    public const string OrganizationCreatedKind = "org.organization.created";

    /// <summary>The 400 error code for a missing or over-long organization name.</summary>
    public const string InvalidNameError = "invalid-name";

    /// <summary>The 400 error code for a missing or malformed admin email.</summary>
    public const string InvalidAdminEmailError = "invalid-admin-email";

    /// <summary>The 400 error code for an over-long admin display name.</summary>
    public const string InvalidAdminDisplayNameError = "invalid-admin-display-name";

    /// <summary>The 409 error code when an organization with that name already exists (or a concurrent create won).</summary>
    public const string OrganizationExistsError = "organization-exists";

    /// <summary>
    /// The prefix of a Pulse-local staff subject (<c>pulse|{personId:N}</c>), which every Pulse-created staff facet carries.
    /// Any other subject is an IdP (Dynamis allowlist) identity (#862).
    /// </summary>
    public const string PulseLocalSubjectPrefix = "pulse|";

    /// <summary>The most characters an organization name may have (the <c>Organizations.Name</c> column bound).</summary>
    public const int MaxNameLength = 200;

    private const int UniqueIndexViolation = 2601;
    private const int UniqueConstraintViolation = 2627;

    private readonly PulseDbContext _dbContext;
    private readonly CredentialTokenService _tokens;
    private readonly JoinUrlBuilder _urls;
    private readonly IPulseMailer _mailer;
    private readonly TimeProvider _timeProvider;
    private readonly BootstrapOptions _options;
    private readonly ILogger<OpsOrganizationService> _logger;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The request-scoped persistence context (one unit of work).</param>
    /// <param name="tokens">The credential-token lifecycle.</param>
    /// <param name="urls">The validated <c>Authentication:FrontendBaseUrl</c>.</param>
    /// <param name="mailer">The credential mailer (a no-op unless email is configured).</param>
    /// <param name="timeProvider">The server wall clock.</param>
    /// <param name="options">The bootstrap secret (the same <c>Authentication:Bootstrap:Secret</c> the other ops routes use).</param>
    /// <param name="logger">Logs a mailer failure after the commit (the purpose only — never the link or recipient).</param>
    public OpsOrganizationService(
        PulseDbContext dbContext,
        CredentialTokenService tokens,
        JoinUrlBuilder urls,
        IPulseMailer mailer,
        TimeProvider timeProvider,
        IOptions<BootstrapOptions> options,
        ILogger<OpsOrganizationService>? logger = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(tokens);
        ArgumentNullException.ThrowIfNull(urls);
        ArgumentNullException.ThrowIfNull(mailer);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(options);

        _dbContext = dbContext;
        _tokens = tokens;
        _urls = urls;
        _mailer = mailer;
        _timeProvider = timeProvider;
        _options = options.Value ?? new BootstrapOptions();
        _logger = logger ?? NullLogger<OpsOrganizationService>.Instance;
    }

    /// <summary>Provisions the organization, its first org admin and their invite.</summary>
    /// <param name="request">The request body (may be <c>null</c>).</param>
    /// <param name="presentedSecret">The <c>X-Bootstrap-Secret</c> header (never logged).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to a status.</returns>
    public async Task<OpsOrganizationResult> CreateAsync(
        CreateOrganizationRequest? request,
        string? presentedSecret,
        CancellationToken cancellationToken = default)
    {
        if (!BootstrapSecretGate.IsAuthorized(_options.Secret, presentedSecret))
        {
            return OpsOrganizationResult.Rejected();
        }

        var name = request?.Name?.Trim();
        if (string.IsNullOrEmpty(name) || name.Length > MaxNameLength)
        {
            return OpsOrganizationResult.Invalid(InvalidNameError);
        }

        var email = OrgInviteService.NormalizeEmail(request?.AdminEmail);
        if (email is null)
        {
            return OpsOrganizationResult.Invalid(InvalidAdminEmailError);
        }

        var displayName = request?.AdminDisplayName?.Trim();
        if (string.IsNullOrEmpty(displayName))
        {
            // The address's local part until the admin's name is edited (never empty: NormalizeEmail requires text before '@').
            displayName = email[..email.IndexOf('@', StringComparison.Ordinal)];
        }
        else if (displayName.Length > Person.MaxDisplayNameLength)
        {
            return OpsOrganizationResult.Invalid(InvalidAdminDisplayNameError);
        }

        if (!_urls.TryGetBase(out var baseUrl))
        {
            return OpsOrganizationResult.Unavailable();
        }

        var now = _timeProvider.GetUtcNow();
        var organizationId = Guid.NewGuid();
        var adminId = Guid.NewGuid();
        string slug;
        IssuedCredentialToken issued;
        try
        {
            await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);

            slug = await OrganizationSlugAllocator.UniqueAsync(_dbContext, name, cancellationToken);
            _dbContext.Organizations.Add(new Organization { Id = organizationId, Name = name, Slug = slug, CreatedAt = now });

            var admin = new Person
            {
                Id = adminId,
                OrganizationId = organizationId,
                Email = email,
                DisplayName = displayName,
                OrgRole = Person.OrgAdminRole,
                CreatedAt = now,
            };
            _dbContext.People.Add(admin);

            // The org sign-in mints only for a person with a staff facet (shared key), so it is created here, exactly as an
            // org-admin grant creates it (OrgPeopleService.EnsureStaffFacetAsync). Its subject is Pulse-local: the Dynamis
            // allowlist can never authenticate as this person.
            _dbContext.StaffUsers.Add(new StaffUser
            {
                Id = adminId,
                OrganizationId = organizationId,
                ExternalSubject = $"pulse|{adminId:N}",
                DisplayName = displayName,
                CreatedAt = now,
            });

            _dbContext.OrgAuditEvents.Add(Audit(organizationId, OrganizationCreatedKind, adminId, now, "{\"via\":\"ops\"}"));

            // Saved first (inside the transaction) so the null-issuer rule checks the delivery target against the STORED
            // admin row.
            await _dbContext.SaveChangesAsync(cancellationToken);

            issued = await _tokens.StageIssueAsync(
                CredentialTokenPurposes.Invite,
                CredentialSubject.ForPerson(adminId),
                organizationId,
                issuedByPersonId: null,
                now,
                deliverToEmail: email,
                cancellationToken: cancellationToken);

            _dbContext.OrgAuditEvents.Add(Audit(
                organizationId, OrgInviteService.InviteIssuedKind, adminId, now, "{\"actorRole\":\"ops\",\"created\":true}"));

            await _dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }
        catch (DbUpdateException exception) when (IsUniqueViolation(exception))
        {
            // The unique organization name (or a concurrent create that took the same free slug between the probe and the
            // insert). Nothing was written: the transaction rolled back.
            _dbContext.ChangeTracker.Clear();
            return OpsOrganizationResult.Conflict(OrganizationExistsError);
        }

        var inviteUrl = OrgInviteService.BuildInviteUrl(baseUrl, issued.RawToken);

        // CR-001 (Tom, 2026-11-20): the link is handed to the ops caller ONLY while this host has no mailer. Once a mailer is
        // configured the link goes to the admin's own address by email only, and the 201 carries none — even if that send
        // fails (the operator then needs a re-issue, never a copy of the link).
        var mailerConfigured = _mailer.IsConfigured;
        var emailed = mailerConfigured && await TrySendAsync(email, inviteUrl, name, cancellationToken);

        return OpsOrganizationResult.Created(new CreatedOrganizationDto
        {
            Name = name,
            Slug = slug,
            AdminPersonId = adminId.ToString(),
            InviteUrl = mailerConfigured ? null : inviteUrl,
            Emailed = emailed,
        });
    }

    /// <summary>
    /// Re-issues the first-admin invite of an already-provisioned organization (#847):
    /// <c>POST /api/ops/organizations/{slug}/admin-invite {adminEmail}</c>, gated by the bootstrap secret. Covers an invite
    /// that EXPIRED unused and one that was never delivered (a mailer configured, the send failed). A null-issuer invite
    /// for that organization's named org admin is staged, which voids the earlier one, and the CR-001 link rule of
    /// <see cref="CreateAsync"/> applies unchanged: the link is returned ONLY while no mailer is configured.
    /// </summary>
    /// <remarks>
    /// <para>
    /// <b>Fail closed, disclose nothing.</b> A wrong or unconfigured secret, an unknown slug, and an email that is not an
    /// org admin of THAT organization are all the same bare 404. The organization id never reaches the wire.
    /// </para>
    /// <para>
    /// <b>Only a not-yet-credentialed admin.</b> An admin who already has a Pulse password, or who signs in through the
    /// Dynamis allowlist (a linked staff facet whose subject is anything but its own <c>pulse|{personId:N}</c>), is refused
    /// (<c>409 already-active</c>): an invite would let the ops caller, who holds the link while email is off, set the
    /// password of an account already in use. A disabled admin is refused (<c>409 person-disabled</c>), a link they could
    /// never redeem.
    /// </para>
    /// <para>
    /// <b>Audit.</b> One <see cref="OrgInviteService.InviteIssuedKind"/> event in that organization (no actor: ops), in the
    /// same unit of work as the token and the voiding. It never carries the token or the link.
    /// </para>
    /// </remarks>
    /// <param name="slug">The organization's slug (the route value).</param>
    /// <param name="request">The request body (may be <c>null</c>).</param>
    /// <param name="presentedSecret">The <c>X-Bootstrap-Secret</c> header (never logged).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to a status.</returns>
    public async Task<OpsOrganizationResult> ReissueAdminInviteAsync(
        string? slug,
        ReissueAdminInviteRequest? request,
        string? presentedSecret,
        CancellationToken cancellationToken = default)
    {
        if (!BootstrapSecretGate.IsAuthorized(_options.Secret, presentedSecret))
        {
            return OpsOrganizationResult.Rejected();
        }

        var email = OrgInviteService.NormalizeEmail(request?.AdminEmail);
        if (email is null)
        {
            return OpsOrganizationResult.Invalid(InvalidAdminEmailError);
        }

        var trimmedSlug = slug?.Trim();
        if (string.IsNullOrEmpty(trimmedSlug) || trimmedSlug.Length > Organization.MaxSlugLength)
        {
            return OpsOrganizationResult.NotFound();
        }

        if (!_urls.TryGetBase(out var baseUrl))
        {
            return OpsOrganizationResult.Unavailable();
        }

        var now = _timeProvider.GetUtcNow();
        Guid adminId;
        string storedSlug;
        string organizationName;
        IssuedCredentialToken issued;
        await using (var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken))
        {
            // org-scope-exempt(ResolutionRoot): this read IS the resolution — the route slug to its tenant, before any
            // tenant is known (the org sign-in's slug read). One row by its unique slug; only its id, slug and name (the
            // invite email's, #895) are used, and the id never leaves the server.
            var organization = await _dbContext.Organizations
                .AsNoTracking()
                .Where(o => o.Slug == trimmedSlug)
                .Select(o => new { o.Id, o.Slug, o.Name })
                .FirstOrDefaultAsync(cancellationToken);
            if (organization is null)
            {
                await transaction.RollbackAsync(cancellationToken);
                return OpsOrganizationResult.NotFound();
            }

            // Serialize concurrent re-issues for this admin: a second one waits here and its void statement then sees the
            // first one's committed token, so there is never more than one live invite. (By email: the id is not known
            // yet. The same no-op SET PasswordHash = PasswordHash as PersonSessionLock.)
            await _dbContext.People
                .InOrganization(organization.Id)
                .Where(p => p.Email == email && p.OrgRole == Person.OrgAdminRole)
                .ExecuteUpdateAsync(setters => setters.SetProperty(p => p.PasswordHash, p => p.PasswordHash), cancellationToken);

            // Bounded by the slug's own organization: the same address in another customer is a different person.
            var admin = await _dbContext.People
                .AsNoTracking()
                .InOrganization(organization.Id)
                .Where(p => p.Email == email && p.OrgRole == Person.OrgAdminRole)
                .Select(p => new { p.Id, p.DisabledAt, HasPassword = p.PasswordHash != null && p.PasswordHash != "" })
                .FirstOrDefaultAsync(cancellationToken);
            if (admin is null)
            {
                await transaction.RollbackAsync(cancellationToken);
                return OpsOrganizationResult.NotFound();
            }

            // #862 (Sonnet 2, F5): an admin who signs in through the Dynamis allowlist is just as active as one with a Pulse
            // password: redeeming an invite would give them a Pulse password set by whoever holds the link. FAIL CLOSED:
            // the re-issue is allowed only when the person has no staff facet, or every facet linked to them is the
            // Pulse-local one this service (and every other Pulse grant) creates, "pulse|{personId:N}". Any other subject,
            // including a "pulse|" subject that names a different id, refuses.
            // The link column: a facet is linked to its person by the SHARED KEY (StaffUser.Id is the foreign key to
            // Person.Id, PulseDbContext HasForeignKey<StaffUser>(e => e.Id)); there is no separate PersonId column, so a
            // person has at most one facet and a facet with another id is another person's. It is read in the person's own
            // organization, where every org sign-in reads it too.
            var ownLocalSubject = $"{PulseLocalSubjectPrefix}{admin.Id:N}";
            var signsInViaAllowlist = await _dbContext.StaffUsers
                .AsNoTracking()
                .InOrganization(organization.Id)
                .AnyAsync(u => u.Id == admin.Id && u.ExternalSubject != ownLocalSubject, cancellationToken);

            var refusal = admin.DisabledAt is not null
                ? OrgInviteService.PersonDisabledError
                : admin.HasPassword || signsInViaAllowlist ? OrgInviteService.AlreadyActiveError : null;
            if (refusal is not null)
            {
                await transaction.RollbackAsync(cancellationToken);
                return OpsOrganizationResult.Conflict(refusal);
            }

            // The null issuer (ops is not a Person), delivered to the admin's OWN stored address — the same rule the
            // first invite was issued under. Voids the earlier invite of this admin.
            issued = await _tokens.StageIssueAsync(
                CredentialTokenPurposes.Invite,
                CredentialSubject.ForPerson(admin.Id),
                organization.Id,
                issuedByPersonId: null,
                now,
                deliverToEmail: email,
                cancellationToken: cancellationToken);

            _dbContext.OrgAuditEvents.Add(Audit(
                organization.Id, OrgInviteService.InviteIssuedKind, admin.Id, now, "{\"actorRole\":\"ops\",\"created\":false}"));

            await _dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);

            adminId = admin.Id;
            storedSlug = organization.Slug;
            organizationName = organization.Name;
        }

        var inviteUrl = OrgInviteService.BuildInviteUrl(baseUrl, issued.RawToken);

        // CR-001, exactly as CreateAsync: the link goes to the ops caller ONLY while this host has no mailer.
        var mailerConfigured = _mailer.IsConfigured;
        var emailed = mailerConfigured && await TrySendAsync(email, inviteUrl, organizationName, cancellationToken);

        return OpsOrganizationResult.Reissued(new ReissuedAdminInviteDto
        {
            Slug = storedSlug,
            AdminPersonId = adminId.ToString(),
            InviteUrl = mailerConfigured ? null : inviteUrl,
            Emailed = emailed,
        });
    }

    private static OrgAuditEvent Audit(Guid organizationId, string kind, Guid subject, DateTimeOffset now, string payload) => new()
    {
        Id = Guid.NewGuid(),
        OrganizationId = organizationId,
        Kind = kind,
        Outcome = PasswordResetService.SuccessOutcome,
        ActorPersonId = null,
        SubjectPersonId = subject,
        ExerciseId = null,
        Payload = payload,
        OccurredAt = now,
    };

    private static bool IsUniqueViolation(DbUpdateException exception) =>
        exception.InnerException is SqlException { Number: UniqueIndexViolation or UniqueConstraintViolation };

    private async Task<bool> TrySendAsync(string email, string inviteUrl, string organizationName, CancellationToken cancellationToken)
    {
        if (!_mailer.IsConfigured)
        {
            return false;
        }

        try
        {
            var outcome = await _mailer.SendCredentialLinkAsync(
                new CredentialMail
                {
                    Purpose = CredentialTokenPurposes.Invite,
                    Template = CredentialMailTemplate.FirstAdminInvite,
                    OrganizationName = organizationName,
                    RecipientAddress = email,
                    Link = inviteUrl,
                },
                cancellationToken);
            if (outcome != LinkMailSendOutcome.Sent)
            {
                LogMailerNotSent(CredentialTokenPurposes.Invite, outcome.ToString());
            }

            return outcome == LinkMailSendOutcome.Sent;
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            LogMailerFailed(CredentialTokenPurposes.Invite, exception.GetType().Name);
            return false;
        }
    }

    // The exception TYPE only: a provider message could echo the recipient or the link.
    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Warning,
        Message = "Credential email failed after the first-admin invite was issued (purpose {Purpose}, {ExceptionType}); the link was NOT returned (a mailer is configured, so it goes by email only); re-issue is required (#847).")]
    private partial void LogMailerFailed(string purpose, string exceptionType);

    // The provider OUTCOME only (the IPulseMailer contract reports a provider failure this way, without throwing).
    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Warning,
        Message = "Credential email not confirmed as sent after the first-admin invite was issued (purpose {Purpose}, outcome {Outcome}); the link was NOT returned (a mailer is configured, so it goes by email only); re-issue is required (#847).")]
    private partial void LogMailerNotSent(string purpose, string outcome);
}
