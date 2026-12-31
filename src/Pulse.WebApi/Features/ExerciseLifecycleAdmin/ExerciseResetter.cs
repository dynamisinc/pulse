namespace Pulse.WebApi.Features.ExerciseLifecycleAdmin;

using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Injects;

/// <summary>What a reset removes, and what the planner has to look at afterwards.</summary>
/// <param name="Posts">Posts of the run, replies included.</param>
/// <param name="Messages">Direct messages.</param>
/// <param name="Stories">News, press and weather items written during the run.</param>
/// <param name="Files">Pictures and files participants uploaded that nothing kept still shows.</param>
/// <param name="RepliesToFix">Run-sheet posts that answered a post of the run, now ordinary posts.</param>
/// <param name="ParticipantsKept">Participant accounts that stay, with their sign-ins.</param>
/// <param name="EvaluatorNotes">
/// Evaluators' notes on the run (evaluator-tools 02), counted as evaluators see them: notes a demo reset archived go too,
/// unseen. Only a number: the people who can open a reset (org admins and planners) never read a note's text or author.
/// </param>
public sealed record ExerciseResetSummary(
    int Posts, int Messages, int Stories, int Files, int RepliesToFix, int ParticipantsKept, int EvaluatorNotes);

/// <summary>
/// Clears one exercise's run and keeps what was prepared (exercise-build-golive/07, #580; ADMIN-IDENTITY-MODEL §5.2 to
/// §5.4b). <see cref="PlanAsync"/> only reads, so the preview and the reset itself count the same rows.
/// </summary>
/// <remarks>
/// <see cref="ClearedTypes"/>, <see cref="PartlyClearedTypes"/> and <see cref="KeptTypes"/> name every exercise table; a test
/// fails when a new table is in none of them, so its rows are never kept or lost by accident.
/// </remarks>
internal sealed class ExerciseResetter
{
    /// <summary>Records of a run: every row goes.</summary>
    internal static readonly IReadOnlySet<Type> ClearedTypes = new HashSet<Type>
    {
        typeof(PostReaction), typeof(PostEdit), typeof(ContentItemRevision), typeof(PressReleaseEvent), typeof(ChannelAlert),
        typeof(DmConversation), typeof(DmMessage), typeof(DmReadState), typeof(EngineReviewItemEntity),
        typeof(ExerciseRuntimeState), typeof(ExerciseDayWord), typeof(CadenceSignOnCode), typeof(TelemetryEvent),
        typeof(EvaluatorNote),
    };

    /// <summary>Some rows go, or go back to how they were before the run.</summary>
    internal static readonly IReadOnlySet<Type> PartlyClearedTypes = new HashSet<Type>
    {
        typeof(Post), typeof(PostMediaItem), typeof(Follow), typeof(ContentItem), typeof(ContentItemMedia), typeof(MediaAsset),
        typeof(InjectItem), typeof(InjectItemPost), typeof(InjectQueueState), typeof(NoisePost), typeof(ExerciseScenario),
        typeof(Session),
    };

    /// <summary>
    /// People, sign-ins, set-up and the links to other systems. <see cref="EngineSafetyState"/> too: a stop someone pressed
    /// is lifted by a person, never by a reset.
    /// </summary>
    internal static readonly IReadOnlySet<Type> KeptTypes = new HashSet<Type>
    {
        typeof(Persona), typeof(Account), typeof(Enrollment), typeof(ParticipantLink), typeof(ExerciseGroupLink),
        typeof(SharedCredential), typeof(CadenceLinkKey), typeof(Outlet), typeof(WeatherZone), typeof(PortalConfig),
        typeof(PortalResource), typeof(PressApprovalSettings), typeof(EngineSafetyState), typeof(OrgAuditEvent),
    };

    private readonly PulseDbContext _db;
    private readonly Exercise _exercise;

    private HashSet<Guid> _keptPosts = [];
    private HashSet<Guid> _keptStories = [];
    private List<Guid> _goneFiles = [];
    private DateTimeOffset? _runStart;

    /// <summary>When opening content stopped: the start of the run, or, before any start, the move to staged (a dry run).</summary>
    private DateTimeOffset? _openingUntil;

