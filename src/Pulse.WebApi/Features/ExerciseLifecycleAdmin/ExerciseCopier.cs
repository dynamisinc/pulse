namespace Pulse.WebApi.Features.ExerciseLifecycleAdmin;

using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Injects;
using Pulse.WebApi.Features.Media;

/// <summary>What a copy brought over, and what it could not.</summary>
/// <param name="Personas">Accounts of the simulated cast.</param>
/// <param name="Posts">Opening posts.</param>
/// <param name="Stories">News, press and weather items.</param>
/// <param name="RunSheetItems">Run-sheet items, all waiting to be fired.</param>
/// <param name="RunSheetItemsLeftOut">Items that needed something that is not copied (a participant's own account, a deleted story).</param>
/// <param name="RepliesToFix">Run-sheet posts that answered a post from the earlier run, now ordinary posts.</param>
/// <param name="FilesMissing">Pictures and files that storage no longer had.</param>
public sealed record ExerciseCopySummary(
    int Personas,
    int Posts,
    int Stories,
    int RunSheetItems,
    int RunSheetItemsLeftOut,
    int RepliesToFix,
    int FilesMissing);

/// <summary>
/// Copies the prepared part of one exercise into a new one (exercise-build-golive/06, #76; ADMIN-IDENTITY-MODEL §5.5):
/// cast, opening content, run sheet, channels, settings and files, never people's accounts or what happened during a run.
/// </summary>
/// <remarks>
/// Rows are read untracked, given new ids and added as new rows, so a column added later is copied without anyone listing
/// it here. <see cref="CopiedTypes"/> and <see cref="LeftBehindTypes"/> name every exercise table; a test fails when a new
/// table is in neither.
/// </remarks>
internal sealed partial class ExerciseCopier
{
    /// <summary>The tables a copy reads.</summary>
    internal static readonly IReadOnlySet<Type> CopiedTypes = new HashSet<Type>
    {
        typeof(Persona), typeof(MediaAsset), typeof(Post), typeof(PostMediaItem), typeof(Follow), typeof(NoisePost),
        typeof(Outlet), typeof(ContentItem), typeof(ContentItemMedia), typeof(WeatherZone),
        typeof(PortalConfig), typeof(PortalResource), typeof(PressApprovalSettings),
        typeof(InjectItem), typeof(InjectItemPost), typeof(ExerciseScenario), typeof(Enrollment),
    };

    /// <summary>The tables a copy leaves: participants, ways to sign in, links to other systems, and records of a run.</summary>
    internal static readonly IReadOnlySet<Type> LeftBehindTypes = new HashSet<Type>
    {
        typeof(Account), typeof(ParticipantLink), typeof(ExerciseGroupLink), typeof(ExerciseDayWord), typeof(SharedCredential),
        typeof(Session), typeof(CadenceSignOnCode), typeof(CadenceLinkKey),
        typeof(PostReaction), typeof(PostEdit), typeof(ContentItemRevision), typeof(PressReleaseEvent), typeof(ChannelAlert),
        typeof(DmConversation), typeof(DmMessage), typeof(DmReadState), typeof(EvaluatorNote),
        typeof(EngineReviewItemEntity), typeof(EngineSafetyState), typeof(ExerciseRuntimeState), typeof(InjectQueueState),
        typeof(TelemetryEvent), typeof(OrgAuditEvent),
    };

    /// <summary>Added to a run-sheet item whose reply target was not copied.</summary>
    internal const string LostReplyNote = "Copied: this answered a post from the earlier run. It is now a new post.";

    private readonly PulseDbContext _db;
    private readonly IMediaStore? _store;
    private readonly IMediaBlobReader? _reader;
    private readonly Exercise _source;
    private readonly Exercise _target;
    private readonly DateTimeOffset _now;
    private readonly Dictionary<Guid, Guid> _ids = [];
    private readonly List<string> _savedBlobs = [];
    private int _filesMissing;

    internal ExerciseCopier(
        PulseDbContext db, IMediaStore? store, IMediaBlobReader? reader, Exercise source, Exercise target, DateTimeOffset now)
    {
        _db = db;
        _store = store;
        _reader = reader;
        _source = source;
        _target = target;
        _now = now;
    }

