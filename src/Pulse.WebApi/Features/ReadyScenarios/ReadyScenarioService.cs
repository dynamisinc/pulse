namespace Pulse.WebApi.Features.ReadyScenarios;

using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Outlets;
using Pulse.WebApi.Features.EngineRuntime.Scenario;
using Pulse.WebApi.Features.ExerciseConfiguration;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Features.Ops.EngineContentSeed;
using Pulse.WebApi.Features.Social;
using Pulse.WebApi.Features.Social.AvatarLibrary;
using Pulse.WebApi.Features.Social.PersonaAdmin;
using Pulse.WebApi.Features.Social.PersonaAdmin.History;
using Pulse.WebApi.Features.Social.PersonaCasts;

/// <summary>How a call ended.</summary>
public enum ReadyScenarioOutcome
{
    /// <summary>Done. 200.</summary>
    Ok,

    /// <summary>No scenario has this key. 404.</summary>
    NotFound,

    /// <summary>The exercise is past setup, or holds another ready-made scenario. Nothing was written. 409.</summary>
    Conflict,

    /// <summary>No exercise scope or no staff session. 401.</summary>
    Unauthorized,

    /// <summary>A step was refused. What was added is kept, and loading again adds the rest. 500.</summary>
    Failed,
}

/// <summary>The result of a load.</summary>
/// <param name="Outcome">How it ended.</param>
/// <param name="Value">What was added, on <see cref="ReadyScenarioOutcome.Ok"/>.</param>
/// <param name="Detail">The text for the planner, on a refusal.</param>
public sealed record ReadyScenarioLoadResult(
    ReadyScenarioOutcome Outcome, ReadyScenarioLoadedDto? Value = null, string? Detail = null);

/// <summary>
/// Loads a ready-made scenario into the current exercise (exercise-build-golive story 13).
/// </summary>
/// <remarks>
/// <para>
/// <b>Only through the services staff already use.</b> Accounts, posts, outlets, stories, settings and the AI scenario go
/// through the same rules, sanitizing, telemetry and audit as when a person adds them by hand. The exercise comes only from
/// <see cref="IExerciseContext"/> (COR-001).
/// </para>
/// <para>
/// <b>Safe to repeat.</b> Each step adds only what is missing and never changes what staff edited, so a load that stopped
/// halfway is finished by loading again. For the same reason it is not one transaction: the publish funnel saves and
/// broadcasts one story at a time.
/// </para>
/// </remarks>
public sealed partial class ReadyScenarioService
{
    /// <summary>The 409 text once the exercise is live, paused or over.</summary>
    public const string ClosedMessage = "Scenarios can only be loaded while the exercise is being built or is staged.";

    /// <summary>The 500 text.</summary>
    public const string FailedMessage = "Part of the scenario could not be added. What was added is kept. Load it again to add the rest.";

    /// <summary>The 409 text while another load of the same exercise is running.</summary>
    public const string BusyMessage = "A scenario is being loaded into this exercise right now. Wait a moment, then check this page again.";

    /// <summary>The 409 text when the exercise went live during the load.</summary>
    public const string StartedMessage = "The exercise started while the scenario was loading, so the load stopped. What was added is kept.";

    private static readonly string[] Channels = [ChannelCatalog.SocialChannelId, ChannelVocabulary.News];

    private readonly PulseDbContext _db;
    private readonly IExerciseContext _exerciseContext;
    private readonly ICurrentStaffSessionAccessor _staffSession;
    private readonly ExerciseFactsReader _facts;
    private readonly ExerciseSettingsService _settings;
    private readonly PersonaCreateService _personas;
    private readonly PersonaCastSwitch _castSwitch;
    private readonly PersonaHistoryService _history;
    private readonly AvatarLibraryCatalog _avatars;
    private readonly MediaUploadService _media;
    private readonly OutletService _outlets;
    private readonly IContentPublishService _funnel;
    private readonly ScenarioService _aiScenario;
    private readonly IServiceScopeFactory _scopes;
    private readonly ILogger<ReadyScenarioService> _logger;