    /// <summary>For each kept story corrected while it was out, what it said before the first correction.</summary>
    private Dictionary<Guid, string> _wordingBefore = [];

    internal ExerciseResetter(PulseDbContext db, Exercise exercise)
    {
        _db = db;
        _exercise = exercise;
    }

    /// <summary>The stored files that <see cref="ApplyAsync"/> left without a row. Delete them after the commit.</summary>
    internal IReadOnlyList<string> OrphanedBlobs { get; private set; } = [];

    /// <summary>The participants' sessions <see cref="ApplyAsync"/> ended. Cut their live connections after the commit.</summary>
    internal IReadOnlyList<Guid> EndedSessions { get; private set; } = [];

    /// <summary>Works out what a reset removes. Changes nothing.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The counts.</returns>
    internal async Task<ExerciseResetSummary> PlanAsync(CancellationToken cancellationToken)
    {
        _runStart = await ExerciseRunStart.ReadAsync(_db, _exercise, cancellationToken);
        _openingUntil = _runStart ?? await ExerciseRunStart.ReadStagedAsync(_db, _exercise, cancellationToken);
        _keptPosts = await ReadKeptPostsAsync(cancellationToken);
        _keptStories = await ReadKeptStoriesAsync(cancellationToken);
        _wordingBefore = await ReadWordingBeforeAsync(cancellationToken);
        _goneFiles = await ReadGoneFilesAsync(cancellationToken);

        var onRunSheet = Rows<InjectItem>().Where(item => item.DeletedAt == null).Select(item => item.Id);
        return new ExerciseResetSummary(
            await Rows<Post>().CountAsync(post => post.DeletedAt == null, cancellationToken) - _keptPosts.Count,
            await Rows<DmMessage>().CountAsync(message => message.DeletedAt == null, cancellationToken),
            await Rows<ContentItem>().CountAsync(story => story.DeletedAt == null && !_keptStories.Contains(story.Id), cancellationToken),
            _goneFiles.Count,
            (await Rows<InjectItemPost>()
                .Where(post => post.DeletedAt == null && onRunSheet.Contains(post.InjectItemId) && post.ReplyToPostId != null)
                .Select(post => post.ReplyToPostId!.Value).ToListAsync(cancellationToken))
                .Count(target => !_keptPosts.Contains(target)),
            await Rows<Account>().CountAsync(
                account => account.Enrollment.Role == EnrollmentRoles.Participant || account.Enrollment.Role == EnrollmentRoles.Pio,
                cancellationToken),
            await Rows<EvaluatorNote>().CountAsync(note => note.DeletedAt == null, cancellationToken));
    }

    /// <summary>
    /// Whether a run-sheet post is going out right now. Its outcome is recorded after it is published, so a reset in between
    /// would leave the post, and an item that reads as fired, in Build. A claim made after this read changes the item's
    /// version, and the reset's own save then fails instead.
    /// </summary>
    /// <param name="now">The server instant.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns><c>true</c> while one is.</returns>
    internal Task<bool> IsPublishingAsync(DateTimeOffset now, CancellationToken cancellationToken)
    {
        var expired = now - InjectBurstPlanner.ClaimLease;
        return Rows<InjectItemPost>().AnyAsync(post => post.ClaimedAt > expired, cancellationToken);
    }

