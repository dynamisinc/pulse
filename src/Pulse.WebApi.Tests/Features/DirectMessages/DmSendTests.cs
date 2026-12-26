namespace Pulse.WebApi.Tests.Features.DirectMessages;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Features.DirectMessages;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// direct-messages/01: the send path and the participant reads, end to end through the real <c>Program</c> host and real
/// SQL. AC1 (one conversation per pair, sequence, server-side attribution, idempotent retry), AC4 (order by sequence),
/// AC5 (sanitize, stored script, length, request cap, rate limit), AC6 (exactly one <c>dm</c> event, no body; a client
/// <c>dm</c> refused), AC7 (paused / frozen 409, lifecycle gate), AC8 (the switch off answers 404), plus the list's
/// counterpart, preview, <c>fromSelf</c> and unread count and the read marker.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class DmSendTests
{
    private readonly MsSqlContainerFixture _fixture;

    public DmSendTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    // ---- AC1 -------------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task Send_CreatesOneConversationPerPair_WithSequence_AndServerSideAttribution()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync();
        var bob = await world.AddParticipantAsync();

        await using var host = Dm.Host(_fixture);
        using var aliceClient = host.ClientFor(world.Host, alice.Token);
        using var bobClient = host.ClientFor(world.Host, bob.Token);

        // The body tries to claim a sender, origin, acting human and exercise; all are ignored.
        var forged = await aliceClient.PostAsJsonAsync(Dm.SendUri, new Dictionary<string, object?>
        {
            ["recipientPersonaId"] = bob.Persona,
            ["body"] = "first",
            ["clientMessageId"] = "c-1",
            ["senderPersonaId"] = bob.Persona,
            ["origin"] = "controller-as-persona",
            ["actingHumanId"] = "someone-else",
            ["exerciseId"] = Guid.NewGuid(),
        });
        forged.StatusCode.Should().Be(HttpStatusCode.OK);
        var first = await Dm.JsonAsync(forged);
        first.GetProperty("sequence").GetInt64().Should().Be(1);
        first.GetProperty("fromSelf").GetBoolean().Should().BeTrue();
        first.GetProperty("senderPersonaId").GetString().Should().Be(alice.Persona.ToString());

        var reply = await Dm.JsonAsync(await Dm.SendAsync(bobClient, alice.Persona, "reply"));
        var third = await Dm.JsonAsync(await Dm.SendAsync(aliceClient, bob.Persona, "third"));

        reply.GetProperty("conversationId").GetString().Should().Be(
            first.GetProperty("conversationId").GetString(), "B writing to A reuses A's conversation with B");
        reply.GetProperty("sequence").GetInt64().Should().Be(2);
        third.GetProperty("sequence").GetInt64().Should().Be(3);

        var counts = await Dm.CountAsync(_fixture, world.ExerciseId);
        counts.Conversations.Should().Be(1, "exactly one conversation per persona pair");
        counts.Messages.Should().Be(3);

        var stored = await Dm.MessagesAsync(_fixture, world.ExerciseId);
        stored[0].SenderPersonaId.Should().Be(alice.Persona, "the sender is the session's persona, never the body's");
        stored[0].Origin.Should().Be("participant");
        stored[0].ActingHumanId.Should().Be(alice.ActingHumanId);
        stored[0].ExerciseId.Should().Be(world.ExerciseId);
        stored[0].CreatedScenarioTime.Should().Be(DmWorld.ScenarioTime, "scenario time is the exercise's, not the client's");
        stored[1].ActingHumanId.Should().Be(bob.ActingHumanId);
    }

    [RequiresDockerFact]
    public async Task RetryWithTheSameClientMessageId_StoresNothingNew()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync();
        var bob = await world.AddPersonaAsync();

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(world.Host, alice.Token);

        var first = await Dm.SendAsync(client, bob, "only once", "retry-key");
        var retry = await Dm.SendAsync(client, bob, "only once", "retry-key");
        var retryDifferentBody = await Dm.SendAsync(client, bob, "changed my mind", "retry-key");

        first.StatusCode.Should().Be(HttpStatusCode.OK);
        retry.StatusCode.Should().Be(HttpStatusCode.OK, "a retry succeeds exactly like the first send");
        (await retry.Content.ReadAsStringAsync()).Should().Be(await first.Content.ReadAsStringAsync());
        (await Dm.JsonAsync(retryDifferentBody)).GetProperty("body").GetString().Should().Be(
            "only once", "the key names the stored message; a retry never rewrites it");

        (await Dm.CountAsync(_fixture, world.ExerciseId)).Should().Be(
            (1, 1, 0, 1), "one message and one event however often the client retries");
    }

    [RequiresDockerFact]
    public async Task RetryOfARemovedMessage_Is409_AndNeverReplaysTheBody()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync();
        var bob = await world.AddPersonaAsync();

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(world.Host, alice.Token);

        const string Removed = "the shelter on Elm is full";
        (await Dm.SendAsync(client, bob, Removed, "removed-key")).StatusCode.Should().Be(HttpStatusCode.OK);

        await using (var write = _fixture.CreateContext(new Pulse.WebApi.Data.ExerciseContext { CurrentExerciseId = world.ExerciseId }))
        {
            write.DmMessages.Remove(write.DmMessages.Single()); // ISoftDeletable: stamps DeletedAt, keeps the row
            await write.SaveChangesAsync();
        }

        var before = await Dm.CountAsync(_fixture, world.ExerciseId);
        var retry = await Dm.SendAsync(client, bob, Removed, "removed-key");

        retry.StatusCode.Should().Be(HttpStatusCode.Conflict, "the key names a message that no longer exists to replay");
        var text = await retry.Content.ReadAsStringAsync();
        text.Should().NotContain("Elm", "a removed body never comes back through an idempotent replay");
        (await Dm.JsonAsync(retry)).GetProperty("reason").GetString().Should().Be(DmRefusalDto.MessageRemovedReason);
        (await Dm.CountAsync(_fixture, world.ExerciseId)).Should().Be(before, "a refused retry writes and emits nothing");
    }

    [RequiresDockerFact]
    public async Task ASecondMember_ReusingTheFirstMembersKey_SendsANewMessage()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync();
        var bob = await world.AddParticipantAsync();

        await using var host = Dm.Host(_fixture);
        using var aliceClient = host.ClientFor(world.Host, alice.Token);
        using var bobClient = host.ClientFor(world.Host, bob.Token);

        var fromAlice = await Dm.JsonAsync(await Dm.SendAsync(aliceClient, bob.Persona, "alice's words", "shared-key"));
        var bobSend = await Dm.SendAsync(bobClient, alice.Persona, "bob's words", "shared-key");

        bobSend.StatusCode.Should().Be(HttpStatusCode.OK);
        var fromBob = await Dm.JsonAsync(bobSend);
        fromBob.GetProperty("id").GetString().Should().NotBe(
            fromAlice.GetProperty("id").GetString(), "the key is per sender: Bob's send is never answered with Alice's message");
        fromBob.GetProperty("body").GetString().Should().Be("bob's words");
        fromBob.GetProperty("senderPersonaId").GetString().Should().Be(bob.Persona.ToString());
        fromBob.GetProperty("fromSelf").GetBoolean().Should().BeTrue();
        fromBob.GetProperty("sequence").GetInt64().Should().Be(2);

        (await Dm.CountAsync(_fixture, world.ExerciseId)).Should().Be((1, 2, 0, 2), "two senders, two messages, two events");
    }

    [RequiresDockerFact]
    public async Task ConcurrentSends_FromBothMembers_GetDistinctGapFreeSequences_InOneConversation()
    {
        const int PerMember = 8; // inside one session's rate-limit burst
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

    // ---- AC4: order by sequence ------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task Messages_AreOrderedBySequence_NotTime_AndPage()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync();
        var bob = await world.AddPersonaAsync();

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(world.Host, alice.Token);

        Guid conversation = Guid.Empty;
        for (var i = 1; i <= 5; i++)
        {
            var sent = await Dm.JsonAsync(await Dm.SendAsync(client, bob, $"m{i}"));
            conversation = Guid.Parse(sent.GetProperty("conversationId").GetString()!);
        }

        // Every message carries the SAME scenario instant (the clock is not running), so only the sequence can order them.
        var all = await Dm.JsonAsync(await client.GetAsync(Dm.MessagesUri(conversation)));
        all.EnumerateArray().Select(m => m.GetProperty("body").GetString()).Should().Equal("m1", "m2", "m3", "m4", "m5");

        var page = await Dm.JsonAsync(await client.GetAsync($"{Dm.MessagesUri(conversation)}?before=5&limit=2"));
        page.EnumerateArray().Select(m => m.GetProperty("sequence").GetInt64()).Should().Equal(3, 4);

        (await client.GetAsync($"{Dm.MessagesUri(conversation)}?limit=0")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await client.GetAsync($"{Dm.MessagesUri(conversation)}?limit=101")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await client.GetAsync($"{Dm.MessagesUri(conversation)}?before=0")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    // ---- AC5: content security -------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task Body_IsSanitized_AndAStoredScriptIsStripped()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync();
        var bob = await world.AddPersonaAsync();

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(world.Host, alice.Token);

        var response = await Dm.SendAsync(
            client, bob, "<b>Shelter</b> open<script>alert('x')</script> <img src=x onerror=alert(1)>now");

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await Dm.JsonAsync(response)).GetProperty("body").GetString().Should().Be("Shelter open now");
        var stored = (await Dm.MessagesAsync(_fixture, world.ExerciseId)).Single();
        stored.Body.Should().Be("Shelter open now", "the stored body is tag-stripped, never encoded (NFR-004)");
        stored.Body.Should().NotContain("<").And.NotContain("alert");

        var list = await client.GetAsync(Dm.ConversationsUri);
        (await Dm.JsonAsync(list))[0].GetProperty("lastMessage").GetProperty("preview").GetString()
            .Should().Be("Shelter open now", "the preview is the sanitized plain text");
    }

    [RequiresDockerFact]
    public async Task EmptyAfterSanitizing_OrTooLong_OrMissingFields_Is400_AndWritesNothing()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync();
        var bob = await world.AddPersonaAsync();

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(world.Host, alice.Token);

        (await Dm.SendAsync(client, bob, "<script>only a script</script>")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await Dm.SendAsync(client, bob, "   ")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await Dm.SendAsync(client, bob, null)).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await Dm.SendAsync(client, null, "no recipient")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await Dm.SendAsync(client, Guid.NewGuid(), "unknown recipient")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await Dm.SendAsync(client, alice.Persona, "to myself")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await client.PostAsJsonAsync(Dm.SendUri, new { recipientPersonaId = bob, body = "no key" }))
            .StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await Dm.SendAsync(client, bob, "key too long", new string('k', 65))).StatusCode.Should().Be(HttpStatusCode.BadRequest);

        // 1,000 code points is the limit, counted in code points (an emoji is ONE, though it is two UTF-16 units).
        (await Dm.SendAsync(client, bob, new string('a', 1001))).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await Dm.SendAsync(client, bob, string.Concat(Enumerable.Repeat("\U0001F600", 1001))))
            .StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await Dm.CountAsync(_fixture, world.ExerciseId)).Should().Be((0, 0, 0, 0), "a refused send writes and emits nothing");

        (await Dm.SendAsync(client, bob, string.Concat(Enumerable.Repeat("\U0001F600", 1000))))
            .StatusCode.Should().Be(HttpStatusCode.OK, "1,000 emoji are 1,000 code points: at the limit, not over it");
        (await Dm.SendAsync(client, bob, new string('a', 1000))).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [RequiresDockerFact]
    public async Task Sends_AreRateLimitedPerSession()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync();
        var carol = await world.AddParticipantAsync();
        var bob = await world.AddPersonaAsync();

        await using var host = Dm.Host(_fixture);
        using var aliceClient = host.ClientFor(world.Host, alice.Token);

        var statuses = new List<HttpStatusCode>();
        for (var i = 0; i <= DmRateLimiterPolicy.TokenLimit; i++)
        {
            statuses.Add((await Dm.SendAsync(aliceClient, bob, $"burst {i}")).StatusCode);
        }

        statuses.Take(DmRateLimiterPolicy.TokenLimit).Should().OnlyContain(status => status == HttpStatusCode.OK);
        statuses.Last().Should().Be(HttpStatusCode.TooManyRequests, "the burst beyond the bucket is refused (NFR-009)");

        using var carolClient = host.ClientFor(world.Host, carol.Token);
        (await Dm.SendAsync(carolClient, bob, "another session")).StatusCode.Should().Be(
            HttpStatusCode.OK, "the bucket is per session: alice's burst does not throttle carol");
    }

    // ---- AC6: telemetry --------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task EachStoredMessage_EmitsExactlyOneDmEvent_WithoutTheBody()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync();
        var bob = await world.AddPersonaAsync();

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(world.Host, alice.Token);

        const string Secret = "the bridge on Route 9 is out";
        var sent = await Dm.JsonAsync(await Dm.SendAsync(client, bob, Secret));

        var events = await Dm.DmEventsAsync(_fixture, world.ExerciseId);
        var stored = (await Dm.MessagesAsync(_fixture, world.ExerciseId)).Single();
        var dm = events.Should().ContainSingle("exactly one dm event per stored message").Subject;

        dm.Channel.Should().Be("social");
        dm.Actor.Kind.Should().Be("persona");
        dm.Actor.PersonaId.Should().Be(alice.Persona.ToString());
        dm.Actor.ActingHumanId.Should().Be(alice.ActingHumanId);
        dm.Actor.SessionId.Should().Be(alice.SessionId.ToString());
        dm.Origin.Should().Be("participant");
        dm.ScenarioTime.Should().Be(DmWorld.ScenarioTime);
        dm.WallClockTime.Should().Be(stored.CreatedWallClock, "one server clock read is shared by the row and its event");
        dm.TimeZone.Should().Be("America/Chicago");
        dm.Target!.EntityType.Should().Be("dm_message");
        dm.Target.EntityId.Should().Be(stored.Id.ToString());

        using var payload = JsonDocument.Parse(dm.Payload!);
        payload.RootElement.GetProperty("conversationId").GetString().Should().Be(sent.GetProperty("conversationId").GetString());
        payload.RootElement.GetProperty("recipientPersonaId").GetString().Should().Be(bob.ToString());
        payload.RootElement.GetProperty("sequence").GetInt64().Should().Be(1);
        dm.Payload.Should().NotContain("Route 9", "the event records that a message was sent, never what it said");
    }

    [RequiresDockerFact]
    public async Task ClientForgedDmEvent_IsRefused()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync();

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(world.Host, alice.Token);

        var forgedId = Guid.NewGuid().ToString();
        var forged = await client.PostAsJsonAsync("/api/telemetry", Envelope(forgedId, world.ExerciseId, "dm"));
        forged.StatusCode.Should().Be(HttpStatusCode.BadRequest, "POST /api/telemetry refuses a client-supplied dm event");

        var controlId = Guid.NewGuid().ToString();
        var control = await client.PostAsJsonAsync("/api/telemetry", Envelope(controlId, world.ExerciseId, "post"));
        control.StatusCode.Should().Be(HttpStatusCode.Accepted, "the same envelope as a client type is accepted");

        (await Dm.DmEventsAsync(_fixture, world.ExerciseId)).Should().BeEmpty("no dm row exists that the server did not write");
    }

    // ---- AC7: paused / frozen, lifecycle -----------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task ParticipantSend_WhilePaused_Is409_AndWritesNothing()
    {
        var world = await DmWorld.SeedAsync(_fixture, status: ExerciseLifecycleStates.Paused);
        var alice = await world.AddParticipantAsync();
        var bob = await world.AddPersonaAsync();

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(world.Host, alice.Token);

        var response = await Dm.SendAsync(client, bob, "while paused");

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await Dm.JsonAsync(response)).GetProperty("reason").GetString().Should().Be("frozen");
        (await Dm.CountAsync(_fixture, world.ExerciseId)).Should().Be((0, 0, 0, 0));
        (await client.GetAsync(Dm.ConversationsUri)).StatusCode.Should().Be(
            HttpStatusCode.OK, "reads stay available while the world is held");
    }

    [RequiresDockerFact]
    public async Task DmRoutes_FollowTheLifecycleGate()
    {
        ExerciseLifecycleGatedRoutes.IsGated(new PathString("/api/dms/messages")).Should().BeTrue();
        ExerciseLifecycleGatedRoutes.IsGated(new PathString("/api/staff/dms/conversations")).Should().BeFalse();

        var world = await DmWorld.SeedAsync(_fixture, status: ExerciseLifecycleStates.Archived);
        var alice = await world.AddParticipantAsync();
        var bob = await world.AddPersonaAsync();

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(world.Host, alice.Token);

        (await client.GetAsync(Dm.ConversationsUri)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await Dm.SendAsync(client, bob, "archived")).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await Dm.CountAsync(_fixture, world.ExerciseId)).Should().Be((0, 0, 0, 0));
    }

    // ---- AC8: the switch -------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task WithTheSwitchOff_EveryDmRoute_Is404()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync();
        var bob = await world.AddParticipantAsync();

        Guid conversation;
        await using (var on = Dm.Host(_fixture))
        {
            using var onClient = on.ClientFor(world.Host, alice.Token);
            conversation = Guid.Parse(
                (await Dm.JsonAsync(await Dm.SendAsync(onClient, bob.Persona, "before the switch"))).GetProperty("conversationId").GetString()!);
        }

        var before = await Dm.CountAsync(_fixture, world.ExerciseId);

        await using var off = Dm.Host(_fixture, enabled: false);
        using var client = off.ClientFor(world.Host, alice.Token);

        (await client.GetAsync(Dm.ConversationsUri)).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await client.GetAsync(Dm.MessagesUri(conversation))).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await Dm.SendAsync(client, bob.Persona, "while off")).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await client.PostAsJsonAsync(Dm.ReadUri(conversation), new { upToSequence = 1 })).StatusCode
            .Should().Be(HttpStatusCode.NotFound);
        (await Dm.CountAsync(_fixture, world.ExerciseId)).Should().Be(before, "nothing is written while off");
    }

    // ---- List and read marker --------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task List_ShowsCounterpartPreviewFromSelfAndUnread_AndReadClearsUnread()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync("Alice Reporter");
        var official = await world.AddPersonaAsync("County EOC", verified: true);
        var officialSession = await world.AddSessionAsync(official);

        await using var host = Dm.Host(_fixture);
        using var aliceClient = host.ClientFor(world.Host, alice.Token);
        using var officialClient = host.ClientFor(world.Host, officialSession.Token);

        var opened = await Dm.JsonAsync(await Dm.SendAsync(aliceClient, official, "Is the shelter open?"));
        var conversation = Guid.Parse(opened.GetProperty("conversationId").GetString()!);
        await Dm.SendAsync(officialClient, alice.Persona, "Yes, until 9pm.");
        await Dm.SendAsync(officialClient, alice.Persona, new string('x', 200));

        var row = (await Dm.JsonAsync(await aliceClient.GetAsync(Dm.ConversationsUri))).EnumerateArray().Single();
        row.GetProperty("id").GetString().Should().Be(conversation.ToString());
        var counterpart = row.GetProperty("counterpart");
        counterpart.GetProperty("personaId").GetString().Should().Be(official.ToString());
        counterpart.GetProperty("displayName").GetString().Should().Be("County EOC");
        counterpart.GetProperty("handle").GetString().Should().Be($"dm_{official:N}");
        counterpart.GetProperty("verified").GetBoolean().Should().BeTrue();
        var last = row.GetProperty("lastMessage");
        last.GetProperty("fromSelf").GetBoolean().Should().BeFalse();
        last.GetProperty("preview").GetString().Should().Be(new string('x', 120) + "\u2026", "a long body is cut for the preview");
        row.GetProperty("unreadCount").GetInt32().Should().Be(2, "both of the official's messages are unread");

        var officialRow = (await Dm.JsonAsync(await officialClient.GetAsync(Dm.ConversationsUri))).EnumerateArray().Single();
        officialRow.GetProperty("unreadCount").GetInt32().Should().Be(1, "the official has not read alice's question");
        officialRow.GetProperty("lastMessage").GetProperty("fromSelf").GetBoolean().Should().BeTrue();

        (await aliceClient.PostAsJsonAsync(Dm.ReadUri(conversation), new { upToSequence = 2 })).StatusCode
            .Should().Be(HttpStatusCode.NoContent);
        (await Dm.JsonAsync(await aliceClient.GetAsync(Dm.ConversationsUri)))[0].GetProperty("unreadCount").GetInt32()
            .Should().Be(1);

        // Past the end is capped at the latest message; a lower value never moves the marker back.
        (await aliceClient.PostAsJsonAsync(Dm.ReadUri(conversation), new { upToSequence = 99 })).StatusCode
            .Should().Be(HttpStatusCode.NoContent);
        (await aliceClient.PostAsJsonAsync(Dm.ReadUri(conversation), new { upToSequence = 1 })).StatusCode
            .Should().Be(HttpStatusCode.NoContent);
        (await Dm.JsonAsync(await aliceClient.GetAsync(Dm.ConversationsUri)))[0].GetProperty("unreadCount").GetInt32()
            .Should().Be(0);

        await using var read = _fixture.CreateContext();
        var state = await read.DmReadStates.IgnoreQueryFilters().SingleAsync(row => row.ExerciseId == world.ExerciseId);
        state.PersonaId.Should().Be(alice.Persona);
        state.LastReadSequence.Should().Be(3, "the marker is capped at the conversation's last sequence");

        (await aliceClient.PostAsJsonAsync(Dm.ReadUri(conversation), new { })).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await officialClient.GetAsync(Dm.ConversationsUri)).StatusCode.Should().Be(HttpStatusCode.OK);
        (await Dm.JsonAsync(await officialClient.GetAsync(Dm.ConversationsUri)))[0].GetProperty("unreadCount").GetInt32()
            .Should().Be(1, "alice's read marker never touches the official's");
    }

    [RequiresDockerFact]
    public async Task ConcurrentMarkReads_NeverMoveTheMarkerBackwards()
    {
        const int Messages = 10; // inside one session's read-marker burst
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

    [RequiresDockerFact]
    public async Task AConversationWithNoLiveMessage_IsNotListed()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync();
        var bob = await world.AddPersonaAsync();

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(world.Host, alice.Token);
        await Dm.SendAsync(client, bob, "to be removed");

        await using (var write = _fixture.CreateContext(new Pulse.WebApi.Data.ExerciseContext { CurrentExerciseId = world.ExerciseId }))
        {
            var message = write.DmMessages.Single();
            write.DmMessages.Remove(message); // ISoftDeletable: stamps DeletedAt, keeps the row (XC-010)
            await write.SaveChangesAsync();
        }

        (await Dm.JsonAsync(await client.GetAsync(Dm.ConversationsUri))).GetArrayLength().Should().Be(0);
        (await Dm.CountAsync(_fixture, world.ExerciseId)).Messages.Should().Be(1, "the row is retained, only hidden");
    }

    private static Dictionary<string, object?> Envelope(string eventId, Guid exerciseId, string eventType) => new()
    {
        ["schemaVersion"] = "v0",
        ["eventId"] = eventId,
        ["exerciseId"] = exerciseId.ToString(),
        ["eventType"] = eventType,
        ["channel"] = "social",
        ["actor"] = new Dictionary<string, object?> { ["kind"] = "participant", ["participantId"] = "p-1" },
        ["origin"] = "participant",
        ["wallClockTime"] = "2033-06-14T15:00:00+00:00",
        ["scenarioTime"] = "2033-06-14T09:00:00-05:00",
        ["timeZone"] = "America/Chicago",
        ["emittedAt"] = "2033-06-14T15:00:01+00:00",
    };
}