    /// <summary>Creates the service over the ones that own each kind of content.</summary>
    /// <param name="db">The request's unit of work, filtered to the exercise.</param>
    /// <param name="exerciseContext">The only source of the exercise.</param>
    /// <param name="staffSession">The acting staff user.</param>
    /// <param name="facts">The exercise's status, organization and scenario time.</param>
    /// <param name="settings">World name and channels.</param>
    /// <param name="personas">Creates accounts.</param>
    /// <param name="castSwitch">Puts accounts in the AI cast.</param>
    /// <param name="history">Adds backdated posts.</param>
    /// <param name="avatars">The bundled pictures.</param>
    /// <param name="media">Copies a picture into the exercise.</param>
    /// <param name="outlets">Adds the standard news outlets.</param>
    /// <param name="funnel">Creates and publishes stories.</param>
    /// <param name="aiScenario">Stores what live AI plays.</param>
    /// <param name="scopes">Opens the connection that holds the lock on the exercise.</param>
    /// <param name="logger">Operational log, ids only.</param>
    public ReadyScenarioService(
        PulseDbContext db,
        IExerciseContext exerciseContext,
        ICurrentStaffSessionAccessor staffSession,
        ExerciseFactsReader facts,
        ExerciseSettingsService settings,
        PersonaCreateService personas,
        PersonaCastSwitch castSwitch,
        PersonaHistoryService history,
        AvatarLibraryCatalog avatars,
        MediaUploadService media,
        OutletService outlets,
        IContentPublishService funnel,
        ScenarioService aiScenario,
        IServiceScopeFactory scopes,
        ILogger<ReadyScenarioService> logger)
    {
        _db = db;
        _exerciseContext = exerciseContext;
        _staffSession = staffSession;
        _facts = facts;
        _settings = settings;
        _personas = personas;
        _castSwitch = castSwitch;
        _history = history;
        _avatars = avatars;
        _media = media;
        _outlets = outlets;
        _funnel = funnel;
        _aiScenario = aiScenario;
        _scopes = scopes;
        _logger = logger;
    }

    /// <summary>The 409 text when another scenario is already here.</summary>
    /// <param name="loaded">The scenario already in the exercise.</param>
    /// <returns>The text.</returns>
    public static string OtherScenarioMessage(ReadyScenarioPack loaded)
    {
        ArgumentNullException.ThrowIfNull(loaded);
        return $"This exercise already has {loaded.Name}. Use a separate exercise for each scenario.";
    }

    /// <summary>Lists the scenarios for the current exercise.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The list, or null when there is no exercise scope.</returns>
    public async Task<ReadyScenarioListDto?> ListAsync(CancellationToken cancellationToken = default)
    {
        if (await ExerciseAsync(cancellationToken) is not { } exercise)
        {
            return null;
        }

        return new ReadyScenarioListDto
        {
            CanLoad = PersonaCastSeedService.IsSeedingOpen(exercise.Facts.Status),
            LoadedKey = (await LoadedAsync(cancellationToken))?.Key,
            Scenarios = ReadyScenarioPacks.All.Select(ToDto).ToList(),
        };
    }

