namespace Pulse.WebApi.Tests.Features.Press.Conformance;

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Tests.Features.Media;
using Pulse.WebApi.Tests.Helpers;

/// <summary>
/// The callers the press conformance suites drive every route as (story 15 AC "Authorization matrix"). Fresh real sessions
/// on the host, nothing doubled: a caller is exactly the session row the session middleware will authenticate.
/// </summary>
internal enum PressCaller
{
    /// <summary>No credential.</summary>
    Anonymous,

    /// <summary>A citizen: a participant session (role <c>participant</c>) bound to a human persona, no org grant.</summary>
    Citizen,

    /// <summary>
    /// A journalist: a participant session bound to a media persona. Pulse has no separate <c>media</c> enrollment role
    /// (<c>EnrollmentRoles</c> is participant | pio), so "media" is a participant playing a reporter, no org grant.
    /// </summary>
    Media,

    /// <summary>A PIO (role <c>pio</c>) whose live enrollment grants the world's org (the author).</summary>
    PioGranted,

    /// <summary>
    /// A PIO (role <c>pio</c>) whose live <c>pio</c> enrollment is bound to NO org persona, so the resolver grants nothing.
    /// (A participant enrollment cannot be soft-deleted — <c>CK_Enrollments_DeletedAt_StaffOnly</c> — so "no grant" is an
    /// unbound PIO enrollment, the state a PIO is in before the planner assigns their org.)
    /// </summary>
    PioUngranted,

    /// <summary>A PIO granted a DIFFERENT org in the same exercise (another org's drafts must be the bare 404).</summary>
    OtherOrgPio,

    /// <summary>A shared view-only session (COR-015).</summary>
    ReadOnly,

    /// <summary>A staff session on the exercise, controller enrollment.</summary>
    Controller,

    /// <summary>A staff session on the exercise, evaluator enrollment.</summary>
    Evaluator,

    /// <summary>A staff session on the exercise, planner enrollment.</summary>
    Planner,

    /// <summary>An org-scope staff session (org admin, no active exercise).</summary>
    OrgAdmin,
}

/// <summary>
/// One seeded exercise world on a <see cref="PressConformanceHost"/>: a live exercise with its own host name and the
/// channels it enables, The Wire Room, two org personas (the author's and another org's) each with a PIO account, and a
/// fresh session per caller on demand. Fresh GUIDs everywhere, so worlds on one host never collide.
/// </summary>
internal sealed class PressConformanceWorld
{
    /// <summary>The exercise's current scenario time; every scenario stamp the suites read is near it, far from wall clock.</summary>
    public static readonly DateTimeOffset ScenarioNow = new(2033, 9, 4, 13, 0, 0, TimeSpan.Zero);

    /// <summary>An embargo time well after <see cref="ScenarioNow"/>.</summary>
    public const string FarFuture = "2099-01-01T00:00:00Z";

    private readonly PressConformanceHost _host;
    private readonly Dictionary<PressCaller, Guid> _staff = [];

    private PressConformanceWorld(PressConformanceHost host) => _host = host;

    /// <summary>The exercise.</summary>
    public Guid ExerciseId { get; private set; }

    /// <summary>The exercise's host name (participant sessions are host-bound).</summary>
    public string Host { get; private set; } = string.Empty;

    /// <summary>The author's org persona.</summary>
    public Guid Org { get; private set; }

    /// <summary>The author's org name (its newsroom's name, R-P1 <c>outlet.name</c>).</summary>
    public string OrgName { get; private set; } = string.Empty;

    /// <summary>The other org persona (granted to <see cref="PressCaller.OtherOrgPio"/>).</summary>
    public Guid OtherOrg { get; private set; }

    /// <summary>The other org's name.</summary>
    public string OtherOrgName { get; private set; } = string.Empty;

    /// <summary>The citizen's persona: a real <c>human</c> / <c>citizen</c> persona in this exercise (Gate-1 S-002).</summary>
    public Guid CitizenPersona { get; private set; }

    /// <summary>The media participant's persona: a real <c>human</c> / <c>news-outlet</c> persona (a reporter seat).</summary>
    public Guid MediaPersona { get; private set; }