    /// <summary>Removes the run. Call after <see cref="PlanAsync"/>, inside the caller's transaction.</summary>
    /// <param name="now">The server instant.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A task.</returns>
    internal async Task ApplyAsync(DateTimeOffset now, CancellationToken cancellationToken)
    {
        await ExerciseRowSet.DeleteAsync(_db, _exercise.Id, ClearedTypes, cancellationToken);

        // Staff stay signed in: the person resetting may be working inside this very exercise.
        var participants = Rows<Session>().Where(session => session.StaffUserId == null);
        EndedSessions = await participants.Select(session => session.Id).ToListAsync(cancellationToken);
        await participants.ExecuteDeleteAsync(cancellationToken);

        // The run sheet first: it names posts and stories that are about to go.
        await ResetRunSheetAsync(now, cancellationToken);
        await ResetStoriesAsync(cancellationToken);
        await ResetPostsAsync(cancellationToken);

        await Rows<Follow>().Where(edge => !edge.IsSetupContent).ExecuteDeleteAsync(cancellationToken);
        await Rows<NoisePost>().ExecuteUpdateAsync(
            set => set.SetProperty(row => row.PostedCount, 0).SetProperty(row => row.LastPostedWallClock, (DateTimeOffset?)null),
            cancellationToken);
        await Rows<ExerciseScenario>().ExecuteUpdateAsync(
            set => set.SetProperty(row => row.StorylineStateJson, (string?)null), cancellationToken);

        // Moved on, never back: an open run sheet drops an answer older than the one it shows.
        await Rows<InjectQueueState>().ExecuteUpdateAsync(
            set => set.SetProperty(row => row.Version, row => row.Version + 1), cancellationToken);

        // Last: a file that something kept still points at makes the database refuse, and the whole reset is undone.
        var files = Rows<MediaAsset>().Where(asset => _goneFiles.Contains(asset.Id));
        OrphanedBlobs = await files.Select(asset => asset.BlobName).ToListAsync(cancellationToken);
        await files.ExecuteDeleteAsync(cancellationToken);
    }

    // org-scope-exempt(TenantChecked): the exercise was resolved inside the caller's own organization, and at org scope there
    // is no exercise for the central filter to use.
    private IQueryable<TEntity> Rows<TEntity>()
        where TEntity : class =>
        _db.Set<TEntity>().IgnoreQueryFilters().Where(row => EF.Property<Guid?>(row, ExerciseRowSet.ExerciseIdProperty) == _exercise.Id);

    /// <summary>Opening posts, each only when everything it answers is also one.</summary>
    private async Task<HashSet<Guid>> ReadKeptPostsAsync(CancellationToken cancellationToken)
    {
        var waiting = await Rows<Post>().AsNoTracking()
            .Where(post => post.IsSetupContent && post.DeletedAt == null)
            .Select(post => new { post.Id, post.ParentPostId })
            .ToListAsync(cancellationToken);
        var kept = new HashSet<Guid>();
        while (waiting.RemoveAll(post => (post.ParentPostId is not { } parent || kept.Contains(parent)) && kept.Add(post.Id)) > 0)
        {
        }

        return kept;
    }

    /// <summary>Every story the run sheet publishes, and what staff wrote while preparing.</summary>
    private async Task<HashSet<Guid>> ReadKeptStoriesAsync(CancellationToken cancellationToken)
    {
        var onRunSheet = await RunSheetStoriesAsync(cancellationToken);
        return (await Rows<ContentItem>().AsNoTracking()
                .Select(story => new { story.Id, story.CreatedWallClock, story.Origin, story.DeletedAt })
                .ToListAsync(cancellationToken))
            .Where(story => onRunSheet.Contains(story.Id)
                || (story.DeletedAt is null
                    && ExerciseRunStart.IsBefore(_runStart, story.CreatedWallClock) && story.Origin == ChannelVocabulary.OriginController))
            .Select(story => story.Id)
            .ToHashSet();
    }

    /// <summary>
    /// A correction made while a story was out overwrites its text and keeps the earlier one only as a revision, which a reset
    /// removes. An edit of a draft is preparation, and so is a correction of opening content before any start.
    /// </summary>
    private async Task<Dictionary<Guid, string>> ReadWordingBeforeAsync(CancellationToken cancellationToken)
    {
        if (_openingUntil is not { } until)
        {
            return [];
        }

        var revisions = await Rows<ContentItemRevision>().AsNoTracking()
            .Where(revision => revision.WallClock >= until && revision.Kind != ChannelVocabulary.RevisionEdit)
            .OrderBy(revision => revision.Number)
            .Select(revision => new { revision.ContentItemId, revision.SnapshotJson })
            .ToListAsync(cancellationToken);
        var first = revisions.Where(revision => _keptStories.Contains(revision.ContentItemId))
            .DistinctBy(revision => revision.ContentItemId)
            .ToDictionary(revision => revision.ContentItemId, revision => revision.SnapshotJson);
        if (_runStart is null && first.Count > 0)
        {
            var onRunSheet = await RunSheetStoriesAsync(cancellationToken);
            foreach (var story in await Rows<ContentItem>().AsNoTracking().Where(story => first.Keys.Contains(story.Id)).ToListAsync(cancellationToken))
            {
                if (PreparedStories.IsOpening(story, onRunSheet.Contains(story.Id), until))
                {
                    first.Remove(story.Id);
                }
            }
        }

        return first;
    }

