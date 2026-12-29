namespace Pulse.WebApi.Tests.Features.DirectMessages;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Tests.Data;

/// <summary>
/// The test host for the direct-message routes (story 01): the REAL <c>Program</c> composition root (no self-mapped routes,
/// no scope override), so every request travels host resolution, session authentication, default-deny authorization, the
/// lifecycle gate, the rate limiter and the slice's own filters. <c>DirectMessages:Enabled</c> is ON unless a test asks for
/// the committed default (off).
/// </summary>
/// <remarks>
/// The connection-string env var is set in the constructor (before the host captures configuration) and cleared on
/// dispose, mirroring <c>FollowTestHost</c>. The assembly disables cross-class parallelization.
/// </remarks>
internal sealed class DmTestHost : WebApplicationFactory<Program>
{
    private const string ConnectionStringEnvVar = "ConnectionStrings__DefaultConnection";

    private readonly bool? _enabled;

    /// <param name="connectionString">The test database.</param>
    /// <param name="enabled">The switch; <c>null</c> leaves the committed configuration (off) untouched.</param>
    public DmTestHost(string connectionString, bool? enabled = true)
    {
        _enabled = enabled;
        Environment.SetEnvironmentVariable(ConnectionStringEnvVar, connectionString);
    }

    /// <summary>A client on <paramref name="host"/>, optionally presenting <paramref name="bearerToken"/>.</summary>
    public HttpClient ClientFor(string host, string? bearerToken)
    {
        var client = CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri($"http://{host}") });
        if (bearerToken is not null)
        {
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", bearerToken);
        }

        return client;
    }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        ArgumentNullException.ThrowIfNull(builder);
        if (_enabled is { } enabled)
        {
            builder.UseSetting("DirectMessages:Enabled", enabled ? "true" : "false");
        }
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        Environment.SetEnvironmentVariable(ConnectionStringEnvVar, null);
    }
}

/// <summary>One seeded exercise with personas and sessions for the DM tests. Fresh ids per world (no truncation).</summary>
internal sealed class DmWorld
{
    public static readonly DateTimeOffset ScenarioTime = new(2033, 9, 4, 9, 30, 0, TimeSpan.FromHours(-5));

    private readonly MsSqlContainerFixture _fixture;

    private DmWorld(MsSqlContainerFixture fixture, Guid exerciseId)
    {
        _fixture = fixture;
        ExerciseId = exerciseId;
        Host = $"dm-{exerciseId:N}.example.com";
    }

    public Guid ExerciseId { get; }

    public string Host { get; }

    /// <summary>Seeds an exercise in <paramref name="status"/> (default live).</summary>
    public static async Task<DmWorld> SeedAsync(MsSqlContainerFixture fixture, string status = "live")
    {
        var world = new DmWorld(fixture, Guid.NewGuid());
        await using var seed = fixture.CreateContext();
        seed.Exercises.Add(new Exercise
        {
            OrganizationId = Organization.DefaultOrganizationId,
            Id = world.ExerciseId,
            Name = $"DM exercise {world.ExerciseId:N}",
            Hostname = world.Host,
            TimeZone = "America/Chicago",
            Status = status,
            CurrentScenarioTime = ScenarioTime,
        });
        await seed.SaveChangesAsync();
        return world;
    }

    /// <summary>Adds a persona to this exercise.</summary>
    public async Task<Guid> AddPersonaAsync(string? displayName = null, bool verified = false)
    {
        var id = Guid.NewGuid();
        await using var seed = _fixture.CreateContext();
        seed.Personas.Add(new Persona
        {
            Id = id,
            ExerciseId = ExerciseId,
            DisplayName = displayName ?? $"Persona {id:N}",
            Handle = $"dm_{id:N}",
            Kind = "human",
            Verified = verified,
        });
        await seed.SaveChangesAsync();
        return id;
    }