    /// <summary>Adds everything in the scenario that the current exercise does not have yet.</summary>
    /// <param name="key">The scenario's key.</param>
    /// <param name="cancellationToken">Cancels the checks. Once writing starts, a disconnect does not cut it short.</param>
    /// <returns>What was added, or why nothing was.</returns>
    public async Task<ReadyScenarioLoadResult> LoadAsync(string key, CancellationToken cancellationToken = default)
    {
        if (await ExerciseAsync(cancellationToken) is not { } exercise
            || await _staffSession.GetCurrentStaffSessionAsync(cancellationToken) is not { } staff)
        {
            return new ReadyScenarioLoadResult(ReadyScenarioOutcome.Unauthorized);
        }

        if (ReadyScenarioPacks.Find(key) is not { } pack)
        {
            return new ReadyScenarioLoadResult(ReadyScenarioOutcome.NotFound);
        }

        if (!PersonaCastSeedService.IsSeedingOpen(exercise.Facts.Status))
        {
            return new ReadyScenarioLoadResult(ReadyScenarioOutcome.Conflict, Detail: ClosedMessage);
        }

        // One load at a time for each exercise, or two would both find it empty. The lock sits on a connection of its
        // own because the services below open and commit their own transactions, and it ends with that connection.
        await using var lockScope = _scopes.CreateAsyncScope();
        var lockDatabase = lockScope.ServiceProvider.GetRequiredService<PulseDbContext>().Database;
        await using var lockTransaction = await lockDatabase.BeginTransactionAsync(cancellationToken);
        if (!await lockDatabase.TryAcquireExclusiveAsync(
            $"pulse-ready-scenario:{exercise.Id}", timeoutMilliseconds: 0, cancellationToken))
        {
            return new ReadyScenarioLoadResult(ReadyScenarioOutcome.Conflict, Detail: BusyMessage);
        }

        // Read again under the lock: the exercise may have started since the first check.
        if (!await IsOpenAsync(exercise.Id, cancellationToken))
        {
            return new ReadyScenarioLoadResult(ReadyScenarioOutcome.Conflict, Detail: ClosedMessage);
        }

        if (await LoadedAsync(cancellationToken) is { } loaded && loaded.Key != pack.Key)
        {
            return new ReadyScenarioLoadResult(ReadyScenarioOutcome.Conflict, Detail: OtherScenarioMessage(loaded));
        }

        try
        {
            var writing = CancellationToken.None;
            await ApplySettingsAsync(pack, writing);
            var personasAdded = await AddPersonasAsync(pack, exercise, staff.StaffUserId, writing);
            var postsAdded = await AddOpeningPostsAsync(pack, exercise.Id, staff.StaffUserId, writing);
            var (published, drafted) = await AddStoriesAsync(pack, exercise.Id, staff.StaffUserId, writing);
            await StopIfStartedAsync(exercise.Id, writing);
            var aiScenarioSet = await SetAiScenarioAsync(pack.AiScenario, writing);

            LogLoaded(pack.Key, exercise.Id, staff.StaffUserId, personasAdded, postsAdded, published + drafted);
            return new ReadyScenarioLoadResult(ReadyScenarioOutcome.Ok, new ReadyScenarioLoadedDto
            {
                Key = pack.Key,
                PersonasAdded = personasAdded,
                PersonasKept = pack.Personas.Count - personasAdded,
                PostsAdded = postsAdded,
                StoriesPublished = published,
                StoriesDrafted = drafted,
                AiScenarioSet = aiScenarioSet,
            });
        }
        catch (ExerciseStartedException)
        {
            LogStarted(pack.Key, exercise.Id);
            return new ReadyScenarioLoadResult(ReadyScenarioOutcome.Conflict, Detail: StartedMessage);
        }
        catch (StepRefusedException refused)
        {
            LogRefused(refused, pack.Key, exercise.Id);
            return new ReadyScenarioLoadResult(ReadyScenarioOutcome.Failed, Detail: FailedMessage);
        }
    }

    private static ReadyScenarioDto ToDto(ReadyScenarioPack pack) => new()
    {
        Key = pack.Key,
        Name = pack.Name,
        Theme = pack.Theme,
        Place = pack.Place,
        Summary = pack.Summary,
        PersonaCount = pack.Personas.Count,
        PostCount = pack.OpeningPosts.Count,
        PublishedStoryCount = pack.Articles.Count(article => article.PublishOnLoad),
        DraftHeadlines = pack.Articles.Where(article => !article.PublishOnLoad).Select(article => article.Headline).ToList(),
    };

