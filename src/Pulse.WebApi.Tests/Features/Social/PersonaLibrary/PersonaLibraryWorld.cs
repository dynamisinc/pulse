namespace Pulse.WebApi.Tests.Features.Social.PersonaLibrary;

using System;
using System.Collections.Generic;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Social.PersonaAdmin;
using Pulse.WebApi.Tests.Helpers;

/// <summary>
/// One organization with a live exercise, for the persona-library suites (persona-management 01, #53). Seeds people with
/// an org role and enrollments and mints REAL persisted sessions (org-scope or exercise-bound), so the real gates run.
/// Fresh ids everywhere (no truncation).
/// </summary>
public sealed class PersonaLibraryWorld
{
    private readonly MsSqlContainerFixture _fixture;

    private PersonaLibraryWorld(MsSqlContainerFixture fixture) => _fixture = fixture;

    /// <summary>The organization.</summary>
    public Guid OrganizationId { get; private set; }

    /// <summary>The organization's first exercise (live).</summary>
    public Guid ExerciseId { get; private set; }

    /// <summary>The first exercise's hostname (every client uses it).</summary>
    public string Host { get; private set; } = string.Empty;

    /// <summary>Seeds a fresh organization with one live exercise.</summary>
    /// <param name="fixture">The migrated-database fixture.</param>
    /// <returns>The world.</returns>
    public static async Task<PersonaLibraryWorld> SeedAsync(MsSqlContainerFixture fixture)
    {
        var world = new PersonaLibraryWorld(fixture) { OrganizationId = Guid.NewGuid() };
        await using (var seed = fixture.CreateContext())
        {
            seed.Organizations.Add(new Organization
            {
                Id = world.OrganizationId,
                Name = $"Library Org {world.OrganizationId:N}",
                Slug = $"library-{world.OrganizationId:N}",
                CreatedAt = DateTimeOffset.UtcNow,
            });
            await seed.SaveChangesAsync();
        }

        world.ExerciseId = await world.SeedExerciseAsync();
        world.Host = $"pl-{world.ExerciseId:N}.example.com";
        return world;
    }

    /// <summary>Seeds another exercise in this organization.</summary>
    /// <param name="status">The exercise status (default <c>live</c>).</param>
    /// <returns>The exercise id (its host is <c>pl-{id:N}.example.com</c>).</returns>
    public async Task<Guid> SeedExerciseAsync(string status = "live")
    {
        var id = Guid.NewGuid();
        await using var seed = _fixture.CreateContext();
        seed.Exercises.Add(new Exercise
        {
            Id = id,
            OrganizationId = OrganizationId,
            Name = $"Library exercise {id:N}",
            Hostname = $"pl-{id:N}.example.com",
            TimeZone = "UTC",
            Status = status,
        });
        await seed.SaveChangesAsync();
        return id;
    }

    /// <summary>Seeds a staff person of this organization with an optional org role and the given enrollments.</summary>
    /// <param name="orgRole">The person's org role (<c>orgAdmin</c>), or <c>null</c>.</param>
    /// <param name="enrollments">The (exercise, role) enrollments.</param>
    /// <returns>The person (= staff user) id.</returns>
    public async Task<Guid> SeedStaffAsync(string? orgRole, params (Guid ExerciseId, string Role)[] enrollments)
    {
        var personId = Guid.NewGuid();
        var staff = StaffTenantSeed.StaffUserFor(personId, OrganizationId);
        if (orgRole is not null)
        {
            staff.Person!.OrgRole = orgRole;
        }

        await using var seed = _fixture.CreateContext();
        seed.StaffUsers.Add(staff);
        foreach (var (exerciseId, role) in enrollments)
        {
            seed.Enrollments.Add(new Enrollment
            {
                Id = Guid.NewGuid(),
                ExerciseId = exerciseId,
                PersonId = personId,
                Role = role,
                CreatedAt = DateTimeOffset.UtcNow,
            });
        }

        await seed.SaveChangesAsync();
        return personId;
    }