    /// <summary>The granted author's acting human.</summary>
    public string AuthorHumanId { get; private set; } = string.Empty;

    /// <summary>The other org's PIO's acting human.</summary>
    public string OtherAuthorHumanId { get; private set; } = string.Empty;

    /// <summary>The ungranted PIO's acting human.</summary>
    public string UngrantedHumanId { get; private set; } = string.Empty;

    /// <summary>Seeds a world.</summary>
    /// <param name="host">The host.</param>
    /// <param name="enabledChannels">The exercise's enabled channels (press on by default).</param>
    /// <param name="authorHumanId">
    /// The granted author's acting human, to enroll the SAME human as a PIO in two worlds (Gate-2 W5: a human-keyed lookup
    /// then finds the other world's rows unless its exercise filter holds). A fresh one by default.
    /// </param>
    /// <returns>The world.</returns>
    public static async Task<PressConformanceWorld> SeedAsync(
        PressConformanceHost host, string enabledChannels = "social,news,press,weather,portal", string? authorHumanId = null)
    {
        ArgumentNullException.ThrowIfNull(host);
        var world = new PressConformanceWorld(host);
        var suffix = Guid.NewGuid().ToString("N");

        if (!host.IsSql)
        {
            // The in-memory provider applies model seed data (the default organization) only on EnsureCreated; the SQL
            // fixture's database is migrated, seed data included.
            await using var setup = host.Db();
            await setup.Database.EnsureCreatedAsync();
        }

        world.ExerciseId = Guid.NewGuid();
        world.Host = $"press-{world.ExerciseId:N}.pulse.test";
        world.Org = Guid.NewGuid();
        world.OrgName = $"Fulton County EM {suffix[..6]}";
        world.OtherOrg = Guid.NewGuid();
        world.OtherOrgName = $"Atlanta Water {suffix[..6]}";
        world.AuthorHumanId = authorHumanId ?? $"human-author-{suffix}";
        world.OtherAuthorHumanId = $"human-other-{suffix}";
        world.UngrantedHumanId = $"human-ungranted-{suffix}";

        await using var seed = host.Db(world.ExerciseId);
        seed.Exercises.Add(new Exercise
        {
            Id = world.ExerciseId,
            OrganizationId = Organization.DefaultOrganizationId,
            Name = $"Press conformance {suffix}",
            Hostname = world.Host,
            TimeZone = "UTC",
            Status = "live",
            FirstLiveAt = DateTimeOffset.UtcNow.AddDays(-1),
            CurrentScenarioTime = ScenarioNow,
            EnabledChannels = enabledChannels,
        });
        seed.Outlets.Add(new Outlet
        {
            Id = Guid.NewGuid(),
            ExerciseId = world.ExerciseId,
            ChannelId = ChannelVocabulary.Press,
            Slug = PressVocabulary.WireRoomSlug,
            Name = "The Wire Room",
            SkinKey = "wire-room",
            Enabled = true,
            SortOrder = 1,
            Version = 1,
        });

        AddOrg(seed, world.ExerciseId, world.Org, world.OrgName, $"fultonem{suffix[..8]}");
        AddOrg(seed, world.ExerciseId, world.OtherOrg, world.OtherOrgName, $"atlwater{suffix[..8]}");
        world.CitizenPersona = Guid.NewGuid();
        world.MediaPersona = Guid.NewGuid();
        AddParticipantPersona(seed, world.ExerciseId, world.CitizenPersona, "Dana Whitfield", $"danaw{suffix[..8]}", "citizen");
        AddParticipantPersona(seed, world.ExerciseId, world.MediaPersona, "Sam Ortega, WATL", $"samwatl{suffix[..8]}", "news-outlet");
        AddPioAccount(seed, world.ExerciseId, world.Org, world.AuthorHumanId);
        AddPioAccount(seed, world.ExerciseId, world.OtherOrg, world.OtherAuthorHumanId);
        AddPioAccount(seed, world.ExerciseId, orgPersonaId: null, world.UngrantedHumanId);

        foreach (var (caller, role) in new[]
        {
            (PressCaller.Controller, EnrollmentRoles.Controller),
            (PressCaller.Evaluator, EnrollmentRoles.Evaluator),
            (PressCaller.Planner, EnrollmentRoles.Planner),
            (PressCaller.OrgAdmin, (string?)null),
        })
        {
            var personId = Guid.NewGuid();
            world._staff[caller] = personId;
            var staff = StaffTenantSeed.StaffUserFor(personId);
            if (caller == PressCaller.OrgAdmin)
            {
                staff.Person!.OrgRole = "orgAdmin";
            }

            seed.StaffUsers.Add(staff);
            if (role is not null)
            {
                seed.Enrollments.Add(new Enrollment
                {
                    Id = Guid.NewGuid(),
                    ExerciseId = world.ExerciseId,
                    PersonId = personId,
                    Role = role,
                    CreatedAt = DateTimeOffset.UtcNow,
                });
            }
        }

        await seed.SaveChangesAsync();
        return world;
    }