    private async Task<(Guid Id, ExerciseFacts Facts)?> ExerciseAsync(CancellationToken cancellationToken) =>
        _exerciseContext.CurrentExerciseId is { } id && id != Guid.Empty
        && await _facts.GetAsync(id, cancellationToken) is { } facts
            ? (id, facts)
            : null;

    private async Task<bool> IsOpenAsync(Guid exerciseId, CancellationToken cancellationToken) =>
        await _facts.GetAsync(exerciseId, cancellationToken) is { } facts && PersonaCastSeedService.IsSeedingOpen(facts.Status);

    /// <summary>
    /// Ends the load once the exercise is live. Starting an exercise never waits for a load, so this is asked before each
    /// account, each account's posts and each story: at most the one being written lands after the start.
    /// </summary>
    private async Task StopIfStartedAsync(Guid exerciseId, CancellationToken cancellationToken)
    {
        if (!await IsOpenAsync(exerciseId, cancellationToken))
        {
            throw new ExerciseStartedException();
        }
    }

    /// <summary>
    /// The scenario already in this exercise: the one with a story here, or with at least half of its own accounts here (a
    /// load that stopped before its stories). One account that staff made under the same handle is not a load. Archived
    /// accounts and deleted stories count.
    /// </summary>
    private async Task<ReadyScenarioPack?> LoadedAsync(CancellationToken cancellationToken)
    {
        var sources = ReadyScenarioPacks.All.Select(pack => pack.ExternalSource).ToList();
        var withStory = await _db.IncludingSoftDeleted<ContentItem>().AsNoTracking()
            .Where(item => item.ExternalSource != null && sources.Contains(item.ExternalSource))
            .Select(item => item.ExternalSource)
            .FirstOrDefaultAsync(cancellationToken);
        if (withStory is not null)
        {
            return ReadyScenarioPacks.All.First(pack => pack.ExternalSource == withStory);
        }

        var handles = await HandlesAsync(cancellationToken);
        return ReadyScenarioPacks.All.FirstOrDefault(pack =>
        {
            var own = pack.Personas
                .Where(persona => ReadyScenarioPacks.All.Count(other => other.Personas.Any(p => p.Handle == persona.Handle)) == 1)
                .ToList();
            return own.Count(persona => handles.ContainsKey(persona.Handle)) * 2 >= own.Count;
        });
    }

    private async Task<Dictionary<string, Guid>> HandlesAsync(CancellationToken cancellationToken) =>
        (await _db.Personas.AsNoTracking().Select(p => new { p.Handle, p.Id }).ToListAsync(cancellationToken))
            .ToDictionary(p => p.Handle, p => p.Id, StringComparer.OrdinalIgnoreCase);

    /// <summary>Names the world for staff and participants if it has no name, and turns on Social and News without turning anything off.</summary>
    private async Task ApplySettingsAsync(ReadyScenarioPack pack, CancellationToken cancellationToken)
    {
        var current = (await _settings.GetAsync(cancellationToken)).Settings
            ?? throw new StepRefusedException("The exercise settings could not be read.");
        var enabled = current.Channels.Where(channel => channel.Enabled).Select(channel => channel.Id).ToList();

        // The settings write replaces the whole block, so every field is sent back.
        var saved = await _settings.UpdateAsync(
            new UpdateExerciseSettingsRequest
            {
                Name = current.Name,
                WorldName = Or(current.WorldName, pack.WorldName),
                ParticipantName = Or(current.ParticipantName, pack.WorldName),
                Locale = current.Locale,
                TimeZone = current.TimeZone,
                ScheduledStartAt = current.ScheduledStartAt,
                ScheduledEndAt = current.ScheduledEndAt,
                EnabledChannels = enabled.Union(Channels).ToList(),
                BrandName = current.BrandName,
                BrandPrimary = current.BrandPrimary,
                BrandAccent = current.BrandAccent,
                BrandSurface = current.BrandSurface,
                BrandOnSurface = current.BrandOnSurface,
                BrandLogoMediaId = current.BrandLogoMediaId,
                OutletNames = current.OutletNames,
            },
            cancellationToken);
        if (saved.Outcome != ExerciseSettingsOutcome.Ok)
        {
            throw new StepRefusedException($"The exercise settings were refused: {saved.ValidationError}");
        }

        static string Or(string? value, string fallback) => string.IsNullOrWhiteSpace(value) ? fallback : value;
    }

