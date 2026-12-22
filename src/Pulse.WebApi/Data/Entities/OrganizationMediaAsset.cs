namespace Pulse.WebApi.Data.Entities;

/// <summary>
/// An image owned by an ORGANIZATION rather than an exercise (persona-management 05, #57): today only a persona
/// template's uploaded avatar. Organization-scoped (<see cref="IOrganizationScoped"/>), so the central tenant filter
/// confines every read to the caller's own organization and the write guard refuses an empty
/// <see cref="OrganizationId"/>.
/// </summary>
/// <remarks>
/// <para>
/// <b>Why not a <see cref="MediaAsset"/>.</b> An exercise media row belongs to exactly one exercise (COR-001); a
/// template is shared across every exercise of its organization (XC-005), so its avatar cannot live in any one
/// exercise's media. When a persona is created from the template, the bytes are COPIED into that exercise's media, so
/// participant surfaces only ever read ordinary exercise media.
/// </para>
/// <para>
/// <b>Staff world only.</b> No participant surface reads this table. Its blob sits under
/// <c>org/{OrganizationId:D}/templates/</c> and is signed only by <c>IOrganizationMediaUrlSigner</c>, which refuses a
/// blob outside the caller's organization. No delete (XC-010).
/// </para>
/// </remarks>
public sealed class OrganizationMediaAsset : IOrganizationScoped
{
    /// <summary>The longest stored <see cref="Kind"/>.</summary>
    public const int MaxKindLength = 16;

    /// <summary>The longest stored <see cref="ContentType"/>.</summary>
    public const int MaxContentTypeLength = 64;

    /// <summary>The longest stored <see cref="BlobName"/>.</summary>
    public const int MaxBlobNameLength = 256;

    /// <summary>The longest stored <see cref="OriginalFileName"/>.</summary>
    public const int MaxOriginalFileNameLength = 255;

    /// <summary>Primary key (server-generated; also the blob name's file part).</summary>
    public Guid Id { get; set; }

    /// <summary>The owning organization, from the server-resolved caller (never a request value).</summary>
    public Guid OrganizationId { get; set; }

    /// <summary>The media kind: <c>image</c> only.</summary>
    public required string Kind { get; set; }

    /// <summary>The SNIFFED canonical MIME type (png / jpeg / gif / webp).</summary>
    public required string ContentType { get; set; }

    /// <summary>The private blob: <c>org/{OrganizationId:D}/templates/{Id:N}.{ext}</c>. Globally unique.</summary>
    public required string BlobName { get; set; }

    /// <summary>The stored size in bytes.</summary>
    public long Bytes { get; set; }

    /// <summary>The sanitized original file name (staff-only; never used for typing).</summary>
    public required string OriginalFileName { get; set; }

    /// <summary>
    /// The uploading staff user. A LOGICAL reference with no foreign key (staff users can be deleted; the image outlives
    /// them). Never projected onto any DTO.
    /// </summary>
    public Guid UploadedByStaffUserId { get; set; }

    /// <summary>When the image was stored (server wall clock; staff-world only).</summary>
    public DateTimeOffset CreatedAt { get; set; }
}
