namespace Pulse.WebApi.Tests.Features.Social.PersonaCasts;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Text.Json;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Social.PersonaCasts;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Social.PersonaAdmin;
using Pulse.WebApi.Tests.Features.Social.PersonaLibrary;

/// <summary>
/// Seeding and read-back helpers for the cast suites (persona-management 02, #54), over <see cref="PersonaLibraryWorld"/>
/// (one organization, real sessions, real gates). Fresh ids everywhere.
/// </summary>
public sealed class PersonaCastTestWorld
{
    private readonly MsSqlContainerFixture _fixture;

    private PersonaCastTestWorld(MsSqlContainerFixture fixture, PersonaLibraryWorld library)
    {
        _fixture = fixture;
        Library = library;
    }

    /// <summary>The organization world.</summary>
    public PersonaLibraryWorld Library { get; }

    /// <summary>The organization.</summary>
    public Guid OrganizationId => Library.OrganizationId;

    /// <summary>Seeds a fresh organization.</summary>
    /// <param name="fixture">The migrated-database fixture.</param>
    /// <returns>The world.</returns>
    public static async Task<PersonaCastTestWorld> SeedAsync(MsSqlContainerFixture fixture) =>
        new(fixture, await PersonaLibraryWorld.SeedAsync(fixture));

    /// <summary>A unique handle (≤ 30 characters, the handle rule).</summary>
    /// <param name="prefix">A short prefix.</param>
    /// <returns>The handle.</returns>
    public static string Handle(string prefix) => $"{prefix}_{Guid.NewGuid():N}"[..Math.Min(30, prefix.Length + 17)];

    /// <summary>The host of an exercise seeded through <see cref="PersonaLibraryWorld.SeedExerciseAsync"/>.</summary>
    /// <param name="exerciseId">The exercise.</param>
    /// <returns>The host.</returns>
    public static string HostOf(Guid exerciseId) => $"pl-{exerciseId:N}.example.com";

    /// <summary>Seeds a template of any organization with the given type and band.</summary>
    /// <param name="organizationId">The owning organization.</param>
    /// <param name="handle">The handle.</param>
    /// <param name="personaType">The type.</param>
    /// <param name="audienceBand">The band.</param>
    /// <param name="archived">Whether it is archived.</param>
    /// <param name="avatarLibraryId">A bundled-library avatar, or <c>null</c> for none.</param>
    /// <returns>The template id.</returns>
    public async Task<Guid> SeedTemplateAsync(
        Guid organizationId,
        string handle,
        string personaType = "agency",
        string audienceBand = "large",
        bool archived = false,
        string? avatarLibraryId = null)
    {
        var id = Guid.NewGuid();
        await using var seed = _fixture.CreateContext();
        seed.PersonaTemplates.Add(new PersonaTemplate
        {
            Id = id,
            OrganizationId = organizationId,
            DisplayName = $"Template {handle}",
            Handle = handle,
            Kind = personaType is "citizen" or "influencer" or "bad-actor" ? "human" : "org",
            PersonaType = personaType,
            Verified = personaType == "agency",
            AudienceBand = audienceBand,
            Bio = $"Bio of {handle}.",
            VoiceNotes = $"Voice of {handle}.",
            Backstory = $"Backstory of {handle}.",
            AvatarLibraryId = avatarLibraryId,
            ArchivedAt = archived ? DateTimeOffset.UtcNow : null,
            CreatedAt = DateTimeOffset.UtcNow,
            UpdatedAt = DateTimeOffset.UtcNow,
        });
        await seed.SaveChangesAsync();
        return id;
    }