    private async Task<int> AddPersonasAsync(
        ReadyScenarioPack pack, (Guid Id, ExerciseFacts Facts) exercise, Guid staffUserId, CancellationToken cancellationToken)
    {
        var existing = await HandlesAsync(cancellationToken);
        var castExercise = new PersonaCastExercise(exercise.Facts.OrganizationId, exercise.Facts.StoredScenarioTime);
        var added = 0;
        foreach (var source in pack.Personas.Where(persona => !existing.ContainsKey(persona.Handle)))
        {
            await StopIfStartedAsync(exercise.Id, cancellationToken);
            var avatarId = await CopyAvatarAsync(source, cancellationToken);
            PersonaSeedWrite write;

            // The account and its place in the AI cast are one write: a later load skips an account that exists.
            await using (var transaction = await _db.Database.BeginTransactionAsync(cancellationToken))
            {
                write = await _personas.CreateForSeedAsync(
                    new PersonaCreateRequest
                    {
                        DisplayName = source.DisplayName,
                        Handle = source.Handle,
                        PersonaType = source.PersonaType,
                        AudienceBand = source.AudienceBand,
                        Verified = source.Verified,
                        AvatarMediaId = avatarId,
                        Bio = source.Bio,
                        VoiceNotes = source.VoiceNotes,
                    },
                    staffUserId,
                    PersonaCastSeeder.DeriveJoinedAt(source.PersonaType, source.Handle),
                    cancellationToken);

                if (write.Persona is { } persona)
                {
                    if (source.InAiCast)
                    {
                        _castSwitch.Stage(persona, castable: true, PersonaCastSwitch.ReasonSeed, castExercise, staffUserId);
                        await _db.SaveChangesAsync(cancellationToken);
                    }

                    await transaction.CommitAsync(cancellationToken);
                    added++;
                    continue;
                }
            }

            // Only after the transaction is over: the discard deletes the picture's row and file, and a rollback would
            // bring back the row without its file.
            if (avatarId is { } unused)
            {
                await _media.DiscardImportedAssetAsync(unused, cancellationToken);
            }

            // Someone else took the handle since the read above: keep theirs, as for any existing account.
            if (write.Refusal?.Outcome != PersonaCreateOutcome.Conflict)
            {
                throw new StepRefusedException($"@{source.Handle} was refused: {write.Refusal?.Error}");
            }
        }

        return added;
    }

    /// <summary>Copies the account's picture into the exercise. An account without its picture still works.</summary>
    private async Task<Guid?> CopyAvatarAsync(ReadyPersona persona, CancellationToken cancellationToken)
    {
        if (!_avatars.TryGet($"{persona.PersonaType}/{persona.Avatar}", out var item))
        {
            LogAvatarMissing(persona.Handle);
            return null;
        }

        await using var content = AvatarLibraryCatalog.OpenRead(item);
        var imported = content is null
            ? null
            : await _media.ImportImageAssetAsync(content, Path.GetFileName(item.FilePath), cancellationToken);
        if (imported?.Asset is { } asset)
        {
            return asset.Id;
        }

        LogAvatarMissing(persona.Handle);
        return null;
    }