    /// <summary>Adds a live session on this exercise and returns its raw token.</summary>
    public async Task<SeededSession> AddSessionAsync(Guid? personaId, string kind = "participant", bool isReadOnly = false)
    {
        var token = $"dm-token-{Guid.NewGuid():N}";
        var session = new Session
        {
            Id = Guid.NewGuid(),
            TokenHash = SessionTokens.Hash(token),
            Kind = kind,
            ExerciseId = ExerciseId,
            PrincipalId = Guid.NewGuid().ToString(),
            Role = kind == "staff" ? "controller" : "participant",
            PersonaId = personaId,
            ActingHumanId = $"human-{Guid.NewGuid():N}",
            IsReadOnly = isReadOnly,
            IssuedAt = DateTimeOffset.UtcNow.AddMinutes(-5),
            ExpiresAt = DateTimeOffset.UtcNow.AddHours(1),
        };

        await using var seed = _fixture.CreateContext();
        seed.Sessions.Add(session);
        await seed.SaveChangesAsync();
        return new SeededSession(token, session.Id, session.ActingHumanId, personaId);
    }

    /// <summary>A participant persona with its own live session.</summary>
    public async Task<SeededSession> AddParticipantAsync(string? displayName = null)
    {
        var persona = await AddPersonaAsync(displayName);
        return await AddSessionAsync(persona);
    }
}

/// <summary>A seeded session: the raw token and the server-side facts to assert against.</summary>
internal sealed record SeededSession(string Token, Guid SessionId, string ActingHumanId, Guid? PersonaId)
{
    public Guid Persona => PersonaId ?? throw new InvalidOperationException("This session has no persona.");
}

/// <summary>Shared HTTP and database helpers for the DM tests.</summary>
internal static class Dm
{
    public const string ConversationsUri = "/api/dms/conversations";
    public const string SendUri = "/api/dms/messages";

    public static string MessagesUri(Guid conversationId) => $"/api/dms/conversations/{conversationId}/messages";

    public static string ReadUri(Guid conversationId) => $"/api/dms/conversations/{conversationId}/read";

    public static Task<HttpResponseMessage> SendAsync(
        HttpClient client, Guid? recipient, string? body, string? clientMessageId = null) =>
        client.PostAsJsonAsync(SendUri, new Dictionary<string, object?>
        {
            ["recipientPersonaId"] = recipient,
            ["body"] = body,
            ["clientMessageId"] = clientMessageId ?? Guid.NewGuid().ToString(),
        });

    public static async Task<JsonElement> JsonAsync(HttpResponseMessage response)
    {
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return document.RootElement.Clone();
    }

    /// <summary>Every DM row of <paramref name="exerciseId"/>, read past the filters so a zero is never an empty-scope artefact.</summary>
    public static async Task<(int Conversations, int Messages, int ReadStates, int DmEvents)> CountAsync(
        MsSqlContainerFixture fixture, Guid exerciseId)
    {
        await using var read = fixture.CreateContext();
        return (
            await read.DmConversations.IgnoreQueryFilters().CountAsync(row => row.ExerciseId == exerciseId),
            await read.DmMessages.IgnoreQueryFilters().CountAsync(row => row.ExerciseId == exerciseId),
            await read.DmReadStates.IgnoreQueryFilters().CountAsync(row => row.ExerciseId == exerciseId),
            await read.TelemetryEvents.IgnoreQueryFilters().CountAsync(row => row.ExerciseId == exerciseId && row.EventType == "dm"));
    }

    public static async Task<List<DmMessage>> MessagesAsync(MsSqlContainerFixture fixture, Guid exerciseId)
    {
        await using var read = fixture.CreateContext();
        return await read.DmMessages.IgnoreQueryFilters()
            .Where(row => row.ExerciseId == exerciseId)
            .OrderBy(row => row.Sequence)
            .ToListAsync();
    }

    public static async Task<List<TelemetryEvent>> DmEventsAsync(MsSqlContainerFixture fixture, Guid exerciseId)
    {
        await using var read = fixture.CreateContext();
        return await read.TelemetryEvents.IgnoreQueryFilters()
            .Where(row => row.ExerciseId == exerciseId && row.EventType == "dm")
            .ToListAsync();
    }

    public static DmTestHost Host(MsSqlContainerFixture fixture, bool enabled = true) =>
        new(fixture.ConnectionString ?? throw new InvalidOperationException("The MsSql fixture has not started."), enabled);
}
