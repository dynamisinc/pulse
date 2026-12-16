namespace Pulse.WebApi.Features.Weather.Timeline;

using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Read;

/// <summary>
/// The bridge from staff timeline rows to story 03's pure rules (<see cref="WeatherSiteResolver"/>), so the timeline and the
/// helper resolve state and supersession EXACTLY as the Weather Desk site does (decisions D-03-1..11), never a second copy.
/// </summary>
/// <remarks>
/// Story 03 resolves over PUBLISHED, in-time candidates only. The timeline also lists drafts, scheduled, retracted and
/// ahead-of-clock items, so each listed product carries whether it may act as a superseder: only a <c>published</c> item
/// whose publish instant is at or before scenario now (or any published item when now is unknown) may retire another, the
/// same rule the site applies (a retracted superseder un-supersedes, one published after now supersedes nothing yet), and
/// only from an ENABLED weather outlet (the site reads only <c>outlet.Enabled &amp;&amp; outlet.ChannelId == weather</c>,
/// Gate 1 M-3). Any other item is listed with its supersession link blanked for the resolver only, so it is resolved but
/// retires nothing.
/// </remarks>
internal static class WeatherTimelineCandidates
{
    /// <summary>
    /// A detached item, its outlet and its participant projection, for the resolver. <c>Published</c> is the ordering instant
    /// story 03's <see cref="WeatherSiteResolver.NewestFirst"/> compares: the publish instant, else the scheduled one, else the
    /// creation instant (only a published item can ever be named as superseded, so the fallbacks only order).
    /// </summary>
    /// <param name="row">The row.</param>
    /// <param name="descriptors">The registered kinds (their <c>ProjectPayload</c>).</param>
    /// <param name="logger">Where a throwing projection is reported.</param>
    /// <returns>The candidate source.</returns>
    public static WeatherSiteCandidate Source(WeatherTimelineRow row, IEnumerable<IContentKindDescriptor> descriptors, ILogger logger)
    {
        ArgumentNullException.ThrowIfNull(row);
        var item = new ContentItem
        {
            Id = row.Id,
            ChannelId = row.ChannelId,
            Kind = row.Kind,
            OutletId = row.OutletId,
            Slug = row.Slug,
            Status = row.Status,
            Headline = row.Headline,
            PayloadJson = row.PayloadJson,
            ScheduledScenarioTime = row.Scheduled,
            PublishedScenarioTime = row.Published,
            CreatedScenarioTime = row.Created,
            CreatedWallClock = default,
            Origin = row.Origin,
            ActingHumanId = string.Empty,
            InjectId = row.InjectId,
            LastError = row.LastError,
        };
        var outlet = new Outlet
        {
            Id = row.OutletId,
            ChannelId = ChannelVocabulary.Weather,
            Slug = row.OutletSlug,
            Name = string.Empty,
            SkinKey = string.Empty,
            Enabled = row.OutletEnabled,
        };

        return new WeatherSiteCandidate(
            item,
            outlet,
            ContentPermalinks.Build(ChannelVocabulary.Weather, row.OutletSlug, row.Slug),
            row.Published ?? row.Scheduled ?? row.Created,
            ParticipantPayloadProjection.Project(descriptors, item, logger));
    }

    /// <summary>
    /// Whether the row may retire another product: published, at or before scenario now when now is known, and in an enabled
    /// weather outlet (the outlets the site reads).
    /// </summary>
    /// <param name="row">The row.</param>
    /// <param name="now">The scenario now, or null.</param>
    /// <returns>True when it is a supersession candidate.</returns>
    public static bool CanSupersede(WeatherTimelineRow row, DateTimeOffset? now)
    {
        ArgumentNullException.ThrowIfNull(row);
        return row.Status == ChannelVocabulary.StatusPublished
            && row.OutletEnabled
            && row.Published is { } published
            && (now is not { } at || published <= at);
    }

    /// <summary>
    /// Story 03's <see cref="WeatherSiteResolver.ResolveStates(IReadOnlyList{WeatherProductCandidate}, IReadOnlyList{WeatherProductCandidate}, DateTimeOffset?)"/>
    /// over products of which only some may supersede (see the class remarks). Returns one resolution per input, in input
    /// order, each carrying the ORIGINAL candidate.
    /// </summary>
    /// <param name="listed">The products to resolve, each with whether it may supersede.</param>
    /// <param name="supersedersOnly">Further eligible superseders that are not resolved themselves.</param>
    /// <param name="now">The scenario now, or null.</param>
    /// <returns>The resolutions.</returns>
    public static IReadOnlyList<WeatherResolvedProduct> Resolve(
        IReadOnlyList<(WeatherProductCandidate Candidate, bool CanSupersede)> listed,
        IReadOnlyList<WeatherProductCandidate> supersedersOnly,
        DateTimeOffset? now)
    {
        ArgumentNullException.ThrowIfNull(listed);
        ArgumentNullException.ThrowIfNull(supersedersOnly);

        var forResolver = listed
            .Select(entry => entry.CanSupersede
                ? entry.Candidate
                : entry.Candidate with { Product = entry.Candidate.Product with { SupersedesPermalink = null } })
            .ToList();
        var resolved = WeatherSiteResolver.ResolveStates(forResolver, supersedersOnly, now);
        return [.. resolved.Select((resolution, index) => resolution with { Candidate = listed[index].Candidate })];
    }
}

/// <summary>The staff columns of one weather item and its outlet slug: what the timeline and the helper read.</summary>
/// <param name="Id">The item id.</param>
/// <param name="ChannelId">The channel (always <c>weather</c> here).</param>
/// <param name="Kind">The kind.</param>
/// <param name="OutletId">The outlet.</param>
/// <param name="OutletSlug">The outlet's slug (for the permalink).</param>
/// <param name="Slug">The item slug.</param>
/// <param name="Status">The content status.</param>
/// <param name="Headline">The headline.</param>
/// <param name="PayloadJson">The stored payload.</param>
/// <param name="Scheduled">The scheduled scenario instant.</param>
/// <param name="Published">The (first) publish scenario instant.</param>
/// <param name="Created">The creation scenario instant.</param>
/// <param name="Origin">The item's origin.</param>
/// <param name="InjectId">The inject that published it, if any.</param>
/// <param name="LastError">The last scheduled-publish refusal.</param>
/// <param name="OutletEnabled">Whether the outlet is an enabled weather outlet (one the site reads).</param>
internal sealed record WeatherTimelineRow(
    Guid Id,
    string ChannelId,
    string Kind,
    Guid OutletId,
    string OutletSlug,
    string Slug,
    string Status,
    string Headline,
    string PayloadJson,
    DateTimeOffset? Scheduled,
    DateTimeOffset? Published,
    DateTimeOffset Created,
    string Origin,
    Guid? InjectId,
    string? LastError,
    bool OutletEnabled);