    /// <summary>
    /// Adds the everyday posts, dated back from the load. An account that has any setup post, removed ones included, is
    /// left alone, so a second load neither repeats a post nor brings back one that staff removed.
    /// </summary>
    private async Task<int> AddOpeningPostsAsync(
        ReadyScenarioPack pack, Guid exerciseId, Guid staffUserId, CancellationToken cancellationToken)
    {
        var personas = await HandlesAsync(cancellationToken);
        var withHistory = (await _db.Posts.AsNoTracking()
                .Where(post => post.IsSetupContent)
                .Select(post => post.AuthorPersonaId)
                .Distinct()
                .ToListAsync(cancellationToken))
            .ToHashSet();
        var start = await _history.ResolveLimitAsync(exerciseId, cancellationToken);
        var added = 0;
        foreach (var posts in pack.OpeningPosts.GroupBy(post => post.Author))
        {
            var personaId = personas[posts.Key];
            if (withHistory.Contains(personaId))
            {
                continue;
            }

            var items = posts.Select(post => new PersonaHistoryItem(
                post.Text,
                start.AddHours(-post.HoursBefore),
                new EngagementBaselineRequest(post.Like, post.Repost, post.Reply))).ToList();

            // The scenario's own opening posts for its own cast: nobody is writing as a person here (#1102).
            var result = await _history.AddAsync(personaId, items, staffUserId, confirmParticipantAccount: true, cancellationToken);

            if (result is { Outcome: PersonaHistoryOutcome.Conflict, Error: PersonaHistoryMessages.LifecycleClosed })
            {
                throw new ExerciseStartedException();
            }

            // An archived account of the same name takes no new posts. That is the staff's choice, not a failure.
            if (result.Outcome is not (PersonaHistoryOutcome.Ok or PersonaHistoryOutcome.Conflict))
            {
                throw new StepRefusedException($"The posts of @{posts.Key} were refused: {result.Error}");
            }

            added += result.Posts?.Count ?? 0;
        }

        return added;
    }

    private async Task<(int Published, int Drafted)> AddStoriesAsync(
        ReadyScenarioPack pack, Guid exerciseId, Guid staffUserId, CancellationToken cancellationToken)
    {
        await StopIfStartedAsync(exerciseId, cancellationToken);

        // After the accounts, so each outlet is paired with its own.
        var defaults = await _outlets.AddDefaultsAsync(
            new OutletDefaultsRequest { ChannelId = ChannelVocabulary.News }, cancellationToken);
        if (defaults.Outcome != OutletOutcome.Ok)
        {
            throw new StepRefusedException("The standard news outlets were refused.");
        }

        var outlets = await _db.Outlets.AsNoTracking()
            .Where(outlet => outlet.ChannelId == ChannelVocabulary.News)
            .ToDictionaryAsync(outlet => outlet.Slug, outlet => outlet.Id, cancellationToken);
        var existing = await _db.IncludingSoftDeleted<ContentItem>().AsNoTracking()
            .Where(item => item.ExternalSource == pack.ExternalSource && item.ExternalRef != null)
            .ToDictionaryAsync(
                item => item.ExternalRef!,
                item => new { item.Id, Untouched = item.Status == ChannelVocabulary.StatusDraft && item.Version == 1 && item.DeletedAt == null },
                cancellationToken);
        var caller = new ContentCaller { Origin = ChannelVocabulary.OriginController, ActingHumanId = staffUserId.ToString() };
        var published = 0;
        var drafted = 0;
        foreach (var article in pack.Articles)
        {
            await StopIfStartedAsync(exerciseId, cancellationToken);
            Guid id;
            if (existing.TryGetValue(article.Ref, out var found))
            {
                // Finish a story that an interrupted load created but did not publish. Leave every other one alone.
                if (!found.Untouched || !article.PublishOnLoad)
                {
                    continue;
                }

                id = found.Id;
            }
            else
            {
                // Staff may have deleted a standard outlet on purpose. Its stories are then left out.
                if (!outlets.TryGetValue(article.Outlet, out var outletId))
                {
                    LogOutletMissing(article.Ref, article.Outlet);
                    continue;
                }

                var created = await _funnel.CreateDraftAsync(ToRequest(pack, article, outletId), caller, cancellationToken);
                if (created.Outcome != ContentPublishOutcome.Ok || created.Item is null)
                {
                    throw new StepRefusedException($"The story '{article.Ref}' was refused: {string.Join(" ", created.Errors)}");
                }

                id = Guid.Parse(created.Item.Id);
            }

            if (!article.PublishOnLoad)
            {
                drafted++;
                continue;
            }

            // Empty options: no paired post and no alert.
            var result = await _funnel.PublishAsync(id, new PublishOptions(), caller, cancellationToken);
            if (result.Outcome != ContentPublishOutcome.Ok)
            {
                throw new StepRefusedException($"Publishing '{article.Ref}' was refused: {string.Join(" ", result.Errors)}");
            }

            published++;
        }

        return (published, drafted);
    }

