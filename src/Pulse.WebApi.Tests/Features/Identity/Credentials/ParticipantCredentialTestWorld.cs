namespace Pulse.WebApi.Tests.Features.Identity.Credentials;

using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Accounts;
using Pulse.WebApi.Features.Identity.Credentials;
using Pulse.WebApi.Features.Identity.LinkEmail;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Tests.Data;

/// <summary>
/// Real-SQL seeding for the identity-auth-roles/21 participant credential suites (#576: forgot, participant reset, admin
/// reset, temporary password): exercises in a given organization, accounts with or without an email and a password,
/// participant sessions, and a recording mailer. Fresh GUIDs per call.
/// </summary>
internal sealed class ParticipantCredentialTestWorld
{
    /// <summary>The password seeded accounts start with.</summary>
    public const string OldPassword = "harbor-lantern-ferry-77";

    /// <summary>A participant-policy-valid new password (no display-name or email word in it).</summary>
    public const string NewPassword = "quartz-meadow-river-91";

    private readonly MsSqlContainerFixture _fixture;

    public ParticipantCredentialTestWorld(MsSqlContainerFixture fixture) => _fixture = fixture;

    /// <summary>Seeds an exercise of <paramref name="organizationId"/> and returns its id and host name.</summary>
    public async Task<(Guid Id, string Host)> SeedExerciseAsync(Guid organizationId, ExerciseSignInMethods methods = ExerciseSignInMethods.All)
    {
        var id = Guid.NewGuid();
        var host = $"pcred-{id:N}.example.com";
        await using var seed = _fixture.CreateContext();
        seed.Exercises.Add(new Exercise
        {
            Id = id,
            OrganizationId = organizationId,
            Name = $"Participant credential exercise {id:N}",
            Hostname = host,
            TimeZone = "America/Chicago",
            Status = "live",
            CurrentScenarioTime = new DateTimeOffset(2026, 6, 1, 9, 0, 0, TimeSpan.FromHours(-5)),
            SignInMethods = methods,
        });
        await seed.SaveChangesAsync();
        return (id, host);
    }

    /// <summary>Seeds a participant account (sign-in name, optional email, optional password).</summary>
    public async Task<SeededAccount> SeedAccountAsync(Guid exerciseId, bool withEmail = true, bool withPassword = true, bool disabled = false)
    {
        var id = Guid.NewGuid();
        var account = new Account
        {
            Id = id,
            ExerciseId = exerciseId,
            Username = $"p{id:N}"[..24],
            DisplayName = "Robin Example",
            Email = withEmail ? $"robin.{id:N}@example.org" : null,
            CredentialHash = withPassword ? new ParticipantPasswordHasher().Hash(OldPassword) : null,
            CreatedAt = DateTimeOffset.UtcNow,
            DisabledAt = disabled ? DateTimeOffset.UtcNow.AddHours(-1) : null,
            Enrollment = new Enrollment { Id = Guid.NewGuid(), ExerciseId = exerciseId, Role = "participant" },
        };

        await using var seed = _fixture.CreateContext();
        seed.Accounts.Add(account);
        await seed.SaveChangesAsync();
        return new SeededAccount(id, exerciseId, account.Username, account.Email);
    }

    /// <summary>Seeds a live participant session of the account.</summary>
    public async Task<Guid> SeedParticipantSessionAsync(Guid exerciseId, Guid accountId)
    {
        var raw = $"pcred-{Guid.NewGuid():N}";
        var session = new Session
        {
            Id = Guid.NewGuid(),
            TokenHash = SessionTokens.Hash(raw),
            RefreshTokenHash = SessionTokens.Hash(raw + "-r"),
            Kind = "participant",
            ExerciseId = exerciseId,
            PrincipalId = accountId.ToString(),
            AccountId = accountId,
            Role = "participant",
            ActingHumanId = accountId.ToString(),
            IssuedAt = DateTimeOffset.UtcNow.AddMinutes(-30),
            ExpiresAt = DateTimeOffset.UtcNow.AddHours(1),
            RefreshExpiresAt = DateTimeOffset.UtcNow.AddHours(12),
        };

        await using var seed = _fixture.CreateContext();
        seed.Sessions.Add(session);
        await seed.SaveChangesAsync();
        return session.Id;
    }

