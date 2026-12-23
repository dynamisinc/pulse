namespace Pulse.WebApi.Features.Channels.Content.Publish;

using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Media;

// The payload-derived document attachment (press defect D-15-1; Tom's sign-off 2026-12-23: the funnel derives the release
// attachment row from payload.document, for every writer).
public sealed partial class ContentPublishService
{
    /// <summary>
    /// The 400 when a write would carry its payload document's <c>attachment</c> row past <see cref="MaxMediaPerItem"/>:
    /// the document takes one of the item's slots.
    /// </summary>
    public static readonly string PayloadDocumentMediaLimitMessage =
        $"With a PDF attached, an item can carry at most {MaxMediaPerItem - 1} images or other media. Remove one, or the PDF.";

    /// <summary>
    /// For a kind that <see cref="IContentKindDescriptor.DerivesPayloadDocument"/>: the write's media with every
    /// <c>document</c> entry dropped and the payload's document (if any) appended as the one <c>attachment</c> row.
    /// </summary>
    /// <remarks>
    /// <para>
    /// <b>Isolation (COR-001).</b> The document id is resolved with an explicit <c>ExerciseId</c> predicate (on top of the
    /// central filter) and only as a <see cref="MediaKinds.Document"/> asset. An id that is unknown, in another exercise or
    /// not a document is a 400 (<see cref="MediaNotFoundMessage"/>, the one message that confirms nothing) and never a row.
    /// The kind's own payload validation normally refuses such an id first; this is the funnel's own guard.
    /// </para>
    /// <para>
    /// <b>Writer rules (the media rules <see cref="ResolveMediaAsync"/> applies).</b> A staff, engine or inject caller may
    /// attach any document in the exercise. A PARTICIPANT's document becomes a row only when it is their own upload, or
    /// (with the opt-in <paramref name="attachedMedia"/>) already a row on the item. Otherwise the payload keeps it and no row
    /// is written: a participant can never turn someone else's upload into a downloadable row. (The press author service
    /// only lets a participant name their own upload or the release's current document, so this is the org-mate saving a
    /// release written before D-15-1.)
    /// </para>
    /// <para>
    /// <b>The slot cap.</b> The row takes one of <see cref="MaxMediaPerItem"/> slots: past it, the write is a 400
    /// (<see cref="PayloadDocumentMediaLimitMessage"/>), except for an item written before D-15-1 whose STORED payload already
    /// names this document with no row yet and every slot taken. That save keeps the document payload-only, as it was,
    /// rather than refuse an edit nobody made to the attachment. Such items heal on their next save with a free slot; there
    /// is no backfill (Tom, 2026-12-23).
    /// </para>
    /// </remarks>
    private async Task<IReadOnlyList<PreparedMedia>> DerivePayloadDocumentAsync(
        IContentKindDescriptor descriptor,
        JsonObject payload,
        IReadOnlyList<PreparedMedia> media,
        ContentCaller caller,
        ContentItem? existing,
        Guid exerciseId,
        IReadOnlySet<Guid>? attachedMedia,
        List<string> errors,
        CancellationToken cancellationToken)
    {
        // The payload is the single source of this kind's document rows: drop any document the write's media list sends
        // (a staff editor round-trips the item's media, derived row included).
        var others = media;
        if (media.Count > 0)
        {
            var ids = media.Select(item => item.AssetId).ToList();
            var documents = await _db.MediaAssets
                .AsNoTracking()
                .Where(asset => ids.Contains(asset.Id) && asset.ExerciseId == exerciseId && asset.Kind == MediaKinds.Document)
                .Select(asset => asset.Id)
                .ToListAsync(cancellationToken);
            others = [.. media.Where(item => !documents.Contains(item.AssetId))];
        }

        if (descriptor.PayloadDocumentMediaId(payload) is not { } documentId)
        {
            return others;
        }

        var document = await _db.MediaAssets
            .AsNoTracking()
            .Where(asset => asset.Id == documentId && asset.ExerciseId == exerciseId && asset.Kind == MediaKinds.Document)
            .Select(asset => new { asset.UploadedByHumanId })
            .FirstOrDefaultAsync(cancellationToken);
        if (document is null)
        {
            errors.Add(MediaNotFoundMessage);
            return others;
        }

        if (caller.Origin == ChannelVocabulary.OriginParticipant
            && !string.Equals(document.UploadedByHumanId, caller.ActingHumanId, StringComparison.Ordinal)
            && attachedMedia?.Contains(documentId) != true)
        {
            return others;
        }

        if (others.Count + 1 > MaxMediaPerItem)
        {
            if (await IsPayloadOnlyLegacyDocumentAsync(descriptor, existing, documentId, cancellationToken))
            {
                return others;
            }

            errors.Add(PayloadDocumentMediaLimitMessage);
            return others;
        }

        return [.. others, new PreparedMedia(documentId, ChannelVocabulary.MediaRoleAttachment, null)];
    }

    /// <summary>
    /// Whether <paramref name="existing"/> is an item written before D-15-1 that already names <paramref name="documentId"/>
    /// in its stored payload but carries no row for it.
    /// </summary>
    private async Task<bool> IsPayloadOnlyLegacyDocumentAsync(
        IContentKindDescriptor descriptor, ContentItem? existing, Guid documentId, CancellationToken cancellationToken)
    {
        if (existing is null)
        {
            return false;
        }

        JsonObject? stored;
        try
        {
            stored = JsonNode.Parse(existing.PayloadJson) as JsonObject;
        }
        catch (System.Text.Json.JsonException)
        {
            stored = null;
        }

        if (stored is null || descriptor.PayloadDocumentMediaId(stored) != documentId)
        {
            return false;
        }

        return !await _db.ContentItemMedia
            .AsNoTracking()
            .AnyAsync(row => row.ContentItemId == existing.Id && row.MediaAssetId == documentId, cancellationToken);
    }
}