    private static ContentWriteRequest ToRequest(ReadyScenarioPack pack, ReadyArticle article, Guid outletId)
    {
        var payload = new JsonObject { ["storyType"] = article.Breaking is null ? "human_interest" : "breaking_hard_news" };
        if (article.Breaking is { } breaking)
        {
            payload["breaking"] = new JsonObject { ["text"] = breaking };
        }

        return new ContentWriteRequest
        {
            Kind = ChannelVocabulary.KindArticle,
            OutletId = outletId.ToString(),
            Headline = article.Headline,
            Dek = article.Dek,
            Kicker = article.Kicker,
            Category = article.Category,
            BylineName = article.BylineName,
            BodyHtml = article.BodyHtml,
            Payload = payload,
            Background = article.PublishOnLoad,
            ExternalSource = pack.ExternalSource,
            ExternalRef = article.Ref,
        };
    }

    /// <summary>Saves what live AI plays, unless staff already typed a scenario. It does not switch live AI on.</summary>
    private async Task<bool> SetAiScenarioAsync(ReadyAiScenario source, CancellationToken cancellationToken)
    {
        var current = (await _aiScenario.GetAsync(cancellationToken)).Scenario;
        if (current is { Saved: true, IsStarter: false })
        {
            return current.Situation == source.Situation;
        }

        var saved = await _aiScenario.SaveAsync(
            new UpdateScenarioRequest
            {
                Situation = source.Situation,
                Concern = source.Concern,
                Expectation = source.Expectation,
                Hashtag = source.Hashtag,
                ResponseWindowMinutes = source.ResponseWindowMinutes,
                Pace = source.Pace,
            },
            cancellationToken);
        return saved.Scenario is not null
            ? true
            : throw new StepRefusedException($"The AI scenario was refused: {saved.Error}");
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Information,
        Message = "Ready-made scenario {Key} loaded into exercise {ExerciseId} by staff user {StaffUserId}: {Personas} accounts, {Posts} posts, {Stories} stories added.")]
    private partial void LogLoaded(string key, Guid exerciseId, Guid staffUserId, int personas, int posts, int stories);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Error,
        Message = "Loading ready-made scenario {Key} into exercise {ExerciseId} stopped.")]
    private partial void LogRefused(Exception exception, string key, Guid exerciseId);

    [LoggerMessage(EventId = 3, Level = LogLevel.Warning, Message = "The picture for ready-made account {Handle} could not be copied.")]
    private partial void LogAvatarMissing(string handle);

    [LoggerMessage(EventId = 4, Level = LogLevel.Warning, Message = "Ready-made story {Ref} was left out: the exercise has no outlet {Outlet}.")]
    private partial void LogOutletMissing(string @ref, string outlet);

    [LoggerMessage(
        EventId = 5,
        Level = LogLevel.Warning,
        Message = "Loading ready-made scenario {Key} into exercise {ExerciseId} stopped because the exercise started.")]
    private partial void LogStarted(string key, Guid exerciseId);

    /// <summary>The exercise went live during the load. Never leaves this class.</summary>
    private sealed class ExerciseStartedException : Exception;

    /// <summary>One of the services refused a step. Never leaves this class.</summary>
    private sealed class StepRefusedException(string message) : Exception(message);
}
