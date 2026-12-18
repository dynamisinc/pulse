namespace Pulse.WebApi.Data.Entities;

/// <summary>
/// One template in a <see cref="PersonaCast"/> (persona-management 02, #54). Composite key
/// (<see cref="CastId"/>, <see cref="PersonaTemplateId"/>), so a template belongs to a cast at most once.
/// </summary>
/// <remarks>
/// <para>
/// <b>Deliberately not <see cref="IOrganizationScoped"/>, and why that is safe.</b> The row carries no organization of its
/// own: it is only ever reached THROUGH its cast, whose read runs under the central tenant filter with the organization
/// restated, and every template it names is checked to belong to the cast's organization before the row is written. It
/// holds two ids and an order, nothing participant-visible.
/// </para>
/// <para>
/// <b>Deletes.</b> Restrict from both the cast and the template (the house rule, XC-010: casts and templates are only
/// ever archived, never deleted). A membership replace deletes the rows it drops explicitly.
/// </para>
/// </remarks>
public sealed class PersonaCastMember
{
    /// <summary>The cast.</summary>
    public Guid CastId { get; set; }

    /// <summary>The template (a <see cref="PersonaTemplate"/> of the cast's organization).</summary>
    public Guid PersonaTemplateId { get; set; }

    /// <summary>The member's position in the cast, from 0; the seed creates personas in this order.</summary>
    public int Order { get; set; }
}