    /// <summary>Stages every copied row on the context and saves the files. The caller saves the rows.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>What was copied.</returns>
    internal async Task<ExerciseCopySummary> CopyAsync(CancellationToken cancellationToken)
    {
        var personas = await ReadPersonasAsync(cancellationToken);
        Assign(personas, persona => persona.Id);

        var posts = await ReadOpeningPostsAsync(cancellationToken);
        Assign(posts, post => post.Id);
        var postMedia = (await Rows<PostMediaItem>().ToListAsync(cancellationToken)).Where(row => IsCopied(row.PostId)).ToList();

        var outlets = await Rows<Outlet>().Where(row => row.DeletedAt == null).ToListAsync(cancellationToken);
        Assign(outlets, outlet => outlet.Id);
        var (items, itemPosts, leftOut) = await ReadRunSheetAsync(cancellationToken);
        Assign(items, item => item.Id);
        Assign(itemPosts, post => post.Id);

        var stories = await ReadStoriesAsync(items, cancellationToken);
        Assign(stories, story => story.Id);
        var storyMedia = (await Rows<ContentItemMedia>().Where(row => row.DeletedAt == null).ToListAsync(cancellationToken))
            .Where(row => IsCopied(row.ContentItemId)).ToList();

        var portal = await Rows<PortalConfig>().ToListAsync(cancellationToken);
        var resources = await Rows<PortalResource>().Where(row => row.DeletedAt == null).ToListAsync(cancellationToken);

        // Read as text too: a story's body or payload can name a picture that no column points at.
        var named = new HashSet<Guid>();
        foreach (var persona in personas)
        {
            Name(named, persona.AvatarMediaId, persona.BannerMediaId);
        }

        postMedia.ForEach(row => Name(named, row.MediaAssetId, row.PosterMediaAssetId));
        storyMedia.ForEach(row => Name(named, row.MediaAssetId));
        outlets.ForEach(row => NameIn(named, row.LogoMediaId, row.SkinOverridesJson));
        portal.ForEach(row => NameIn(named, row.LogoMediaId, row.SkinOverridesJson, row.ModulesJson));
        resources.ForEach(row => NameIn(named, row.MediaAssetId, row.BodyHtml));
        stories.ForEach(row => NameIn(named, row.HeroMediaId, row.PayloadJson, row.BodyHtml, row.PublishOptionsJson));
        itemPosts.ForEach(row => NameIn(named, null, [.. row.Media.Select(media => media.MediaId)]));
        await CopyFilesAsync(named, cancellationToken);

        AddPersonas(personas);
        AddPosts(posts, postMedia);
        AddChannels(outlets, stories, storyMedia, portal, resources);
        var repliesToFix = await AddRunSheetAsync(items, itemPosts, cancellationToken);
        await AddRestAsync(cancellationToken);

        return new ExerciseCopySummary(
            personas.Count, posts.Count, stories.Count, items.Count, leftOut, repliesToFix, _filesMissing);
    }

    /// <summary>Removes the files this copy saved, after its rows were refused.</summary>
    /// <returns>A task.</returns>
    internal async Task DiscardFilesAsync()
    {
        foreach (var blob in _savedBlobs)
        {
            await _store!.DeleteAsync(blob, CancellationToken.None);
        }
    }

    /// <summary>Puts the new id in place of every copied id found in a text (stored JSON or HTML).</summary>
    /// <param name="text">The stored text.</param>
    /// <returns>The text with the copy's own ids.</returns>
    private string? Remap(string? text) => text is null
        ? null
        : GuidRegex().Replace(text, match => _ids.TryGetValue(Guid.Parse(match.Value), out var id) ? id.ToString() : match.Value);

    private Guid? Remap(Guid? id) => id is { } value && _ids.TryGetValue(value, out var copy) ? copy : null;

    private bool IsCopied(Guid id) => _ids.ContainsKey(id);

    private void Assign<T>(IEnumerable<T> rows, Func<T, Guid> id)
    {
        foreach (var row in rows)
        {
            _ids[id(row)] = Guid.NewGuid();
        }
    }

    private static void Name(HashSet<Guid> named, params Guid?[] ids) => named.UnionWith(ids.OfType<Guid>());

    private static void NameIn(HashSet<Guid> named, Guid? id, params string?[] texts)
    {
        Name(named, id);
        named.UnionWith(texts.OfType<string>().SelectMany(text => GuidRegex().Matches(text)).Select(match => Guid.Parse(match.Value)));
    }

