namespace Pulse.WebApi.Tests.Features.DirectMessages;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.DirectMessages;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// direct-messages/02: a controller sends and answers as a persona through <c>POST /api/staff/dms/messages</c>. AC1 (same
/// store, origin <c>controller-as-persona</c>, controller as acting human), AC2 (the participant cannot tell, XC-002), AC3
/// (never as a participant-held persona: 409), AC4 (controller only), AC5 (isolation: nothing written), AC6 (the one writer's
/// telemetry, rate limit, switch). Real <c>Program</c> host, real SQL.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class DmStaffSendTests
{
    private readonly MsSqlContainerFixture _fixture;

    public DmStaffSendTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    // ---- AC1 / AC2 ----------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task ControllerSend_IsReadByRecipient_WithoutOrigin()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await DmStaff.HeldParticipantAsync(_fixture, world);
        var bob = await DmStaff.HeldParticipantAsync(_fixture, world);
        var newsline = await world.AddPersonaAsync("Newsline 7");
        var controller = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Controller);

        await using var host = Dm.Host(_fixture);
        using var staffClient = host.ClientFor(world.Host, controller.Token);
        using var aliceClient = host.ClientFor(world.Host, alice.Token);

        var sent = await DmStaff.SendAsync(staffClient, newsline, alice.Persona, "Can you confirm what you saw?");
        sent.StatusCode.Should().Be(HttpStatusCode.OK, await sent.Content.ReadAsStringAsync());
        var staffView = await Dm.JsonAsync(sent);
        staffView.GetProperty("origin").GetString().Should().Be("controller-as-persona");
        staffView.GetProperty("actingHumanId").GetString().Should().Be(controller.PersonId.ToString());
        staffView.GetProperty("sequence").GetInt64().Should().Be(1, "it opened the pair's conversation");

        var stored = (await Dm.MessagesAsync(_fixture, world.ExerciseId)).Should().ContainSingle().Subject;
        stored.SenderPersonaId.Should().Be(newsline);
        stored.Origin.Should().Be("controller-as-persona");
        stored.ActingHumanId.Should().Be(controller.PersonId.ToString(), "the controller is the acting human (COR-018)");

        // A participant-sent message to alice, for comparison: the staff-sent one must look exactly like it.
        using (var bobClient = host.ClientFor(world.Host, bob.Token))
        {
            (await Dm.SendAsync(bobClient, alice.Persona, "hey alice")).StatusCode.Should().Be(HttpStatusCode.OK);
        }

        var listRaw = await (await aliceClient.GetAsync(Dm.ConversationsUri)).Content.ReadAsStringAsync();
        var threadResponse = await aliceClient.GetAsync(Dm.MessagesUri(stored.ConversationId));
        threadResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        var threadRaw = await threadResponse.Content.ReadAsStringAsync();

        foreach (var raw in new[] { listRaw, threadRaw })
        {
            foreach (var fragment in DmModelTests.ForbiddenFragments)
            {
                raw.Should().NotContainEquivalentOf(fragment, "no staff-only field reaches the participant (XC-002)");
            }

            raw.Should().NotContain("controller-as-persona").And.NotContain(controller.PersonId.ToString())
                .And.NotContain(controller.SessionId.ToString());
        }

        var staffSent = JsonDocument.Parse(threadRaw).RootElement.EnumerateArray().Single();
        staffSent.GetProperty("body").GetString().Should().Be("Can you confirm what you saw?");
        staffSent.GetProperty("senderPersonaId").GetString().Should().Be(newsline.ToString());

        var bobConversation = (await Dm.MessagesAsync(_fixture, world.ExerciseId)).Single(m => m.Body == "hey alice").ConversationId;
        var personaSent = (await Dm.JsonAsync(await aliceClient.GetAsync(Dm.MessagesUri(bobConversation)))).EnumerateArray().Single();
        staffSent.EnumerateObject().Select(p => p.Name).Should().Equal(
            personaSent.EnumerateObject().Select(p => p.Name),
            "a staff-sent message has exactly the wire shape of a participant-sent one");
        staffSent.GetProperty("fromSelf").GetBoolean().Should().BeFalse();
    }

    [RequiresDockerFact]
    public async Task TipAndReply_RoundTrip()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await DmStaff.HeldParticipantAsync(_fixture, world);
        var officials = await world.AddPersonaAsync("County EM", verified: true);
        var controller = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Controller);

        await using var host = Dm.Host(_fixture);
        using var aliceClient = host.ClientFor(world.Host, alice.Token);
        using var staffClient = host.ClientFor(world.Host, controller.Token);

        var tip = await Dm.SendAsync(aliceClient, officials, "Water over the road at Elm St");
        var conversation = await DmStaff.ConversationOfAsync(tip);

        var reply = await DmStaff.SendAsync(staffClient, officials, alice.Persona, "Thanks, crews are on the way");
        reply.StatusCode.Should().Be(HttpStatusCode.OK);
        var replied = await Dm.JsonAsync(reply);
        replied.GetProperty("conversationId").GetString().Should().Be(conversation.ToString(), "it answers the open thread");
        replied.GetProperty("sequence").GetInt64().Should().Be(2);

        var thread = await Dm.JsonAsync(await aliceClient.GetAsync(Dm.MessagesUri(conversation)));
        thread.EnumerateArray().Select(m => m.GetProperty("body").GetString())
            .Should().Equal("Water over the road at Elm St", "Thanks, crews are on the way");

        var staffThread = await Dm.JsonAsync(await staffClient.GetAsync(DmStaff.MessagesUri(conversation)));
        staffThread.EnumerateArray().Select(m => m.GetProperty("origin").GetString())
            .Should().Equal("participant", "controller-as-persona");

        (await Dm.CountAsync(_fixture, world.ExerciseId)).Should().Be((1, 2, 0, 2), "one conversation, two messages, two events");
    }

    [RequiresDockerFact]
    public async Task ControllerSend_IsIdempotentOnClientMessageId()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await DmStaff.HeldParticipantAsync(_fixture, world);
        var persona = await world.AddPersonaAsync();
        var controller = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Controller);

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(world.Host, controller.Token);

        var first = await DmStaff.SendAsync(client, persona, alice.Persona, "once", "key-1");
        var retry = await DmStaff.SendAsync(client, persona, alice.Persona, "once", "key-1");

        retry.StatusCode.Should().Be(HttpStatusCode.OK);
        (await Dm.JsonAsync(retry)).GetProperty("id").GetString().Should().Be((await Dm.JsonAsync(first)).GetProperty("id").GetString());
        (await Dm.CountAsync(_fixture, world.ExerciseId)).Should().Be((1, 1, 0, 1), "the retry stored nothing new");
    }

    // ---- AC3 ----------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task SendAsParticipantHeldPersona_Returns409()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await DmStaff.HeldParticipantAsync(_fixture, world);
        var bob = await DmStaff.HeldParticipantAsync(_fixture, world);
        var controller = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Controller);

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(world.Host, controller.Token);

        var response = await DmStaff.SendAsync(client, bob.Persona, alice.Persona, "pretending to be bob");

        response.StatusCode.Should().Be(HttpStatusCode.Conflict, "staff never speak in a trainee's name (OD-2)");
        (await Dm.JsonAsync(response)).GetProperty("reason").GetString().Should().Be("participant-held-persona");
        (await Dm.CountAsync(_fixture, world.ExerciseId)).Should().Be((0, 0, 0, 0));
    }

    // ---- AC4 ----------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task EvaluatorAndParticipant_AreRefused()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await DmStaff.HeldParticipantAsync(_fixture, world);
        var persona = await world.AddPersonaAsync();
        var evaluator = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Evaluator);
        var planner = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Planner);
        var readOnly = await world.AddSessionAsync(null, kind: "readonly", isReadOnly: true);

        await using var host = Dm.Host(_fixture);

        foreach (var (who, token, expected) in new (string, string?, HttpStatusCode)[]
        {
            ("evaluator", evaluator.Token, HttpStatusCode.Forbidden),
            ("planner", planner.Token, HttpStatusCode.Forbidden),
            ("participant", alice.Token, HttpStatusCode.Unauthorized),
            ("read-only", readOnly.Token, HttpStatusCode.Unauthorized),
            ("anonymous", null, HttpStatusCode.Unauthorized),
        })
        {
            using var client = host.ClientFor(world.Host, token);
            (await DmStaff.SendAsync(client, persona, alice.Persona, $"as {who}")).StatusCode
                .Should().Be(expected, "only a controller may send as a persona ({0} is refused)", who);
        }

        (await Dm.CountAsync(_fixture, world.ExerciseId)).Should().Be((0, 0, 0, 0));
    }

    // ---- AC5: isolation -----------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task CrossExercisePersona_IsRefused()
    {
        var a = await DmWorld.SeedAsync(_fixture);
        var b = await DmWorld.SeedAsync(_fixture);
        var alice = await DmStaff.HeldParticipantAsync(_fixture, a);
        var foreignSender = await b.AddPersonaAsync();
        var foreignRecipient = await b.AddPersonaAsync();
        var archivedSender = await a.AddPersonaAsync();
        await DmStaff.ArchivePersonaAsync(_fixture, archivedSender);
        var sender = await a.AddPersonaAsync();
        var controller = await DmStaff.StaffAsync(_fixture, a, EnrollmentRoles.Controller);

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(a.Host, controller.Token);

        var foreign = await DmStaff.SendAsync(client, foreignSender, alice.Persona, "hello");
        var unknown = await DmStaff.SendAsync(client, Guid.NewGuid(), alice.Persona, "hello");
        var archived = await DmStaff.SendAsync(client, archivedSender, alice.Persona, "hello");

        foreach (var response in new[] { foreign, unknown, archived })
        {
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        }

        var foreignBody = await foreign.Content.ReadAsStringAsync();
        (await unknown.Content.ReadAsStringAsync()).Should().Be(foreignBody, "an unknown sender reads exactly like a foreign one");
        (await archived.Content.ReadAsStringAsync()).Should().Be(foreignBody, "and so does an archived one");
        (await Dm.JsonAsync(foreign)).GetProperty("error").GetString().Should().Be(DmMessageWriter.SenderNotFoundError);

        var foreignTo = await DmStaff.SendAsync(client, sender, foreignRecipient, "hello");
        foreignTo.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await Dm.JsonAsync(foreignTo)).GetProperty("error").GetString().Should().Be(DmMessageWriter.RecipientNotFoundError);

        (await Dm.CountAsync(_fixture, a.ExerciseId)).Should().Be((0, 0, 0, 0), "nothing is written or emitted in A");
        (await Dm.CountAsync(_fixture, b.ExerciseId)).Should().Be((0, 0, 0, 0), "and nothing leaks into B");

        await using var read = _fixture.CreateContext();
        (await read.Personas.IgnoreQueryFilters().CountAsync(p => p.Id == foreignSender || p.Id == foreignRecipient))
            .Should().Be(2, "the foreign personas exist: the refusal is the scope, not an unknown id");
    }

    // ---- AC6: telemetry, rate limit, switch, pause --------------------------------------------------------------

    [RequiresDockerFact]
    public async Task Telemetry_HasControllerOriginAndActingHuman()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await DmStaff.HeldParticipantAsync(_fixture, world);
        var persona = await world.AddPersonaAsync();
        var controller = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Controller);

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(world.Host, controller.Token);
        (await DmStaff.SendAsync(client, persona, alice.Persona, "secret body text")).StatusCode.Should().Be(HttpStatusCode.OK);

        var stored = (await Dm.MessagesAsync(_fixture, world.ExerciseId)).Single();
        var dm = (await Dm.DmEventsAsync(_fixture, world.ExerciseId)).Should().ContainSingle().Subject;
        dm.Origin.Should().Be("controller-as-persona");
        dm.Channel.Should().Be("social");
        dm.Actor.Kind.Should().Be("persona");
        dm.Actor.PersonaId.Should().Be(persona.ToString());
        dm.Actor.ActingHumanId.Should().Be(controller.PersonId.ToString());
        dm.Actor.SessionId.Should().Be(controller.SessionId.ToString());
        dm.Target!.EntityId.Should().Be(stored.Id.ToString());
        dm.Payload.Should().Contain(alice.Persona.ToString()).And.NotContain("secret body text", "the event never carries the body");
        dm.WallClockTime.Should().Be(stored.CreatedWallClock);
    }

    [RequiresDockerFact]
    public async Task ControllerSend_WhilePausedOrFrozen_Is200()
    {
        var world = await DmWorld.SeedAsync(_fixture, status: ExerciseLifecycleStates.Paused);
        var alice = await DmStaff.HeldParticipantAsync(_fixture, world);
        var persona = await world.AddPersonaAsync();
        var controller = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Controller);

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(world.Host, controller.Token);

        (await DmStaff.SendAsync(client, persona, alice.Persona, "while paused")).StatusCode
            .Should().Be(HttpStatusCode.OK, "a controller may answer while the exercise is paused");

        await using (var write = _fixture.CreateContext())
        {
            await write.Exercises.Where(e => e.Id == world.ExerciseId)
                .ExecuteUpdateAsync(set => set.SetProperty(e => e.Status, ExerciseLifecycleStates.Live));
        }

        host.Services.GetRequiredService<PauseTierRegistry>().Restore(world.ExerciseId, PauseTier.Freeze);
        (await DmStaff.SendAsync(client, persona, alice.Persona, "while frozen")).StatusCode
            .Should().Be(HttpStatusCode.OK, "and while the world is frozen, as staff posts may");

        using (var aliceClient = host.ClientFor(world.Host, alice.Token))
        {
            (await Dm.SendAsync(aliceClient, persona, "participant while frozen")).StatusCode
                .Should().Be(HttpStatusCode.Conflict, "control: the participant send IS held by the freeze");
        }

        (await Dm.CountAsync(_fixture, world.ExerciseId)).Messages.Should().Be(2);
    }

    [RequiresDockerFact]
    public async Task StaffSends_AreRateLimitedPerSession()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await DmStaff.HeldParticipantAsync(_fixture, world);
        var persona = await world.AddPersonaAsync();
        var controller = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Controller);

        await using var host = Dm.Host(_fixture);
        using var client = host.ClientFor(world.Host, controller.Token);

        var statuses = new System.Collections.Generic.List<HttpStatusCode>();
        for (var i = 0; i < DmRateLimiterPolicy.TokenLimit + 3; i++)
        {
            statuses.Add((await DmStaff.SendAsync(client, persona, alice.Persona, $"burst {i}")).StatusCode);
        }

        statuses.Should().Contain(HttpStatusCode.TooManyRequests, "staff sends are rate limited too");

        using var aliceClient = host.ClientFor(world.Host, alice.Token);
        (await Dm.SendAsync(aliceClient, persona, "my own bucket")).StatusCode.Should().Be(
            HttpStatusCode.OK, "the controller's burst never spends the participant's allowance (per-session buckets)");
    }

    [RequiresDockerFact]
    public async Task WithTheSwitchOff_StaffRoutesAre404_AfterTheRoleGate()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await DmStaff.HeldParticipantAsync(_fixture, world);
        var persona = await world.AddPersonaAsync();
        var controller = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Controller);
        var evaluator = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Evaluator);
        var planner = await DmStaff.StaffAsync(_fixture, world, EnrollmentRoles.Planner);

        await using var host = Dm.Host(_fixture, enabled: false);
        var conversation = Guid.NewGuid();

        using (var client = host.ClientFor(world.Host, controller.Token))
        {
            (await DmStaff.SendAsync(client, persona, alice.Persona, "off")).StatusCode.Should().Be(HttpStatusCode.NotFound);
            (await client.GetAsync(DmStaff.ConversationsUri)).StatusCode.Should().Be(HttpStatusCode.NotFound);
            (await client.GetAsync(DmStaff.MessagesUri(conversation))).StatusCode.Should().Be(HttpStatusCode.NotFound);
        }

        using (var client = host.ClientFor(world.Host, evaluator.Token))
        {
            (await client.GetAsync(DmStaff.ConversationsUri)).StatusCode.Should().Be(HttpStatusCode.NotFound);
            (await DmStaff.SendAsync(client, persona, alice.Persona, "off")).StatusCode.Should().Be(
                HttpStatusCode.Forbidden, "the role gate answers before the switch");
        }

        using (var client = host.ClientFor(world.Host, planner.Token))
        {
            (await client.GetAsync(DmStaff.ConversationsUri)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        using (var client = host.ClientFor(world.Host, alice.Token))
        {
            (await client.GetAsync(DmStaff.ConversationsUri)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }

        (await Dm.CountAsync(_fixture, world.ExerciseId)).Should().Be((0, 0, 0, 0));
    }
}