    /// <summary>Seeds a fresh live session for <paramref name="caller"/> and returns its raw token (null for anonymous).</summary>
    /// <param name="caller">The caller.</param>
    /// <returns>The token.</returns>
    public async Task<string?> TokenAsync(PressCaller caller)
    {
        if (caller == PressCaller.Anonymous)
        {
            return null;
        }

        var token = $"press-{caller}-{Guid.NewGuid():N}";
        Session session = caller switch
        {
            PressCaller.Citizen => Participant(token, "participant", $"human-citizen-{Guid.NewGuid():N}", CitizenPersona),
            PressCaller.Media => Participant(token, "participant", $"human-media-{Guid.NewGuid():N}", MediaPersona),
            PressCaller.PioGranted => Participant(token, EnrollmentRoles.Pio, AuthorHumanId, Org),
            PressCaller.PioUngranted => Participant(token, EnrollmentRoles.Pio, UngrantedHumanId, personaId: null),
            PressCaller.OtherOrgPio => Participant(token, EnrollmentRoles.Pio, OtherAuthorHumanId, OtherOrg),
            PressCaller.ReadOnly => ReadOnly(token),
            PressCaller.OrgAdmin => Staff(token, _staff[caller], exerciseId: null, "orgAdmin"),
            PressCaller.Evaluator => Staff(token, _staff[caller], ExerciseId, EnrollmentRoles.Evaluator),
            PressCaller.Planner => Staff(token, _staff[caller], ExerciseId, EnrollmentRoles.Planner),
            _ => Staff(token, _staff[caller], ExerciseId, EnrollmentRoles.Controller),
        };

        await using var seed = _host.Db(ExerciseId);
        seed.Sessions.Add(session);
        await seed.SaveChangesAsync();
        return token;
    }

    /// <summary>A client on this world's host as <paramref name="caller"/> (a fresh session).</summary>
    /// <param name="caller">The caller.</param>
    /// <returns>The client.</returns>
    public async Task<HttpClient> ClientAsync(PressCaller caller) => _host.ClientFor(Host, await TokenAsync(caller));

    /// <summary>Turns channels on or off for this exercise.</summary>
    /// <param name="enabledChannels">The new enabled-channel list.</param>
    /// <returns>A task.</returns>
    public async Task SetEnabledChannelsAsync(string enabledChannels)
    {
        await using var write = _host.Db(ExerciseId);
        var exercise = await write.Exercises.SingleAsync(e => e.Id == ExerciseId);
        exercise.EnabledChannels = enabledChannels;
        await write.SaveChangesAsync();
    }

    /// <summary>A composer write for this world's org.</summary>
    /// <param name="headline">The headline.</param>
    /// <param name="bodyHtml">The body.</param>
    /// <param name="version">The concurrency token.</param>
    /// <returns>The request.</returns>
    public ReleaseWriteRequest Write(
        string headline = "Shelters open at three county schools",
        string bodyHtml = "<p>Fulton County has opened three shelters. Residents should bring medication.</p>",
        int version = 0) => new()
        {
            OrgPersonaId = Org.ToString(),
            Headline = headline,
            BodyHtml = bodyHtml,
            Dateline = "FULTON COUNTY, Ga. —",
            Contact = new ReleaseContactDto { Name = "Jordan Alvarez", Title = "Public Information Officer" },
            Version = version,
        };

