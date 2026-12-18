namespace Pulse.WebApi.Data.Entities;

/// <summary>
/// A named, reusable set of an organization's persona templates (persona-management 02, #54; COR-021), e.g. "Mid-size US
/// city baseline". It lives in the organization library beside <see cref="PersonaTemplate"/>, and a planner seeds an
/// exercise with it in one action.
/// </summary>
/// <remarks>
/// <para>
/// <b>Org-scoped, like the templates it groups (COR-010).</b> <see cref="IOrganizationScoped"/>: the
/// <see cref="PulseDbContext"/> applies the central tenant filter on <see cref="OrganizationId"/>, and the write guard
/// refuses an empty one. It is NOT <see cref="IExerciseScoped"/>: a cast is shared across every run of its organization,
/// and seeding copies its templates into exercise-scoped <see cref="Persona"/> rows. Nothing here is participant-visible.
/// </para>
/// <para>
/// <b>Names.</b> Unique per organization, case-insensitively (the model-wide CI collation), archived casts included:
/// <c>IX_PersonaCasts_OrganizationId_Name</c>.
/// </para>
/// </remarks>
public sealed class PersonaCast : IOrganizationScoped
{
    /// <summary>The longest stored <see cref="Name"/>.</summary>
    public const int MaxNameLength = 80;

    /// <summary>The longest stored <see cref="Description"/>.</summary>
    public const int MaxDescriptionLength = 500;

    /// <summary>The most templates a cast may hold.</summary>
    public const int MaxMembers = 200;

    /// <summary>Primary key.</summary>
    public Guid Id { get; set; }

    /// <summary>The owning customer tenant (server-stamped from the resolved session, never a body).</summary>
    public Guid OrganizationId { get; set; }

    /// <summary>The cast name (sanitized, 1 to <see cref="MaxNameLength"/> characters).</summary>
    public required string Name { get; set; }

    /// <summary>An optional description (sanitized, at most <see cref="MaxDescriptionLength"/> characters).</summary>
    public string? Description { get; set; }

    /// <summary>When the cast was archived (soft, restorable, XC-010), or <c>null</c> while it is active.</summary>
    public DateTimeOffset? ArchivedAt { get; set; }

    /// <summary>When the cast was created (server wall clock; staff-world only).</summary>
    public DateTimeOffset CreatedAt { get; set; }

    /// <summary>When the cast or its membership last changed (server wall clock; staff-world only).</summary>
    public DateTimeOffset UpdatedAt { get; set; }

    /// <summary>
    /// The staff user who created the cast, or <c>null</c>. A LOGICAL reference with no foreign key (a staff user can be
    /// deleted and the library outlives that). Never projected onto any DTO.
    /// </summary>
    public Guid? CreatedByStaffUserId { get; set; }

    /// <summary>The cast's templates, in their <see cref="PersonaCastMember.Order"/>.</summary>
    public List<PersonaCastMember> Members { get; set; } = [];
}