    // org-scope-exempt(TenantChecked): the source was resolved inside the caller's own organization, and at org scope there
    // is no exercise for the central filter to use. Soft-deleted rows are left out by each caller.
    private IQueryable<TEntity> Rows<TEntity>()
        where TEntity : class, IExerciseScoped =>
        _db.Set<TEntity>().IgnoreQueryFilters().AsNoTracking().Where(row => row.ExerciseId == _source.Id);

    /// <summary>Everyone in the cast except the accounts made for real participants, which carry their names.</summary>
    private async Task<List<Persona>> ReadPersonasAsync(CancellationToken cancellationToken)
    {
        var participantsOwn = await Rows<Account>()
            .Where(account => account.CitizenPersonaId != null)
            .Select(account => account.CitizenPersonaId!.Value)
            .ToListAsync(cancellationToken);
        return await Rows<Persona>().Where(persona => !participantsOwn.Contains(persona.Id)).ToListAsync(cancellationToken);
    }

    /// <summary>Posts written while building, each only when everything it answers is also one.</summary>
    private async Task<List<Post>> ReadOpeningPostsAsync(CancellationToken cancellationToken)
    {
        var waiting = (await Rows<Post>().Where(post => post.IsSetupContent && post.DeletedAt == null).ToListAsync(cancellationToken))
            .Where(post => IsCopied(post.AuthorPersonaId))
            .ToList();
        var taken = new List<Post>();
        var ids = new HashSet<Guid>();
        while (true)
        {
            var next = waiting.Where(post => post.ParentPostId is not { } parent || ids.Contains(parent)).ToList();
            if (next.Count == 0)
            {
                return taken;
            }

            taken.AddRange(next);
            ids.UnionWith(next.Select(post => post.Id));
            waiting.RemoveAll(next.Contains);
        }
    }

    private async Task<(List<InjectItem> Items, List<InjectItemPost> Posts, int LeftOut)> ReadRunSheetAsync(
        CancellationToken cancellationToken)
    {
        var all = await Rows<InjectItem>().Where(item => item.DeletedAt == null).ToListAsync(cancellationToken);
        var posts = (await Rows<InjectItemPost>().Where(post => post.DeletedAt == null).ToListAsync(cancellationToken))
            .ToLookup(post => post.InjectItemId);
        var liveStories = (await Rows<ContentItem>()
                .Where(story => story.DeletedAt == null)
                .Select(story => new { story.Id, story.OutletId })
                .ToListAsync(cancellationToken))
            .Where(story => IsCopied(story.OutletId))
            .Select(story => story.Id)
            .ToHashSet();

        // An item is copied whole or not at all: half a burst would read as the full one.
        var items = all.Where(item => item.ContentItemId is { } story
            ? liveStories.Contains(story)
            : posts[item.Id].Any() && posts[item.Id].All(post => IsCopied(post.PersonaId))).ToList();
        return (items, items.SelectMany(item => posts[item.Id]).ToList(), all.Count - items.Count);
    }

    /// <summary>
    /// What staff prepared: written before the exercise first went live (or in Build), plus every story the run sheet
    /// publishes. Nothing a participant wrote, and nothing taken back unless the run sheet needs it.
    /// </summary>
    private async Task<List<ContentItem>> ReadStoriesAsync(List<InjectItem> items, CancellationToken cancellationToken)
    {
        var onRunSheet = items.Select(item => item.ContentItemId).OfType<Guid>().ToHashSet();
        return (await Rows<ContentItem>().Where(story => story.DeletedAt == null).ToListAsync(cancellationToken))
            .Where(story => IsCopied(story.OutletId))
            .Where(story => onRunSheet.Contains(story.Id)
                || (IsPrepared(story.CreatedWallClock)
                    && story.Origin == ChannelVocabulary.OriginController
                    && story.Status != ChannelVocabulary.StatusRetracted))
            .Select(story => AsPrepared(story, onRunSheet.Contains(story.Id)))
            .ToList();
    }

    private bool IsPrepared(DateTimeOffset wallClock) => _source.FirstLiveAt is not { } live || wallClock < live;