    /// <summary>Creates a draft as the granted author and returns it.</summary>
    /// <param name="author">The author's client.</param>
    /// <param name="write">The write, or the default.</param>
    /// <returns>The author view.</returns>
    public async Task<ReleaseAuthorDto> CreateDraftAsync(HttpClient author, ReleaseWriteRequest? write = null)
    {
        ArgumentNullException.ThrowIfNull(author);
        using var created = await author.PostAsJsonAsync("/api/press/releases", write ?? Write());
        created.StatusCode.Should().Be(HttpStatusCode.Created, await created.Content.ReadAsStringAsync());
        return (await created.Content.ReadFromJsonAsync<ReleaseAuthorDto>())!;
    }

    /// <summary>Publishes <paramref name="release"/> now and returns the author view.</summary>
    /// <param name="author">The author's client.</param>
    /// <param name="release">The release.</param>
    /// <returns>The published author view.</returns>
    public static async Task<ReleaseAuthorDto> PublishAsync(HttpClient author, ReleaseAuthorDto release)
    {
        ArgumentNullException.ThrowIfNull(author);
        ArgumentNullException.ThrowIfNull(release);
        using var response = await author.PostAsJsonAsync(
            $"/api/press/releases/{release.Id}/publish", new { confirmed = true, version = release.Version });
        return await ActionReleaseAsync(response);
    }

    /// <summary>Embargoes <paramref name="release"/> until <see cref="FarFuture"/>.</summary>
    /// <param name="author">The author's client.</param>
    /// <param name="release">The release.</param>
    /// <returns>The scheduled author view.</returns>
    public static async Task<ReleaseAuthorDto> ScheduleAsync(HttpClient author, ReleaseAuthorDto release)
    {
        ArgumentNullException.ThrowIfNull(author);
        ArgumentNullException.ThrowIfNull(release);
        using var response = await author.PostAsJsonAsync(
            $"/api/press/releases/{release.Id}/schedule",
            new { confirmed = true, version = release.Version, scenarioTime = FarFuture });
        return await ActionReleaseAsync(response);
    }

    /// <summary>A published release revised once (so it has a visible revision 1), as the granted author.</summary>
    /// <param name="author">The author's client.</param>
    /// <param name="headline">The headline.</param>
    /// <returns>The revised release.</returns>
    public async Task<ReleaseAuthorDto> RevisedReleaseAsync(HttpClient author, string headline = "Road closures")
    {
        var published = await PublishAsync(author, await CreateDraftAsync(author, Write(headline: headline)));
        return await ReviseAsync(author, published);
    }

    /// <summary>Revises a published release as an update.</summary>
    /// <param name="author">The author's client.</param>
    /// <param name="release">The published release.</param>
    /// <returns>The revised author view.</returns>
    public async Task<ReleaseAuthorDto> ReviseAsync(HttpClient author, ReleaseAuthorDto release)
    {
        ArgumentNullException.ThrowIfNull(author);
        ArgumentNullException.ThrowIfNull(release);
        using var response = await author.PostAsJsonAsync(
            $"/api/press/releases/{release.Id}/revise",
            new
            {
                kind = ChannelVocabulary.RevisionUpdate,
                note = "Adds a fourth shelter.",
                version = release.Version,
                fields = Write(
                    headline: release.Headline + " (updated)",
                    bodyHtml: "<p>A fourth shelter is now open. Residents should bring medication.</p>",
                    version: release.Version),
            });
        return await ActionReleaseAsync(response);
    }

    /// <summary>Retracts <paramref name="releaseId"/> through the staff F07 route as a controller.</summary>
    /// <param name="releaseId">The release.</param>
    /// <returns>A task.</returns>
    public async Task RetractAsStaffAsync(string releaseId)
    {
        using var controller = await ClientAsync(PressCaller.Controller);
        using var response = await controller.PostAsync(new Uri($"/api/content-items/{releaseId}/retract", UriKind.Relative), null);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
    }

