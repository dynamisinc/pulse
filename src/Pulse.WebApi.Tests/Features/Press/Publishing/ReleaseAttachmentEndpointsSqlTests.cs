namespace Pulse.WebApi.Tests.Features.Press.Publishing;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Media.Documents;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Channels.Read;
using Pulse.WebApi.Tests.Features.Media;
using Pulse.WebApi.Tests.Helpers;
using Xunit;

/// <summary>
/// Press defect D-15-1 (story 15's skipped <c>ACitizenReadingThePublishedRelease_GetsASignedAttachmentUrl_ThatDownloadsAsAnAttachment</c>)
/// through the REAL <c>Program</c> pipeline and real SQL (Docker / LocalDB only), on the Development <c>Local</c> media store
/// so the signed download is served from the API's own origin and its headers can be asserted: a citizen reading a
/// PUBLISHED release finds the PDF in the permalink's <c>media[]</c> with a signed URL that downloads as an attachment; a
/// draft or scheduled release exposes nothing to anyone but its org's authors; another exercise and another organization
/// get the bare 404; a revise or detach is what readers get; a retraction is a tombstone with no download.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class ReleaseAttachmentEndpointsSqlTests
{
    private const string FarFuture = "2099-01-01T00:00:00Z";

    private readonly MsSqlContainerFixture _fixture;
    private readonly ContentReadSeeder _seed;

    public ReleaseAttachmentEndpointsSqlTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _seed = new ContentReadSeeder(fixture);
    }

    [RequiresDockerFact]
    public async Task ACitizenReadingThePublishedRelease_GetsASignedAttachmentUrl_ThatDownloadsAsAnAttachment()
    {
        var world = await WorldAsync();
        await using var host = new MediaTestHost(_seed.ConnectionString);
        using var author = host.CreateClientFor(world.Host, world.AuthorToken);
        var pdf = MediaTestFiles.BenignPdf();
        var mediaId = await UploadAsync(author, pdf, "<script>alert(1)</script>\u202Efdp.html", "text/html");
        var draft = await CreateAsync(author, world.Org, mediaId);
        var published = await ConfirmAsync(author, draft.Id, "publish", new { confirmed = true, version = draft.Version });

        using var citizen = host.CreateClientFor(world.Host, world.CitizenToken);
        var (status, body) = await PermalinkAsync(citizen, published.Permalink!);
        status.Should().Be(HttpStatusCode.OK);
        var url = DocumentUrl(body, mediaId);
        url.Should().NotBeNullOrEmpty("the release page reads the attachment's signed URL from media[] (AttachmentBlock)");

        await AssertDownloadsAsAttachmentAsync(citizen, url!, pdf);
    }

    [RequiresDockerFact]
    public async Task ADraftOrScheduledRelease_ExposesNothing_ToACitizen_OrAnotherOrgsPio()
    {
        var world = await WorldAsync();
        var otherOrgPio = await AddPioAsync(world.ExerciseId, "Harbor City EM");
        await using var host = new MediaTestHost(_seed.ConnectionString);
        using var author = host.CreateClientFor(world.Host, world.AuthorToken);
        var mediaId = await UploadAsync(author, MediaTestFiles.BenignPdf());
        var draft = await CreateAsync(author, world.Org, mediaId);
        var embargoed = await CreateAsync(author, world.Org, mediaId, "Embargoed: shelters open at noon");
        var scheduled = await ConfirmAsync(
            author, embargoed.Id, "schedule", new { confirmed = true, version = embargoed.Version, scenarioTime = FarFuture });
        scheduled.State.Should().Be(PressVocabulary.StateScheduled);

        // The author sees their own PDF (the row is real), so a miss below is the gate, not a missing attachment.
        draft.Media.Should().ContainSingle(m => m.Id == mediaId && m.Kind == MediaKinds.Document);

        using var citizen = host.CreateClientFor(world.Host, world.CitizenToken);
        using var otherPio = host.CreateClientFor(world.Host, otherOrgPio);
        foreach (var release in new[] { draft, scheduled })
        {
            var (status, body) = await PermalinkAsync(citizen, release.Permalink!);
            status.Should().Be(HttpStatusCode.NotFound, "a {0} release is never on the participant read path", release.State);
            body.Should().BeEmpty("the 404 is bare");

            var (otherStatus, otherBody) = await PermalinkAsync(otherPio, release.Permalink!);
            otherStatus.Should().Be(HttpStatusCode.NotFound);
            otherBody.Should().BeEmpty();
            using var authorRoute = await otherPio.GetAsync(new Uri($"/api/press/releases/{release.Id}", UriKind.Relative));
            authorRoute.StatusCode.Should().Be(HttpStatusCode.NotFound, "another org's PIO never reads this org's {0} release", release.State);
            (await authorRoute.Content.ReadAsStringAsync()).Should().BeEmpty();
        }

        foreach (var reader in new[] { citizen, otherPio })
        {
            using var wire = await reader.GetAsync(new Uri("/api/channels/press/content", UriKind.Relative));
            (await wire.Content.ReadAsStringAsync()).Should().NotContain(mediaId, "no list names the unpublished PDF");
        }

        using var otherList = await otherPio.GetAsync(new Uri("/api/press/releases", UriKind.Relative));
        (await otherList.Content.ReadAsStringAsync()).Should().NotContain(mediaId);
    }

    [RequiresDockerFact]
    public async Task AnotherExercise_AndAnotherOrganization_GetTheBare404_ForThePublishedRelease()
    {
        var world = await WorldAsync();
        var (otherExercise, otherCitizen) = await _seed.ExerciseAsync();
        var (foreignExercise, foreignCitizen) = await _seed.ExerciseAsync();
        await MoveToNewOrganizationAsync(foreignExercise.Id);
        await using var host = new MediaTestHost(_seed.ConnectionString);
        using var author = host.CreateClientFor(world.Host, world.AuthorToken);
        var mediaId = await UploadAsync(author, MediaTestFiles.BenignPdf());
        var draft = await CreateAsync(author, world.Org, mediaId);
        var published = await ConfirmAsync(author, draft.Id, "publish", new { confirmed = true, version = draft.Version });

        // Control: the same path, read in exercise A, carries the PDF.
        using (var citizen = host.CreateClientFor(world.Host, world.CitizenToken))
        {
            DocumentUrl((await PermalinkAsync(citizen, published.Permalink!)).Body, mediaId).Should().NotBeNullOrEmpty();
        }

        foreach (var (exerciseHost, token, who) in new[]
                 {
                     (otherExercise.Host, otherCitizen, "another exercise"),
                     (foreignExercise.Host, foreignCitizen, "another organization"),
                 })
        {
            using var client = host.CreateClientFor(exerciseHost, token);
            var (status, body) = await PermalinkAsync(client, published.Permalink!);
            status.Should().Be(HttpStatusCode.NotFound, "{0} never reaches exercise A's release", who);
            body.Should().BeEmpty("the 404 is bare");
            using var document = await client.GetAsync(new Uri($"/api/media/documents/{mediaId}", UriKind.Relative));
            document.StatusCode.Should().Be(HttpStatusCode.NotFound, "{0} cannot read the PDF by id either", who);
        }
    }

    [RequiresDockerFact]
    public async Task RevisingThenDetachingThePdf_IsWhatACitizenGets()
    {
        var world = await WorldAsync();
        await using var host = new MediaTestHost(_seed.ConnectionString);
        using var author = host.CreateClientFor(world.Host, world.AuthorToken);
        var first = await UploadAsync(author, MediaTestFiles.BenignPdf(), "first.pdf");
        var replacementBytes = MediaTestFiles.BenignPdf().Concat("\n"u8.ToArray()).ToArray();
        var second = await UploadAsync(author, replacementBytes, "second.pdf");
        var draft = await CreateAsync(author, world.Org, first);
        var published = await ConfirmAsync(author, draft.Id, "publish", new { confirmed = true, version = draft.Version });
        using var citizen = host.CreateClientFor(world.Host, world.CitizenToken);

        var revised = await ConfirmAsync(author, draft.Id, "revise", new
        {
            note = "Updated shelter list",
            fields = Write(world.Org, second, published.Version),
        });
        var body = (await PermalinkAsync(citizen, published.Permalink!)).Body;
        DocumentUrl(body, first).Should().BeNull("the replaced PDF is gone from the page");
        var url = DocumentUrl(body, second);
        url.Should().NotBeNullOrEmpty("the revised PDF is what readers get");
        await AssertDownloadsAsAttachmentAsync(citizen, url!, replacementBytes);

        await ConfirmAsync(author, draft.Id, "revise", new { fields = Write(world.Org, null, revised.Version) });
        using (var json = JsonDocument.Parse((await PermalinkAsync(citizen, published.Permalink!)).Body))
        {
            json.RootElement.GetProperty("media").EnumerateArray()
                .Should().NotContain(m => m.GetProperty("kind").GetString() == MediaKinds.Document, "a detached PDF has no download");
        }
    }

    [RequiresDockerFact]
    public async Task ARetractedRelease_IsATombstone_WithNoDownload()
    {
        var world = await WorldAsync();
        var controller = await _seed.Moderation.SeedControllerSessionAsync(world.ExerciseId);
        await using var host = new MediaTestHost(_seed.ConnectionString);
        using var author = host.CreateClientFor(world.Host, world.AuthorToken);
        var mediaId = await UploadAsync(author, MediaTestFiles.BenignPdf());
        var draft = await CreateAsync(author, world.Org, mediaId);
        var published = await ConfirmAsync(author, draft.Id, "publish", new { confirmed = true, version = draft.Version });

        using (var staff = host.CreateClientFor(world.Host, controller))
        {
            using var retract = await staff.PostAsync(new Uri($"/api/content-items/{draft.Id}/retract", UriKind.Relative), null);
            retract.StatusCode.Should().Be(HttpStatusCode.OK, await retract.Content.ReadAsStringAsync());
        }

        using var citizen = host.CreateClientFor(world.Host, world.CitizenToken);
        var (status, body) = await PermalinkAsync(citizen, published.Permalink!);
        status.Should().Be(HttpStatusCode.OK, "a retraction answers with its tombstone");
        using var json = JsonDocument.Parse(body);
        json.RootElement.TryGetProperty("retractedScenarioTime", out _).Should().BeTrue("it is the XC-010 tombstone");
        json.RootElement.TryGetProperty("media", out _).Should().BeFalse("a tombstone carries no media");
        body.Should().NotContain(mediaId, "nothing names the retracted release's PDF");
    }

    [RequiresDockerFact]
    public async Task AConsoleWrittenRelease_WithAPdf_Published_DownloadsForACitizen()
    {
        // Story 13's console editor writes the PDF only as payload.document and round-trips the item's media; the funnel
        // derives the attachment row for every writer (Tom, 2026-12-23), so a staff release downloads like a PIO's.
        var world = await WorldAsync();
        var controller = await _seed.Moderation.SeedControllerSessionAsync(world.ExerciseId);
        await using var host = new MediaTestHost(_seed.ConnectionString);
        using var staff = host.CreateClientFor(world.Host, controller);
        var pdf = MediaTestFiles.BenignPdf();
        string mediaId;
        using (var upload = await staff.PostAsync(
                   new Uri("/api/media/documents", UriKind.Relative), MediaTestFiles.Form(pdf, "county-statement.pdf", "application/pdf")))
        {
            var uploaded = await upload.Content.ReadAsStringAsync();
            upload.StatusCode.Should().Be(HttpStatusCode.Created, uploaded);
            using var json = JsonDocument.Parse(uploaded);
            mediaId = json.RootElement.GetProperty("mediaId").GetString()!;
        }

        var write = new
        {
            kind = ChannelVocabulary.KindRelease,
            outletId = world.WireRoomId.ToString(),
            headline = "County opens two more shelters",
            bodyHtml = "<p>Two more shelters are open.</p>",
            media = Array.Empty<object>(),
            payload = new
            {
                orgPersonaId = world.Org.ToString(),
                dateline = "FULTON COUNTY, Ga. —",
                document = new { mediaId },
            },
        };
        string id;
        using (var created = await staff.PostAsJsonAsync("/api/content-items", write))
        {
            var text = await created.Content.ReadAsStringAsync();
            created.IsSuccessStatusCode.Should().BeTrue(text);
            using var json = JsonDocument.Parse(text);
            id = json.RootElement.GetProperty("id").GetString()!;
            json.RootElement.GetProperty("media").EnumerateArray()
                .Should().ContainSingle(m => m.GetProperty("id").GetString() == mediaId, "the staff view carries the derived row");
        }

        string permalink;
        using (var published = await staff.PostAsJsonAsync($"/api/content-items/{id}/publish", new { }))
        {
            var text = await published.Content.ReadAsStringAsync();
            published.StatusCode.Should().Be(HttpStatusCode.OK, text);
            using var json = JsonDocument.Parse(text);
            permalink = json.RootElement.GetProperty("item").GetProperty("permalink").GetString()!;
        }

        using var citizen = host.CreateClientFor(world.Host, world.CitizenToken);
        var (status, body) = await PermalinkAsync(citizen, permalink);
        status.Should().Be(HttpStatusCode.OK);
        var url = DocumentUrl(body, mediaId);
        url.Should().NotBeNullOrEmpty("a console-written release's PDF is in media[] with a signed URL");
        await AssertDownloadsAsAttachmentAsync(citizen, url!, pdf);
    }

    private static async Task<string> UploadAsync(
        HttpClient author, byte[] pdf, string fileName = "statement.pdf", string contentType = "application/pdf")
    {
        using var upload = await author.PostAsync(
            new Uri("/api/press/documents", UriKind.Relative), MediaTestFiles.Form(pdf, fileName, contentType));
        var body = await upload.Content.ReadAsStringAsync();
        upload.StatusCode.Should().Be(HttpStatusCode.Created, body);
        using var json = JsonDocument.Parse(body);
        return json.RootElement.GetProperty("mediaId").GetString()!;
    }

    private static ReleaseWriteRequest Write(Guid org, string? documentMediaId, int version = 0, string headline = "Shelters open at three county schools") => new()
    {
        OrgPersonaId = org.ToString(),
        Headline = headline,
        BodyHtml = "<p>Fulton County has opened three shelters.</p>",
        Dateline = "FULTON COUNTY, Ga. —",
        DocumentMediaId = documentMediaId,
        Version = version,
    };

    private static async Task<ReleaseAuthorDto> CreateAsync(
        HttpClient author, Guid org, string documentMediaId, string headline = "Shelters open at three county schools")
    {
        using var created = await author.PostAsJsonAsync("/api/press/releases", Write(org, documentMediaId, headline: headline));
        created.StatusCode.Should().Be(HttpStatusCode.Created, await created.Content.ReadAsStringAsync());
        return (await created.Content.ReadFromJsonAsync<ReleaseAuthorDto>())!;
    }

    /// <summary>A confirm verb (publish / schedule / revise); returns the release as it now is.</summary>
    private static async Task<ReleaseAuthorDto> ConfirmAsync(HttpClient author, string id, string verb, object body)
    {
        using var response = await author.PostAsJsonAsync($"/api/press/releases/{id}/{verb}", body);
        var text = await response.Content.ReadAsStringAsync();
        response.StatusCode.Should().Be(HttpStatusCode.OK, text);
        using var json = JsonDocument.Parse(text);
        return json.RootElement.GetProperty("release").Deserialize<ReleaseAuthorDto>()!;
    }

    /// <summary>The participant permalink read for an author permalink <c>/press/{outlet}/{slug}</c>.</summary>
    private static async Task<(HttpStatusCode Status, string Body)> PermalinkAsync(HttpClient client, string permalink)
    {
        var segments = permalink.Split('/', StringSplitOptions.RemoveEmptyEntries);
        segments.Should().HaveCount(3).And.StartWith(ChannelVocabulary.Press);
        using var response = await client.GetAsync(
            new Uri($"/api/channels/press/content/{segments[1]}/{segments[2]}", UriKind.Relative));
        return (response.StatusCode, await response.Content.ReadAsStringAsync());
    }

    /// <summary>The URL of the <c>document</c> media entry for <paramref name="mediaId"/>, or null when there is none.</summary>
    private static string? DocumentUrl(string permalinkBody, string mediaId)
    {
        using var json = JsonDocument.Parse(permalinkBody);
        var entry = json.RootElement.GetProperty("media").EnumerateArray()
            .Where(m => m.GetProperty("kind").GetString() == MediaKinds.Document && m.GetProperty("id").GetString() == mediaId)
            .Select(m => new { Role = m.GetProperty("role").GetString(), Url = m.GetProperty("url").GetString() })
            .SingleOrDefault();
        entry?.Role.Should().Be(ChannelVocabulary.MediaRoleAttachment);
        return entry?.Url;
    }

    private static async Task AssertDownloadsAsAttachmentAsync(HttpClient client, string url, byte[] pdf)
    {
        var signed = new Uri(url, UriKind.RelativeOrAbsolute);
        using var download = await client.GetAsync(new Uri(signed.IsAbsoluteUri ? signed.PathAndQuery : url, UriKind.Relative));
        download.StatusCode.Should().Be(HttpStatusCode.OK);
        download.Content.Headers.ContentType!.MediaType.Should().Be(DocumentDownload.ContentType, "pinned, never the client's text/html");
        download.Content.Headers.ContentDisposition!.DispositionType.Should().Be("attachment", "a release PDF never renders in the page");
        (download.Content.Headers.ContentDisposition.FileNameStar ?? download.Content.Headers.ContentDisposition.FileName)
            .Should().EndWith(".pdf", "the download name always ends .pdf, whatever the client called it");
        download.Headers.GetValues("X-Content-Type-Options").Should().Equal("nosniff");
        download.Headers.GetValues("Content-Security-Policy").Should().Equal("sandbox");
        (await download.Content.ReadAsByteArrayAsync()).Should().Equal(pdf);
    }

    private async Task MoveToNewOrganizationAsync(Guid exerciseId)
    {
        var organizationId = Guid.NewGuid();
        await using var write = _fixture.CreateContext();
        write.Organizations.Add(new Organization
        {
            Id = organizationId,
            Name = $"Other customer {organizationId:N}",
            CreatedAt = DateTimeOffset.UtcNow,
            Slug = $"org-{Guid.NewGuid():N}",
        });
        var exercise = await write.Exercises.FindAsync(exerciseId);
        exercise!.OrganizationId = organizationId;
        await write.SaveChangesAsync();
    }

    /// <summary>An exercise with press on, The Wire Room, an org persona, its PIO author's session, and a citizen's.</summary>
    private async Task<PressWorld> WorldAsync()
    {
        var (exercise, citizenToken) = await _seed.ExerciseAsync();
        var wireRoom = await _seed.OutletAsync(exercise.Id, ChannelVocabulary.Press, PressVocabulary.WireRoomSlug, name: "The Wire Room");
        var (org, token) = await AddPioWithOrgAsync(exercise.Id, "Fulton County EM");
        return new PressWorld(exercise.Id, exercise.Host, org, token, citizenToken, wireRoom.Id);
    }

    private async Task<string> AddPioAsync(Guid exerciseId, string orgName) => (await AddPioWithOrgAsync(exerciseId, orgName)).Token;

    /// <summary>A new org persona in <paramref name="exerciseId"/> and a PIO holding its grant; returns the org and the PIO's token.</summary>
    private async Task<(Guid Org, string Token)> AddPioWithOrgAsync(Guid exerciseId, string orgName)
    {
        var org = Guid.NewGuid();
        var humanId = $"human-{Guid.NewGuid():N}";
        var token = $"press-author-{Guid.NewGuid():N}";
        var enrollment = new Enrollment
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            Role = EnrollmentRoles.Pio,
            PersonaId = org,
            CreatedAt = DateTimeOffset.UtcNow,
        };
        var session = TestSessions.NewSession(token, exerciseId, org);
        session.ActingHumanId = humanId;

        await using var seed = _fixture.CreateContext();
        seed.Personas.Add(new Persona
        {
            Id = org,
            ExerciseId = exerciseId,
            DisplayName = orgName,
            Handle = $"org{org:N}"[..20],
            Kind = "org",
        });
        seed.Enrollments.Add(enrollment);
        seed.Accounts.Add(new Account
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            Username = $"pio-{Guid.NewGuid():N}"[..20],
            DisplayName = "Jordan Alvarez",
            EnrollmentId = enrollment.Id,
            ActingHumanId = humanId,
            CreatedAt = DateTimeOffset.UtcNow,
        });
        seed.Sessions.Add(session);
        await seed.SaveChangesAsync();
        return (org, token);
    }

    private sealed record PressWorld(Guid ExerciseId, string Host, Guid Org, string AuthorToken, string CitizenToken, Guid WireRoomId);
}
