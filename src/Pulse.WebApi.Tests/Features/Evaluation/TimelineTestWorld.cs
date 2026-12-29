namespace Pulse.WebApi.Tests.Features.Evaluation;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text.Json;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Evaluation;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Helpers;

/// <summary>
/// One exercise seeded with a row from every timeline source (evaluation-timeline story 05), each carrying the world's
/// unique <see cref="Marker"/> in its text or name, so a response from another exercise can be searched for any trace of it.
/// </summary>
internal sealed class TimelineWorld
{
    /// <summary>Scenario minute 0 of every world.</summary>
    public static readonly DateTimeOffset ScenarioStart = new(2033, 9, 4, 13, 0, 0, TimeSpan.Zero);

    /// <summary>Wall-clock minute 0 of every world (deliberately far from scenario time).</summary>
    public static readonly DateTimeOffset WallStart = new(2026, 12, 20, 15, 0, 0, TimeSpan.Zero);

    /// <summary>The exercise's first go-live: after posts at wall minutes 1..3, before the rest.</summary>
    public static readonly DateTimeOffset FirstLiveAt = WallStart.AddMinutes(3.5);

    public required Guid ExerciseId { get; init; }

    public required string Host { get; init; }

    public required string Marker { get; init; }

    public required Guid PersonaId { get; init; }

    public required Guid StaffUserId { get; init; }

    public required string EvaluatorToken { get; init; }

    public required Guid ParticipantPostId { get; init; }

    public required Guid ReplyId { get; init; }

    public required Guid TakenDownPostId { get; init; }

    public required Guid EditedPostId { get; init; }

    public required Guid SetupPostId { get; init; }

    public required Guid EnginePostId { get; init; }

    public required Guid NoisePostId { get; init; }

    public required Guid PublishedItemId { get; init; }

    public required Guid RetractedItemId { get; init; }

    public required Guid DraftItemId { get; init; }

    public required Guid BackgroundItemId { get; init; }

    public required Guid DeletedItemId { get; init; }

    public required Guid VisibleRevisionId { get; init; }

    public required Guid SilentRevisionId { get; init; }

    public required Guid ClearedAlertId { get; init; }

    public required Guid ExpiredAlertId { get; init; }

    public required Guid InjectItemId { get; init; }

    public required Guid DeletedInjectItemId { get; init; }

    /// <summary>Every id and name of this world that must never appear in another exercise's response.</summary>
    public IEnumerable<string> Secrets() =>
    [
        Marker,
        ExerciseId.ToString(),
        PersonaId.ToString(),
        StaffUserId.ToString(),
        ParticipantPostId.ToString(),
        ReplyId.ToString(),
        TakenDownPostId.ToString(),
        EditedPostId.ToString(),
        SetupPostId.ToString(),
        EnginePostId.ToString(),
        NoisePostId.ToString(),
        PublishedItemId.ToString(),
        RetractedItemId.ToString(),
        DraftItemId.ToString(),
        BackgroundItemId.ToString(),
        DeletedItemId.ToString(),
        VisibleRevisionId.ToString(),
        SilentRevisionId.ToString(),
        ClearedAlertId.ToString(),
        ExpiredAlertId.ToString(),
        InjectItemId.ToString(),
        DeletedInjectItemId.ToString(),
    ];
}

/// <summary>Seeds <see cref="TimelineWorld"/>s and their sessions over the shared migrated SQL Server.</summary>
internal sealed class TimelineSeeder
{
    private readonly MsSqlContainerFixture _fixture;

    public TimelineSeeder(MsSqlContainerFixture fixture) => _fixture = fixture;

    public string ConnectionString => _fixture.ConnectionString
        ?? throw new InvalidOperationException("The MsSql fixture has no connection string.");

