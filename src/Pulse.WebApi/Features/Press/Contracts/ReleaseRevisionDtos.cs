namespace Pulse.WebApi.Features.Press.Contracts;

using System.Text.Json.Serialization;
using Pulse.WebApi.Features.Channels.Contracts;

// Press-room story 11 (#747) author wire shapes for a release's visible revisions. Participant world, AUTHOR-only: served
// only to the humans who may release as the release's org (IReleaseOrgResolver), never on a public read (the public sees
// FC-3's ContentRevisionDto marker, without a reviser). Mirrors src/frontend/src/features/press/contract/types.ts, pinned by
// contract/pressWireContract.json.
//
// XC-002: no acting human id, origin, staff identity or wall clock. The reviser is an in-fiction display name (the same
// rule as ReleaseAuthorDto.lastEditedBy), or null when the reviser has no participant account (a staff member or controller).

/// <summary>
/// One visible revision (<c>update</c> / <c>correction</c>) of a release in <see cref="ReleaseAuthorDto.Revisions"/>: FC-3's
/// <see cref="ContentRevisionDto"/> fields plus who revised it.
/// </summary>
public sealed record ReleaseRevisionDto
{
    /// <summary>The revision number (1-based, per item; edits count too, so visible numbers can skip).</summary>
    [JsonPropertyName("number")]
    public required int Number { get; init; }

    /// <summary>The revision kind: <c>update</c> or <c>correction</c> (<see cref="ChannelVocabulary.ParticipantRevisionKinds"/>).</summary>
    [JsonPropertyName("kind")]
    public required string Kind { get; init; }

    /// <summary>The scenario-time instant of the revision (ISO-8601 with offset, COR-053).</summary>
    [JsonPropertyName("scenarioTime")]
    public required string ScenarioTime { get; init; }

    /// <summary>The reviser's note, or null.</summary>
    [JsonPropertyName("note")]
    public string? Note { get; init; }

    /// <summary>
    /// Who made the revision: the participant account's display name, or null when the reviser has no participant account in
    /// this exercise (a staff member or controller). Never an id.
    /// </summary>
    [JsonPropertyName("revisedBy")]
    public ReleaseLastEditedByDto? RevisedBy { get; init; }
}

/// <summary>
/// <c>GET /api/press/releases/{id}/revisions/{number}</c> (story 11): one earlier version of a release, read from the snapshot
/// revision <see cref="Number"/> stored. The sheet fields (<see cref="Headline"/>, <see cref="BodyHtml"/>,
/// <see cref="Contact"/>, <see cref="Document"/>) are the wording revision <see cref="Number"/> REPLACED, so the visible
/// revisions' versions together are every earlier published version. <see cref="ScenarioTime"/>, <see cref="Note"/> and
/// <see cref="RevisedBy"/> describe revision <see cref="Number"/> itself (when it replaced that wording, why, and by whom).
/// </summary>
public sealed record ReleaseRevisionVersionDto
{
    /// <summary>The revision number (as in <see cref="ReleaseAuthorDto.Revisions"/>).</summary>
    [JsonPropertyName("number")]
    public required int Number { get; init; }

    /// <summary>The revision kind: <c>update</c> or <c>correction</c>.</summary>
    [JsonPropertyName("kind")]
    public required string Kind { get; init; }

    /// <summary>The scenario-time instant of the revision (ISO-8601 with offset, COR-053).</summary>
    [JsonPropertyName("scenarioTime")]
    public required string ScenarioTime { get; init; }

    /// <summary>The reviser's note, or null.</summary>
    [JsonPropertyName("note")]
    public string? Note { get; init; }

    /// <summary>Who made the revision (display name), or null for a reviser with no participant account (staff).</summary>
    [JsonPropertyName("revisedBy")]
    public ReleaseLastEditedByDto? RevisedBy { get; init; }

    /// <summary>The headline as it was before the revision.</summary>
    [JsonPropertyName("headline")]
    public required string Headline { get; init; }

    /// <summary>The body as it was before the revision, sanitized on read with the release's <c>rich-tables</c> profile.</summary>
    [JsonPropertyName("bodyHtml")]
    public required string BodyHtml { get; init; }

    /// <summary>The press contact as it was before the revision, or null.</summary>
    [JsonPropertyName("contact")]
    public ReleaseContactDto? Contact { get; init; }

    /// <summary>The attached PDF's metadata as it was before the revision, or null.</summary>
    [JsonPropertyName("document")]
    public ReleaseDocumentDto? Document { get; init; }
}
