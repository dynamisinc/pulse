namespace Pulse.WebApi.Tests.Features.DirectMessages;

using System;
using System.Linq;
using System.Net;
using System.Net.Http.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.DirectMessages;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// direct-messages/01, AC1 under concurrency: racing sends from both members, racing double-submits of one key (into a new
/// conversation, into an open one, and of a removed message), and racing mark-reads. The suite runs twice: on the default
/// database (<see cref="DmConcurrencyTests"/>) and under READ_COMMITTED_SNAPSHOT, the isolation Azure SQL runs in
/// production (<see cref="DmConcurrencyRcsiTests"/>), so a pass cannot come from a reader blocking on a writer's lock.
/// </summary>
public abstract class DmConcurrencyTestsBase
{
    /// <summary>Racing requests per member: inside one session's rate-limit burst.</summary>
    private const int Racers = 8;

    private readonly MsSqlContainerFixture _fixture;

    protected DmConcurrencyTestsBase(MsSqlContainerFixture fixture)
    {
        ArgumentNullException.ThrowIfNull(fixture);
        _fixture = fixture;
    }

    [RequiresDockerFact]
    public async Task ConcurrentSends_FromBothMembers_GetDistinctGapFreeSequences_InOneConversation()
    {
        const int PerMember = Racers;
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync();
        var bob = await world.AddParticipantAsync();

        await using var host = Dm.Host(_fixture);
        using var aliceClient = host.ClientFor(world.Host, alice.Token);
        using var bobClient = host.ClientFor(world.Host, bob.Token);

        // No conversation exists yet, so both members' FIRST sends race to open it, alongside every later send.
        var sends = Enumerable.Range(0, PerMember)
            .SelectMany(i => new[]
            {
                Dm.SendAsync(aliceClient, bob.Persona, $"alice {i}", $"a-{i}"),
                Dm.SendAsync(bobClient, alice.Persona, $"bob {i}", $"b-{i}"),
            })
            .ToList();
        var responses = await Task.WhenAll(sends);

        responses.Select(response => response.StatusCode).Should().OnlyContain(
            status => status == HttpStatusCode.OK, "a lost race is retried, never surfaced");

        var counts = await Dm.CountAsync(_fixture, world.ExerciseId);
        counts.Conversations.Should().Be(1, "racing first sends still open exactly one conversation for the pair");
        counts.Messages.Should().Be(PerMember * 2);
        counts.DmEvents.Should().Be(PerMember * 2, "a discarded attempt's event is discarded with it");

        var stored = await Dm.MessagesAsync(_fixture, world.ExerciseId);
        stored.Select(message => message.Sequence).Should().Equal(
            Enumerable.Range(1, PerMember * 2).Select(n => (long)n), "sequences are distinct and gap-free");
        stored.Select(message => message.ConversationId).Distinct().Should().ContainSingle();
        stored.Count(message => message.SenderPersonaId == alice.Persona).Should().Be(PerMember);

        await using var read = _fixture.CreateContext();
        (await read.DmConversations.IgnoreQueryFilters().SingleAsync(row => row.ExerciseId == world.ExerciseId))
            .LastSequence.Should().Be(PerMember * 2);
    }

    [RequiresDockerFact]
    public async Task ConcurrentDoubleSubmits_IntoANewConversation_StoreOneMessage_AndLeaveNoGap()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync();
        var bob = await world.AddPersonaAsync();

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(world.Host, alice.Token);

        // No conversation yet: every copy races to open it as well as to store the message.
        var responses = await Task.WhenAll(
            Enumerable.Range(0, Racers).Select(_ => Dm.SendAsync(client, bob, "said once", "double-new")));

        await AssertOneStoredSendAsync(responses, expectedSequence: 1);
        (await Dm.CountAsync(_fixture, world.ExerciseId)).Should().Be((1, 1, 0, 1), "one conversation, message and event");
        (await LastSequenceAsync(world.ExerciseId)).Should().Be(1, "the replays took no number");

