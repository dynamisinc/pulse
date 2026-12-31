namespace Pulse.WebApi.Features.ExerciseLifecycleAdmin;

using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Injects;

/// <summary>Puts a run-sheet item back to waiting: the one rule a copy (#76) and a reset (#580) share.</summary>
internal static class RunSheetRestart
{
    /// <summary>Added to an item whose reply target a copy left behind.</summary>
    internal const string LostReplyNote = "Copied: this answered a post from the earlier run. It is now a new post.";

    /// <summary>Added to an item whose reply target a reset removed.</summary>
    internal const string LostReplyAfterResetNote = "Reset: this answered a post from the earlier run. It is now a new post.";

    internal static void ToPending(InjectItemPost post)
    {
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
    }

    internal static void ToPending(InjectItem item, DateTimeOffset now)
    {
        item.Status = InjectStatuses.Pending;
        item.UpdatedAt = now;
        item.FiredByHumanId = null;
        item.FiredScenarioTime = null;
        item.DriverHumanId = null;
        item.ReleasedAt = null;
        item.ShiftSeconds = 0;
        item.LastPublishedAt = null;
        item.Error = null;
    }

    internal static string WithNote(string? notes, string note)
    {
        if (string.IsNullOrEmpty(notes) || notes.Contains(note, StringComparison.Ordinal))
        {
            return string.IsNullOrEmpty(notes) ? note : notes;
        }

        // Never cut what the planner wrote: a full note keeps its text, and the summary still counts the reply.
        var combined = $"{notes} {note}";
        return combined.Length <= InjectItemValidator.MaxNotesLength ? combined : notes;
    }
}

/// <summary>Puts a prepared story back to how it stood before the run: shared by a copy (#76) and a reset (#580).</summary>
internal static class PreparedStories
{
    /// <summary>Published before the start is opening content, and stays on the page.</summary>
    internal static bool IsOpening(ContentItem story, bool onRunSheet, DateTimeOffset? runStart) =>
        !onRunSheet && story.Status == ChannelVocabulary.StatusPublished
        && story.PublishedWallClock is { } published && ExerciseRunStart.IsBefore(runStart, published);

    /// <summary>Keeps opening content on the page. Anything else goes back to waiting.</summary>
    internal static void Restore(ContentItem story, bool onRunSheet, DateTimeOffset? runStart)
    {
        if (!IsOpening(story, onRunSheet, runStart))
        {
            story.Status = !onRunSheet && story.ScheduledScenarioTime is not null
                ? ChannelVocabulary.StatusScheduled
                : ChannelVocabulary.StatusDraft;
            story.PublishedScenarioTime = null;
            story.PublishedWallClock = null;
        }

        // Its revisions, alert and publishing inject belong to the earlier run.
        story.InjectId = null;
        story.AlertId = null;
        story.RetractedScenarioTime = null;
        story.UpdatedScenarioTime = null;
        story.LastError = null;
        story.RevisionCount = 0;
    }
}

/// <summary>Collects the media ids that rows name, in a column or anywhere inside stored JSON or HTML.</summary>
internal static partial class MediaMentions
{
    internal static void Add(HashSet<Guid> named, params Guid?[] ids) => named.UnionWith(ids.OfType<Guid>());

    internal static void AddFrom(HashSet<Guid> named, Guid? id, params string?[] texts)
    {
        Add(named, id);
        named.UnionWith(texts.OfType<string>().SelectMany(text => GuidRegex().Matches(text)).Select(match => Guid.Parse(match.Value)));
    }

    [GeneratedRegex(
        "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}", RegexOptions.CultureInvariant)]
    internal static partial Regex GuidRegex();
}