    /// <summary>Features a published release through the controller's staff lever (POST /api/content-items/{id}/feature).</summary>
    /// <param name="releaseId">The release.</param>
    /// <param name="rank">Its featured rank.</param>
    /// <returns>A task.</returns>
    public async Task FeatureAsStaffAsync(string releaseId, int rank)
    {
        using var controller = await ClientAsync(PressCaller.Controller);
        using var response = await controller.PostAsJsonAsync($"/api/content-items/{releaseId}/feature", new { rank });
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
    }

    /// <summary>The stored row (unfiltered), for asserting the filter, not an empty table, closed the door.</summary>
    /// <param name="releaseId">The release.</param>
    /// <returns>The row.</returns>
    public async Task<ContentItem> RawRowAsync(string releaseId)
    {
        await using var read = _host.Db();
        return await read.ContentItems.IgnoreQueryFilters().AsNoTracking().SingleAsync(i => i.Id == Guid.Parse(releaseId));
    }

    /// <summary>The org's newsroom slug (the child outlet under The Wire Room), once a release has provisioned it.</summary>
    /// <param name="orgPersonaId">The org persona.</param>
    /// <returns>The slug.</returns>
    public async Task<string> NewsroomSlugAsync(Guid orgPersonaId)
    {
        await using var read = _host.Db(ExerciseId);
        return await read.Outlets.AsNoTracking()
            .Where(o => o.ChannelId == ChannelVocabulary.Press && o.PairedPersonaId == orgPersonaId)
            .Select(o => o.Slug)
            .FirstAsync();
    }

    /// <summary>The stored alt text of every media row attached to a release (unfiltered).</summary>
    /// <param name="releaseId">The release.</param>
    /// <returns>The alts.</returns>
    public async Task<List<string?>> RawMediaAltsAsync(string releaseId)
    {
        await using var read = _host.Db();
        var id = Guid.Parse(releaseId);
        return await read.ContentItemMedia.IgnoreQueryFilters().AsNoTracking()
            .Where(m => m.ContentItemId == id)
            .Select(m => m.Alt)
            .ToListAsync();
    }

    /// <summary>The id of an org's newsroom outlet (unfiltered, so another world's newsroom can be named).</summary>
    /// <param name="orgPersonaId">The org persona.</param>
    /// <returns>The outlet id.</returns>
    public async Task<Guid> NewsroomIdAsync(Guid orgPersonaId)
    {
        await using var read = _host.Db();
        return await read.Outlets.IgnoreQueryFilters().AsNoTracking()
            .Where(o => o.ExerciseId == ExerciseId && o.ChannelId == ChannelVocabulary.Press && o.PairedPersonaId == orgPersonaId)
            .Select(o => o.Id)
            .FirstAsync();
    }

    /// <summary>Uploads a benign PDF through the press document route as <paramref name="author"/>.</summary>
    /// <param name="author">The author's client.</param>
    /// <returns>The media id.</returns>
    public static Task<string> UploadDocumentAsync(HttpClient author) =>
        UploadAsync(author, "/api/press/documents", MediaTestFiles.Form(MediaTestFiles.BenignPdf(), "shelters.pdf", "application/pdf"));

    /// <summary>Uploads a JPEG through the shared media route (<c>POST /api/media</c>) as <paramref name="author"/>.</summary>
    /// <param name="author">The author's client.</param>
    /// <returns>The media id.</returns>
    public static Task<string> UploadImageAsync(HttpClient author) =>
        UploadAsync(author, "/api/media", MediaTestFiles.Form(MediaTestFiles.Jpeg(), "shelter-map.jpg", "image/jpeg"));

    private static async Task<string> UploadAsync(HttpClient author, string route, MultipartFormDataContent form)
    {
        ArgumentNullException.ThrowIfNull(author);
        using (form)
        using (var upload = await author.PostAsync(new Uri(route, UriKind.Relative), form))
        {
            var body = await upload.Content.ReadAsStringAsync();
            upload.StatusCode.Should().Be(HttpStatusCode.Created, "{0}: {1}", route, body);
            using var json = JsonDocument.Parse(body);
            // The document route answers { mediaId }, the shared media route a MediaAssetView { id }.
            return (json.RootElement.TryGetProperty("mediaId", out var mediaId) ? mediaId : json.RootElement.GetProperty("id")).GetString()!;
        }
    }

