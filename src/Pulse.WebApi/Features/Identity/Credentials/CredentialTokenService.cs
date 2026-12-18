namespace Pulse.WebApi.Features.Identity.Credentials;

using System.Buffers.Text;
using System.Security.Cryptography;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Sessions;

/// <summary>
/// The lifecycle of single-use invite and reset tokens (identity-auth-roles/21, ADMIN-IDENTITY-MODEL §3.3): issue
/// (returning the raw token ONCE, storing only its SHA-256), find a redeemable token with a uniform failure, claim it
/// exactly once, and void every outstanding token of an identity whose credential changed.
/// </summary>
/// <remarks>
/// <para>
/// <b>The token.</b> 32 bytes from the OS CSPRNG, base64url-encoded (43 URL-safe characters, no padding). Stored as the
/// upper-case hex SHA-256 (<see cref="SessionTokens.Hash"/>, the same primitive sessions and the org choice use); the
/// raw value exists only in the issue result and is never persisted or logged.
/// </para>
/// <para>
/// <b>Lifetimes</b>: <see cref="ResetLifetime"/> and <see cref="InviteLifetime"/>. <b>Issuing voids</b> the identity's
/// earlier unused tokens of the SAME purpose (a reset leaves an outstanding invite alone, and vice versa) — the
/// credential-change invalidation (<see cref="StageCredentialChangeInvalidationAsync"/>) is what voids both.
/// </para>
/// <para>
/// <b>Uniform failure.</b> <see cref="FindRedeemableAsync"/> answers <c>null</c> for a missing, malformed, unknown,
/// expired, used or voided token alike, and <see cref="TryClaimAsync"/> is ONE conditional statement
/// (<c>UsedAt IS NULL AND ExpiresAt &gt; now</c>), so two concurrent redemptions of one token cannot both win.
/// </para>
/// <para>
/// <b>Tenant.</b> <see cref="CredentialToken"/> is an org-owned RESOLUTION ROOT: the by-hash lookup is the one
/// unbounded read (it is how the tenant is discovered); every other read here is
/// <see cref="OrganizationScope.InOrganization{TEntity}"/>-bounded.
/// </para>
/// </remarks>
public sealed class CredentialTokenService
{
    /// <summary>How long a reset token may be redeemed (§3.3).</summary>
    public static readonly TimeSpan ResetLifetime = TimeSpan.FromMinutes(60);

    /// <summary>How long an invite token may be redeemed (§3.3).</summary>
    public static readonly TimeSpan InviteLifetime = TimeSpan.FromDays(7);

    /// <summary>The number of random bytes in a raw token.</summary>
    public const int TokenByteLength = 32;

    /// <summary>The longest raw token accepted for a lookup (an issued one is 43 characters).</summary>
    public const int MaxRawTokenLength = 256;

    private readonly PulseDbContext _dbContext;
    private readonly TimeProvider _timeProvider;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The request-scoped persistence context (the caller's unit of work).</param>
    /// <param name="timeProvider">The server wall clock.</param>
    public CredentialTokenService(PulseDbContext dbContext, TimeProvider timeProvider)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(timeProvider);

        _dbContext = dbContext;
        _timeProvider = timeProvider;
    }

    /// <summary>The lifetime of a token of <paramref name="purpose"/>.</summary>
    /// <param name="purpose">A <see cref="CredentialTokenPurposes"/> value.</param>
    /// <returns>The lifetime.</returns>
    public static TimeSpan LifetimeFor(string purpose) => purpose switch
    {
        CredentialTokenPurposes.Reset => ResetLifetime,
        CredentialTokenPurposes.Invite => InviteLifetime,
        _ => throw new ArgumentOutOfRangeException(nameof(purpose), purpose, "Not a credential-token purpose."),
    };