    /// <summary>An exercise with nothing in it (its scenario clock stored at minute 60, live, first live at <see cref="TimelineWorld.FirstLiveAt"/>).</summary>
    public async Task<(Guid ExerciseId, string Host)> ExerciseAsync(
        DateTimeOffset? firstLiveAt = null, bool neverLive = false, string timeZone = "America/New_York")
    {
        var id = Guid.NewGuid();
        var host = $"timeline-{id:N}.example.com";
        await using var seed = _fixture.CreateContext();
        seed.Exercises.Add(new Exercise
        {
            Id = id,
            OrganizationId = Organization.DefaultOrganizationId,
            Name = $"Timeline {id:N}",
            Hostname = host,
            TimeZone = timeZone,
            Status = "live",
            CurrentScenarioTime = TimelineWorld.ScenarioStart.AddMinutes(60),
            FirstLiveAt = neverLive ? null : firstLiveAt ?? TimelineWorld.FirstLiveAt,
        });
        await seed.SaveChangesAsync();
        return (id, host);
    }

    /// <summary>A full world: one row from every source, plus rows that must never be listed.</summary>
    public async Task<TimelineWorld> WorldAsync(bool neverLive = false)
    {
        var (exerciseId, host) = await ExerciseAsync(neverLive: neverLive);
        var marker = $"mk{Guid.NewGuid():N}"[..14];

        var personaId = Guid.NewGuid();
        var (evaluatorToken, _) = await StaffAsync(exerciseId, [(exerciseId, EnrollmentRoles.Evaluator)], $"Evaluator {marker}");
        var (_, staffUserId) = await StaffAsync(exerciseId, [(exerciseId, EnrollmentRoles.Controller)], $"Staff {marker}");

        await using var seed = Scoped(exerciseId);
        seed.Personas.Add(new Persona
        {
            Id = personaId,
            ExerciseId = exerciseId,
            DisplayName = $"Persona {marker}",
            Handle = $"h_{marker}",
            Kind = "human",
        });

        var enrollment = new Enrollment { Id = Guid.NewGuid(), ExerciseId = exerciseId, Role = EnrollmentRoles.Participant };
        seed.Enrollments.Add(enrollment);
        seed.Accounts.Add(new Account
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            Username = $"tl-{Guid.NewGuid():N}"[..20],
            DisplayName = $"Account {marker}",
            EnrollmentId = enrollment.Id,
            ActingHumanId = $"human-{marker}",
            CreatedAt = TimelineWorld.WallStart,
        });

        var participantPost = Post(exerciseId, personaId, 1, $"participant post {marker}", "participant", $"human-{marker}");
        var reply = Post(exerciseId, personaId, 2, $"reply {marker}", TimelineVocabulary.StoredControllerAsPersona, staffUserId.ToString());
        reply.ParentPostId = participantPost.Id;
        var takenDown = Post(exerciseId, personaId, 3, $"taken down original {marker}", TimelineVocabulary.StoredControllerAsPersona, staffUserId.ToString());
        takenDown.DeletedAt = TimelineWorld.ScenarioStart.AddMinutes(5);
        var edited = Post(exerciseId, personaId, 4, $"edited now {marker}", "participant", $"human-{marker}");
        edited.EditCount = 1;
        edited.LastEditedScenarioTime = TimelineWorld.ScenarioStart.AddMinutes(4.5);
        var setup = Post(exerciseId, personaId, -600, $"setup history {marker}", TimelineVocabulary.StoredControllerAsPersona, staffUserId.ToString());
        setup.IsSetupContent = true;
        setup.CreatedWallClock = TimelineWorld.WallStart.AddMinutes(-30);
        var engine = Post(exerciseId, personaId, 15, $"engine post {marker}", "engine", staffUserId.ToString());
        var noise = Post(exerciseId, personaId, 16, $"noise post {marker}", "noise", string.Empty);
        noise.DeletedAt = TimelineWorld.ScenarioStart.AddMinutes(17);
        seed.Posts.AddRange(participantPost, reply, takenDown, edited, setup, engine, noise);

