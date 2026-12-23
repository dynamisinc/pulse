namespace Pulse.WebApi.Tests.Features.Identity.RateLimits;

using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.Extensions.Hosting;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Accounts;
using Pulse.WebApi.Features.Identity.DayWord;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.PersonalLinks;
using Pulse.WebApi.Features.Identity.SharedAccess;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;
using Xunit;
using static Pulse.WebApi.Tests.Features.Identity.RateLimits.SingleVenueHost;

/// <summary>
/// #934 (JD-05) against real SQL: 100 distinct people behind one public IP really sign in, on every participant sign-in
/// route, with the limits <c>webapp.bicep</c> sets; and the view-only lockout still trips under the raised limit.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class SingleVenueSignInSqlTests
{
    private const string Password = "pw-single-venue-123";
    private const string Word = "Maple Harbor 42";

    private readonly MsSqlContainerFixture _fixture;

    /// <summary>Creates the suite with the shared SQL fixture.</summary>
    /// <param name="fixture">The shared MsSql container fixture.</param>
    public SingleVenueSignInSqlTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    /// <summary>
    /// AC-1: 100 different people behind one IP sign in and load their session. The burst is finished well inside two
    /// one-minute windows and nobody meets a 429, on the personal link, the day word and the password.
    /// </summary>
    [RequiresDockerTheory]
    [InlineData(JoinRoute)]
    [InlineData(WordRoute)]
    [InlineData(LoginRoute)]
    public async Task AHundredPeopleOnOneIp_AllSignInAndLoadTheirSession(string route)
    {
        var (hostname, people) = await SeedAsync();
        using var host = await StartAsync(DeployedLimits(), _fixture.ConnectionString);

        var signedIn = await SignInAllAsync(host, hostname, people, person => (route, route switch
        {
            JoinRoute => new { token = person.LinkToken },
            WordRoute => new { signInName = person.Username, word = Word },
            _ => (object)new { username = person.Username, password = Password },
        }));

        signedIn.Should().BeEquivalentTo(people.Select(p => p.AccountId.ToString()), "each person got their OWN session");
    }

    /// <summary>AC-1 for the view-only code: 100 people type the same code and each gets a view-only session.</summary>
    [RequiresDockerFact]
    public async Task AHundredPeopleOnOneIp_AllGetInWithTheViewOnlyCode()
    {
        var (hostname, people) = await SeedAsync();
        using var host = await StartAsync(DeployedLimits(), _fixture.ConnectionString);

        var signedIn = await SignInAllAsync(host, hostname, people, _ => (SharedRoute, new { password = Password }));

        signedIn.Should().HaveCount(People).And.OnlyHaveUniqueItems("each viewer is counted separately");
    }

    /// <summary>
    /// AC-2: the raised per-IP limit does not outrun the view-only code's own lockout. Ten wrong codes lock it, far
    /// inside the 100 a minute one IP may now send, and then even the right code is refused (a 401, not a 429).
    /// </summary>
    [RequiresDockerFact]
    public async Task TheViewOnlyLockout_StillTripsAfterTenWrongCodes_UnderTheRaisedLimit()
    {
        var (hostname, _) = await SeedAsync();
        using var host = await StartAsync(DeployedLimits(), _fixture.ConnectionString);
        using var client = Client(host, hostname);

        using (var before = await client.PostAsJsonAsync(SharedRoute, new { password = Password }))
        {
            before.StatusCode.Should().Be(HttpStatusCode.OK, "the code works before the guessing starts");
        }

        for (var attempt = 1; attempt <= SharedCredentialLifecyclePolicy.MaxFailedAttempts; attempt++)
        {
            using var wrong = await client.PostAsJsonAsync(SharedRoute, new { password = $"guess-{attempt}" });
            wrong.StatusCode.Should().Be(HttpStatusCode.Unauthorized, "guess {0} is wrong, not rate-limited", attempt);
        }

        using var right = await client.PostAsJsonAsync(SharedRoute, new { password = Password });
        right.StatusCode.Should().Be(HttpStatusCode.Unauthorized, "the code is locked, whatever the per-IP limit allows");
    }

    /// <summary>Signs everyone in, ten at a time, then loads each session once. Returns each session's acting identity.</summary>
    private static async Task<IReadOnlyCollection<string>> SignInAllAsync(
        IHost host, string hostname, IReadOnlyList<VenuePerson> people, Func<VenuePerson, (string Route, object Body)> request)
    {
        var identities = new ConcurrentBag<string>();
        await Parallel.ForEachAsync(people, new ParallelOptions { MaxDegreeOfParallelism = 10 }, async (person, token) =>
        {
            var (route, body) = request(person);
            using var client = Client(host, hostname);
            using var signIn = await client.PostAsJsonAsync(route, body, token);
            signIn.StatusCode.Should().Be(HttpStatusCode.OK, "{0} signs in from the shared address", person.Username);

            var envelope = await signIn.Content.ReadFromJsonAsync<JsonElement>(token);
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", envelope.GetProperty("token").GetString());
            using var session = await client.GetAsync(SessionRoute, token);
            session.StatusCode.Should().Be(HttpStatusCode.OK, "the page load after the sign-in is not limited either");
            identities.Add((await session.Content.ReadFromJsonAsync<JsonElement>(token)).GetProperty("actingHumanId").GetString()!);
        });

        return identities;
    }

    /// <summary>One live exercise with a day word, a view-only code and 100 people, each with a link and a password.</summary>
    private async Task<(string Hostname, IReadOnlyList<VenuePerson> People)> SeedAsync()
    {
        var exerciseId = Guid.NewGuid();
        var hostname = $"venue-{exerciseId:N}.pulse.test";
        var now = DateTimeOffset.UtcNow;
        var passwordHash = new ParticipantPasswordHasher().Hash(Password); // one hash for all: seeding stays quick
        var shared = new SharedCredentialHasher();
        var wordHash = shared.Hash(DayWordNormalizer.Normalize(Word));
        var people = new List<VenuePerson>();

        await using var seed = _fixture.CreateContext();
        seed.Exercises.Add(new Exercise
        {
            Id = exerciseId,
            OrganizationId = Organization.DefaultOrganizationId,
            Name = $"Single venue {exerciseId:N}",
            Hostname = hostname,
            TimeZone = "America/Chicago",
            Status = "live",
        });
        seed.SharedCredentials.Add(new SharedCredential
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            CurrentHash = shared.Hash(Password),
            IsEnabled = true,
            CreatedAt = now,
        });

        // The real clock runs here, so cover "today" in the exercise's zone on both sides of midnight.
        for (var day = -1; day <= 1; day++)
        {
            seed.ExerciseDayWords.Add(new ExerciseDayWord
            {
                Id = Guid.NewGuid(),
                ExerciseId = exerciseId,
                ForDate = DateOnly.FromDateTime(now.UtcDateTime).AddDays(day),
                WordHash = wordHash,
                SetAt = now,
                SetByStaffUserId = Guid.NewGuid(),
            });
        }

        for (var i = 1; i <= People; i++)
        {
            var person = new VenuePerson(Guid.NewGuid(), $"attendee{i:000}", ParticipantLinkTokens.Generate());
            people.Add(person);
            seed.Accounts.Add(new Account
            {
                Id = person.AccountId,
                ExerciseId = exerciseId,
                Username = person.Username,
                DisplayName = $"Attendee {i}",
                CredentialHash = passwordHash,
                CreatedAt = now,
                Enrollment = new Enrollment { Id = Guid.NewGuid(), ExerciseId = exerciseId, Role = "participant" },
            });
            seed.ParticipantLinks.Add(new ParticipantLink
            {
                Id = Guid.NewGuid(),
                ExerciseId = exerciseId,
                AccountId = person.AccountId,
                TokenHash = ParticipantLinkTokens.Hash(person.LinkToken),
                Generation = 1,
                IssuedAt = now,
            });
        }

        await seed.SaveChangesAsync();
        return (hostname, people);
    }

    private sealed record VenuePerson(Guid AccountId, string Username, string LinkToken);
}
