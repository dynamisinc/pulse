namespace Pulse.WebApi.Tests.Features.Social.PersonaAdmin.History;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Social.PersonaAdmin;
using Xunit;

/// <summary>
/// Persona-management 04 (#56) over the REAL host and database: the participant persona timeline,
/// <c>GET /api/personas/{personaId}/posts</c>. Newest scenario time first with backdated history in order, keyset paging
/// by the <c>(before, beforeId)</c> cursor (ties across a page boundary and more than a page at one instant), deleted posts and replies left out, the participant post DTO only (XC-002), and isolation: another
/// exercise's persona is the bare 404, and another exercise's posts never appear, even ones naming this persona.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class PersonaTimelineEndpointTests
{
    private static readonly DateTimeOffset Base = new(2025, 6, 1, 8, 0, 0, TimeSpan.Zero);

    private readonly MsSqlContainerFixture _fixture;
    private readonly PersonaAdminSeeder _seeder;

    public PersonaTimelineEndpointTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _seeder = new PersonaAdminSeeder(fixture);
    }

    [RequiresDockerFact]
    public async Task TheTimeline_IsThePersonasTopLevelLivePosts_NewestFirst_WithBackdatedHistoryInOrder()
    {
        var exercise = await _seeder.SeedExerciseAsync("staged");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        var otherPersona = await _seeder.SeedPersonaAsync(exercise.Id);
        var history1 = await SeedPostAsync(exercise.Id, persona, Base.AddDays(-200), setup: true);
        var history2 = await SeedPostAsync(exercise.Id, persona, Base.AddDays(-20), setup: true);
        var conduct = await SeedPostAsync(exercise.Id, persona, Base.AddHours(3));
        await SeedPostAsync(exercise.Id, persona, Base.AddHours(4), deleted: true);
        await SeedPostAsync(exercise.Id, persona, Base.AddHours(5), parent: conduct);
        await SeedPostAsync(exercise.Id, otherPersona, Base.AddHours(6));
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedParticipantSessionAsync(exercise.Id, otherPersona));

        var response = await client.GetAsync(TimelineUri(persona));

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var posts = await ReadArrayAsync(response);
        posts.Select(Id).Should().Equal(
            [conduct, history2, history1], "top-level, not deleted, this persona only, newest scenario time first");
        posts[1].GetProperty("scenarioTime").GetString().Should().Be(Base.AddDays(-20).ToString("O"), "scenario time is round-tripped");
    }

    [RequiresDockerFact]
    public async Task TheTimeline_IsTheParticipantPostDto_WithNoStaffField()
    {
        var exercise = await _seeder.SeedExerciseAsync("live");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        await SeedPostAsync(exercise.Id, persona, Base, setup: true);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedParticipantSessionAsync(exercise.Id));

        var post = (await ReadArrayAsync(await client.GetAsync(TimelineUri(persona)))).Should().ContainSingle().Subject;

        var names = PersonaAdminHttp.PropertyNames(post);
        names.Should().Contain(["id", "authorPersonaId", "text", "scenarioTime", "counts"]);
        names.Should().NotContain(
            ["origin", "actingHumanId", "createdWallClock", "injectId", "exerciseId", "isSetupContent"],
            "XC-002: provenance and setup flags never reach a participant");
    }

    [RequiresDockerFact]
    public async Task TheTimeline_PagesByTheTimeAndIdCursor_AcrossTiesAtAPageBoundary_WithNoSkipOrRepeat()
    {
        var exercise = await _seeder.SeedExerciseAsync("live");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        for (var i = 0; i < 5; i++)
        {
            await SeedPostAsync(exercise.Id, persona, Base.AddMinutes(-i * 10), setup: true);
        }

        // Two more at the instant of the second post, so a page of two ends INSIDE a run of three tied posts.
        await SeedPostAsync(exercise.Id, persona, Base.AddMinutes(-10), setup: true);
        await SeedPostAsync(exercise.Id, persona, Base.AddMinutes(-10), setup: true);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedParticipantSessionAsync(exercise.Id));

        var unpaged = (await ReadArrayAsync(await client.GetAsync(TimelineUri(persona, take: 50)))).Select(Id).ToList();
        unpaged.Should().HaveCount(7, "precondition: one page holds them all, in the server's order");

        var paged = await ReadAllPagesAsync(client, persona, take: 2);

        paged.Select(page => page.Count).Should().Equal([2, 2, 2, 1], "every page is exactly take long (no tie extension) until the last");
        paged.SelectMany(page => page).Should().Equal(unpaged, "paging by (scenarioTime, id) neither skips nor repeats a post");
    }

    [RequiresDockerFact]
    public async Task TheTimeline_PagesThroughMoreThanAPageOfPostsAtOneInstant()
    {
        var exercise = await _seeder.SeedExerciseAsync("live");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        var seeded = new List<Guid>();
        for (var i = 0; i < 7; i++)
        {
            seeded.Add(await SeedPostAsync(exercise.Id, persona, Base, setup: true));
        }

        var older = await SeedPostAsync(exercise.Id, persona, Base.AddDays(-1), setup: true);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedParticipantSessionAsync(exercise.Id));

        var paged = await ReadAllPagesAsync(client, persona, take: 3);
        var all = paged.SelectMany(page => page).ToList();

        paged.Select(page => page.Count).Should().Equal([3, 3, 2], "seven posts at one instant page in threes, then the older one");
        all.Should().OnlyHaveUniqueItems().And.HaveCount(8, "no post at the shared instant is skipped or repeated");
        all.Take(7).Should().BeEquivalentTo(seeded, "the tied posts come first, all of them");
        all[^1].Should().Be(older);
    }

    [RequiresDockerFact]
    public async Task TheTimeline_RefusesAMalformedBeforeId_OrOneWithoutBefore()
    {
        var exercise = await _seeder.SeedExerciseAsync("live");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedParticipantSessionAsync(exercise.Id));
        var before = Uri.EscapeDataString(Base.ToString("O"));

        foreach (var query in new[] { $"?before={before}&beforeId=not-a-guid", $"?beforeId={Guid.NewGuid()}" })
        {
            var response = await client.GetAsync(new Uri($"/api/personas/{persona}/posts{query}", UriKind.Relative));
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest, query);
            (await PersonaAdminHttp.ReadMessageAsync(response)).Should().Be("beforeId must be a post id (a GUID) and needs before.");
        }

        (await client.GetAsync(new Uri($"/api/personas/{persona}/posts?before={before}&beforeId={Guid.NewGuid()}", UriKind.Relative)))
            .StatusCode.Should().Be(HttpStatusCode.OK, "a well-formed cursor is accepted");
    }

    [RequiresDockerFact]
    public async Task TheTimeline_DefaultsTo20_AndRefusesABadTakeOrBefore()
    {
        var exercise = await _seeder.SeedExerciseAsync("live");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        for (var i = 0; i < 22; i++)
        {
            await SeedPostAsync(exercise.Id, persona, Base.AddMinutes(-i), setup: true);
        }

        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedParticipantSessionAsync(exercise.Id));

        (await ReadArrayAsync(await client.GetAsync(TimelineUri(persona)))).Should().HaveCount(20);
        (await ReadArrayAsync(await client.GetAsync(TimelineUri(persona, take: 50)))).Should().HaveCount(22);

        foreach (var query in new[] { "?take=0", "?take=51", "?take=abc", "?take=-1" })
        {
            var response = await client.GetAsync(new Uri($"/api/personas/{persona}/posts{query}", UriKind.Relative));
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest, query);
            (await PersonaAdminHttp.ReadMessageAsync(response)).Should().Be("take must be a whole number from 1 to 50.");
        }

        var badBefore = await client.GetAsync(new Uri($"/api/personas/{persona}/posts?before=yesterday", UriKind.Relative));
        badBefore.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await PersonaAdminHttp.ReadMessageAsync(badBefore)).Should().Be("before must be an ISO-8601 instant.");
    }

    [RequiresDockerFact]
    public async Task AnotherExercisesPersona_IsTheBare404_AndAnotherExercisesPostsNeverAppear()
    {
        var mine = await _seeder.SeedExerciseAsync("live");
        var theirs = await _seeder.SeedExerciseAsync("live");
        var myPersona = await _seeder.SeedPersonaAsync(mine.Id);
        var theirPersona = await _seeder.SeedPersonaAsync(theirs.Id);
        var myPost = await SeedPostAsync(mine.Id, myPersona, Base, setup: true);
        await SeedPostAsync(theirs.Id, theirPersona, Base, setup: true);

        // A row in the OTHER exercise that names MY persona: the scope, not the author id, decides.
        var stray = await SeedPostAsync(theirs.Id, myPersona, Base.AddHours(1), setup: true);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(mine.Host, await _seeder.SeedParticipantSessionAsync(mine.Id));

        var cross = await client.GetAsync(TimelineUri(theirPersona));
        cross.StatusCode.Should().Be(HttpStatusCode.NotFound, "another exercise's persona reads like an unknown id");
        (await cross.Content.ReadAsStringAsync()).Should().BeEmpty();
        (await client.GetAsync(TimelineUri(Guid.NewGuid()))).StatusCode.Should().Be(HttpStatusCode.NotFound);

        var own = await ReadArrayAsync(await client.GetAsync(TimelineUri(myPersona)));
        own.Select(Id).Should().Equal([myPost], "another exercise's posts never appear (COR-001)");
        own.Select(Id).Should().NotContain(stray);

        using var theirClient = factory.CreateClientFor(theirs.Host, await _seeder.SeedParticipantSessionAsync(theirs.Id));
        (await theirClient.GetAsync(TimelineUri(myPersona))).StatusCode
            .Should().Be(HttpStatusCode.NotFound, "the stray row does not make my persona visible in their exercise");
    }

    [RequiresDockerFact]
    public async Task TheTimeline_FailsClosed_WithNoSession()
    {
        var exercise = await _seeder.SeedExerciseAsync("live");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        await SeedPostAsync(exercise.Id, persona, Base, setup: true);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, bearerToken: null);

        var response = await client.GetAsync(TimelineUri(persona));

        response.StatusCode.Should().BeOneOf(HttpStatusCode.Unauthorized, HttpStatusCode.Forbidden);
    }

    private static Uri TimelineUri(Guid personaId, int? take = null, string? before = null, Guid? beforeId = null)
    {
        var query = new List<string>();
        if (take is { } n)
        {
            query.Add($"take={n}");
        }

        if (before is not null)
        {
            query.Add($"before={Uri.EscapeDataString(before)}");
        }

        if (beforeId is { } id)
        {
            query.Add($"beforeId={id}");
        }

        var suffix = query.Count == 0 ? string.Empty : "?" + string.Join("&", query);
        return new Uri($"/api/personas/{personaId}/posts{suffix}", UriKind.Relative);
    }

    /// <summary>Reads every page, each cursor being the previous page's last <c>(scenarioTime, id)</c>.</summary>
    private static async Task<List<List<Guid>>> ReadAllPagesAsync(HttpClient client, Guid personaId, int take)
    {
        var pages = new List<List<Guid>>();
        string? before = null;
        Guid? beforeId = null;
        for (var guard = 0; guard < 50; guard++)
        {
            var page = await ReadArrayAsync(await client.GetAsync(TimelineUri(personaId, take, before, beforeId)));
            if (page.Count == 0)
            {
                break;
            }

            pages.Add(page.Select(Id).ToList());
            if (page.Count < take)
            {
                break;
            }

            before = page[^1].GetProperty("scenarioTime").GetString();
            beforeId = Id(page[^1]);
        }

        return pages;
    }

    private static Guid Id(JsonElement post) => Guid.Parse(post.GetProperty("id").GetString()!);

    private static async Task<List<JsonElement>> ReadArrayAsync(HttpResponseMessage response)
    {
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return document.RootElement.EnumerateArray().Select(element => element.Clone()).ToList();
    }

    private async Task<Guid> SeedPostAsync(
        Guid exerciseId, Guid personaId, DateTimeOffset scenarioTime, bool setup = false, bool deleted = false, Guid? parent = null)
    {
        var id = Guid.NewGuid();
        await using var seed = _fixture.CreateContext();
        seed.Posts.Add(new Post
        {
            Id = id,
            ExerciseId = exerciseId,
            AuthorPersonaId = personaId,
            Body = $"Timeline {id:N}",
            CreatedScenarioTime = scenarioTime,
            CreatedWallClock = DateTimeOffset.UtcNow,
            Origin = "controller-as-persona",
            ActingHumanId = "human-timeline-test",
            IsSetupContent = setup,
            ParentPostId = parent,
            DeletedAt = deleted ? DateTimeOffset.UtcNow : null,
        });
        await seed.SaveChangesAsync();
        return id;
    }
}