    private ContentItem AsPrepared(ContentItem story, bool onRunSheet)
    {
        // Published before the start is opening content, and stays on the page. Anything else goes back to waiting.
        if (!onRunSheet && story.PublishedWallClock is { } published && IsPrepared(published)
            && story.Status == ChannelVocabulary.StatusPublished)
        {
            return story;
        }

        story.Status = !onRunSheet && story.ScheduledScenarioTime is not null
            ? ChannelVocabulary.StatusScheduled
            : ChannelVocabulary.StatusDraft;
        story.PublishedScenarioTime = null;
        story.PublishedWallClock = null;
        return story;
    }

    private async Task CopyFilesAsync(HashSet<Guid> named, CancellationToken cancellationToken)
    {
        var assets = await Rows<MediaAsset>().ToListAsync(cancellationToken);

        // The library is what staff uploaded. A participant's file comes only when something copied shows it.
        var uploaders = assets.Select(asset => Guid.TryParse(asset.UploadedByHumanId, out var id) ? id : Guid.Empty).Distinct().ToList();
        var staff = (await _db.StaffUsers.AsNoTracking()
                .InOrganization(_source.OrganizationId)
                .Where(user => uploaders.Contains(user.Id))
                .Select(user => user.Id)
                .ToListAsync(cancellationToken))
            .Select(id => id.ToString())
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var wanted = assets.Where(asset => named.Contains(asset.Id) || staff.Contains(asset.UploadedByHumanId)).ToList();
        var posters = wanted.Select(asset => asset.PosterMediaAssetId).OfType<Guid>().ToHashSet();
        wanted = wanted.Union(assets.Where(asset => posters.Contains(asset.Id))).ToList();

        foreach (var asset in wanted)
        {
            var id = Guid.NewGuid();
            if (await CopyFileAsync(asset, id, cancellationToken) is not { } blobName)
            {
                _filesMissing++;
                continue;
            }

            _ids[asset.Id] = id;
            asset.BlobName = blobName;
        }

        foreach (var asset in wanted.Where(asset => IsCopied(asset.Id)))
        {
            asset.Id = _ids[asset.Id];
            asset.ExerciseId = _target.Id;
            asset.PosterMediaAssetId = Remap(asset.PosterMediaAssetId);
            asset.UploadedByAccountId = null;
            asset.CreatedWallClock = _now;
            _db.MediaAssets.Add(asset);
        }
    }

    private async Task<string?> CopyFileAsync(MediaAsset asset, Guid newId, CancellationToken cancellationToken)
    {
        if (_store is not { IsConfigured: true } || _reader is null)
        {
            return null;
        }

        await using var content = await _reader.OpenReadAsync(asset.BlobName, cancellationToken);
        if (content is null)
        {
            return null;
        }

        var blobName = MediaBlobNames.Build(_target.Id, newId, System.IO.Path.GetExtension(asset.BlobName).TrimStart('.'));
        await _store.SaveAsync(blobName, asset.ContentType, content, Math.Max(asset.Bytes, 1), cancellationToken);
        _savedBlobs.Add(blobName);
        return blobName;
    }

    private void AddPersonas(List<Persona> personas)
    {
        foreach (var persona in personas)
        {
            persona.Id = _ids[persona.Id];
            persona.ExerciseId = _target.Id;
            persona.AvatarMediaId = Remap(persona.AvatarMediaId);
            persona.BannerMediaId = Remap(persona.BannerMediaId);
            persona.ImitatesPersonaId = Remap(persona.ImitatesPersonaId);
            _db.Personas.Add(persona);
        }
    }

    private void AddPosts(List<Post> posts, List<PostMediaItem> media)
    {
        foreach (var post in posts)
        {
            post.Id = _ids[post.Id];
            post.ExerciseId = _target.Id;
            post.AuthorPersonaId = _ids[post.AuthorPersonaId];
            post.ParentPostId = Remap(post.ParentPostId);
            post.RumorRef = null;
            post.MutationOf = Remap(post.MutationOf);
            post.CreatedWallClock = _now;

            // The edit history is not copied, so the text stands as first written.
            post.EditCount = 0;
            post.LastEditedAt = null;
            post.LastEditedScenarioTime = null;
            post.Body = Remap(post.Body)!;
            _db.Posts.Add(post);
        }

        foreach (var row in media.Where(row => IsCopied(row.MediaAssetId)))
        {
            row.Id = Guid.NewGuid();
            row.ExerciseId = _target.Id;
            row.PostId = _ids[row.PostId];
            row.MediaAssetId = _ids[row.MediaAssetId];
            row.PosterMediaAssetId = Remap(row.PosterMediaAssetId);
            _db.PostMediaItems.Add(row);
        }
    }

