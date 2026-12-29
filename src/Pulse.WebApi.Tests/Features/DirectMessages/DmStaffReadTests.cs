namespace Pulse.WebApi.Tests.Features.DirectMessages;

using System;
using System.Collections.Generic;
using System.Data.SqlTypes;
using System.Linq;
using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.DirectMessages.Staff;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// direct-messages/03: the staff read API. AC1 (every conversation of the exercise, newest first, both personas with
/// participant-held flags, the last message, a derived needsReply, filters, paging), AC2 (the thread with provenance),
/// AC3 (the read changes nothing), AC4 (participant, read-only, planner and anonymous refused; no evaluator write), AC5
/// (isolation, fails closed), AC7 (a conversation with no live message is not listed). Real <c>Program</c> host, real SQL.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class DmStaffReadTests
{
    private readonly MsSqlContainerFixture _fixture;

    public DmStaffReadTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    // ---- AC1 / AC2 ----------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task Evaluator_ReadsAllConversations()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await DmStaff.HeldParticipantAsync(_fixture, world);
        var bob = await DmStaff.HeldParticipantAsync(_fixture, world);
        var officials = await world.AddPersonaAsync("County EM", verified: true);
        var controller = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Controller);
        var evaluator = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Evaluator);

        await using var host = Dm.Host(_fixture);
        using var aliceClient = host.ClientFor(world.Host, alice.Token);
        var tip = await DmStaff.ConversationOfAsync(await Dm.SendAsync(aliceClient, officials, "tip to officials"));
        var chat = await DmStaff.ConversationOfAsync(await Dm.SendAsync(aliceClient, bob.Persona, "hi bob"));
        using (var staff = host.ClientFor(world.Host, controller.Token))
        {
            (await DmStaff.SendAsync(staff, officials, alice.Persona, "thanks for the tip")).StatusCode.Should().Be(HttpStatusCode.OK);
        }

        foreach (var caller in new[] { evaluator, controller })
        {
            using var client = host.ClientFor(world.Host, caller.Token);
            var response = await client.GetAsync(DmStaff.ConversationsUri);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            var page = await Dm.JsonAsync(response);

            DmStaff.Ids(page).Should().Equal([tip, chat], "every conversation, newest activity first (the reply bumped the tip)");
            page.GetProperty("nextBefore").ValueKind.Should().Be(JsonValueKind.Null);

            var tipRow = page.GetProperty("items")[0];
            var personas = tipRow.GetProperty("personas").EnumerateArray()
                .ToDictionary(p => Guid.Parse(p.GetProperty("personaId").GetString()!), p => p);
            personas.Keys.Should().BeEquivalentTo([alice.Persona, officials]);
            personas[alice.Persona].GetProperty("participantHeld").GetBoolean().Should().BeTrue();
            personas[officials].GetProperty("participantHeld").GetBoolean().Should().BeFalse();
            personas[officials].GetProperty("displayName").GetString().Should().Be("County EM");
            personas[officials].GetProperty("verified").GetBoolean().Should().BeTrue();
            personas[officials].TryGetProperty("avatarUrl", out _).Should().BeFalse("no avatar URLs on the staff list");

            var last = tipRow.GetProperty("lastMessage");
            last.GetProperty("preview").GetString().Should().Be("thanks for the tip");
            last.GetProperty("senderPersonaId").GetString().Should().Be(officials.ToString());
            last.GetProperty("origin").GetString().Should().Be("controller-as-persona");
            DateTimeOffset.Parse(last.GetProperty("scenarioTime").GetString()!, System.Globalization.CultureInfo.InvariantCulture)
                .Should().Be(DmWorld.ScenarioTime, "scenario time comes from the exercise, round-trip");
            last.GetProperty("wallClockTime").GetString().Should().NotBeNullOrEmpty();

            var thread = await client.GetAsync(DmStaff.MessagesUri(tip));
            thread.StatusCode.Should().Be(HttpStatusCode.OK);
            var messages = (await Dm.JsonAsync(thread)).EnumerateArray().ToList();
            messages.Select(m => m.GetProperty("origin").GetString()).Should().Equal("participant", "controller-as-persona");
            messages[0].GetProperty("actingHumanId").GetString().Should().Be(alice.ActingHumanId);
            messages[1].GetProperty("actingHumanId").GetString().Should().Be(controller.PersonId.ToString());
            messages.Select(m => m.EnumerateObject().Select(p => p.Name).ToList())
                .Should().OnlyContain(names => names.Contains("scenarioTime") && names.Contains("wallClockTime"));
        }
    }

    [RequiresDockerFact]
    public async Task NeedsReply_ReflectsLastSender()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await DmStaff.HeldParticipantAsync(_fixture, world);
        var bob = await DmStaff.HeldParticipantAsync(_fixture, world);
        var officials = await world.AddPersonaAsync();
        var reporter = await world.AddPersonaAsync();
        var controller = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Controller);

        await using var host = Dm.Host(_fixture);
        using var aliceClient = host.ClientFor(world.Host, alice.Token);
        using var staff = host.ClientFor(world.Host, controller.Token);

        // A tip to a persona no participant holds: needs a reply.
        var tip = await DmStaff.ConversationOfAsync(await Dm.SendAsync(aliceClient, officials, "a tip"));
        // A tip that was answered: the last message is the persona's, so no reply is needed.
        var answered = await DmStaff.ConversationOfAsync(await Dm.SendAsync(aliceClient, reporter, "a question"));
        (await DmStaff.SendAsync(staff, reporter, alice.Persona, "the answer")).StatusCode.Should().Be(HttpStatusCode.OK);
        // Two participants talking: nobody on staff needs to answer.
        var chat = await DmStaff.ConversationOfAsync(await Dm.SendAsync(aliceClient, bob.Persona, "hi bob"));

        var all = await Dm.JsonAsync(await staff.GetAsync(DmStaff.ConversationsUri));
        var needs = all.GetProperty("items").EnumerateArray()
            .ToDictionary(i => Guid.Parse(i.GetProperty("id").GetString()!), i => i.GetProperty("needsReply").GetBoolean());
        needs.Should().BeEquivalentTo(new Dictionary<Guid, bool> { [tip] = true, [answered] = false, [chat] = false });

        DmStaff.Ids(await Dm.JsonAsync(await staff.GetAsync($"{DmStaff.ConversationsUri}?needsReply=true")))
            .Should().Equal([tip]);
        DmStaff.Ids(await Dm.JsonAsync(await staff.GetAsync($"{DmStaff.ConversationsUri}?needsReply=false")))
            .Should().Equal([chat, answered], "newest first among the rest");
        DmStaff.Ids(await Dm.JsonAsync(await staff.GetAsync($"{DmStaff.ConversationsUri}?personaId={reporter}")))
            .Should().Equal([answered], "the persona filter matches either member");
        DmStaff.Ids(await Dm.JsonAsync(await staff.GetAsync($"{DmStaff.ConversationsUri}?personaId={alice.Persona}&needsReply=true")))
            .Should().Equal([tip], "filters combine");

        // The officials answer: the tip no longer needs a reply.
        (await DmStaff.SendAsync(staff, officials, alice.Persona, "on it")).StatusCode.Should().Be(HttpStatusCode.OK);
        DmStaff.Ids(await Dm.JsonAsync(await staff.GetAsync($"{DmStaff.ConversationsUri}?needsReply=true")))
            .Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task ParticipantHeld_CountsALiveSessionWithoutEnrollment_ButNotARevokedOrExpiredOne()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var rebound = await world.AddParticipantAsync(); // live session, no enrollment (a rebind left it behind)
        var revoked = await world.AddParticipantAsync();
        var expired = await world.AddParticipantAsync();
        var officials = await world.AddPersonaAsync();
        var controller = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Controller);

        await using var host = Dm.Host(_fixture);
        var conversationOf = new Dictionary<Guid, Guid>();
        foreach (var participant in new[] { rebound, revoked, expired })
        {
            using var client = host.ClientFor(world.Host, participant.Token);
            conversationOf[participant.Persona] = await DmStaff.ConversationOfAsync(await Dm.SendAsync(client, officials, "a tip"));
        }

        await DmStaff.EndSessionAsync(_fixture, revoked.SessionId, revoke: true);
        await DmStaff.EndSessionAsync(_fixture, expired.SessionId, revoke: false);

        using var staff = host.ClientFor(world.Host, controller.Token);
        var items = (await Dm.JsonAsync(await staff.GetAsync(DmStaff.ConversationsUri))).GetProperty("items").EnumerateArray()
            .ToDictionary(i => Guid.Parse(i.GetProperty("id").GetString()!));

        foreach (var (persona, expectedHeld) in new[] { (rebound.Persona, true), (revoked.Persona, false), (expired.Persona, false) })
        {
            var row = items[conversationOf[persona]];
            row.GetProperty("personas").EnumerateArray()
                .Single(p => p.GetProperty("personaId").GetString() == persona.ToString())
                .GetProperty("participantHeld").GetBoolean().Should().Be(expectedHeld);
            row.GetProperty("needsReply").GetBoolean().Should().Be(
                expectedHeld, "a tip needs a reply only while its sender is held by a participant");
        }
    }

    [RequiresDockerFact]
    public async Task ParticipantHeld_CountsARefreshableSession_ButNotOneWithBothWindowsClosed()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var idle = await world.AddParticipantAsync();
        var gone = await world.AddParticipantAsync();
        var officials = await world.AddPersonaAsync();
        var controller = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Controller);

        await using var host = Dm.Host(_fixture);
        var conversationOf = new Dictionary<Guid, Guid>();
        foreach (var participant in new[] { idle, gone })
        {
            using var client = host.ClientFor(world.Host, participant.Token);
            conversationOf[participant.Persona] = await DmStaff.ConversationOfAsync(await Dm.SendAsync(client, officials, "a tip"));
        }

        await DmStaff.SetSessionWindowsAsync(_fixture, idle.SessionId, TimeSpan.FromMinutes(-5), TimeSpan.FromHours(4));
        await DmStaff.SetSessionWindowsAsync(_fixture, gone.SessionId, TimeSpan.FromMinutes(-5), TimeSpan.FromMinutes(-1));

        using var staff = host.ClientFor(world.Host, controller.Token);
        var items = (await Dm.JsonAsync(await staff.GetAsync(DmStaff.ConversationsUri))).GetProperty("items").EnumerateArray()
            .ToDictionary(i => Guid.Parse(i.GetProperty("id").GetString()!));

        foreach (var (persona, expectedHeld) in new[] { (idle.Persona, true), (gone.Persona, false) })
        {
            var row = items[conversationOf[persona]];
            row.GetProperty("personas").EnumerateArray()
                .Single(p => p.GetProperty("personaId").GetString() == persona.ToString())
                .GetProperty("participantHeld").GetBoolean().Should().Be(
                    expectedHeld, "an open refresh window keeps the persona held; two closed windows do not");
            row.GetProperty("needsReply").GetBoolean().Should().Be(expectedHeld);
        }
    }

    [RequiresDockerFact]
    public async Task AStaffCallerOfAnotherExercise_OnThisExercisesHost_ReadsNothingHere()
    {
        var a = await DmWorld.SeedAsync(_fixture);
        var b = await DmWorld.SeedAsync(_fixture);
        var aliceA = await DmStaff.HeldParticipantAsync(_fixture, a);
        var personaA = await a.AddPersonaAsync();
        var evaluatorB = await DmStaff.StaffAsync(_fixture, b, EnrollmentRoles.Evaluator);
        var boundToA = await DmStaff.StaffAsync(_fixture, b, EnrollmentRoles.Evaluator, sessionExerciseId: a.ExerciseId);

        await using var host = Dm.Host(_fixture);
        Guid inA;
        using (var client = host.ClientFor(a.Host, aliceA.Token))
        {
            inA = await DmStaff.ConversationOfAsync(await Dm.SendAsync(client, personaA, "exercise A private"));
        }

        // A staff session is not host-bound: B's session on A's address is scoped to B and sees none of A.
        using (var staff = host.ClientFor(a.Host, evaluatorB.Token))
        {
            var list = await staff.GetAsync(DmStaff.ConversationsUri);
            list.StatusCode.Should().Be(HttpStatusCode.OK);
            var raw = await list.Content.ReadAsStringAsync();
            DmStaff.Ids(JsonDocument.Parse(raw).RootElement).Should().BeEmpty("B has no conversations; A's are out of scope");
            raw.Should().NotContain(inA.ToString()).And.NotContain("exercise A private");
            (await staff.GetAsync(DmStaff.MessagesUri(inA))).StatusCode.Should().Be(HttpStatusCode.NotFound);
        }

        // A session bound to A by someone enrolled only on B is refused outright by the staff filter (COR-005).
        using (var staff = host.ClientFor(a.Host, boundToA.Token))
        {
            (await staff.GetAsync(DmStaff.ConversationsUri)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
            var thread = await staff.GetAsync(DmStaff.MessagesUri(inA));
            thread.StatusCode.Should().Be(HttpStatusCode.Forbidden);
            (await thread.Content.ReadAsStringAsync()).Should().NotContain("exercise A private");
        }
    }

    [RequiresDockerFact]
    public async Task Paging_WalksEveryConversationOnce_NewestFirst_WithTiesBrokenById()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await DmStaff.HeldParticipantAsync(_fixture, world);
        var controller = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Controller);

        await using var host = Dm.Host(_fixture);
        using var aliceClient = host.ClientFor(world.Host, alice.Token);
        var conversations = new List<Guid>();
        for (var i = 0; i < 5; i++)
        {
            var persona = await world.AddPersonaAsync();
            conversations.Add(await DmStaff.ConversationOfAsync(await Dm.SendAsync(aliceClient, persona, $"message {i}")));
        }

        // Three of the five share one wall-clock instant (the middle one's), so the id tiebreak must order them and the
        // cursor cross them.
        await using (var write = _fixture.CreateContext())
        {
            var tie = await write.DmConversations.IgnoreQueryFilters()
                .Where(c => c.Id == conversations[2])
                .Select(c => c.LastMessageWallClock)
                .SingleAsync();
            await write.DmConversations.IgnoreQueryFilters()
                .Where(c => c.Id == conversations[1] || c.Id == conversations[2] || c.Id == conversations[3])
                .ExecuteUpdateAsync(set => set.SetProperty(c => c.LastMessageWallClock, tie));
        }

        using var staff = host.ClientFor(world.Host, controller.Token);
        var all = DmStaff.Ids(await Dm.JsonAsync(await staff.GetAsync($"{DmStaff.ConversationsUri}?limit=100")));
        all.Should().HaveCount(5).And.OnlyHaveUniqueItems();

        var walked = new List<Guid>();
        var pageSizes = new List<int>();
        string? cursor = null;
        do
        {
            var uri = cursor is null
                ? $"{DmStaff.ConversationsUri}?limit=2"
                : $"{DmStaff.ConversationsUri}?limit=2&before={Uri.EscapeDataString(cursor)}";
            var response = await staff.GetAsync(uri);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            var page = await Dm.JsonAsync(response);
            var ids = DmStaff.Ids(page);
            pageSizes.Add(ids.Count);
            walked.AddRange(ids);
            cursor = page.GetProperty("nextBefore").ValueKind == JsonValueKind.Null ? null : page.GetProperty("nextBefore").GetString();
        }
        while (cursor is not null && pageSizes.Count < 10);

        pageSizes.Should().Equal(2, 2, 1);
        walked.Should().Equal(all, "the pages walk the one order exactly once, with no gap or repeat across the tie");
        var tied = new[] { conversations[1], conversations[2], conversations[3] }.OrderBy(id => new SqlGuid(id)).ToList();
        walked.Should().Equal(
            [conversations[4], .. tied, conversations[0]],
            "newest activity first; a tie is broken by id in SQL Server's uniqueidentifier order");

        (await staff.GetAsync($"{DmStaff.ConversationsUri}?before=not-a-cursor")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await staff.GetAsync($"{DmStaff.ConversationsUri}?limit=0")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await staff.GetAsync($"{DmStaff.ConversationsUri}?limit=101")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [RequiresDockerFact]
    public async Task Thread_PagesBySequence()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await DmStaff.HeldParticipantAsync(_fixture, world);
        var persona = await world.AddPersonaAsync();
        var evaluator = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Evaluator);

        await using var host = Dm.Host(_fixture);
        using var aliceClient = host.ClientFor(world.Host, alice.Token);
        var conversation = await DmStaff.ConversationOfAsync(await Dm.SendAsync(aliceClient, persona, "m1"));
        for (var i = 2; i <= 5; i++)
        {
            await Dm.SendAsync(aliceClient, persona, $"m{i}");
        }

        using var client = host.ClientFor(world.Host, evaluator.Token);
        var latest = await Dm.JsonAsync(await client.GetAsync($"{DmStaff.MessagesUri(conversation)}?limit=2"));
        latest.EnumerateArray().Select(m => m.GetProperty("sequence").GetInt64()).Should().Equal(4, 5);
        var older = await Dm.JsonAsync(await client.GetAsync($"{DmStaff.MessagesUri(conversation)}?before=4&limit=2"));
        older.EnumerateArray().Select(m => m.GetProperty("sequence").GetInt64()).Should().Equal(2, 3);
        (await client.GetAsync($"{DmStaff.MessagesUri(conversation)}?before=0")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [RequiresDockerFact]
    public async Task ListQuery_ReadsTheLatestMessageOnce_AndNeverNumbersTheMessageTable()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        await using var context = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = world.ExerciseId });
        var service = new StaffDmReadService(context, new ExerciseContext { CurrentExerciseId = world.ExerciseId });

        var query = service.BuildListQuery(world.ExerciseId, needsReply: true, Guid.NewGuid(), (DateTimeOffset.UtcNow, Guid.NewGuid()), DateTimeOffset.UtcNow);
        var sql = query.Take(51).ToQueryString();

        sql.Should().NotContain("ROW_NUMBER", "the latest message is a TOP 1 seek per conversation, never a numbering of every message");
        Regex.Matches(sql, @"TOP\(1\)").Count.Should().Be(1, "the latest message is ONE correlated read, its sender a key join");
        Regex.Matches(sql, @"FROM \[DmMessages\]|JOIN \[DmMessages\]").Count.Should().Be(2);
        (await query.Take(51).ToListAsync()).Should().BeEmpty("and the SQL runs");
    }

    // ---- AC3 ----------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task StaffRead_DoesNotChangeParticipantUnread()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await DmStaff.HeldParticipantAsync(_fixture, world);
        var bob = await DmStaff.HeldParticipantAsync(_fixture, world);
        var controller = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Controller);
        var evaluator = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Evaluator);

        await using var host = Dm.Host(_fixture);
        using var aliceClient = host.ClientFor(world.Host, alice.Token);
        using var bobClient = host.ClientFor(world.Host, bob.Token);
        var conversation = await DmStaff.ConversationOfAsync(await Dm.SendAsync(aliceClient, bob.Persona, "unread by bob"));

        var before = await Dm.CountAsync(_fixture, world.ExerciseId);
        var bobListBefore = await (await bobClient.GetAsync(Dm.ConversationsUri)).Content.ReadAsStringAsync();

        foreach (var caller in new[] { controller, evaluator })
        {
            using var client = host.ClientFor(world.Host, caller.Token);
            (await client.GetAsync(DmStaff.ConversationsUri)).StatusCode.Should().Be(HttpStatusCode.OK);
            (await client.GetAsync(DmStaff.MessagesUri(conversation))).StatusCode.Should().Be(HttpStatusCode.OK);
        }

        (await Dm.CountAsync(_fixture, world.ExerciseId)).Should().Be(before, "no read marker, message or event is written");
        (await Dm.CountAsync(_fixture, world.ExerciseId)).ReadStates.Should().Be(0);
        var bobListAfter = await (await bobClient.GetAsync(Dm.ConversationsUri)).Content.ReadAsStringAsync();
        bobListAfter.Should().Be(bobListBefore, "participants never learn who looked");
        (await Dm.JsonAsync(await bobClient.GetAsync(Dm.ConversationsUri)))[0].GetProperty("unreadCount").GetInt32().Should().Be(1);

        await using var read = _fixture.CreateContext();
        (await read.TelemetryEvents.IgnoreQueryFilters().CountAsync(e => e.ExerciseId == world.ExerciseId && e.EventType != "dm"))
            .Should().Be(0, "a staff read emits no telemetry");
    }

    // ---- AC4 ----------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task ParticipantAndPlanner_AreRefused()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await DmStaff.HeldParticipantAsync(_fixture, world);
        var persona = await world.AddPersonaAsync();
        var planner = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Planner);
        var evaluator = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Evaluator);
        var readOnly = await world.AddSessionAsync(null, kind: "readonly", isReadOnly: true);

        await using var host = Dm.Host(_fixture);
        Guid conversation;
        using (var aliceClient = host.ClientFor(world.Host, alice.Token))
        {
            conversation = await DmStaff.ConversationOfAsync(await Dm.SendAsync(aliceClient, persona, "private"));
        }

        foreach (var (who, token, expected) in new (string, string?, HttpStatusCode)[]
        {
            ("planner", planner.Token, HttpStatusCode.Forbidden),
            ("participant", alice.Token, HttpStatusCode.Unauthorized),
            ("read-only", readOnly.Token, HttpStatusCode.Unauthorized),
            ("anonymous", null, HttpStatusCode.Unauthorized),
        })
        {
            using var client = host.ClientFor(world.Host, token);
            var list = await client.GetAsync(DmStaff.ConversationsUri);
            var thread = await client.GetAsync(DmStaff.MessagesUri(conversation));
            list.StatusCode.Should().Be(expected, "{0} may not list staff DMs (OD-4)", who);
            thread.StatusCode.Should().Be(expected, "{0} may not read a staff DM thread (OD-4)", who);
            (await thread.Content.ReadAsStringAsync()).Should().NotContain("private");
        }

        using var evaluatorClient = host.ClientFor(world.Host, evaluator.Token);
        (await DmStaff.SendAsync(evaluatorClient, persona, alice.Persona, "evaluator write")).StatusCode
            .Should().Be(HttpStatusCode.Forbidden, "an evaluator has no write route here (CTL-033)");
        (await Dm.CountAsync(_fixture, world.ExerciseId)).Messages.Should().Be(1);
    }

    // ---- AC5: isolation -----------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task CrossExerciseConversation_Returns404()
    {
        var a = await DmWorld.SeedAsync(_fixture);
        var b = await DmWorld.SeedAsync(_fixture);
        var aliceA = await DmStaff.HeldParticipantAsync(_fixture, a);
        var aliceB = await DmStaff.HeldParticipantAsync(_fixture, b);
        var personaA = await a.AddPersonaAsync();
        var personaB = await b.AddPersonaAsync();
        var controllerA = await DmStaff.StaffAsync(_fixture, a, EnrollmentRoles.Controller);

        await using var host = Dm.Host(_fixture);
        Guid inA;
        Guid inB;
        using (var client = host.ClientFor(a.Host, aliceA.Token))
        {
            inA = await DmStaff.ConversationOfAsync(await Dm.SendAsync(client, personaA, "exercise A"));
        }

        using (var client = host.ClientFor(b.Host, aliceB.Token))
        {
            inB = await DmStaff.ConversationOfAsync(await Dm.SendAsync(client, personaB, "exercise B secret"));
        }

        using var staff = host.ClientFor(a.Host, controllerA.Token);

        var list = await staff.GetAsync(DmStaff.ConversationsUri);
        var listRaw = await list.Content.ReadAsStringAsync();
        DmStaff.Ids(JsonDocument.Parse(listRaw).RootElement).Should().Equal([inA], "the list holds only the session exercise's rows");
        listRaw.Should().NotContain("exercise B secret").And.NotContain(inB.ToString()).And.NotContain(personaB.ToString());

        DmStaff.Ids(await Dm.JsonAsync(await staff.GetAsync($"{DmStaff.ConversationsUri}?personaId={personaB}")))
            .Should().BeEmpty("filtering by another exercise's persona finds nothing");

        var foreign = await staff.GetAsync(DmStaff.MessagesUri(inB));
        var unknown = await staff.GetAsync(DmStaff.MessagesUri(Guid.NewGuid()));
        foreign.StatusCode.Should().Be(HttpStatusCode.NotFound);
        unknown.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await foreign.Content.ReadAsStringAsync()).Should().Be(await unknown.Content.ReadAsStringAsync());
        (await staff.GetAsync($"{DmStaff.MessagesUri(inB)}?before=0&limit=500")).StatusCode.Should().Be(
            HttpStatusCode.NotFound, "existence is checked before paging, so a 400 never confirms a foreign id");

        await using var read = _fixture.CreateContext();
        (await read.DmConversations.IgnoreQueryFilters().AnyAsync(c => c.Id == inB)).Should().BeTrue(
            "B's conversation exists: the 404 is the scope closing the door");
    }

    // ---- AC7: no live message, not listed (story 11) ----------------------------------------------------------

    [RequiresDockerFact]
    public async Task ArchivedConversation_IsHiddenFromStaffList_AndThreadShowsNoArchivedMessage()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await DmStaff.HeldParticipantAsync(_fixture, world);
        var bob = await DmStaff.HeldParticipantAsync(_fixture, world);
        var officials = await world.AddPersonaAsync();
        var controller = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Controller);
        var evaluator = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Evaluator);

        await using var host = Dm.Host(_fixture);
        Guid archived;
        Guid kept;
        using (var client = host.ClientFor(world.Host, alice.Token))
        {
            archived = await DmStaff.ConversationOfAsync(await Dm.SendAsync(client, officials, "rehearsal tip one"));
            await Dm.SendAsync(client, officials, "rehearsal tip two");
        }

        using (var client = host.ClientFor(world.Host, bob.Token))
        {
            kept = await DmStaff.ConversationOfAsync(await Dm.SendAsync(client, officials, "demo-day tip"));
        }

        // The archived conversation is the NEWER one, so it would lead the list (and take the first page) if it counted.
        await using (var write = _fixture.CreateContext())
        {
            await write.DmConversations.IgnoreQueryFilters().Where(c => c.Id == archived)
                .ExecuteUpdateAsync(set => set.SetProperty(c => c.LastMessageWallClock, DateTimeOffset.UtcNow.AddMinutes(5)));
        }

        await DmStaff.RemoveMessagesAsync(_fixture, archived);

        foreach (var caller in new[] { controller, evaluator })
        {
            using var client = host.ClientFor(world.Host, caller.Token);
            foreach (var query in new[] { string.Empty, "?needsReply=true", $"?personaId={officials}", "?limit=1" })
            {
                var response = await client.GetAsync(DmStaff.ConversationsUri + query);
                response.StatusCode.Should().Be(HttpStatusCode.OK);
                var raw = await response.Content.ReadAsStringAsync();
                var page = JsonDocument.Parse(raw).RootElement;
                DmStaff.Ids(page).Should().Equal([kept], "only the conversation with a live message is listed ({0})", query);
                page.GetProperty("nextBefore").ValueKind.Should().Be(
                    JsonValueKind.Null, "the empty conversation takes no page slot and becomes no cursor ({0})", query);
                raw.Should().NotContain("rehearsal tip");
            }

            DmStaff.Ids(await Dm.JsonAsync(await client.GetAsync($"{DmStaff.ConversationsUri}?personaId={alice.Persona}")))
                .Should().BeEmpty("alice's only conversation has no live message");
            DmStaff.Ids(await Dm.JsonAsync(await client.GetAsync($"{DmStaff.ConversationsUri}?needsReply=false")))
                .Should().BeEmpty();

            var thread = await client.GetAsync(DmStaff.MessagesUri(archived));
            thread.StatusCode.Should().Be(HttpStatusCode.OK, "the conversation still exists in this exercise");
            var threadRaw = await thread.Content.ReadAsStringAsync();
            threadRaw.Should().Be("[]");
        }

        await using var read = _fixture.CreateContext();
        (await read.DmMessages.IgnoreQueryFilters().CountAsync(m => m.ConversationId == archived && m.DeletedAt != null))
            .Should().Be(2, "the rows are retained, only hidden (XC-010)");
        (await read.DmConversations.IgnoreQueryFilters().AnyAsync(c => c.Id == archived)).Should().BeTrue();
    }

    [RequiresDockerFact]
    public async Task MixedConversation_OneRemovedOneLive_ShowsOnlyTheLiveMessage()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await DmStaff.HeldParticipantAsync(_fixture, world);
        var officials = await world.AddPersonaAsync();
        var controller = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Controller);

        await using var host = Dm.Host(_fixture);
        using var aliceClient = host.ClientFor(world.Host, alice.Token);
        using var staff = host.ClientFor(world.Host, controller.Token);
        var conversation = await DmStaff.ConversationOfAsync(await Dm.SendAsync(aliceClient, officials, "keep me"));
        (await DmStaff.SendAsync(staff, officials, alice.Persona, "remove me")).StatusCode.Should().Be(HttpStatusCode.OK);

        await DmStaff.RemoveMessagesAsync(_fixture, conversation, "remove me");

        var listRaw = await (await staff.GetAsync(DmStaff.ConversationsUri)).Content.ReadAsStringAsync();
        var row = JsonDocument.Parse(listRaw).RootElement.GetProperty("items").EnumerateArray().Single();
        row.GetProperty("lastMessage").GetProperty("preview").GetString().Should().Be("keep me", "the latest LIVE message");
        row.GetProperty("lastMessage").GetProperty("origin").GetString().Should().Be("participant");
        row.GetProperty("needsReply").GetBoolean().Should().BeTrue("the removed reply no longer answers the tip");
        listRaw.Should().NotContain("remove me");

        var threadRaw = await (await staff.GetAsync(DmStaff.MessagesUri(conversation))).Content.ReadAsStringAsync();
        JsonDocument.Parse(threadRaw).RootElement.EnumerateArray().Select(m => m.GetProperty("body").GetString())
            .Should().Equal("keep me");
        threadRaw.Should().NotContain("remove me");
    }
}