    /// <summary>Seeds a cast directly (any organization), members in the given order.</summary>
    /// <param name="organizationId">The owning organization.</param>
    /// <param name="templateIds">The members, in order.</param>
    /// <param name="archived">Whether the cast is archived.</param>
    /// <param name="name">The name, or a fresh unique one.</param>
    /// <returns>The cast id.</returns>
    public async Task<Guid> SeedCastAsync(
        Guid organizationId, IReadOnlyList<Guid> templateIds, bool archived = false, string? name = null)
    {
        var id = Guid.NewGuid();
        await using var seed = _fixture.CreateContext();
        var cast = new PersonaCast
        {
            Id = id,
            OrganizationId = organizationId,
            Name = name ?? $"Cast {id:N}",
            Description = "A test cast.",
            ArchivedAt = archived ? DateTimeOffset.UtcNow : null,
            CreatedAt = DateTimeOffset.UtcNow,
            UpdatedAt = DateTimeOffset.UtcNow,
        };
        cast.Members.AddRange(templateIds.Select((templateId, order) =>
            new PersonaCastMember { CastId = id, PersonaTemplateId = templateId, Order = order }));
        seed.PersonaCasts.Add(cast);
        await seed.SaveChangesAsync();
        return id;
    }

    /// <summary>Seeds a persona directly into an exercise.</summary>
    /// <param name="exerciseId">The exercise.</param>
    /// <param name="handle">The handle.</param>
    /// <param name="archived">Whether it is archived.</param>
    /// <returns>The persona id.</returns>
    public async Task<Guid> SeedPersonaAsync(Guid exerciseId, string handle, bool archived = false)
    {
        var id = Guid.NewGuid();
        await using var seed = _fixture.CreateContext();
        seed.Personas.Add(new Persona
        {
            Id = id,
            ExerciseId = exerciseId,
            DisplayName = "Hand-edited name",
            Handle = handle,
            Kind = "org",
            PersonaType = "agency",
            AudienceBand = "nano",
            AudienceMagnitude = 7,
            Castable = false,
            ArchivedAt = archived ? DateTimeOffset.UtcNow : null,
        });
        await seed.SaveChangesAsync();
        return id;
    }