    /// <summary>Mints a live staff session for <paramref name="personId"/>.</summary>
    /// <param name="personId">The person.</param>
    /// <param name="exerciseId">The bound exercise, or <c>null</c> for an org-scope session.</param>
    /// <param name="role">The session role.</param>
    /// <returns>The raw bearer token.</returns>
    public async Task<string> TokenAsync(Guid personId, Guid? exerciseId, string role)
    {
        var token = $"pl-{Guid.NewGuid():N}";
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
            IssuedAt = DateTimeOffset.UtcNow.AddMinutes(-5),
            ExpiresAt = DateTimeOffset.UtcNow.AddHours(1),
            RefreshExpiresAt = DateTimeOffset.UtcNow.AddHours(8),
        });
        await seed.SaveChangesAsync();
        return token;
    }

    /// <summary>An org admin (org role + org-scope session).</summary>
    /// <returns>The token.</returns>
    public async Task<string> OrgAdminTokenAsync() =>
        await TokenAsync(await SeedStaffAsync(Person.OrgAdminRole), exerciseId: null, Person.OrgAdminRole);

    /// <summary>A staff member enrolled on the first exercise as <paramref name="role"/> only, bound to it.</summary>
    /// <param name="role">The enrollment and session role.</param>
    /// <returns>The token.</returns>
    public async Task<string> ExerciseStaffTokenAsync(string role) =>
        await TokenAsync(await SeedStaffAsync(null, (ExerciseId, role)), ExerciseId, role);

    /// <summary>Seeds a template row directly (any organization).</summary>
    /// <param name="organizationId">The owning organization.</param>
    /// <param name="handle">The handle.</param>
    /// <param name="archived">Whether it is archived.</param>
    /// <returns>The template id.</returns>
    public async Task<Guid> SeedTemplateAsync(Guid organizationId, string handle, bool archived = false)
    {
        var id = Guid.NewGuid();
        await using var seed = _fixture.CreateContext();
        seed.PersonaTemplates.Add(new PersonaTemplate
        {
            Id = id,
            OrganizationId = organizationId,
            DisplayName = $"Template {handle}",
            Handle = handle,
            Kind = "org",
            PersonaType = "agency",
            Verified = true,
            AudienceBand = "large",
            Bio = "Template bio.",
            VoiceNotes = "Template voice notes.",
            Backstory = "Template backstory.",
            ArchivedAt = archived ? DateTimeOffset.UtcNow : null,
            CreatedAt = DateTimeOffset.UtcNow,
            UpdatedAt = DateTimeOffset.UtcNow,
        });
        await seed.SaveChangesAsync();
        return id;
    }

    /// <summary>Reads a template row ignoring every filter, or <c>null</c>.</summary>
    /// <param name="id">The template id.</param>
    /// <returns>The row.</returns>
    public async Task<PersonaTemplate?> ReadTemplateAsync(Guid id)
    {
        await using var read = _fixture.CreateContext();
        return await read.PersonaTemplates.IgnoreQueryFilters().AsNoTracking().SingleOrDefaultAsync(t => t.Id == id);
    }

    /// <summary>A client on the first exercise's host presenting <paramref name="token"/>.</summary>
    /// <param name="factory">The host.</param>
    /// <param name="token">The token, or <c>null</c>.</param>
    /// <returns>The client.</returns>
    public HttpClient Client(PersonaAdminWebApplicationFactory factory, string? token)
    {
        ArgumentNullException.ThrowIfNull(factory);
        var client = factory.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri($"http://{Host}/") });
        if (token is not null)
        {
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        }

        return client;
    }
}

/// <summary>HTTP helpers for the library suites.</summary>
public static class PersonaLibraryHttp
{
    /// <summary>A valid create body.</summary>
    /// <param name="handle">The handle.</param>
    /// <returns>The body.</returns>
    public static Dictionary<string, object?> CreateBody(string handle) => new()
    {
        ["displayName"] = "County Emergency Management",
        ["handle"] = handle,
        ["personaType"] = "agency",
        ["bio"] = "Official updates.",
        ["voiceNotes"] = "Calm, factual, procedural.",
        ["backstory"] = "Formed after the 2019 flood.",
    };

    /// <summary>Sends a JSON request.</summary>
    /// <param name="client">The client.</param>
    /// <param name="method">The method.</param>
    /// <param name="path">The path.</param>
    /// <param name="body">The body (serialized), or <c>null</c> for <c>{}</c>.</param>
    /// <returns>The response.</returns>
    public static Task<HttpResponseMessage> SendAsync(HttpClient client, HttpMethod method, string path, object? body = null)
    {
        ArgumentNullException.ThrowIfNull(client);
        var request = new HttpRequestMessage(method, new Uri(path, UriKind.Relative))
        {
            Content = method == HttpMethod.Get
                ? null
                : new StringContent(body is null ? "{}" : JsonSerializer.Serialize(body), Encoding.UTF8, "application/json"),
        };
        return client.SendAsync(request);
    }
}
