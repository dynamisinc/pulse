namespace Pulse.WebApi.Tests.Features.DirectMessages;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Helpers;

/// <summary>
/// Seeding and HTTP helpers for the staff DM tests (stories 02 and 03): staff people enrolled on a <see cref="DmWorld"/>'s
/// exercise with live staff sessions, participant-held personas (a live participant enrollment naming the persona), and
/// the staff routes. Fresh GUIDs everywhere (no truncation).
/// </summary>
internal static class DmStaff
{
    public const string ConversationsUri = "/api/staff/dms/conversations";
    public const string SendUri = "/api/staff/dms/messages";

    public static string MessagesUri(Guid conversationId) => $"/api/staff/dms/conversations/{conversationId}/messages";

    /// <summary>
    /// Seeds a staff person enrolled on <paramref name="world"/>'s exercise in <paramref name="role"/>, with a live session
    /// bound to that exercise, or to <paramref name="sessionExerciseId"/> when given (a session on an exercise the person
    /// holds no enrollment on).
    /// </summary>
    public static async Task<StaffCaller> StaffAsync(
        MsSqlContainerFixture fixture, DmWorld world, string role, Guid? sessionExerciseId = null)
    {
        var personId = Guid.NewGuid();
        var token = $"dm-staff-{Guid.NewGuid():N}";
        var session = new Session
        {
            Id = Guid.NewGuid(),
            TokenHash = SessionTokens.Hash(token),
            RefreshTokenHash = SessionTokens.Hash(token + "-refresh"),
            Kind = "staff",
            ExerciseId = sessionExerciseId ?? world.ExerciseId,
            PrincipalId = personId.ToString(),
            StaffUserId = personId,
            PersonId = personId,
            Role = role,
            ActingHumanId = personId.ToString(),
            IssuedAt = DateTimeOffset.UtcNow.AddMinutes(-5),
            ExpiresAt = DateTimeOffset.UtcNow.AddHours(1),
            RefreshExpiresAt = DateTimeOffset.UtcNow.AddHours(8),
        };

        await using var seed = fixture.CreateContext();
        seed.StaffUsers.Add(StaffTenantSeed.StaffUserFor(personId));
        seed.Enrollments.Add(new Enrollment
        {
            Id = Guid.NewGuid(),
            ExerciseId = world.ExerciseId,
            PersonId = personId,
            Role = role,
            CreatedAt = DateTimeOffset.UtcNow,
        });
        seed.Sessions.Add(session);
        await seed.SaveChangesAsync();
        return new StaffCaller(token, personId, session.Id);
    }

    /// <summary>Marks <paramref name="personaId"/> as held by a participant: a live participant enrollment naming it.</summary>
    public static async Task HoldAsync(MsSqlContainerFixture fixture, DmWorld world, Guid personaId)
    {
        await using var seed = fixture.CreateContext();
        seed.Enrollments.Add(new Enrollment
        {
            Id = Guid.NewGuid(),
            ExerciseId = world.ExerciseId,
            Role = EnrollmentRoles.Participant,
            PersonaId = personaId,
            CreatedAt = DateTimeOffset.UtcNow,
        });
        await seed.SaveChangesAsync();
    }

    /// <summary>A participant: a persona held by a participant enrollment, with a live participant session.</summary>
    public static async Task<SeededSession> HeldParticipantAsync(MsSqlContainerFixture fixture, DmWorld world)
    {
        var participant = await world.AddParticipantAsync();
        await HoldAsync(fixture, world, participant.Persona);
        return participant;
    }

    /// <summary>
    /// Ends a session: revoked (logout / revoke-all) or, when <paramref name="revoke"/> is false, expired with no refresh
    /// window (so it can neither be used nor renewed).
    /// </summary>
    public static async Task EndSessionAsync(MsSqlContainerFixture fixture, Guid sessionId, bool revoke)
    {
        if (!revoke)
        {
            await SetSessionWindowsAsync(fixture, sessionId, TimeSpan.FromMinutes(-1), refresh: null);
            return;
        }

        await using var write = fixture.CreateContext();
        var now = DateTimeOffset.UtcNow;
        await write.Sessions.Where(session => session.Id == sessionId)
            .ExecuteUpdateAsync(set => set.SetProperty(session => session.RevokedAt, now));
    }

    /// <summary>
    /// Sets a session's access and refresh windows relative to now: a negative offset has closed, a positive one is open,
    /// and <c>null</c> refresh means the session has no refresh window.
    /// </summary>
    public static async Task SetSessionWindowsAsync(
        MsSqlContainerFixture fixture, Guid sessionId, TimeSpan access, TimeSpan? refresh)
    {
        await using var write = fixture.CreateContext();
        var now = DateTimeOffset.UtcNow;
        DateTimeOffset? refreshExpiresAt = refresh is { } window ? now.Add(window) : null;
        await write.Sessions.Where(session => session.Id == sessionId).ExecuteUpdateAsync(set => set
            .SetProperty(session => session.ExpiresAt, now.Add(access))
            .SetProperty(session => session.RefreshExpiresAt, refreshExpiresAt));
    }

    /// <summary>Archives a persona (as persona management does).</summary>
    public static async Task ArchivePersonaAsync(MsSqlContainerFixture fixture, Guid personaId)
    {
        await using var write = fixture.CreateContext();
        await write.Personas.IgnoreQueryFilters()
            .Where(persona => persona.Id == personaId)
            .ExecuteUpdateAsync(set => set.SetProperty(persona => persona.ArchivedAt, DateTimeOffset.UtcNow));
    }

    /// <summary>Soft-deletes messages by setting <c>DeletedAt</c>, as the demo reset (story 11) does.</summary>
    public static async Task RemoveMessagesAsync(MsSqlContainerFixture fixture, Guid conversationId, string? body = null)
    {
        await using var write = fixture.CreateContext();
        await write.DmMessages.IgnoreQueryFilters()
            .Where(message => message.ConversationId == conversationId && (body == null || message.Body == body))
            .ExecuteUpdateAsync(set => set.SetProperty(message => message.DeletedAt, DateTimeOffset.UtcNow));
    }

    public static Task<HttpResponseMessage> SendAsync(
        HttpClient client, Guid? sender, Guid? recipient, string? body, string? clientMessageId = null) =>
        client.PostAsJsonAsync(SendUri, new Dictionary<string, object?>
        {
            ["senderPersonaId"] = sender,
            ["recipientPersonaId"] = recipient,
            ["body"] = body,
            ["clientMessageId"] = clientMessageId ?? Guid.NewGuid().ToString(),
        });

    /// <summary>The conversation ids of a list response's items, in order.</summary>
    public static List<Guid> Ids(JsonElement page) =>
        page.GetProperty("items").EnumerateArray().Select(item => Guid.Parse(item.GetProperty("id").GetString()!)).ToList();

    /// <summary>The conversation id a participant send answered with.</summary>
    public static async Task<Guid> ConversationOfAsync(HttpResponseMessage sent) =>
        Guid.Parse((await Dm.JsonAsync(sent)).GetProperty("conversationId").GetString()!);
}

/// <summary>A seeded staff caller: the raw token, the person (the acting human, COR-018) and the session.</summary>
internal sealed record StaffCaller(string Token, Guid PersonId, Guid SessionId);