    /// <summary>Binds a persona to a participant enrollment (the #971 "bound" state).</summary>
    /// <param name="exerciseId">The exercise.</param>
    /// <param name="personaId">The persona.</param>
    /// <returns>A task.</returns>
    public async Task BindToParticipantAsync(Guid exerciseId, Guid personaId)
    {
        await using var seed = _fixture.CreateContext();
        seed.Accounts.Add(new Account
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            Username = $"u{Guid.NewGuid():N}"[..20],
            DisplayName = "Participant",
            CreatedAt = DateTimeOffset.UtcNow,
            Enrollment = new Enrollment { Id = Guid.NewGuid(), ExerciseId = exerciseId, Role = "participant", PersonaId = personaId },
        });
        await seed.SaveChangesAsync();
    }

    /// <summary>A planner of <paramref name="exerciseId"/> (enrolled and bound to it).</summary>
    /// <param name="exerciseId">The exercise.</param>
    /// <param name="role">The enrollment and session role (default planner).</param>
    /// <returns>The token.</returns>
    public async Task<string> ExerciseTokenAsync(Guid exerciseId, string role = "planner") =>
        await Library.TokenAsync(await Library.SeedStaffAsync(null, (exerciseId, role)), exerciseId, role);

    /// <summary>A READ-ONLY staff session of a <paramref name="role"/> of <paramref name="exerciseId"/> (COR-015).</summary>
    /// <param name="exerciseId">The exercise.</param>
    /// <param name="role">The enrollment and session role (default controller).</param>
    /// <returns>The token.</returns>
    public async Task<string> ReadOnlyTokenAsync(Guid exerciseId, string role = "controller")
    {
        var personId = await Library.SeedStaffAsync(null, (exerciseId, role));
        var token = $"pc-ro-{Guid.NewGuid():N}";
        await using var seed = _fixture.CreateContext();
        seed.Sessions.Add(new Session
        {
            Id = Guid.NewGuid(),
            TokenHash = SessionTokens.Hash(token),
            RefreshTokenHash = SessionTokens.Hash(token + "-refresh"),
            Kind = "staff",
            ExerciseId = exerciseId,
            PrincipalId = personId.ToString(),
            StaffUserId = personId,
            PersonId = personId,
            Role = role,
            ActingHumanId = personId.ToString(),
            IsReadOnly = true,
            IssuedAt = DateTimeOffset.UtcNow.AddMinutes(-5),
            ExpiresAt = DateTimeOffset.UtcNow.AddHours(1),
            RefreshExpiresAt = DateTimeOffset.UtcNow.AddHours(8),
        });
        await seed.SaveChangesAsync();
        return token;
    }

    /// <summary>A live PARTICIPANT session bound to <paramref name="exerciseId"/>.</summary>
    /// <param name="exerciseId">The exercise.</param>
    /// <returns>The token.</returns>
    public Task<string> ParticipantTokenAsync(Guid exerciseId) =>
        new PersonaAdminSeeder(_fixture).SeedParticipantSessionAsync(exerciseId);

    /// <summary>Every physical persona row of an exercise, ignoring filters.</summary>
    /// <param name="exerciseId">The exercise.</param>
    /// <returns>The rows.</returns>
    public async Task<List<Persona>> PersonasAsync(Guid exerciseId)
    {
        await using var read = _fixture.CreateContext();
        return await read.Personas.IgnoreQueryFilters().AsNoTracking().Where(p => p.ExerciseId == exerciseId).ToListAsync();
    }

    /// <summary>Every org-audit row of an exercise with <paramref name="kind"/>, ignoring filters, oldest first.</summary>
    /// <param name="exerciseId">The exercise.</param>
    /// <param name="kind">The kind.</param>
    /// <returns>The rows.</returns>
    public async Task<List<OrgAuditEvent>> AuditsAsync(Guid exerciseId, string kind)
    {
        await using var read = _fixture.CreateContext();
        return await read.OrgAuditEvents.IgnoreQueryFilters().AsNoTracking()
            .Where(a => a.ExerciseId == exerciseId && a.Kind == kind)
            .OrderBy(a => a.OccurredAt)
            .ToListAsync();
    }

    /// <summary>Reads a cast row and its members ignoring filters, or <c>null</c>.</summary>
    /// <param name="castId">The cast.</param>
    /// <returns>The row.</returns>
    public async Task<PersonaCast?> ReadCastAsync(Guid castId)
    {
        await using var read = _fixture.CreateContext();
        return await read.PersonaCasts.IgnoreQueryFilters().AsNoTracking().Include(c => c.Members)
            .SingleOrDefaultAsync(c => c.Id == castId);
    }

    /// <summary>Posts a seed request.</summary>
    /// <param name="client">The client.</param>
    /// <param name="castId">The cast.</param>
    /// <param name="includeInAiCast">The checkbox.</param>
    /// <returns>The response.</returns>
    public static Task<HttpResponseMessage> SeedAsync(HttpClient client, Guid castId, bool includeInAiCast = false) =>
        PersonaLibraryHttp.SendAsync(
            client,
            HttpMethod.Post,
            PersonaCastEndpoints.SeedCastRoute,
            new Dictionary<string, object?> { ["castId"] = castId, ["includeInAiCast"] = includeInAiCast });

    /// <summary>Reads a JSON body.</summary>
    /// <param name="response">The response.</param>
    /// <returns>The root.</returns>
    public static async Task<JsonElement> ReadAsync(HttpResponseMessage response)
    {
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return document.RootElement.Clone();
    }

    /// <summary>A client for an exercise's host presenting <paramref name="token"/>.</summary>
    /// <param name="factory">The host.</param>
    /// <param name="exerciseId">The exercise whose host the client uses.</param>
    /// <param name="token">The token, or <c>null</c>.</param>
    /// <returns>The client.</returns>
    public static HttpClient ClientFor(PersonaAdminWebApplicationFactory factory, Guid exerciseId, string? token) =>
        factory.CreateClientFor(HostOf(exerciseId), token);
}