    private void AddChannels(
        List<Outlet> outlets,
        List<ContentItem> stories,
        List<ContentItemMedia> storyMedia,
        List<PortalConfig> portal,
        List<PortalResource> resources)
    {
        foreach (var outlet in outlets)
        {
            outlet.Id = _ids[outlet.Id];
            outlet.ExerciseId = _target.Id;
            outlet.ParentOutletId = Remap(outlet.ParentOutletId);
            outlet.PairedPersonaId = Remap(outlet.PairedPersonaId);
            outlet.LogoMediaId = Remap(outlet.LogoMediaId);
            outlet.SkinOverridesJson = Remap(outlet.SkinOverridesJson);
            _db.Outlets.Add(outlet);
        }

        foreach (var story in stories)
        {
            story.Id = _ids[story.Id];
            story.ExerciseId = _target.Id;
            story.OutletId = _ids[story.OutletId];
            story.BylinePersonaId = Remap(story.BylinePersonaId);
            story.HeroMediaId = Remap(story.HeroMediaId);
            story.PairedPostId = Remap(story.PairedPostId);
            story.PayloadJson = Remap(story.PayloadJson)!;
            story.BodyHtml = Remap(story.BodyHtml)!;
            story.PublishOptionsJson = Remap(story.PublishOptionsJson);
            story.CreatedWallClock = _now;
            story.PublishedWallClock = story.PublishedWallClock is null ? null : _now;

            // Its revisions, alert and publishing inject belong to the earlier run.
            story.InjectId = null;
            story.AlertId = null;
            story.RetractedScenarioTime = null;
            story.UpdatedScenarioTime = null;
            story.LastError = null;
            story.RevisionCount = 0;
            story.Version = 1;
            _db.ContentItems.Add(story);
        }

        foreach (var row in storyMedia.Where(row => IsCopied(row.MediaAssetId)))
        {
            row.Id = Guid.NewGuid();
            row.ExerciseId = _target.Id;
            row.ContentItemId = _ids[row.ContentItemId];
            row.MediaAssetId = _ids[row.MediaAssetId];
            _db.ContentItemMedia.Add(row);
        }

        foreach (var row in portal)
        {
            row.Id = Guid.NewGuid();
            row.ExerciseId = _target.Id;
            row.LogoMediaId = Remap(row.LogoMediaId);
            row.ModulesJson = Remap(row.ModulesJson)!;
            row.SkinOverridesJson = Remap(row.SkinOverridesJson);
            _db.PortalConfigs.Add(row);
        }

        foreach (var row in resources)
        {
            row.Id = Guid.NewGuid();
            row.ExerciseId = _target.Id;
            row.MediaAssetId = Remap(row.MediaAssetId);
            row.BodyHtml = Remap(row.BodyHtml);
            _db.PortalResources.Add(row);
        }
    }

    private async Task<int> AddRunSheetAsync(List<InjectItem> items, List<InjectItemPost> posts, CancellationToken cancellationToken)
    {
        var team = await Rows<Enrollment>().Active().Where(row => row.PersonId != null)
            .Select(row => row.PersonId!.Value).ToListAsync(cancellationToken);
        var byItem = posts.ToLookup(post => post.InjectItemId);
        var repliesToFix = 0;
        foreach (var item in items)
        {
            foreach (var post in byItem[item.Id].ToList())
            {
                if (post.ReplyToPostId is { } target && !IsCopied(target)
                    || post.ReplyToInjectPostId is { } scripted && !IsCopied(scripted))
                {
                    repliesToFix++;
                    item.Notes = WithNote(item.Notes);
                }

                post.Id = _ids[post.Id];
                post.ExerciseId = _target.Id;
                post.InjectItemId = _ids[item.Id];
                post.PersonaId = _ids[post.PersonaId];
                post.ReplyToPostId = Remap(post.ReplyToPostId);
                post.ReplyToInjectPostId = Remap(post.ReplyToInjectPostId);
                post.Media = post.Media
                    .Where(media => Guid.TryParse(media.MediaId, out var id) && IsCopied(id))
                    .Select(media => new InjectMediaRef { MediaId = Remap(media.MediaId)!, Alt = media.Alt })
                    .ToList();
                post.Status = InjectPostStatuses.Pending;
                post.ClaimedAt = null;
                post.ClaimEventId = null;
                post.ClaimAction = null;
                post.ClaimActorId = null;
                post.FiredPostId = null;
                post.FiredScenarioTime = null;
                post.FiredWallClock = null;
                post.FiredByHumanId = null;
                post.Error = null;
                _db.InjectItemPosts.Add(post);
            }

            item.Id = _ids[item.Id];
            item.ExerciseId = _target.Id;
            item.ContentItemId = Remap(item.ContentItemId);
            item.AssigneeId = item.AssigneeId is { } assignee && team.Contains(assignee) ? assignee : null;
            item.Status = InjectStatuses.Pending;
            item.Version = 1;
            item.CreatedAt = _now;
            item.UpdatedAt = _now;
            item.FiredByHumanId = null;
            item.FiredScenarioTime = null;
            item.DriverHumanId = null;
            item.ReleasedAt = null;
            item.ShiftSeconds = 0;
            item.LastPublishedAt = null;
            item.Error = null;
            _db.InjectItems.Add(item);
        }

        return repliesToFix;
    }

