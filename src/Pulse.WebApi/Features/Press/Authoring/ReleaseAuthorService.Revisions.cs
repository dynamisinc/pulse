namespace Pulse.WebApi.Features.Press.Authoring;

using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Kind;

/// <summary>
/// Press-room story 11 (#747): an earlier version of a release, for the author's "Previous versions" list. Read from the
/// <c>ContentItemRevision</c> snapshot the funnel stored; never writes.
/// </summary>
public sealed partial class ReleaseAuthorService
{
    /// <summary>
    /// <c>GET /api/press/releases/{id}/revisions/{number}</c>: the wording VISIBLE revision <paramref name="number"/>
    /// (<c>update</c> / <c>correction</c>) replaced, with when, why and by whom it was revised.
    /// </summary>
    /// <param name="humanId">The session's acting human.</param>
    /// <param name="id">The release id.</param>
    /// <param name="number">The revision number (as in <see cref="ReleaseAuthorDto.Revisions"/>).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The earlier version, or the one 404.</returns>
    /// <remarks>
    /// <para>
    /// <b>Who.</b> The release is resolved by <see cref="ResolveReleaseAsync"/>, the author view's rule: a participant-origin
    /// release in the resolved exercise, of an org <see cref="IReleaseOrgResolver"/> lets the human release as. Anything else
    /// (unknown, other exercise, other org, staff or inject release) is the one bare 404, and so is a revision that is not
    /// on this release, is soft-deleted, or is not visible (an <c>edit</c> draft save or a staff <c>silent_rewrite</c>: its
    /// snapshot would show what a quiet rewrite changed).
    /// </para>
    /// <para>
    /// <b>XC-002.</b> Field by field from the snapshot: the headline, the body (sanitized again here with the release's
    /// <c>rich-tables</c> profile, the funnel's profile for the stored body), the contact and the document metadata. Never the
    /// snapshot's staff fields (background, featured rank, byline persona) and never the revision's wall clock or acting
    /// human: the reviser is a display name, or null for a reviser with no participant account (staff).
    /// </para>
    /// </remarks>
    public async Task<ReleaseAuthorResult<ReleaseRevisionVersionDto>> GetRevisionAsync(
        string humanId, Guid id, int number, CancellationToken cancellationToken = default)
    {
        if (Scope() is not { } exerciseId || string.IsNullOrWhiteSpace(humanId))
        {
            return ReleaseAuthorResult.Refused<ReleaseRevisionVersionDto>(ReleaseAuthorOutcome.Unauthorized);
        }

        if (number < 1 || await ResolveReleaseAsync(humanId, id, cancellationToken) is not { } release)
        {
            return ReleaseAuthorResult.Refused<ReleaseRevisionVersionDto>(ReleaseAuthorOutcome.NotFound);
        }

        var revision = await _dbContext.ContentItemRevisions
            .AsNoTracking()
            .Where(candidate => candidate.ContentItemId == release.Item.Id
                && candidate.ExerciseId == exerciseId
                && candidate.Number == number
                && candidate.Visible)
            .Select(candidate => new
            {
                candidate.Number,
                candidate.Kind,
                candidate.Note,
                candidate.ScenarioTime,
                candidate.ActingHumanId,
                candidate.SnapshotJson,
            })
            .FirstOrDefaultAsync(cancellationToken);
        if (revision is null
            || !ChannelVocabulary.ParticipantRevisionKinds.Contains(revision.Kind)
            || ReleasePayloadReader.TryParseObject(revision.SnapshotJson) is not { } snapshot)
        {
            return ReleaseAuthorResult.Refused<ReleaseRevisionVersionDto>(ReleaseAuthorOutcome.NotFound);
        }

        var payload = snapshot["payload"] is JsonObject stored ? ReleasePayloadReader.Read(stored, fromStore: true, []) : null;
        var author = payload is null ? null : ReleasePayloadReader.ToAuthor(payload);
        var names = await DisplayNamesAsync([revision.ActingHumanId], cancellationToken);

        return ReleaseAuthorResult.Ok(new ReleaseRevisionVersionDto
        {
            Number = revision.Number,
            Kind = revision.Kind,
            ScenarioTime = ContentProjector.Iso(revision.ScenarioTime),
            Note = revision.Note,
            RevisedBy = names.TryGetValue(revision.ActingHumanId, out var name) ? new ReleaseLastEditedByDto { DisplayName = name } : null,
            Headline = SnapshotString(snapshot, "headline"),
            BodyHtml = _profiles.Sanitize(ISanitizerProfileRegistry.RichTables, SnapshotString(snapshot, "bodyHtml")),
            Contact = author?.Contact,
            Document = author?.Document,
        });
    }

    /// <summary>A string member of a stored snapshot, or empty when it is missing or not a string.</summary>
    private static string SnapshotString(JsonObject snapshot, string key) =>
        snapshot[key] is { } node && node.GetValueKind() == JsonValueKind.String ? node.GetValue<string>() : string.Empty;
}
