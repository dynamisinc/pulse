namespace Pulse.WebApi.Tests.Features.DirectMessages;

using System;
using System.Collections.Generic;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// direct-messages/01, AC3: per-conversation access. A session lists and reads only conversations one of its identities is
/// a member of; a non-member gets the same 404 as an unknown id. A read-only/observer (COR-015), staff or persona-less
/// session gets 403 on every DM route, and a staff session cannot send here.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class DmAccessTests
{
    private readonly MsSqlContainerFixture _fixture;

    public DmAccessTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task NonMemberRead_Returns404()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync();
        var bob = await world.AddParticipantAsync();
        var mallory = await world.AddParticipantAsync();

        await using var host = Dm.Host(_fixture);
        Guid conversation;
        using (var aliceClient = host.ClientFor(world.Host, alice.Token))
        {
            var sent = await Dm.SendAsync(aliceClient, bob.Persona, "between alice and bob");
            conversation = Guid.Parse((await Dm.JsonAsync(sent)).GetProperty("conversationId").GetString()!);
        }

        using var malloryClient = host.ClientFor(world.Host, mallory.Token);

        var nonMember = await malloryClient.GetAsync(Dm.MessagesUri(conversation));
        var unknown = await malloryClient.GetAsync(Dm.MessagesUri(Guid.NewGuid()));
        nonMember.StatusCode.Should().Be(HttpStatusCode.NotFound, "a non-member cannot read the conversation");
        unknown.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await nonMember.Content.ReadAsStringAsync()).Should().Be(
            await unknown.Content.ReadAsStringAsync(), "a non-member's 404 is indistinguishable from an unknown id");

        (await malloryClient.GetAsync($"{Dm.MessagesUri(conversation)}?before=0&limit=500")).StatusCode.Should().Be(
            HttpStatusCode.NotFound, "membership is checked before paging, so a 400 never confirms the conversation exists");

        (await malloryClient.PostAsJsonAsync(Dm.ReadUri(conversation), new { upToSequence = 1 })).StatusCode
            .Should().Be(HttpStatusCode.NotFound, "a non-member cannot move a read marker either");

        var list = await malloryClient.GetAsync(Dm.ConversationsUri);
        (await Dm.JsonAsync(list)).GetArrayLength().Should().Be(0, "a non-member's list never shows the conversation");
        (await Dm.CountAsync(_fixture, world.ExerciseId)).ReadStates.Should().Be(0);

        // Control: the members DO read it, so the 404 above is the membership check.
        using var bobClient = host.ClientFor(world.Host, bob.Token);
        (await bobClient.GetAsync(Dm.MessagesUri(conversation))).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [RequiresDockerFact]
    public async Task ReadOnlySession_Returns403()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync();
        var bob = await world.AddPersonaAsync();
        await using var host = Dm.Host(_fixture);
        var conversation = await SeedConversationAsync(host, world, alice, bob);

        // The read-only session even carries a persona binding, so a 403 cannot be "no persona".
        var readOnly = await world.AddSessionAsync(alice.Persona, kind: "readonly", isReadOnly: true);

        using var client = host.ClientFor(world.Host, readOnly.Token);

        foreach (var (route, response) in await HitEveryRouteAsync(client, conversation, bob))
        {
            response.StatusCode.Should().Be(HttpStatusCode.Forbidden, "a read-only/observer session is refused on {0} (COR-015)", route);
        }

        (await Dm.CountAsync(_fixture, world.ExerciseId)).Should().Be((1, 1, 0, 1), "only the seeding send was ever written");
    }

    [RequiresDockerFact]
    public async Task StaffSession_CannotSend()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync();
        var bob = await world.AddPersonaAsync();
        await using var host = Dm.Host(_fixture);
        var conversation = await SeedConversationAsync(host, world, alice, bob);

        var staffNoPersona = await world.AddSessionAsync(personaId: null, kind: "staff");

        // A staff session holding a persona (persona operation) is still not a participant identity on this route.
        var staffWithPersona = await world.AddSessionAsync(alice.Persona, kind: "staff");

        foreach (var staff in new[] { staffNoPersona, staffWithPersona })
        {
            using var client = host.ClientFor(world.Host, staff.Token);
            foreach (var (route, response) in await HitEveryRouteAsync(client, conversation, bob))
            {
                response.StatusCode.Should().Be(
                    HttpStatusCode.Forbidden, "a staff session has no participant DM identity, so {0} is refused", route);
            }
        }

        (await Dm.CountAsync(_fixture, world.ExerciseId)).Should().Be((1, 1, 0, 1), "no staff send was stored or emitted");
    }

    [RequiresDockerFact]
    public async Task PersonalessParticipantSession_Returns403_AndAnonymousIs401()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var bob = await world.AddPersonaAsync();
        var personaless = await world.AddSessionAsync(personaId: null);

        await using var host = Dm.Host(_fixture);
        using (var client = host.ClientFor(world.Host, personaless.Token))
        {
            foreach (var (route, response) in await HitEveryRouteAsync(client, Guid.NewGuid(), bob))
            {
                response.StatusCode.Should().Be(HttpStatusCode.Forbidden, "a persona-less session has no DM identity ({0})", route);
            }
        }

        using var anonymous = host.ClientFor(world.Host, bearerToken: null);
        foreach (var (route, response) in await HitEveryRouteAsync(anonymous, Guid.NewGuid(), bob))
        {
            response.StatusCode.Should().Be(HttpStatusCode.Unauthorized, "no session, no DMs ({0})", route);
        }

        (await Dm.CountAsync(_fixture, world.ExerciseId)).Should().Be((0, 0, 0, 0));
    }

    /// <summary>Opens a conversation through the real send route and returns its id.</summary>
    private static async Task<Guid> SeedConversationAsync(DmTestHost host, DmWorld world, SeededSession sender, Guid recipient)
    {
        using var client = host.ClientFor(world.Host, sender.Token);
        var sent = await Dm.SendAsync(client, recipient, "seed message");
        sent.StatusCode.Should().Be(HttpStatusCode.OK);
        return Guid.Parse((await Dm.JsonAsync(sent)).GetProperty("conversationId").GetString()!);
    }

    private static async Task<List<(string Route, HttpResponseMessage Response)>> HitEveryRouteAsync(
        HttpClient client, Guid conversation, Guid recipient) =>
    [
        ("GET conversations", await client.GetAsync(Dm.ConversationsUri)),
        ("GET messages", await client.GetAsync(Dm.MessagesUri(conversation))),
        ("POST messages", await Dm.SendAsync(client, recipient, "should never be stored")),
        ("POST read", await client.PostAsJsonAsync(Dm.ReadUri(conversation), new { upToSequence = 1 })),
    ];
}