    /// <summary>
    /// STAGES (does not save) a new token of <paramref name="purpose"/> for one identity, and voids that identity's
    /// earlier unused tokens of the same purpose. The voiding is ONE conditional statement executed immediately
    /// (<c>UPDATE … SET UsedAt = now WHERE UsedAt IS NULL …</c>, Gate-1 S-002), so run this inside the caller's
    /// transaction: the voiding, the new token and the caller's audit record then commit or roll back as one.
    /// </summary>
    /// <param name="purpose">Invite or reset.</param>
    /// <param name="subject">The person or the one-off account the token sets a password for.</param>
    /// <param name="organizationId">The subject's own organization (server-resolved, never a client value).</param>
    /// <param name="issuedByPersonId">The issuing person (an admin), or <c>null</c> for a SELF-DELIVERED token.</param>
    /// <param name="now">The single wall-clock read of the calling operation.</param>
    /// <param name="deliverToEmail">
    /// Where a null-issuer token will be sent. REQUIRED when <paramref name="issuedByPersonId"/> is <c>null</c>, and it must
    /// be the subject's OWN email (trimmed, case-insensitive); ignored for an admin-issued token.
    /// </param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The staged row and the raw token, which exists ONLY here.</returns>
    /// <remarks>
    /// <b>The null-issuer rule (orchestrator decision, #665).</b> A token with no issuer may only be created by a path that
    /// delivers it to the person THEMSELVES: the first-admin invite to the invited address (#575b) and forgot-password to the
    /// account's own address (later). Never to a third party — with ONE recorded exception (#575b CR-001, accepted by Tom on
    /// 2026-11-20): while the host has NO mailer, <c>POST /api/ops/organizations</c> also returns the first admin's invite link
    /// to the bootstrap-secret holder (the platform operator) for copy-link delivery; once a mailer is configured it goes by
    /// email only. The subject is a brand-new admin with no prior credential, of a tenant that same call created (see
    /// <c>OpsOrganizationService</c>). <see cref="PasswordResetService"/> trusts a null issuer at
    /// redemption (its W5 peer-admin check skips it), so this is where that trust is earned: #575b and forgot-password MUST
    /// pass <paramref name="deliverToEmail"/>. A violation throws <see cref="InvalidOperationException"/> rather than
    /// returning a refusal: the delivery target is chosen by server code, never by a request, so a mismatch is a programming
    /// error that must fail loudly (and roll back the caller's unit of work), not an outcome a client could provoke.
    /// </remarks>
    /// <exception cref="InvalidOperationException">A null-issuer token whose delivery target is not the subject's own email.</exception>
    public async Task<IssuedCredentialToken> StageIssueAsync(
        string purpose,
        CredentialSubject subject,
        Guid organizationId,
        Guid? issuedByPersonId,
        DateTimeOffset now,
        string? deliverToEmail = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(subject);
        if (!CredentialTokenPurposes.IsDefined(purpose))
        {
            throw new ArgumentOutOfRangeException(nameof(purpose), purpose, "Not a credential-token purpose.");
        }

        if (organizationId == Guid.Empty)
        {
            throw new ArgumentException("A credential token must belong to a resolved organization.", nameof(organizationId));
        }

        if (issuedByPersonId is null)
        {
            await EnsureSelfDeliveryAsync(subject, organizationId, deliverToEmail, cancellationToken);
        }

        return await StageCoreAsync(purpose, subject, organizationId, issuedByPersonId, now, LifetimeFor(purpose), cancellationToken);
    }

