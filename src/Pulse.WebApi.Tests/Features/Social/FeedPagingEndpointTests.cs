namespace Pulse.WebApi.Tests.Features.Social;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Tests.Data;
using static Pulse.WebApi.Tests.Features.Social.PostMediaSeed;

/// <summary>
/// feeds-discovery/08 (#345) over the real host and database: posts past the newest page stay reachable on the feed, the
/// Following feed, a hashtag, a search, the viewer's likes and a persona's posts and replies. Every read pages by the last
/// post's <c>(scenarioTime, id)</c> with no post skipped or repeated, and never leaves the session's exercise (COR-001).
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class FeedPagingEndpointTests
{
    private readonly MsSqlContainerFixture _fixture;

    public FeedPagingEndpointTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
    }

    [RequiresDockerFact]
    public async Task TheFeed_PagesToTheEnd_AcrossManyPostsAtOneInstant_WithNoSkipOrRepeat()
    {
        var world = await SeedWorldAsync(_fixture);
        for (var i = 0; i < 7; i++)
        {
            await SeedPostAsync(_fixture, world.Exercise, world.StaffPersona, BaseScenarioTime);
        }

        var newest = await SeedPostAsync(_fixture, world.Exercise, world.StaffPersona, BaseScenarioTime.AddMinutes(1));
        var oldest = await SeedPostAsync(_fixture, world.Exercise, world.StaffPersona, BaseScenarioTime.AddMinutes(-1));
        await SeedPostAsync(_fixture, world.Exercise, world.StaffPersona, BaseScenarioTime, deletedAt: BaseScenarioTime);
        await using var factory = CreateFactory();
        using var client = factory.CreateClientFor(world.Host, world.ParticipantToken);

        var unpaged = Ids(await ReadAsync(client, "/api/feed"));
        var pages = await ReadAllPagesAsync(client, "/api/feed", take: 3);

        unpaged.Should().HaveCount(9);
        pages.Select(page => page.Count).Should().Equal([3, 3, 3], "a full last page is followed by an empty one");
        pages.SelectMany(page => page).Should().Equal(unpaged, "paging keeps the order and neither skips nor repeats");
        unpaged[0].Should().Be(newest.Id);
        unpaged[^1].Should().Be(oldest.Id);
    }

    [RequiresDockerFact]
    public async Task ACursor_StaysValid_WhenItsPostIsTakenDown_AndWhenNewerPostsArrive()
    {
        var world = await SeedWorldAsync(_fixture);
        var posts = new List<Post>();
        for (var i = 0; i < 4; i++)
        {
            posts.Add(await SeedPostAsync(_fixture, world.Exercise, world.StaffPersona, BaseScenarioTime.AddMinutes(-i)));
        }

        await using var factory = CreateFactory();
        using var client = factory.CreateClientFor(world.Host, world.ParticipantToken);
        var first = await ReadAsync(client, "/api/feed?take=2");

        await TakeDownAsync(posts[1].Id);
        await SeedPostAsync(_fixture, world.Exercise, world.StaffPersona, BaseScenarioTime.AddMinutes(5));

        Ids(await ReadAsync(client, $"/api/feed?take=2&{Cursor(first[^1])}"))
            .Should().Equal([posts[2].Id, posts[3].Id], "neither the take-down nor the arrival shifts the page");
    }

    [RequiresDockerFact]
    public async Task ABadPageOrFilter_Is400()
    {
        var world = await SeedWorldAsync(_fixture);
        await using var factory = CreateFactory();
        using var client = factory.CreateClientFor(world.Host, world.ParticipantToken);
        var instant = Uri.EscapeDataString(BaseScenarioTime.ToString("O"));

        var bad = new Dictionary<string, string>
        {
            ["take=0"] = "take must be a whole number from 1 to 200.",
            ["take=201"] = "take must be a whole number from 1 to 200.",
            ["take=x"] = "take must be a whole number from 1 to 200.",
            ["before=yesterday"] = "before must be an ISO-8601 instant.",
            [$"beforeId={Guid.NewGuid()}"] = "beforeId must be a post id (a GUID) and needs before.",
            [$"before={instant}&beforeId=nope"] = "beforeId must be a post id (a GUID) and needs before.",
            ["tag="] = "tag must be 1 to 100 characters.",
            [$"tag={new string('a', 101)}"] = "tag must be 1 to 100 characters.",
            [$"q={new string('a', 101)}"] = "q must be at most 100 characters and 10 words.",
            ["q=a%20b%20c%20d%20e%20f%20g%20h%20i%20j%20k"] = "q must be at most 100 characters and 10 words.",
        };
        foreach (var (query, message) in bad)
        {
            var response = await client.GetAsync(new Uri($"/api/feed?{query}", UriKind.Relative));
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest, query);
            (await response.Content.ReadAsStringAsync()).Should().Contain(message, query);
        }
    }

    [RequiresDockerFact]
    public async Task ATag_MatchesExactlyWhatTheClientCallsThatHashtag()
    {
        var world = await SeedWorldAsync(_fixture);

        // Mirrors utils/hashtags.ts: not after [\w#&], ASCII word characters only, no case, a whole tag.
        string[] matching =
        [
            "#Water at the start", "ends with #water", "#WATER", "(#water)", "line one\n#water\nline three",
            "#water, then more", "#water#other", "\u00e9#water", "#water\u00e9",
        ];
        string[] others =
        [
            "#waters", "#water_2", "C#water", "##water", "&#water;", "_#water", "water", "# water", "#wat er",
        ];
        for (var i = 0; i < matching.Length; i++)
        {
            await SeedPostAsync(_fixture, world.Exercise, world.StaffPersona, BaseScenarioTime.AddMinutes(-i), body: matching[i]);
        }

        foreach (var body in others)
        {
            await SeedPostAsync(_fixture, world.Exercise, world.StaffPersona, BaseScenarioTime, body: body);
        }

        await using var factory = CreateFactory();
        using var client = factory.CreateClientFor(world.Host, world.ParticipantToken);

        Bodies(await ReadAsync(client, "/api/feed?tag=water")).Should().Equal(matching);
        Bodies(await ReadAsync(client, "/api/feed?tag=WaTeR")).Should().Equal(matching);
        Bodies(await ReadAsync(client, "/api/feed?tag=water_2")).Should().Equal(["#water_2"], "_ is a letter, not a wildcard");
        (await ReadAsync(client, "/api/feed?tag=2024")).Should().BeEmpty("a number is not a hashtag");
        (await ReadAsync(client, "/api/feed?tag=%25")).Should().BeEmpty("a wildcard is not a hashtag");
        (await ReadAllPagesAsync(client, "/api/feed?tag=water", take: 2)).SelectMany(page => page).Should().HaveCount(matching.Length);
    }

    [RequiresDockerFact]
    public async Task ASearch_FindsPostsOlderThanTheNewest200_MatchesEveryWord_AndEscapesWildcards()
    {
        var world = await SeedWorldAsync(_fixture);
        var old = await SeedPostAsync(
            _fixture, world.Exercise, world.StaffPersona, BaseScenarioTime.AddDays(-1), body: "Zephyr shelter is OPEN #ZephyrWatch");
        var percent = await SeedPostAsync(
            _fixture, world.Exercise, world.StaffPersona, BaseScenarioTime.AddDays(-2), body: "tanks at 40% [now]");
        await SeedBulkAsync(world.Exercise, world.StaffPersona, 201);
        await using var factory = CreateFactory();
        using var client = factory.CreateClientFor(world.Host, world.ParticipantToken);

        Ids(await ReadAsync(client, "/api/feed")).Should().HaveCount(200).And.NotContain(old.Id, "it is past the newest 200");
        Ids(await ReadAsync(client, "/api/feed?q=open%20zephyr")).Should().Equal([old.Id], "every word, any order, any case");
        (await ReadAsync(client, "/api/feed?q=zephyr%20closed")).Should().BeEmpty();
        Ids(await ReadAsync(client, "/api/feed?q=%23zeph")).Should().Equal([old.Id], "a # query is a hashtag prefix");
        (await ReadAsync(client, "/api/feed?q=%23shelter")).Should().BeEmpty("the word is there, but not as a hashtag");
        Ids(await ReadAsync(client, "/api/feed?q=40%25")).Should().Equal([percent.Id]);
        Ids(await ReadAsync(client, "/api/feed?q=%5Bnow%5D")).Should().Equal([percent.Id]);
        (await ReadAsync(client, "/api/feed?q=%20")).Should().BeEmpty("nothing to search for is no results, not everything");
    }

    [RequiresDockerFact]
    public async Task LikedByMe_IsTheSessionPersonasOwnActiveLikes_RepliesIncludedOnRequest()
    {
        var world = await SeedWorldAsync(_fixture);
        var liked = await SeedPostAsync(_fixture, world.Exercise, world.StaffPersona, BaseScenarioTime);
        var likedReply = await SeedPostAsync(
            _fixture, world.Exercise, world.StaffPersona, BaseScenarioTime.AddMinutes(1), parentPostId: liked.Id);
        var unliked = await SeedPostAsync(_fixture, world.Exercise, world.StaffPersona, BaseScenarioTime);
        var othersLike = await SeedPostAsync(_fixture, world.Exercise, world.StaffPersona, BaseScenarioTime);
        var reposted = await SeedPostAsync(_fixture, world.Exercise, world.StaffPersona, BaseScenarioTime);
        await SeedReactionAsync(world.Exercise, liked.Id, world.ParticipantPersona);
        await SeedReactionAsync(world.Exercise, likedReply.Id, world.ParticipantPersona);
        await SeedReactionAsync(world.Exercise, unliked.Id, world.ParticipantPersona, deleted: true);
        await SeedReactionAsync(world.Exercise, othersLike.Id, world.OtherParticipantPersona);
        await SeedReactionAsync(world.Exercise, reposted.Id, world.ParticipantPersona, ReactionKinds.Repost);
        await using var factory = CreateFactory();
        using var client = factory.CreateClientFor(world.Host, world.ParticipantToken);
        using var staff = factory.CreateClientFor(world.Host, world.StaffWithPersonaToken);

        Ids(await ReadAsync(client, "/api/feed?likedByMe=true")).Should().Equal([liked.Id]);
        Ids(await ReadAsync(client, "/api/feed?likedByMe=true&includeReplies=true")).Should().Equal([likedReply.Id, liked.Id]);
        (await ReadAsync(staff, "/api/feed?likedByMe=true")).Should().BeEmpty("a staff session has no likes of its own");
    }

    [RequiresDockerFact]
    public async Task APersonasPostsAndReplies_PageTogether_WhenRepliesAreAskedFor()
    {
        var world = await SeedWorldAsync(_fixture);
        var post = await SeedPostAsync(_fixture, world.Exercise, world.StaffPersona, BaseScenarioTime);
        var reply = await SeedPostAsync(
            _fixture, world.Exercise, world.StaffPersona, BaseScenarioTime.AddMinutes(1), parentPostId: post.Id);
        await SeedPostAsync(_fixture, world.Exercise, world.ParticipantPersona, BaseScenarioTime.AddMinutes(2), parentPostId: post.Id);
        await using var factory = CreateFactory();
        using var client = factory.CreateClientFor(world.Host, world.ParticipantToken);
        var route = $"/api/personas/{world.StaffPersona}/posts";

        Ids(await ReadAsync(client, route)).Should().Equal([post.Id], "replies are left out by default");
        (await ReadAllPagesAsync(client, $"{route}?includeReplies=true", take: 1)).SelectMany(page => page)
            .Should().Equal(reply.Id, post.Id);
    }

    [RequiresDockerFact]
    public async Task TheFollowingFeed_PagesAndFiltersTheSameWay()
    {
        var world = await SeedWorldAsync(_fixture);
        await using (var seed = _fixture.CreateContext())
        {
            seed.Follows.Add(new Follow
            {
                Id = Guid.NewGuid(),
                ExerciseId = world.Exercise,
                FollowerPersonaId = world.ParticipantPersona,
                FolloweePersonaId = world.StaffPersona,
                CreatedScenarioTime = BaseScenarioTime,
            });
            await seed.SaveChangesAsync();
        }

        var newer = await SeedPostAsync(_fixture, world.Exercise, world.StaffPersona, BaseScenarioTime, body: "#water");
        await SeedPostAsync(_fixture, world.Exercise, world.OtherParticipantPersona, BaseScenarioTime.AddMinutes(-1), body: "#water");
        var older = await SeedPostAsync(_fixture, world.Exercise, world.StaffPersona, BaseScenarioTime.AddMinutes(-2));
        await using var factory = CreateFactory();
        using var client = factory.CreateClientFor(world.Host, world.ParticipantToken);

        (await ReadAllPagesAsync(client, "/api/feed?scope=following", take: 1)).SelectMany(page => page)
            .Should().Equal(newer.Id, older.Id);
        Ids(await ReadAsync(client, "/api/feed?scope=following&tag=water")).Should().Equal([newer.Id]);
    }

    [RequiresDockerFact]
    public async Task NoCursorOrFilter_ReachesAnotherExercisesPosts()
    {
        var mine = await SeedWorldAsync(_fixture);
        var theirs = await SeedWorldAsync(_fixture);
        var myPost = await SeedPostAsync(_fixture, mine.Exercise, mine.StaffPersona, BaseScenarioTime.AddMinutes(-5), body: "#shared words");
        var theirNewer = await SeedPostAsync(_fixture, theirs.Exercise, theirs.StaffPersona, BaseScenarioTime, body: "#shared words");
        await SeedPostAsync(_fixture, theirs.Exercise, theirs.StaffPersona, BaseScenarioTime.AddMinutes(-9), body: "#shared words");

        // My persona's like on THEIR post: the scope, not the persona id, decides.
        await SeedReactionAsync(theirs.Exercise, theirNewer.Id, mine.ParticipantPersona);
        await using var factory = CreateFactory();
        using var client = factory.CreateClientFor(mine.Host, mine.ParticipantToken);
        var theirCursor = $"before={Uri.EscapeDataString(BaseScenarioTime.ToString("O"))}&beforeId={theirNewer.Id}";

        foreach (var query in new[] { theirCursor, "tag=shared", "q=words", $"exerciseId={theirs.Exercise}" })
        {
            Ids(await ReadAsync(client, $"/api/feed?{query}")).Should().Equal([myPost.Id], query);
        }

        (await ReadAsync(client, "/api/feed?likedByMe=true")).Should().BeEmpty();
    }

    private static List<Guid> Ids(IEnumerable<JsonElement> posts) =>
        posts.Select(post => post.GetProperty("id").GetGuid()).ToList();

    private static List<string?> Bodies(IEnumerable<JsonElement> posts) =>
        posts.Select(post => post.GetProperty("text").GetString()).ToList();

    private static string Cursor(JsonElement last) =>
        $"before={Uri.EscapeDataString(last.GetProperty("scenarioTime").GetString()!)}&beforeId={last.GetProperty("id").GetString()}";

    private static async Task<List<JsonElement>> ReadAsync(HttpClient client, string uri)
    {
        var response = await client.GetAsync(new Uri(uri, UriKind.Relative));
        response.StatusCode.Should().Be(HttpStatusCode.OK, uri);
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return document.RootElement.EnumerateArray().Select(element => element.Clone()).ToList();
    }

    /// <summary>Follows the cursor until a short page, as the client does.</summary>
    private static async Task<List<List<Guid>>> ReadAllPagesAsync(HttpClient client, string uri, int take)
    {
        var pages = new List<List<Guid>>();
        var paged = $"{uri}{(uri.Contains('?', StringComparison.Ordinal) ? '&' : '?')}take={take}";
        var next = paged;
        for (var guard = 0; guard < 50; guard++)
        {
            var page = await ReadAsync(client, next);
            if (page.Count > 0)
            {
                pages.Add(Ids(page));
            }

            if (page.Count < take)
            {
                return pages;
            }

            next = $"{paged}&{Cursor(page[^1])}";
        }

        throw new InvalidOperationException("The cursor never reached the end.");
    }

    private async Task TakeDownAsync(Guid postId)
    {
        await using var db = _fixture.CreateContext();
        await db.Database.ExecuteSqlAsync($"UPDATE Posts SET DeletedAt = {BaseScenarioTime} WHERE Id = {postId}");
    }

    private async Task SeedBulkAsync(Guid exerciseId, Guid personaId, int count)
    {
        await using var seed = _fixture.CreateContext();
        seed.Posts.AddRange(Enumerable.Range(0, count).Select(i => new Post
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            AuthorPersonaId = personaId,
            Body = $"bulk {i}",
            CreatedScenarioTime = BaseScenarioTime.AddSeconds(i),
            CreatedWallClock = DateTimeOffset.UtcNow,
            Origin = "engine",
            ActingHumanId = string.Empty,
        }));
        await seed.SaveChangesAsync();
    }

    private async Task SeedReactionAsync(
        Guid exerciseId, Guid postId, Guid personaId, string kind = ReactionKinds.Like, bool deleted = false)
    {
        await using var seed = _fixture.CreateContext();
        seed.PostReactions.Add(new PostReaction
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            PostId = postId,
            PersonaId = personaId,
            Kind = kind,
            CreatedScenarioTime = BaseScenarioTime,
            DeletedAt = deleted ? BaseScenarioTime : null,
        });
        await seed.SaveChangesAsync();
    }

    private PostMediaWebApplicationFactory CreateFactory()
    {
        _fixture.ConnectionString.Should().NotBeNull();
        return new PostMediaWebApplicationFactory(_fixture.ConnectionString!);
    }
}