    private static string WithNote(string? notes)
    {
        if (notes is null || notes.Contains(LostReplyNote, StringComparison.Ordinal))
        {
            return notes ?? LostReplyNote;
        }

        // Never cut what the planner wrote: a full note keeps its text, and the summary still counts the reply.
        var combined = $"{notes} {LostReplyNote}";
        return combined.Length <= InjectItemValidator.MaxNotesLength ? combined : notes;
    }

    private async Task AddRestAsync(CancellationToken cancellationToken)
    {
        foreach (var edge in (await Rows<Follow>().Where(row => row.IsSetupContent).ToListAsync(cancellationToken))
            .Where(row => IsCopied(row.FollowerPersonaId) && IsCopied(row.FolloweePersonaId)))
        {
            edge.Id = Guid.NewGuid();
            edge.ExerciseId = _target.Id;
            edge.FollowerPersonaId = _ids[edge.FollowerPersonaId];
            edge.FolloweePersonaId = _ids[edge.FolloweePersonaId];
            edge.CreatedWallClock = _now;
            _db.Follows.Add(edge);
        }

        foreach (var noise in (await Rows<NoisePost>().ToListAsync(cancellationToken)).Where(row => IsCopied(row.PersonaId)))
        {
            noise.Id = Guid.NewGuid();
            noise.ExerciseId = _target.Id;
            noise.PersonaId = _ids[noise.PersonaId];
            noise.PostedCount = 0;
            noise.LastPostedWallClock = null;
            noise.CreatedWallClock = _now;
            _db.NoisePosts.Add(noise);
        }

        foreach (var zone in await Rows<WeatherZone>().Where(row => row.DeletedAt == null).ToListAsync(cancellationToken))
        {
            zone.Id = Guid.NewGuid();
            zone.ExerciseId = _target.Id;
            _db.WeatherZones.Add(zone);
        }

        foreach (var approval in await Rows<PressApprovalSettings>().Where(row => row.DeletedAt == null).ToListAsync(cancellationToken))
        {
            approval.Id = Guid.NewGuid();
            approval.ExerciseId = _target.Id;
            approval.DefaultApproverPersonaId = Remap(approval.DefaultApproverPersonaId);
            approval.OrgOverridesJson = Remap(approval.OrgOverridesJson)!;
            _db.PressApprovalSettings.Add(approval);
        }

        foreach (var scenario in await Rows<ExerciseScenario>().ToListAsync(cancellationToken))
        {
            scenario.ExerciseId = _target.Id;
            scenario.StorylineId = Guid.NewGuid();
            scenario.StorylineStateJson = null;
            _db.ExerciseScenarios.Add(scenario);
        }

        foreach (var enrollment in await Rows<Enrollment>().Active()
            .Where(row => row.Role != EnrollmentRoles.Participant && row.Role != EnrollmentRoles.Pio)
            .ToListAsync(cancellationToken))
        {
            enrollment.Id = Guid.NewGuid();
            enrollment.ExerciseId = _target.Id;
            enrollment.CreatedAt = _now;
            _db.Enrollments.Add(enrollment);
        }
    }

    [GeneratedRegex(
        "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}", RegexOptions.CultureInvariant)]
    private static partial Regex GuidRegex();
}