    private async Task<HashSet<Guid>> RunSheetStoriesAsync(CancellationToken cancellationToken) =>
        (await Rows<InjectItem>().Where(item => item.ContentItemId != null)
            .Select(item => item.ContentItemId!.Value).ToListAsync(cancellationToken)).ToHashSet();

    /// <summary>Files participants uploaded that no kept row names. Staff uploads are the library, and stay.</summary>
    private async Task<List<Guid>> ReadGoneFilesAsync(CancellationToken cancellationToken)
    {
        var uploaded = await Rows<MediaAsset>().AsNoTracking()
            .Select(asset => new { asset.Id, asset.UploadedByAccountId, asset.PosterMediaAssetId })
            .ToListAsync(cancellationToken);
        if (uploaded.TrueForAll(asset => asset.UploadedByAccountId is null))
        {
            return [];
        }

        var named = new HashSet<Guid>();
        foreach (var row in await Rows<Persona>().Select(row => new { row.AvatarMediaId, row.BannerMediaId }).ToListAsync(cancellationToken))
        {
            MediaMentions.Add(named, row.AvatarMediaId, row.BannerMediaId);
        }

        foreach (var row in await Rows<PostMediaItem>().AsNoTracking().ToListAsync(cancellationToken))
        {
            if (_keptPosts.Contains(row.PostId))
            {
                MediaMentions.Add(named, row.MediaAssetId, row.PosterMediaAssetId);
            }
        }

        foreach (var row in await Rows<ContentItemMedia>().AsNoTracking().ToListAsync(cancellationToken))
        {
            if (_keptStories.Contains(row.ContentItemId))
            {
                MediaMentions.Add(named, row.MediaAssetId);
            }
        }

        foreach (var row in await Rows<ContentItem>().AsNoTracking().ToListAsync(cancellationToken))
        {
            if (_keptStories.Contains(row.Id))
            {
                MediaMentions.AddFrom(named, row.HeroMediaId, row.PayloadJson, row.BodyHtml, row.PublishOptionsJson);
            }
        }

        foreach (var snapshot in _wordingBefore.Values)
        {
            MediaMentions.AddFrom(named, null, snapshot);
        }

        foreach (var row in await Rows<Outlet>().AsNoTracking().ToListAsync(cancellationToken))
        {
            MediaMentions.AddFrom(named, row.LogoMediaId, row.SkinOverridesJson);
        }

        foreach (var row in await Rows<PortalConfig>().AsNoTracking().ToListAsync(cancellationToken))
        {
            MediaMentions.AddFrom(named, row.LogoMediaId, row.SkinOverridesJson, row.ModulesJson);
        }

        foreach (var row in await Rows<PortalResource>().AsNoTracking().ToListAsync(cancellationToken))
        {
            MediaMentions.AddFrom(named, row.MediaAssetId, row.BodyHtml);
        }

        foreach (var row in await Rows<InjectItemPost>().AsNoTracking().ToListAsync(cancellationToken))
        {
            MediaMentions.AddFrom(named, null, [.. row.Media.Select(media => media.MediaId)]);
        }

        MediaMentions.Add(named, _exercise.BrandLogoMediaId);

        // The poster frame of every video that stays.
        MediaMentions.Add(
            named,
            [.. uploaded.Where(asset => asset.UploadedByAccountId is null || named.Contains(asset.Id)).Select(asset => asset.PosterMediaAssetId)]);
        return uploaded.Where(asset => asset.UploadedByAccountId is not null && !named.Contains(asset.Id)).Select(asset => asset.Id).ToList();
    }

    private async Task ResetRunSheetAsync(DateTimeOffset now, CancellationToken cancellationToken)
    {
        // Removed ones too, so that none is left pointing at a post that is gone.
        var items = await Rows<InjectItem>().ToListAsync(cancellationToken);
        var posts = (await Rows<InjectItemPost>().ToListAsync(cancellationToken)).ToLookup(post => post.InjectItemId);
        foreach (var item in items)
        {
            foreach (var post in posts[item.Id])
            {
                if (post.ReplyToPostId is { } target && !_keptPosts.Contains(target))
                {
                    post.ReplyToPostId = null;
                    item.Notes = RunSheetRestart.WithNote(item.Notes, RunSheetRestart.LostReplyAfterResetNote);
                }

                RunSheetRestart.ToPending(post);
            }

            RunSheetRestart.ToPending(item, now);

            // Not back to 1 as in a copy: a run sheet open in another window must see a newer item, not an older one.
            item.Version++;
        }
    }