        seed.PostEdits.Add(new PostEdit
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            PostId = edited.Id,
            EditNumber = 1,
            PreviousBody = $"first posted {marker}",
            EditedAt = TimelineWorld.WallStart.AddMinutes(4.5),
            EditedScenarioTime = TimelineWorld.ScenarioStart.AddMinutes(4.5),
            ActingHumanId = $"human-{marker}",
        });

        var assetId = Guid.NewGuid();
        seed.MediaAssets.Add(new MediaAsset
        {
            Id = assetId,
            ExerciseId = exerciseId,
            Kind = MediaKinds.Image,
            ContentType = "image/jpeg",
            BlobName = $"{exerciseId:D}/{assetId:N}.jpg",
            Bytes = 1024,
            OriginalFileName = "photo.jpg",
            UploadedByHumanId = "timeline-test",
            CreatedScenarioTime = TimelineWorld.ScenarioStart,
            CreatedWallClock = TimelineWorld.WallStart,
        });
        seed.PostMediaItems.Add(new PostMediaItem
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            PostId = participantPost.Id,
            MediaAssetId = assetId,
            Alt = "photo",
            Order = 0,
        });

        var outlet = NewsOutlet(exerciseId, marker);
        seed.Outlets.Add(outlet);

        var published = Item(outlet, "published", ChannelVocabulary.StatusPublished, 6, $"published headline {marker}", staffUserId);
        var retracted = Item(outlet, "retracted", ChannelVocabulary.StatusRetracted, 7, $"retracted headline {marker}", staffUserId);
        retracted.RetractedScenarioTime = TimelineWorld.ScenarioStart.AddMinutes(8);
        var draft = Item(outlet, "draft", ChannelVocabulary.StatusDraft, null, $"draft headline {marker}", staffUserId);
        var background = Item(outlet, "background", ChannelVocabulary.StatusPublished, 18, $"background headline {marker}", staffUserId);
        background.Background = true;
        var deleted = Item(outlet, "deleted", ChannelVocabulary.StatusPublished, 19, $"deleted headline {marker}", staffUserId);
        seed.ContentItems.AddRange(published, retracted, draft, background, deleted);

        var visible = Revision(published, 1, ChannelVocabulary.RevisionUpdate, $"update note {marker}", visible: true, minute: 9, staffUserId);
        var silent = Revision(published, 2, ChannelVocabulary.RevisionSilentRewrite, $"silent note {marker}", visible: false, minute: 9.5, staffUserId);
        seed.ContentItemRevisions.AddRange(visible, silent);

        var cleared = Alert(exerciseId, $"cleared alert {marker}", ChannelVocabulary.SeverityEmergency, 10, staffUserId);
        cleared.ClearedScenarioTime = TimelineWorld.ScenarioStart.AddMinutes(11);
        var expired = Alert(exerciseId, $"expired alert {marker}", ChannelVocabulary.SeverityAdvisory, 12, staffUserId);
        expired.ExpiresScenarioTime = TimelineWorld.ScenarioStart.AddMinutes(13);

        // As the expiry sweep leaves it (AlertService.ExpireDueAsync): cleared AT its expiry instant, a few seconds after.
        expired.ClearedScenarioTime = expired.ExpiresScenarioTime;
        seed.ChannelAlerts.AddRange(cleared, expired);

        // Fire stamps ReleasedAt with FiredScenarioTime; the deleted one models a row with neither a release nor a child wall clock.
        var inject = Inject(exerciseId, $"inject title {marker}", $"INJ-{marker}", 14, staffUserId, personaId, wall: TimelineWorld.WallStart.AddMinutes(14.5));
        inject.ReleasedAt = TimelineWorld.WallStart.AddMinutes(14);
        var deletedInject = Inject(exerciseId, $"deleted inject {marker}", null, 20, staffUserId, personaId, wall: null);
        deletedInject.DeletedAt = TimelineWorld.WallStart.AddMinutes(21);
        seed.InjectItems.AddRange(inject, deletedInject);

        await seed.SaveChangesAsync();

        // Soft-delete the deleted item after the insert (the write path converts a Remove into the DeletedAt stamp).
        seed.ContentItems.Remove(deleted);
        await seed.SaveChangesAsync();

        return new TimelineWorld
        {
            ExerciseId = exerciseId,
            Host = host,
            Marker = marker,
            PersonaId = personaId,
            StaffUserId = staffUserId,
            EvaluatorToken = evaluatorToken,
            ParticipantPostId = participantPost.Id,
            ReplyId = reply.Id,
            TakenDownPostId = takenDown.Id,
            EditedPostId = edited.Id,
            SetupPostId = setup.Id,
            EnginePostId = engine.Id,
            NoisePostId = noise.Id,
            PublishedItemId = published.Id,
            RetractedItemId = retracted.Id,
            DraftItemId = draft.Id,
            BackgroundItemId = background.Id,
            DeletedItemId = deleted.Id,
            VisibleRevisionId = visible.Id,
            SilentRevisionId = silent.Id,
            ClearedAlertId = cleared.Id,
            ExpiredAlertId = expired.Id,
            InjectItemId = inject.Id,
            DeletedInjectItemId = deletedInject.Id,
        };
    }

    /// <summary>Adds rows to an exercise in one save.</summary>
    public async Task AddAsync(Guid exerciseId, Action<PulseDbContext> add)
    {
        await using var seed = Scoped(exerciseId);
        add(seed);
        await seed.SaveChangesAsync();
    }

    /// <summary>
    /// Inserts <paramref name="count"/> engine posts in one statement, each a second apart in wall clock, their scenario times
    /// cycling over <paramref name="scenarioSpreadSeconds"/> seconds (1 puts every post in ONE scenario instant, a freeze).
    /// </summary>
    public async Task BulkPostsAsync(Guid exerciseId, int count, int scenarioSpreadSeconds = 7200)
    {
        await using var seed = _fixture.CreateContext();
        var scenario = TimelineWorld.ScenarioStart;
        var wall = TimelineWorld.WallStart;
        await seed.Database.ExecuteSqlAsync($@"
INSERT INTO [Posts] ([Id], [ExerciseId], [AuthorPersonaId], [Body], [CreatedScenarioTime], [CreatedWallClock], [Origin], [ActingHumanId])
SELECT TOP ({count}) NEWID(), {exerciseId}, NEWID(), N'bulk timeline post',
    DATEADD(second, ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) % {scenarioSpreadSeconds}, {scenario}),
    DATEADD(second, ROW_NUMBER() OVER (ORDER BY (SELECT NULL)), {wall}), N'engine', N''
FROM sys.all_objects a CROSS JOIN sys.all_objects b;");
    }

    /// <summary>A staff user with the given enrollments and a live staff session active on <paramref name="activeExerciseId"/>.</summary>
    public async Task<(string Token, Guid StaffUserId)> StaffAsync(
        Guid? activeExerciseId,
        IReadOnlyList<(Guid ExerciseId, string Role)> enrollments,
        string displayName = "Timeline Staff",
        Guid? organizationId = null,
        bool orgAdmin = false)
    {
        var token = $"timeline-staff-{Guid.NewGuid():N}";
        var staffUserId = Guid.NewGuid();
        var session = TestSessions.NewSession(token, activeExerciseId ?? Guid.Empty, kind: "staff");
        session.ExerciseId = activeExerciseId;
        session.StaffUserId = staffUserId;
        session.PersonId = staffUserId;
        session.PrincipalId = staffUserId.ToString();
        if (orgAdmin)
        {
            session.Role = Person.OrgAdminRole;
        }

        var staffUser = StaffTenantSeed.StaffUserFor(staffUserId, organizationId);
        staffUser.DisplayName = displayName;
        var person = staffUser.Person!;
        person.DisplayName = displayName;
        if (orgAdmin)
        {
            person.OrgRole = Person.OrgAdminRole;
        }

        await using var seed = _fixture.CreateContext();
        seed.StaffUsers.Add(staffUser);
        foreach (var (exerciseId, role) in enrollments)
        {
            seed.Enrollments.Add(new Enrollment
            {
                Id = Guid.NewGuid(),
                PersonId = staffUserId,
                ExerciseId = exerciseId,
                Role = role,
                CreatedAt = DateTimeOffset.UtcNow,
            });
        }

        seed.Sessions.Add(session);
        await seed.SaveChangesAsync();
        return (token, staffUserId);
    }

    /// <summary>A live non-staff session (<c>participant</c>, with an optional role such as <c>pio</c>, or <c>readonly</c>).</summary>
    public async Task<string> NonStaffSessionAsync(Guid exerciseId, string kind, string? role = null)
    {
        var token = $"timeline-{kind}-{Guid.NewGuid():N}";
        var session = TestSessions.NewSession(token, exerciseId, kind: kind, isReadOnly: kind == "readonly");
        if (role is not null)
        {
            session.Role = role;
        }

        await using var seed = _fixture.CreateContext();
        seed.Sessions.Add(session);
        await seed.SaveChangesAsync();
        return token;
    }

    /// <summary>An organization other than the default one.</summary>
    public async Task<Guid> OrganizationAsync()
    {
        var id = Guid.NewGuid();
        await using var seed = _fixture.CreateContext();
        seed.Organizations.Add(new Organization
        {
            Id = id,
            Name = $"Other customer {id:N}",
            Slug = $"org-{id:N}",
            CreatedAt = DateTimeOffset.UtcNow,
        });
        await seed.SaveChangesAsync();
        return id;
    }

    public static Post Post(Guid exerciseId, Guid personaId, double minute, string body, string origin, string actingHumanId) => new()
    {
        Id = Guid.NewGuid(),
        ExerciseId = exerciseId,
        AuthorPersonaId = personaId,
        Body = body,
        CreatedScenarioTime = TimelineWorld.ScenarioStart.AddMinutes(minute),
        CreatedWallClock = TimelineWorld.WallStart.AddMinutes(minute),
        Origin = origin,
        ActingHumanId = actingHumanId,
    };

    public static ChannelAlert Alert(Guid exerciseId, string headline, string severity, double minute, Guid staffUserId) => new()
    {
        Id = Guid.NewGuid(),
        ExerciseId = exerciseId,
        Severity = severity,
        Headline = headline,
        SourceChannel = ChannelVocabulary.Weather,
        IssuedScenarioTime = TimelineWorld.ScenarioStart.AddMinutes(minute),
        Origin = ChannelVocabulary.OriginController,
        ActingHumanId = staffUserId.ToString(),
        Version = 1,
    };

    public static Outlet NewsOutlet(Guid exerciseId, string marker) => new()
    {
        Id = Guid.NewGuid(),
        ExerciseId = exerciseId,
        ChannelId = ChannelVocabulary.News,
        Slug = $"outlet-{marker}",
        Name = $"Outlet {marker}",
        SkinKey = "newsline7",
        Enabled = true,
        SortOrder = 1,
        Version = 1,
    };

    public static ContentItem Item(Outlet outlet, string slug, string status, double? minute, string headline, Guid staffUserId) => new()
    {
        Id = Guid.NewGuid(),
        ExerciseId = outlet.ExerciseId,
        ChannelId = outlet.ChannelId,
        Kind = ChannelVocabulary.KindArticle,
        OutletId = outlet.Id,
        Slug = slug,
        Status = status,
        Headline = headline,
        BodyHtml = "<p>body</p>",
        PublishedScenarioTime = minute is { } m ? TimelineWorld.ScenarioStart.AddMinutes(m) : null,
        PublishedWallClock = minute is { } w ? TimelineWorld.WallStart.AddMinutes(w) : null,
        CreatedScenarioTime = TimelineWorld.ScenarioStart,
        CreatedWallClock = TimelineWorld.WallStart,
        Origin = ChannelVocabulary.OriginController,
        ActingHumanId = staffUserId.ToString(),
        Version = 1,
    };

    public static ContentItemRevision Revision(ContentItem item, int number, string kind, string note, bool visible, double minute, Guid staffUserId) => new()
    {
        Id = Guid.NewGuid(),
        ExerciseId = item.ExerciseId,
        ContentItemId = item.Id,
        Number = number,
        Kind = kind,
        Note = note,
        ScenarioTime = TimelineWorld.ScenarioStart.AddMinutes(minute),
        WallClock = TimelineWorld.WallStart.AddMinutes(minute),
        ActingHumanId = staffUserId.ToString(),
        Visible = visible,
    };

    public static InjectItem Inject(Guid exerciseId, string title, string? externalRef, double minute, Guid staffUserId, Guid personaId, DateTimeOffset? wall)
    {
        var item = new InjectItem
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            Kind = "post",
            Title = title,
            ExternalRef = externalRef,
            Status = "fired",
            CreatedByHumanId = staffUserId,
            CreatedAt = TimelineWorld.WallStart,
            UpdatedAt = TimelineWorld.WallStart,
            FiredByHumanId = staffUserId,
            FiredScenarioTime = TimelineWorld.ScenarioStart.AddMinutes(minute),
        };
        item.Posts.Add(new InjectItemPost
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            InjectItemId = item.Id,
            Sequence = 0,
            PersonaId = personaId,
            Text = "scripted",
            Status = wall is null ? "pending" : "fired",
            FiredWallClock = wall,
            FiredScenarioTime = wall is null ? null : item.FiredScenarioTime,
        });
        return item;
    }

    private PulseDbContext Scoped(Guid exerciseId) =>
        _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseId });
}