    /// <summary>
    /// STAGES (does not save) a SHORT-LIVED <c>reset</c> token for a one-off participant ACCOUNT that is handed, in the
    /// response, to the caller who has just verified AND spent that account's own temporary password in the SAME unit of
    /// work (identity-auth-roles/21 decision 8: a temporary-password sign-in mints no session, it answers this token so the
    /// participant must choose their own password). Voids the account's earlier unused reset tokens, like
    /// <see cref="StageIssueAsync"/>. Run it inside the caller's transaction.
    /// </summary>
    /// <param name="subject">The account (a person is refused: staff have no temporary password).</param>
    /// <param name="organizationId">The account's exercise's organization (server-resolved).</param>
    /// <param name="now">The single wall-clock read of the calling operation.</param>
    /// <param name="lifetime">How long the token lives: positive and no longer than <see cref="ResetLifetime"/>.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The staged row and the raw token, which exists ONLY here.</returns>
    /// <remarks>
    /// <b>The null-issuer rule's second self-delivery case.</b> The token has no issuer, and the account has no email (that
    /// is why it has a temporary password), so <see cref="StageIssueAsync"/>'s "delivered to the subject's own email" proof
    /// cannot apply. The proof here is possession: the caller presented the account's own unexpired temporary password, a
    /// secret a planner or controller handed to that participant, and the same unit of work spends it (one conditional
    /// statement), so the token goes to whoever holds the credential it replaces and to nobody else. It is never returned
    /// to staff. Only <c>ParticipantLoginService</c> calls this.
    /// </remarks>
    /// <exception cref="ArgumentException">A person subject, or a lifetime outside (0, <see cref="ResetLifetime"/>].</exception>
    public Task<IssuedCredentialToken> StageIssueToVerifiedHolderAsync(
        CredentialSubject subject,
        Guid organizationId,
        DateTimeOffset now,
        TimeSpan lifetime,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(subject);
        if (subject.AccountId is null)
        {
            throw new ArgumentException("Only a one-off participant account can be issued a token on a verified temporary password.", nameof(subject));
        }

        if (lifetime <= TimeSpan.Zero || lifetime > ResetLifetime)
        {
            throw new ArgumentException("The lifetime must be positive and no longer than a reset link's.", nameof(lifetime));
        }

        if (organizationId == Guid.Empty)
        {
            throw new ArgumentException("A credential token must belong to a resolved organization.", nameof(organizationId));
        }

        return StageCoreAsync(CredentialTokenPurposes.Reset, subject, organizationId, issuedByPersonId: null, now, lifetime, cancellationToken);
    }

    /// <summary>
    /// The redeemable token <paramref name="rawToken"/> names, read without tracking — or <c>null</c>, uniformly, when it
    /// is missing, malformed, unknown, expired, used or voided. Does NOT consume it: call <see cref="TryClaimAsync"/>.
    /// </summary>
    /// <param name="rawToken">The raw token from the request.</param>
    /// <param name="now">The single wall-clock read of the calling operation.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The token row, or <c>null</c>.</returns>
    public async Task<CredentialToken?> FindRedeemableAsync(string? rawToken, DateTimeOffset now, CancellationToken cancellationToken = default)
    {
        var trimmed = rawToken?.Trim();
        if (string.IsNullOrEmpty(trimmed) || trimmed.Length > MaxRawTokenLength)
        {
            return null;
        }

        var hash = SessionTokens.Hash(trimmed);

        // org-scope-exempt(ResolutionRoot): redeeming a token IS the resolution of whose credential it is — a pre-auth
        // lookup by the SHA-256 of a 256-bit secret, before any tenant is known. The person it names is then read only
        // inside the token's own OrganizationId (InOrganization), so nothing crosses a tenant.
        var token = await _dbContext.CredentialTokens
            .AsNoTracking()
            .FirstOrDefaultAsync(t => t.TokenHash == hash, cancellationToken);

        return token is not null && token.UsedAt is null && token.ExpiresAt > now ? token : null;
    }

    /// <summary>
    /// Consumes token <paramref name="tokenId"/> in ONE conditional statement — only while it is still unused and
    /// unexpired — so of two concurrent redemptions exactly one wins. Run it inside the caller's transaction, so the
    /// claim rolls back with the credential change if that fails.
    /// </summary>
    /// <param name="tokenId">The token found by <see cref="FindRedeemableAsync"/>.</param>
    /// <param name="organizationId">Its organization (the bound every non-lookup read carries).</param>
    /// <param name="now">The single wall-clock read of the calling operation.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns><c>true</c> when this call consumed the token.</returns>
    public async Task<bool> TryClaimAsync(Guid tokenId, Guid organizationId, DateTimeOffset now, CancellationToken cancellationToken = default)
    {
        var claimed = await _dbContext.CredentialTokens
            .InOrganization(organizationId)
            .Where(t => t.Id == tokenId && t.UsedAt == null && t.ExpiresAt > now)
            .ExecuteUpdateAsync(set => set.SetProperty(t => t.UsedAt, now), cancellationToken);

        return claimed == 1;
    }

