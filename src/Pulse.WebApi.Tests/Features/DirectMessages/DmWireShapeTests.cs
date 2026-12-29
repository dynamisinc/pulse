namespace Pulse.WebApi.Tests.Features.DirectMessages;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Features.DirectMessages;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// direct-messages/01, AC4 (XC-002, SOC-003, COR-053): no participant DM response carries origin, acting human, wall-clock
/// time, account id or any staff-only field. Asserted on the real JSON of every participant route (real SQL), where the
/// stored row DOES carry those values; the structural check over the DTO types runs without a database in
/// <see cref="DmModelTests"/>.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class DmWireShapeTests
{
    private readonly MsSqlContainerFixture _fixture;

    public DmWireShapeTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task ParticipantDto_HasNoOriginActingHumanOrWallClock()
    {
        var world = await DmWorld.SeedAsync(_fixture);
        var alice = await world.AddParticipantAsync("Alice Reporter");
        var bob = await world.AddParticipantAsync("Bob Official");

        await using var host = Dm.Host(_fixture);
        using var aliceClient = host.ClientFor(world.Host, alice.Token);
        using var bobClient = host.ClientFor(world.Host, bob.Token);

        var sent = await Dm.SendAsync(aliceClient, bob.Persona, "Can you confirm the shelter location?");
        sent.StatusCode.Should().Be(HttpStatusCode.OK);
        var conversation = Guid.Parse((await Dm.JsonAsync(sent)).GetProperty("conversationId").GetString()!);

        var bodies = new List<string>
        {
            await sent.Content.ReadAsStringAsync(),
            await (await bobClient.GetAsync(Dm.ConversationsUri)).Content.ReadAsStringAsync(),
            await (await bobClient.GetAsync(Dm.MessagesUri(conversation))).Content.ReadAsStringAsync(),
            await (await aliceClient.GetAsync(Dm.ConversationsUri)).Content.ReadAsStringAsync(),
        };

        // The stored row carries every staff-only value, so their absence below is the projection, not an empty column.
        var stored = (await Dm.MessagesAsync(_fixture, world.ExerciseId)).Single();
        stored.Origin.Should().Be("participant");
        stored.ActingHumanId.Should().Be(alice.ActingHumanId);

        foreach (var body in bodies)
        {
            foreach (var name in PropertyNames(JsonDocument.Parse(body).RootElement))
            {
                DmModelTests.ForbiddenFragments.Should().NotContain(
                    fragment => name.Contains(fragment, StringComparison.OrdinalIgnoreCase),
                    "participant DM JSON must not carry '{0}' (XC-002, SOC-003)", name);
            }

            body.Should().NotContain(alice.ActingHumanId, "the acting human never reaches a participant");
            body.Should().NotContain(alice.SessionId.ToString(), "nor the session");
            body.Should().NotContain(world.ExerciseId.ToString(), "nor the exercise id");
            body.Should().NotContain(stored.CreatedWallClock.ToString("O"), "nor the wall-clock instant");
        }

        // Times are scenario time from the exercise (the clock is not started here, so the stored scenario instant).
        var message = JsonDocument.Parse(bodies[2]).RootElement.EnumerateArray().Single();
        DateTimeOffset.Parse(message.GetProperty("scenarioTime").GetString()!, System.Globalization.CultureInfo.InvariantCulture)
            .Should().Be(DmWorld.ScenarioTime);
    }

    private static IEnumerable<string> PropertyNames(JsonElement element)
    {
        switch (element.ValueKind)
        {
            case JsonValueKind.Object:
                foreach (var property in element.EnumerateObject())
                {
                    yield return property.Name;
                    foreach (var nested in PropertyNames(property.Value))
                    {
                        yield return nested;
                    }
                }

                break;
            case JsonValueKind.Array:
                foreach (var item in element.EnumerateArray())
                {
                    foreach (var nested in PropertyNames(item))
                    {
                        yield return nested;
                    }
                }

                break;
        }
    }
}