    private static async Task<ReleaseAuthorDto> ActionReleaseAsync(HttpResponseMessage response)
    {
        var body = await response.Content.ReadAsStringAsync();
        response.StatusCode.Should().Be(HttpStatusCode.OK, body);
        using var json = JsonDocument.Parse(body);
        return json.RootElement.GetProperty("release").Deserialize<ReleaseAuthorDto>()!;
    }

    private static void AddOrg(Pulse.WebApi.Data.PulseDbContext seed, Guid exerciseId, Guid personaId, string name, string handle) =>
        seed.Personas.Add(new Persona
        {
            Id = personaId,
            ExerciseId = exerciseId,
            DisplayName = name,
            Handle = handle,
            Kind = "org",
        });

    private static void AddParticipantPersona(
        Pulse.WebApi.Data.PulseDbContext seed, Guid exerciseId, Guid personaId, string name, string handle, string personaType) =>
        seed.Personas.Add(new Persona
        {
            Id = personaId,
            ExerciseId = exerciseId,
            DisplayName = name,
            Handle = handle,
            Kind = "human",
            PersonaType = personaType,
        });

    private static void AddPioAccount(Pulse.WebApi.Data.PulseDbContext seed, Guid exerciseId, Guid? orgPersonaId, string humanId)
    {
        var enrollment = new Enrollment
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            Role = EnrollmentRoles.Pio,
            PersonaId = orgPersonaId,
            CreatedAt = DateTimeOffset.UtcNow,
        };
        seed.Enrollments.Add(enrollment);
        seed.Accounts.Add(new Account
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            Username = ("pio-" + Guid.NewGuid().ToString("N"))[..20],
            DisplayName = "Jordan Alvarez",
            EnrollmentId = enrollment.Id,
            ActingHumanId = humanId,
            CreatedAt = DateTimeOffset.UtcNow,
        });
    }

    private Session Participant(string token, string role, string humanId, Guid? personaId) => new()
    {
        Id = Guid.NewGuid(),
        TokenHash = SessionTokens.Hash(token),
        Kind = "participant",
        ExerciseId = ExerciseId,
        PrincipalId = Guid.NewGuid().ToString(),
        Role = role,
        PersonaId = personaId,
        ActingHumanId = humanId,
        IssuedAt = DateTimeOffset.UtcNow.AddMinutes(-5),
        ExpiresAt = DateTimeOffset.UtcNow.AddHours(1),
    };

    private Session ReadOnly(string token) => new()
    {
        Id = Guid.NewGuid(),
        TokenHash = SessionTokens.Hash(token),
        Kind = "readonly",
        ExerciseId = ExerciseId,
        PrincipalId = Guid.NewGuid().ToString(),
        Role = "readonly",
        ActingHumanId = $"viewer-{Guid.NewGuid():N}",
        IsReadOnly = true,
        IssuedAt = DateTimeOffset.UtcNow.AddMinutes(-5),
        ExpiresAt = DateTimeOffset.UtcNow.AddHours(1),
    };

    private static Session Staff(string token, Guid personId, Guid? exerciseId, string role) => new()
    {
        Id = Guid.NewGuid(),
        TokenHash = SessionTokens.Hash(token),
        RefreshTokenHash = SessionTokens.Hash(token + "-refresh"),
        Kind = "staff",
        ExerciseId = exerciseId,
        PrincipalId = personId.ToString(),
        StaffUserId = personId,
        PersonId = personId,
        Role = role,
        ActingHumanId = personId.ToString(),
        IssuedAt = DateTimeOffset.UtcNow.AddMinutes(-5),
        ExpiresAt = DateTimeOffset.UtcNow.AddHours(1),
        RefreshExpiresAt = DateTimeOffset.UtcNow.AddHours(8),
    };
}