    /// <summary>
    /// Applies the credential-change rule (ADMIN-IDENTITY-MODEL §3.3, Copilot review 5): every outstanding token of
    /// BOTH purposes for <paramref name="subject"/> is voided, so an older invite or reset link can never set a password
    /// again. ONE conditional statement executed immediately (Gate-1 S-002: no read-then-update window), so call it
    /// inside the transaction of the credential change. A token issued concurrently that this statement cannot see is
    /// still refused at redemption: <see cref="IsStaleFor"/> rejects any token created before the subject's last
    /// password change.
    /// </summary>
    /// <param name="dbContext">The unit of work the credential change is saved through.</param>
    /// <param name="subject">The person or account whose credential changed.</param>
    /// <param name="organizationId">Its organization.</param>
    /// <param name="now">The single wall-clock read of the calling operation.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>How many tokens were voided.</returns>
    public static async Task<int> StageCredentialChangeInvalidationAsync(
        PulseDbContext dbContext,
        CredentialSubject subject,
        Guid organizationId,
        DateTimeOffset now,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(subject);

        return await Outstanding(dbContext, subject, organizationId)
            .ExecuteUpdateAsync(set => set.SetProperty(t => t.UsedAt, now), cancellationToken);
    }

    /// <summary>
    /// Whether <paramref name="token"/> predates the subject's last password change, i.e. was issued against a
    /// credential that has since changed. Such a token is refused even if no voiding statement ever reached it (a token
    /// committed concurrently with a credential change, Gate-1 S-002).
    /// </summary>
    /// <param name="token">The token being redeemed.</param>
    /// <param name="passwordChangedAt">The subject's last password change, or <c>null</c>.</param>
    /// <returns><c>true</c> when the token must be refused.</returns>
    /// <remarks>
    /// Only a token created STRICTLY before the change is stale. The tie (<c>CreatedAt == PasswordChangedAt</c>) is
    /// fresh (#575b, requested by the orchestrator): every operation takes ONE wall-clock read, so a token staged in the
    /// SAME unit of work as a password change carries exactly that instant and must survive it. No shipped path does that
    /// yet (an invite refuses a person who has a password; the provisioned admin has none); it keeps a future one — an
    /// admin-set temporary password issued with a link, say — from silently dying. A token that really
    /// predates the change in another unit of work was voided by <see cref="StageCredentialChangeInvalidationAsync"/>
    /// in the change's own transaction, so this check only has to catch the concurrent-commit window, where an exact
    /// tick tie is not a credible ordering signal either way.
    /// </remarks>
    public static bool IsStaleFor(CredentialToken token, DateTimeOffset? passwordChangedAt)
    {
        ArgumentNullException.ThrowIfNull(token);
        return passwordChangedAt is { } changedAt && token.CreatedAt < changedAt;
    }

    /// <summary>Voids the subject's earlier unused tokens of <paramref name="purpose"/> (one statement) and stages the new one.</summary>
    private async Task<IssuedCredentialToken> StageCoreAsync(
        string purpose,
        CredentialSubject subject,
        Guid organizationId,
        Guid? issuedByPersonId,
        DateTimeOffset now,
        TimeSpan lifetime,
        CancellationToken cancellationToken)
    {
        await OutstandingFor(subject, organizationId)
            .Where(t => t.Purpose == purpose)
            .ExecuteUpdateAsync(set => set.SetProperty(t => t.UsedAt, now), cancellationToken);

        var raw = Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(TokenByteLength));
        var row = new CredentialToken
        {
            Id = Guid.NewGuid(),
            TokenHash = SessionTokens.Hash(raw),
            Purpose = purpose,
            PersonId = subject.PersonId,
            AccountId = subject.AccountId,
            OrganizationId = organizationId,
            ExpiresAt = now + lifetime,
            IssuedByPersonId = issuedByPersonId,
            CreatedAt = now,
        };
        _dbContext.CredentialTokens.Add(row);