        (await Dm.JsonAsync(await Dm.SendAsync(client, bob, "next"))).GetProperty("sequence").GetInt64()
            .Should().Be(2, "a fresh send takes the very next number: the replays left no gap");
    }

    [RequiresDockerFact]
    public async Task ConcurrentDoubleSubmits_IntoAnOpenConversation_StoreOneMessage_AndLeaveNoGap()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync();
        var bob = await world.AddPersonaAsync();

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(world.Host, alice.Token);
        (await Dm.SendAsync(client, bob, "opening")).StatusCode.Should().Be(HttpStatusCode.OK);

        var responses = await Task.WhenAll(
            Enumerable.Range(0, Racers).Select(_ => Dm.SendAsync(client, bob, "said once", "double-open")));

        await AssertOneStoredSendAsync(responses, expectedSequence: 2);
        (await Dm.CountAsync(_fixture, world.ExerciseId)).Should().Be((1, 2, 0, 2), "the opener plus ONE copy, one event each");
        (await LastSequenceAsync(world.ExerciseId)).Should().Be(2, "the replays took no number");

        (await Dm.JsonAsync(await Dm.SendAsync(client, bob, "next"))).GetProperty("sequence").GetInt64()
            .Should().Be(3, "a fresh send takes the very next number: the replays left no gap");
    }

    [RequiresDockerFact]
    public async Task ConcurrentRetriesOfARemovedMessage_AreAll409_AndLeaveNoGap()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync();
        var bob = await world.AddPersonaAsync();

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(world.Host, alice.Token);
        (await Dm.SendAsync(client, bob, "to be removed", "removed-race")).StatusCode.Should().Be(HttpStatusCode.OK);

        await using (var write = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = world.ExerciseId }))
        {
            write.DmMessages.Remove(write.DmMessages.Single()); // ISoftDeletable: stamps DeletedAt, keeps the row
            await write.SaveChangesAsync();
        }

        var before = await Dm.CountAsync(_fixture, world.ExerciseId);
        var responses = await Task.WhenAll(
            Enumerable.Range(0, Racers).Select(_ => Dm.SendAsync(client, bob, "to be removed", "removed-race")));

        responses.Select(response => response.StatusCode).Should().OnlyContain(
            status => status == HttpStatusCode.Conflict, "every copy names the removed message");
        foreach (var response in responses)
        {
            (await Dm.JsonAsync(response)).GetProperty("reason").GetString().Should().Be(DmRefusalDto.MessageRemovedReason);
        }

        (await Dm.CountAsync(_fixture, world.ExerciseId)).Should().Be(before, "refused retries write and emit nothing");
        (await LastSequenceAsync(world.ExerciseId)).Should().Be(1, "the refused retries took no number");

        (await Dm.JsonAsync(await Dm.SendAsync(client, bob, "next"))).GetProperty("sequence").GetInt64()
            .Should().Be(2, "a fresh send takes the very next number: the refusals left no gap");
    }

    [RequiresDockerFact]
    public async Task ConcurrentMarkReads_NeverMoveTheMarkerBackwards()
    {
        const int Messages = Racers;
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync();
        var bob = await world.AddParticipantAsync();

        await using var host = Dm.Host(_fixture);
        using var aliceClient = host.ClientFor(world.Host, alice.Token);
        using var bobClient = host.ClientFor(world.Host, bob.Token);

        Guid conversation = default;
        for (var i = 0; i < Messages; i++)
        {
            conversation = (await Dm.JsonAsync(await Dm.SendAsync(aliceClient, bob.Persona, $"m{i}")))
                .GetProperty("conversationId").GetGuid();
        }

        // Every marker from the highest down, all at once (the first mark-read also races to create the row).
        var marks = Enumerable.Range(1, Messages).Reverse()
            .Select(n => bobClient.PostAsJsonAsync(Dm.ReadUri(conversation), new { upToSequence = n }))
            .ToList();
        (await Task.WhenAll(marks)).Select(response => response.StatusCode).Should().OnlyContain(
            status => status == HttpStatusCode.NoContent);

        await using var read = _fixture.CreateContext();
        var state = await read.DmReadStates.IgnoreQueryFilters()
            .SingleAsync(row => row.ExerciseId == world.ExerciseId && row.PersonaId == bob.Persona);
        state.LastReadSequence.Should().Be(Messages, "a lower mark-read landing last never moves the marker backwards");

        (await bobClient.PostAsJsonAsync(Dm.ReadUri(conversation), new { upToSequence = 1 })).StatusCode
            .Should().Be(HttpStatusCode.NoContent);
        (await read.DmReadStates.IgnoreQueryFilters().AsNoTracking().SingleAsync(row => row.Id == state.Id))
            .LastReadSequence.Should().Be(Messages, "an older marker is a no-op");
    }

    /// <summary>Every racing copy answered 200 with the SAME stored message at <paramref name="expectedSequence"/>.</summary>
    private static async Task AssertOneStoredSendAsync(HttpResponseMessage[] responses, long expectedSequence)
    {
        responses.Select(response => response.StatusCode).Should().OnlyContain(
            status => status == HttpStatusCode.OK, "a double-submit is answered like the first send, never a 500");
        var bodies = await Task.WhenAll(responses.Select(Dm.JsonAsync));
        bodies.Select(body => body.GetProperty("id").GetString()).Distinct().Should().ContainSingle(
            "every copy is answered with the one stored message");
        bodies[0].GetProperty("sequence").GetInt64().Should().Be(expectedSequence);
    }

    private async Task<long> LastSequenceAsync(Guid exerciseId)
    {
        await using var read = _fixture.CreateContext();
        return (await read.DmConversations.IgnoreQueryFilters().SingleAsync(row => row.ExerciseId == exerciseId)).LastSequence;
    }
}

/// <summary>The concurrency suite on the default test database.</summary>
[Collection(MsSqlCollection.Name)]
public sealed class DmConcurrencyTests : DmConcurrencyTestsBase
{
    public DmConcurrencyTests(MsSqlContainerFixture fixture)
        : base(fixture)
    {
    }
}

/// <summary>The concurrency suite under READ_COMMITTED_SNAPSHOT ON (Azure SQL's production isolation).</summary>
[Collection(MsSqlRcsiCollection.Name)]
public sealed class DmConcurrencyRcsiTests : DmConcurrencyTestsBase
{
    public DmConcurrencyRcsiTests(MsSqlRcsiFixture rcsi)
        : base((rcsi ?? throw new ArgumentNullException(nameof(rcsi))).Sql)
    {
    }
}