    private async Task ResetStoriesAsync(CancellationToken cancellationToken)
    {
        await Rows<ContentItemMedia>().Where(row => !_keptStories.Contains(row.ContentItemId)).ExecuteDeleteAsync(cancellationToken);
        await Rows<ContentItem>().Where(story => !_keptStories.Contains(story.Id)).ExecuteDeleteAsync(cancellationToken);

        var onRunSheet = await RunSheetStoriesAsync(cancellationToken);
        foreach (var story in await Rows<ContentItem>().ToListAsync(cancellationToken))
        {
            if (_wordingBefore.TryGetValue(story.Id, out var before))
            {
                await RestoreWordingAsync(story, before, cancellationToken);
            }

            PreparedStories.Restore(story, onRunSheet.Contains(story.Id), _openingUntil);
            story.PairedPostId = story.PairedPostId is { } paired && _keptPosts.Contains(paired) ? paired : null;
            story.Version++;
        }
    }

    /// <summary>Puts back the fields a correction overwrote (<c>ContentPublishService.AddRevisionAsync</c> writes the snapshot).</summary>
    private async Task RestoreWordingAsync(ContentItem story, string snapshotJson, CancellationToken cancellationToken)
    {
        if (JsonNode.Parse(snapshotJson) is not JsonObject snapshot || Text("headline") is not { } headline)
        {
            return;
        }

        story.Headline = headline;
        story.Dek = Text("dek");
        story.Kicker = Text("kicker");
        story.Category = Text("category");
        story.BylineName = Text("bylineName");
        story.BylinePersonaId = Id(snapshot["bylinePersonaId"]);
        story.BodyHtml = Text("bodyHtml") ?? string.Empty;
        story.HeroMediaId = Id(snapshot["heroMediaId"]);
        story.PayloadJson = snapshot["payload"]?.ToJsonString() ?? story.PayloadJson;
        story.Background = snapshot["background"]?.GetValue<bool>() ?? false;
        story.FeaturedRank = snapshot["featuredRank"]?.GetValue<int>();

        await Rows<ContentItemMedia>().Where(row => row.ContentItemId == story.Id).ExecuteDeleteAsync(cancellationToken);
        var media = snapshot["media"] as JsonArray ?? [];
        _db.ContentItemMedia.AddRange(media.OfType<JsonObject>().Select((row, order) => new ContentItemMedia
        {
            Id = Guid.NewGuid(),
            ExerciseId = story.ExerciseId,
            ContentItemId = story.Id,
            MediaAssetId = Id(row["mediaId"]) ?? Guid.Empty,
            Role = row["role"]?.GetValue<string>() ?? string.Empty,
            SortOrder = order,
            Alt = row["alt"]?.GetValue<string>(),
        }));

        string? Text(string name) => snapshot[name]?.GetValue<string>();
        static Guid? Id(JsonNode? node) => Guid.TryParse(node?.GetValue<string>(), out var id) ? id : null;
    }

    private async Task ResetPostsAsync(CancellationToken cancellationToken)
    {
        await ExerciseRowSet.DeleteInBatchesAsync(Rows<PostMediaItem>().Where(row => !_keptPosts.Contains(row.PostId)), cancellationToken);

        // Replies before what they answer, so that a batch never leaves one pointing at nothing.
        var all = Rows<Post>();
        var gone = all.Where(post => !_keptPosts.Contains(post.Id));
        await ExerciseRowSet.DeleteInBatchesAsync(
            gone.Where(post => !all.Any(reply => reply.ParentPostId == post.Id)), cancellationToken);
        if (_openingUntil is { } until)
        {
            await all.Where(post => post.PinnedForAllAt >= until).ExecuteUpdateAsync(
                set => set.SetProperty(post => post.PinnedForAllAt, (DateTimeOffset?)null)
                    .SetProperty(post => post.PinnedForAllByHumanId, (string?)null),
                cancellationToken);
        }

        await Rows<Post>().ExecuteUpdateAsync(
            set => set
                .SetProperty(post => post.RumorRef, (Guid?)null)
                .SetProperty(post => post.EditCount, 0)
                .SetProperty(post => post.LastEditedAt, (DateTimeOffset?)null)
                .SetProperty(post => post.LastEditedScenarioTime, (DateTimeOffset?)null),
            cancellationToken);
        await Rows<Post>().Where(post => post.MutationOf != null && !_keptPosts.Contains(post.MutationOf.Value))
            .ExecuteUpdateAsync(set => set.SetProperty(post => post.MutationOf, (Guid?)null), cancellationToken);
    }
}

