namespace Pulse.WebApi.Data.Entities;

/// <summary>
/// An exercise's press approval routing (press-room story 06, #742; PRS-021, D4-007 sign-off #1): the exercise switch, the
/// default approver, self-approval, and per-org overrides. At most one live row per exercise; no row means approval is off
/// (PRS-016). Migration M2 (<c>Channels_M2_PressApproval</c>).
/// </summary>
/// <remarks>
/// <see cref="IExerciseScoped"/> and <see cref="ISoftDeletable"/> (behind the central filter). Staff-world only: no participant
/// DTO reads it except as the derived <c>ReleaseOrgDto.approvalRequired</c> boolean. <see cref="Version"/> is the
/// concurrency token and counts the saves ("changes are versioned").
/// </remarks>
public sealed class PressApprovalSettings : IExerciseScoped, ISoftDeletable
{
    /// <summary>Bound of <see cref="DefaultApproverRole"/>.</summary>
    public const int MaxRoleLength = 32;

    /// <summary>Primary key.</summary>
    public Guid Id { get; set; }

    /// <summary>The owning exercise run (COR-001). Non-nullable; the write-guard rejects <see cref="Guid.Empty"/>.</summary>
    public Guid ExerciseId { get; set; }

    /// <summary>The exercise switch: releases need approval unless an org override says otherwise.</summary>
    public bool Enabled { get; set; }

    /// <summary>The default approver: a participant-world enrollment role, or null.</summary>
    public string? DefaultApproverRole { get; set; }

    /// <summary>The default approver: a persona (humans playing it approve), or null.</summary>
    public Guid? DefaultApproverPersonaId { get; set; }

    /// <summary>Whether an author who is the ONLY routed approver may approve their own release.</summary>
    public bool AllowSelfApproval { get; set; }

    /// <summary>
    /// The per-org overrides, <c>[{ orgPersonaId, required, approverRole, approverPersonaId }]</c>. Opaque JSON, read and
    /// validated only by the settings service.
    /// </summary>
    public string OrgOverridesJson { get; set; } = "[]";

    /// <summary>The save count and concurrency token (1 after the first save).</summary>
    public int Version { get; set; }

    /// <summary>When the row was created (server wall clock; staff-only).</summary>
    public DateTimeOffset CreatedWallClock { get; set; }

    /// <summary>When the row last changed (server wall clock; staff-only).</summary>
    public DateTimeOffset UpdatedWallClock { get; set; }

    /// <summary>The staff user who last changed it (a logical reference; staff-only).</summary>
    public Guid? UpdatedByStaffUserId { get; set; }

    /// <inheritdoc />
    public DateTimeOffset? DeletedAt { get; set; }
}