        return new IssuedCredentialToken(row, raw);
    }

    /// <summary>
    /// The null-issuer rule: <paramref name="deliverToEmail"/> must be the subject's own email (trimmed, case-insensitive).
    /// The subject is read inside <paramref name="organizationId"/> only.
    /// </summary>
    private async Task EnsureSelfDeliveryAsync(
        CredentialSubject subject,
        Guid organizationId,
        string? deliverToEmail,
        CancellationToken cancellationToken)
    {
        string? ownEmail;
        if (subject.PersonId is { } personId)
        {
            ownEmail = await _dbContext.People
                .AsNoTracking()
                .InOrganization(organizationId)
                .Where(p => p.Id == personId)
                .Select(p => p.Email)
                .FirstOrDefaultAsync(cancellationToken);
        }
        else
        {
            // An account is exercise-scoped; this server-side check bypasses the exercise filter by the account's own id
            // and confirms its exercise belongs to the token's organization.
            ownEmail = await (
                from account in _dbContext.Accounts.IgnoreQueryFilters().AsNoTracking()
                join exercise in _dbContext.Exercises.AsNoTracking().InOrganization(organizationId) on account.ExerciseId equals exercise.Id
                where account.Id == subject.AccountId
                select account.Email).FirstOrDefaultAsync(cancellationToken);
        }

        var target = deliverToEmail?.Trim();
        var own = ownEmail?.Trim();
        if (string.IsNullOrEmpty(target)
            || string.IsNullOrEmpty(own)
            || !string.Equals(target, own, StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException(
                "A credential token with no issuer may only be delivered to the subject's own email address "
                + "(the null-issuer rule, #665). Pass issuedByPersonId, or deliverToEmail equal to the subject's own email.");
        }
    }

    private IQueryable<CredentialToken> OutstandingFor(CredentialSubject subject, Guid organizationId) =>
        Outstanding(_dbContext, subject, organizationId);

    private static IQueryable<CredentialToken> Outstanding(PulseDbContext dbContext, CredentialSubject subject, Guid organizationId)
    {
        var tokens = dbContext.CredentialTokens.InOrganization(organizationId).Where(t => t.UsedAt == null);
        return subject.PersonId is { } personId
            ? tokens.Where(t => t.PersonId == personId)
            : tokens.Where(t => t.AccountId == subject.AccountId);
    }
}

/// <summary>The identity a credential token is for: exactly one of a directory person or a one-off account.</summary>
public sealed class CredentialSubject
{
    private CredentialSubject(Guid? personId, Guid? accountId)
    {
        PersonId = personId;
        AccountId = accountId;
    }

    /// <summary>The person, or <c>null</c> for an account.</summary>
    public Guid? PersonId { get; }

    /// <summary>The one-off account, or <c>null</c> for a person.</summary>
    public Guid? AccountId { get; }

    /// <summary>A directory person.</summary>
    /// <param name="personId">The person id.</param>
    /// <returns>The subject.</returns>
    public static CredentialSubject ForPerson(Guid personId) =>
        personId == Guid.Empty ? throw new ArgumentException("A person id is required.", nameof(personId)) : new(personId, null);

    /// <summary>A one-off participant account.</summary>
    /// <param name="accountId">The account id.</param>
    /// <returns>The subject.</returns>
    public static CredentialSubject ForAccount(Guid accountId) =>
        accountId == Guid.Empty ? throw new ArgumentException("An account id is required.", nameof(accountId)) : new(null, accountId);
}

/// <summary>A freshly staged token and its raw value — the ONLY place the raw value exists.</summary>
/// <param name="Token">The staged row (hash only).</param>
/// <param name="RawToken">The raw token, to be shown or sent once and then discarded. Never log it.</param>
public sealed record IssuedCredentialToken(CredentialToken Token, string RawToken)
{
    /// <inheritdoc />
    public override string ToString() => $"IssuedCredentialToken {{ Id = {Token.Id}, Purpose = {Token.Purpose} }}";
}
