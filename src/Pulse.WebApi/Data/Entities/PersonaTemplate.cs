namespace Pulse.WebApi.Data.Entities;

/// <summary>
/// A reusable persona authoring-library record, SHARED across many exercise runs (XC-005) — the telemetry
/// schema's note that persona templates are shared across runs, "never a reusable template id". Because it
/// is not owned by any single run it is deliberately NOT <see cref="IExerciseScoped"/>. Instantiating a
/// template into a run's <see cref="Persona"/> cast (COR-021) is a later content-authoring story; this row
/// is just the library asset.
/// </summary>
/// <remarks>
/// <para>
/// <b>Org-scoped as of exercise-isolation/11 (COR-010) — this closes story 11's "gap 2".</b> "Shared across
/// runs" was only ever meant to be shared across <i>one customer's</i> runs. With no tenant tier, an
/// unfiltered library table meant one customer's authored templates would be visible to every other
/// customer the moment a second one existed — a latent cross-CUSTOMER leak. This entity therefore
/// implements <see cref="IOrganizationScoped"/>: the <see cref="PulseDbContext"/> applies a central
/// read-side global query filter on <see cref="OrganizationId"/>, and the write-guard refuses an empty one.
/// </para>
/// <para>
/// <b>XC-005 is preserved exactly, one tier in.</b> The filter is on the ORGANIZATION, not the exercise, so
/// a template remains fully shared across every exercise run of its owning organization — which is the
/// reuse XC-005 exists to allow. Nothing about cross-EXERCISE sharing changed; only cross-CUSTOMER sharing
/// was removed. Do not "fix" this by adding an <c>ExerciseId</c>: binding a library asset to a single run
/// would break the very reuse it exists for.
/// </para>
/// </remarks>
public sealed class PersonaTemplate : IOrganizationScoped
{
    /// <summary>Primary key. Stable across runs — a run's <see cref="Persona"/> may point back at it.</summary>
    public Guid Id { get; set; }

    /// <summary>
    /// The owning customer tenant (COR-010). Non-nullable and centrally filtered
    /// (<see cref="IOrganizationScoped"/>): a template is shared across ALL of this organization's exercise
    /// runs and visible to NO other organization. Server-stamped from the resolved tenant, never a client body.
    /// </summary>
    public Guid OrganizationId { get; set; }

    /// <summary>Display name of the templated character.</summary>
    public required string DisplayName { get; set; }

    /// <summary>
    /// Social handle of the templated character, stored without a leading <c>@</c> (persona-management 01, #53; the
    /// persona handle rule). Unique PER ORGANIZATION and case-insensitively, archived templates included — enforced by
    /// <c>IX_PersonaTemplates_OrganizationId_Handle</c> (migration <c>PersonaTemplatesAndArchive</c>) under the
    /// model-wide <c>SQL_Latin1_General_CP1_CI_AS</c> collation. Two organizations may each hold the same handle.
    /// </summary>
    public required string Handle { get; set; }

    /// <summary>
    /// The frontend <c>PersonaKind</c> (<c>human</c> / <c>org</c>), DERIVED from <see cref="PersonaType"/> by the
    /// persona type table on every write (never authored directly). Copied onto a persona created from the template.
    /// </summary>
    public string Kind { get; set; } = DefaultKind;

    /// <summary>The frontend <c>PersonaType</c> union value (COR-020's archetype). Staff-world authoring data only.</summary>
    public string PersonaType { get; set; } = Persona.DefaultPersonaType;

    /// <summary>The SOC-052 verified mark a persona created from this template starts with (a plain flag).</summary>
    public bool Verified { get; set; }

    /// <summary>The SOC-054 audience band (<c>nano</c> … <c>mega</c>).</summary>
    public string AudienceBand { get; set; } = Persona.DefaultAudienceBand;

    /// <summary>
    /// Optional profile bio (≤ <see cref="Persona.MaxBioLength"/>). Every writer sanitizes it with
    /// <c>PostSanitizer.Sanitize</c> (NFR-004) before assigning it here.
    /// </summary>
    public string? Bio { get; set; }

    /// <summary>
    /// The voice / personality notes (COR-020): required, non-blank, ≤ <see cref="MaxVoiceNotesLength"/>. The engine
    /// (E8) and the controller's ghost-writing read the persona's own copy, which is snapshotted from here at create
    /// time. Sanitized on every write (NFR-004). Staff-world only: never on a participant DTO.
    /// </summary>
    public string VoiceNotes { get; set; } = DefaultVoiceNotes;

    /// <summary>Optional backstory (≤ <see cref="MaxBackstoryLength"/>). Sanitized on every write. Staff-world only.</summary>
    public string? Backstory { get; set; }

    /// <summary>When the template was archived (soft, restorable, XC-010), or <c>null</c> while it is active.</summary>
    public DateTimeOffset? ArchivedAt { get; set; }

    /// <summary>When the template was created (server wall clock; staff-world only, never participant-visible).</summary>
    public DateTimeOffset CreatedAt { get; set; }

    /// <summary>When the template last changed (server wall clock; staff-world only).</summary>
    public DateTimeOffset UpdatedAt { get; set; }

    /// <summary>
    /// The staff user who created the template, or <c>null</c> (rows that predate the column). A LOGICAL reference with
    /// no foreign key: a staff user can be deleted and the library must outlive that. Never projected onto any DTO.
    /// </summary>
    public Guid? CreatedByStaffUserId { get; set; }

    /// <summary>
    /// The template's avatar from the bundled avatar library (persona-management 05, #57): an item id
    /// <c>{personaType}/{slug}</c>, or <c>null</c>. At most one of this and <see cref="AvatarOrganizationMediaId"/> is set
    /// (<c>CK_PersonaTemplates_OneAvatarSource</c>). A logical reference: a drop-in file removed later leaves the id in
    /// place, and a persona created from the template then simply starts without an avatar.
    /// </summary>
    public string? AvatarLibraryId { get; set; }

    /// <summary>
    /// The template's uploaded avatar: an <see cref="OrganizationMediaAsset"/> of the same organization, or <c>null</c>
    /// (#57). A real foreign key with Restrict (no delete path, XC-010).
    /// </summary>
    public Guid? AvatarOrganizationMediaId { get; set; }

    /// <summary>The longest stored <see cref="AvatarLibraryId"/>.</summary>
    public const int MaxAvatarLibraryIdLength = 128;

    /// <summary>The maximum stored <see cref="VoiceNotes"/> length.</summary>
    public const int MaxVoiceNotesLength = 4000;

    /// <summary>The maximum stored <see cref="Backstory"/> length.</summary>
    public const int MaxBackstoryLength = 4000;

    /// <summary>The kind a row carries when none was derived (also the SQL column default for pre-existing rows).</summary>
    public const string DefaultKind = "human";

    /// <summary>
    /// The voice notes a row carries when none was authored — the SQL column default that makes the rows that predate
    /// the column valid (the field is otherwise required and non-blank).
    /// </summary>
    public const string DefaultVoiceNotes = "(none yet)";
}
