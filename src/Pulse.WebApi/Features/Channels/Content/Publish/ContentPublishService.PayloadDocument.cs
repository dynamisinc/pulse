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
    /// The non-fatal note (a <see cref="ContentPublishResult.SideEffectWarnings"/> entry) when a write's <c>media</c> names a
    /// document that is neither its payload document nor one that has ever been a row on the item, so the funnel dropped it.
    /// </summary>
    public const string PayloadDocumentIgnoredMediaMessage =
        "The media list named a PDF that payload.document does not; this kind's PDF comes only from payload.document, so it was not attached.";

    private static readonly IReadOnlyDictionary<Guid, string> NoKinds = new Dictionary<Guid, string>();

    /// <summary>
    /// For a kind that <see cref="IContentKindDescriptor.DerivesPayloadDocument"/>: the write's media with every
    /// <c>document</c> entry dropped and the payload's document (if any) appended as the one <c>attachment</c> row.
    /// </summary>
    /// <remarks>
    /// <para>
    /// <b>Isolation (COR-001).</b> The document id is resolved through the context's central exercise query filter (the
    /// guarantee) and only as a <see cref="MediaKinds.Document"/> asset; the explicit <c>ExerciseId</c> predicate restates the
    /// filter as belt-and-braces (on its own it is redundant, so no test can separate it from the filter). An id that is
    /// unknown, in another exercise or not a document is a 400 (<see cref="MediaNotFoundMessage"/>, the one message that
    /// confirms nothing) and never a row. The kind's own payload validation normally refuses such an id first.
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
    /// <b>Dropped media.</b> A <c>document</c> entry in the write's <c>media</c> is dropped silently when it is the payload's
    /// document or has ever been a row on the item, soft-deleted rows included (a staff editor round-tripping the item: the
    /// console keeps the media it loaded across saves, so after a swap or detach its next save still sends the old row); any
    /// other is dropped with <see cref="PayloadDocumentIgnoredMediaMessage"/> as a side-effect warning on the result.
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
        IReadOnlyDictionary<Guid, string> mediaKinds,
        ContentCaller caller,
        ContentItem? existing,
        Guid exerciseId,
        IReadOnlySet<Guid>? attachedMedia,
        List<string> errors,
        CancellationToken cancellationToken)
    {
        // The payload is the single source of this kind's document rows: drop any document the write's media list sends
        // (a staff editor round-trips the item's media, derived row included). Kinds come from ResolveMediaAsync's read.
        bool IsDocument(PreparedMedia item) =>
            mediaKinds.TryGetValue(item.AssetId, out var kind) && string.Equals(kind, MediaKinds.Document, StringComparison.Ordinal);
        var others = media.Any(IsDocument) ? [.. media.Where(item => !IsDocument(item))] : media;
        var payloadDocumentId = descriptor.PayloadDocumentMediaId(payload);
        var errorsBefore = errors.Count;
        var derived = await AttachPayloadDocumentAsync(
            descriptor, payloadDocumentId, others, caller, existing, exerciseId, attachedMedia, errors, cancellationToken);

        // Only a write that goes ahead carries the note (a refused one must not leave it for a later change in this scope).
        if (errors.Count == errorsBefore)
        {
            await NoteIgnoredDocumentsAsync(
                [.. media.Where(IsDocument).Select(item => item.AssetId).Where(id => id != payloadDocumentId)], existing, cancellationToken);
        }

        return derived;
    }

    /// <summary><paramref name="others"/> plus the payload document's attachment row, under the rules in the remarks above.</summary>
    private async Task<IReadOnlyList<PreparedMedia>> AttachPayloadDocumentAsync(
        IContentKindDescriptor descriptor,
        Guid? payloadDocumentId,
        IReadOnlyList<PreparedMedia> others,
        ContentCaller caller,
        ContentItem? existing,
        Guid exerciseId,
        IReadOnlySet<Guid>? attachedMedia,
        List<string> errors,
        CancellationToken cancellationToken)
    {
        if (payloadDocumentId is not { } documentId)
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
    /// Adds <see cref="PayloadDocumentIgnoredMediaMessage"/> when a dropped document has never been a row on the item (a
    /// round-tripped row, current or soft-deleted by an earlier swap or detach, is expected and silent). Never fails the write.
    /// </summary>
    /// <remarks>
    /// The soft-deleted rows are read through
    /// <see cref="Pulse.WebApi.Data.PulseDbContext.IncludingSoftDeleted{TEntity}"/>, which keeps the fail-closed exercise
    /// predicate; only the row's asset id leaves the query, and only to decide the note.
    /// </remarks>
    private async Task NoteIgnoredDocumentsAsync(IReadOnlyList<Guid> dropped, ContentItem? existing, CancellationToken cancellationToken)
    {
        if (dropped.Count == 0 || _notes is null)
        {
            return;
        }

        var known = existing is null
            ? []
            : await _db.IncludingSoftDeleted<ContentItemMedia>()
                .AsNoTracking()
                .Where(row => row.ContentItemId == existing.Id && dropped.Contains(row.MediaAssetId))
                .Select(row => row.MediaAssetId)
                .Distinct()
                .ToListAsync(cancellationToken);
        if (dropped.Any(id => !known.Contains(id)))
        {
            _notes.Add(PayloadDocumentIgnoredMediaMessage);
        }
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