    /// <summary>Issues (and saves) an account reset token through the real service, by <paramref name="issuedBy"/>.</summary>
    public async Task<IssuedCredentialToken> IssueAccountResetAsync(Guid accountId, Guid organizationId, Guid issuedBy)
    {
        await using var context = _fixture.CreateContext();
        var issued = await new CredentialTokenService(context, TimeProvider.System).StageIssueAsync(
            CredentialTokenPurposes.Reset, CredentialSubject.ForAccount(accountId), organizationId, issuedBy, DateTimeOffset.UtcNow);
        await context.SaveChangesAsync();
        return issued;
    }

    public async Task<Account> ReadAccountAsync(Guid accountId)
    {
        await using var read = _fixture.CreateContext();
        return await read.Accounts.IgnoreQueryFilters().AsNoTracking().SingleAsync(a => a.Id == accountId);
    }

    public async Task<List<CredentialToken>> ReadTokensAsync(Guid accountId)
    {
        await using var read = _fixture.CreateContext();
        return await read.CredentialTokens.AsNoTracking().Where(t => t.AccountId == accountId).OrderBy(t => t.CreatedAt).ToListAsync();
    }

    public async Task<List<TelemetryEvent>> ReadEventsAsync(Guid exerciseId)
    {
        await using var read = _fixture.CreateContext();
        return await read.TelemetryEvents.IgnoreQueryFilters().AsNoTracking()
            .Where(e => e.ExerciseId == exerciseId).OrderBy(e => e.EmittedAt).ToListAsync();
    }

    public async Task<Session> ReadSessionAsync(Guid sessionId)
    {
        await using var read = _fixture.CreateContext();
        return await read.Sessions.AsNoTracking().SingleAsync(s => s.Id == sessionId);
    }

    /// <summary>A client of <paramref name="factory"/> whose requests carry <c>Host: {host}</c> (host resolution).</summary>
    public static HttpClient HostClient(WebApplicationFactory<Program> factory, string host, string? bearer = null)
    {
        var client = factory.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri($"http://{host}") });
        if (bearer is not null)
        {
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
        }

        return client;
    }

    /// <summary>The raw token at the end of a <c>…#token=…</c> link.</summary>
    public static string TokenOf(string link) => Uri.UnescapeDataString(link[(link.IndexOf("#token=", StringComparison.Ordinal) + "#token=".Length)..]);

    /// <summary>A probe host whose mailer records every email and reports itself configured.</summary>
    public static CredentialProbeFactory MailingFactory(string connectionString, RecordingPulseMailer mailer, string? frontendBaseUrl = CredentialTestWorld.FrontendBaseUrl) =>
        new(connectionString, frontendBaseUrl, services =>
        {
            services.RemoveAll<IPulseMailer>();
            services.AddSingleton<IPulseMailer>(mailer);
        });

    public static Task<HttpResponseMessage> LoginAsync(HttpClient client, string username, string password) =>
        client.PostAsJsonAsync("/api/auth/login", new { username, password });

    public static Task<HttpResponseMessage> ResetAsync(HttpClient client, string token, string newPassword) =>
        client.PostAsJsonAsync(CredentialEndpoints.ResetRoute, new { token, newPassword });
}

/// <summary>A seeded participant account.</summary>
internal sealed record SeededAccount(Guid Id, Guid ExerciseId, string Username, string? Email);

/// <summary>A configured <see cref="IPulseMailer"/> that records every email instead of sending it.</summary>
internal sealed class RecordingPulseMailer : IPulseMailer
{
    private readonly ConcurrentQueue<CredentialMail> _sent = new();

    public bool IsConfigured => true;

    public IReadOnlyList<CredentialMail> Sent => _sent.ToArray();

    public IEnumerable<CredentialMail> SentTo(string address) =>
        _sent.Where(m => string.Equals(m.RecipientAddress, address, StringComparison.OrdinalIgnoreCase));

    public Task<LinkMailSendOutcome> SendCredentialLinkAsync(CredentialMail mail, CancellationToken cancellationToken)
    {
        _sent.Enqueue(mail);
        return Task.FromResult(LinkMailSendOutcome.Sent);
    }
}
