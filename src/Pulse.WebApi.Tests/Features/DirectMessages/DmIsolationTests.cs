namespace Pulse.WebApi.Tests.Features.DirectMessages;

using System;
using System.Linq;
using System.Net;
using System.Net.Http.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// direct-messages/01, AC2 (COR-001, always Critical): a recipient, conversation or message from ANOTHER exercise is
/// refused (400 for a recipient in a send body, 404 for a conversation id), nothing is written or emitted, and the rows
/// really exist (so each refusal is the scope closing the door, not an empty table). Real <c>Program</c> host, real SQL.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class DmIsolationTests
{
    private readonly MsSqlContainerFixture _fixture;

    public DmIsolationTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task CrossExerciseRecipient_IsRefused_NothingWritten()
    {
        var a = await DmWorld.SeedAsync(_fixture);
        var b = await DmWorld.SeedAsync(_fixture);
        var sender = await a.AddParticipantAsync();
        var foreignPersona = await b.AddPersonaAsync();

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(a.Host, sender.Token);

        var response = await Dm.SendAsync(client, foreignPersona, "hello from another exercise");

        response.StatusCode.Should().Be(
            HttpStatusCode.BadRequest, "a recipient in a send body from another exercise is refused with 400 (COR-001)");
        (await Dm.CountAsync(_fixture, a.ExerciseId)).Should().Be((0, 0, 0, 0), "nothing is written or emitted in A");
        (await Dm.CountAsync(_fixture, b.ExerciseId)).Should().Be((0, 0, 0, 0), "and nothing leaks into B either");

        await using var read = _fixture.CreateContext();
        (await read.Personas.IgnoreQueryFilters().AnyAsync(persona => persona.Id == foreignPersona)).Should().BeTrue(
            "the persona exists: the refusal is the scope, not an unknown id");
    }

    [RequiresDockerFact]
    public async Task ArchivedRecipient_IsRefusedExactlyLikeAnUnknownOrForeignOne_NothingWritten()
    {
        var a = await DmWorld.SeedAsync(_fixture);
        var b = await DmWorld.SeedAsync(_fixture);
        var sender = await a.AddParticipantAsync();
        var archived = await a.AddPersonaAsync();
        var foreignPersona = await b.AddPersonaAsync();

        await using (var write = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = a.ExerciseId }))
        {
            (await write.Personas.SingleAsync(persona => persona.Id == archived)).ArchivedAt = DateTimeOffset.UtcNow;
            await write.SaveChangesAsync();
        }

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(a.Host, sender.Token);

        var toArchived = await Dm.SendAsync(client, archived, "hello");
        var toUnknown = await Dm.SendAsync(client, Guid.NewGuid(), "hello");
        var toForeign = await Dm.SendAsync(client, foreignPersona, "hello");

        toArchived.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        var archivedBody = await toArchived.Content.ReadAsStringAsync();
        archivedBody.Should().Be(
            await toUnknown.Content.ReadAsStringAsync(), "an archived recipient is indistinguishable from an unknown id");
        archivedBody.Should().Be(
            await toForeign.Content.ReadAsStringAsync(), "and from another exercise's persona: the refusal reveals nothing");
        toUnknown.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        toForeign.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await Dm.CountAsync(_fixture, a.ExerciseId)).Should().Be((0, 0, 0, 0), "nothing is written or emitted");
    }

    [RequiresDockerFact]
    public async Task CrossExerciseConversationRead_Returns404()
    {
        var a = await DmWorld.SeedAsync(_fixture);
        var b = await DmWorld.SeedAsync(_fixture);
        var bSender = await b.AddParticipantAsync();
        var bRecipient = await b.AddParticipantAsync();
        var aCaller = await a.AddParticipantAsync();

        await using var host = Dm.Host(_fixture);
        Guid foreignConversation;
        using (var bClient = host.ClientFor(b.Host, bSender.Token))
        {
            var sent = await Dm.SendAsync(bClient, bRecipient.Persona, "private to exercise B");
            sent.StatusCode.Should().Be(HttpStatusCode.OK);
            foreignConversation = Guid.Parse((await Dm.JsonAsync(sent)).GetProperty("conversationId").GetString()!);
        }

        using var aClient = host.ClientFor(a.Host, aCaller.Token);

        (await aClient.GetAsync(Dm.MessagesUri(foreignConversation))).StatusCode.Should().Be(
            HttpStatusCode.NotFound, "another exercise's conversation id reads exactly like an unknown id (IDOR)");

        var list = await aClient.GetAsync(Dm.ConversationsUri);
        list.StatusCode.Should().Be(HttpStatusCode.OK);
        (await Dm.JsonAsync(list)).GetArrayLength().Should().Be(0, "A's list never includes B's conversation");
        (await list.Content.ReadAsStringAsync()).Should().NotContain("private to exercise B");

        // Even a session holding one of B's personas, presented on A's host, is refused before any read (host binding).
        using var crossClient = host.ClientFor(a.Host, bRecipient.Token);
        (await crossClient.GetAsync(Dm.MessagesUri(foreignConversation))).StatusCode.Should().Be(HttpStatusCode.Forbidden);

        // The rows exist, and the central filter alone (no membership) still closes A's scope on them.
        await using var scopedToA = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = a.ExerciseId });
        (await scopedToA.DmConversations.CountAsync()).Should().Be(0);
        (await scopedToA.DmMessages.FindAsync(
            (await Dm.MessagesAsync(_fixture, b.ExerciseId)).Single().Id)).Should().BeNull("FindAsync by a known B id is null in A");
        (await scopedToA.DmConversations.IgnoreQueryFilters().AnyAsync(row => row.Id == foreignConversation)).Should().BeTrue();

        await using var unscoped = _fixture.CreateContext(new ExerciseContext());
        (await unscoped.DmMessages.CountAsync()).Should().Be(0, "an unset scope sees zero DM rows (fail closed)");
        (await unscoped.DmConversations.CountAsync()).Should().Be(0);
        (await unscoped.DmReadStates.CountAsync()).Should().Be(0);
    }

    [RequiresDockerFact]
    public async Task CrossExerciseConversationSend_Returns404()
    {
        // The participant write that names a conversation by id is the read marker: another exercise's conversation is 404
        // and no read state is written in either exercise.
        var a = await DmWorld.SeedAsync(_fixture);
        var b = await DmWorld.SeedAsync(_fixture);
        var bSender = await b.AddParticipantAsync();
        var bRecipient = await b.AddParticipantAsync();
        var aCaller = await a.AddParticipantAsync();

        await using var host = Dm.Host(_fixture);
        Guid foreignConversation;
        using (var bClient = host.ClientFor(b.Host, bSender.Token))
        {
            var sent = await Dm.SendAsync(bClient, bRecipient.Persona, "B only");
            foreignConversation = Guid.Parse((await Dm.JsonAsync(sent)).GetProperty("conversationId").GetString()!);
        }

        var before = await Dm.CountAsync(_fixture, b.ExerciseId);

        using var aClient = host.ClientFor(a.Host, aCaller.Token);
        var response = await aClient.PostAsJsonAsync(Dm.ReadUri(foreignConversation), new { upToSequence = 1 });

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await Dm.CountAsync(_fixture, a.ExerciseId)).Should().Be((0, 0, 0, 0));
        (await Dm.CountAsync(_fixture, b.ExerciseId)).Should().Be(before, "nothing changed in B");
    }
}