/// <summary>When an exercise's current run began, which separates prepared stories from those of the run.</summary>
internal static class ExerciseRunStart
{
    /// <summary>The telemetry event a reset leaves behind.</summary>
    internal const string ResetEventType = "exercise.reset";

    /// <summary>
    /// The first go-live, or, after a reset, the first one since. <c>null</c> when there is none: everything is preparation.
    /// </summary>
    internal static async Task<DateTimeOffset?> ReadAsync(PulseDbContext db, Exercise exercise, CancellationToken cancellationToken)
    {
        var reset = await ReadResetAsync(db, exercise, cancellationToken);
        return reset is null
            ? exercise.FirstLiveAt
            : (await ReadMovesAsync(db, exercise, reset, ExerciseLifecycleStates.Live, cancellationToken)).Cast<DateTimeOffset?>().FirstOrDefault();
    }

    /// <summary>The last move to staged since a reset, or ever. <c>null</c> when there is none.</summary>
    internal static async Task<DateTimeOffset?> ReadStagedAsync(PulseDbContext db, Exercise exercise, CancellationToken cancellationToken) =>
        (await ReadMovesAsync(
            db, exercise, await ReadResetAsync(db, exercise, cancellationToken), ExerciseLifecycleStates.Staged, cancellationToken))
        .Cast<DateTimeOffset?>().LastOrDefault();

    // From the organization's audit trail: it outlives the reset, and no client can write to it.
    // org-scope-exempt(TenantChecked): the caller resolved this exercise inside its own organization.
    private static Task<DateTimeOffset?> ReadResetAsync(PulseDbContext db, Exercise exercise, CancellationToken cancellationToken) =>
        db.OrgAuditEvents.IgnoreQueryFilters().AsNoTracking()
            .Where(row => row.ExerciseId == exercise.Id && row.Kind == ExerciseManagementService.ResetAuditKind)
            .OrderByDescending(row => row.OccurredAt)
            .Select(row => (DateTimeOffset?)row.OccurredAt)
            .FirstOrDefaultAsync(cancellationToken);

    private static async Task<List<DateTimeOffset>> ReadMovesAsync(
        PulseDbContext db, Exercise exercise, DateTimeOffset? since, string target, CancellationToken cancellationToken)
    {
        // org-scope-exempt(TenantChecked): the caller resolved this exercise inside its own organization.
        var moves = await db.TelemetryEvents.IgnoreQueryFilters().AsNoTracking()
            .Where(row => row.ExerciseId == exercise.Id && row.EventType == ExerciseLifecycleService.TransitionedEventType)
            .Where(row => since == null || row.WallClockTime >= since)
            .OrderBy(row => row.WallClockTime)
            .Select(row => new { row.WallClockTime, row.Payload })
            .ToListAsync(cancellationToken);
        return moves.Where(move => LeadsTo(move.Payload, target)).Select(move => move.WallClockTime).ToList();
    }

    /// <summary>Whether something from <paramref name="wallClock"/> is preparation.</summary>
    internal static bool IsBefore(DateTimeOffset? runStart, DateTimeOffset wallClock) => runStart is not { } start || wallClock < start;

    private static bool LeadsTo(string? payload, string target)
    {
        if (string.IsNullOrEmpty(payload))
        {
            return false;
        }

        using var document = JsonDocument.Parse(payload);
        return document.RootElement.TryGetProperty("to", out var to) && to.GetString() == target;
    }
}