/// <summary>The REAL <c>Program</c> host over the fixture database; nothing doubled.</summary>
internal sealed class TimelineApiFactory : WebApplicationFactory<Program>
{
    private const string ConnectionStringEnvVar = "ConnectionStrings__DefaultConnection";

    private readonly Action<IServiceCollection>? _configureServices;

    public TimelineApiFactory(string connectionString, Action<IServiceCollection>? configureServices = null)
    {
        _configureServices = configureServices;
        Environment.SetEnvironmentVariable(ConnectionStringEnvVar, connectionString);
    }

    public HttpClient Client(string host, string? token)
    {
        var client = CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri($"http://{host}") });
        if (token is not null)
        {
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        }

        return client;
    }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        ArgumentNullException.ThrowIfNull(builder);
        if (_configureServices is not null)
        {
            // This factory's host only; never a process-wide environment variable another test's host could read.
            builder.ConfigureServices(_configureServices);
        }
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        Environment.SetEnvironmentVariable(ConnectionStringEnvVar, null);
    }
}

/// <summary>A parsed timeline page.</summary>
internal sealed record TimelinePage(string Body, string TimeZone, List<JsonElement> Items, string? NextBefore)
{
    public static TimelinePage Parse(string body)
    {
        using var json = JsonDocument.Parse(body);
        var root = json.RootElement.Clone();
        return new TimelinePage(
            body,
            root.GetProperty("timeZone").GetString()!,
            root.GetProperty("items").EnumerateArray().ToList(),
            root.GetProperty("nextBefore").ValueKind == JsonValueKind.Null ? null : root.GetProperty("nextBefore").GetString());
    }

    public JsonElement Row(string id) => Items.Single(item => item.GetProperty("id").GetString() == id);

    public bool Has(string id) => Items.Any(item => item.GetProperty("id").GetString() == id);

    public IEnumerable<string> Ids => Items.Select(item => item.GetProperty("id").GetString()!);
}
