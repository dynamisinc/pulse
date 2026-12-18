namespace Pulse.WebApi.Features.Social.PersonaCasts;

using System.Globalization;
using System.Text.Json.Serialization;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// One row of <c>GET /api/staff/persona-casts</c> (persona-management 02, #54). STAFF world, behind the library read gate.
/// Carries no organization id and no creator id.
/// </summary>
public sealed class PersonaCastSummaryDto
{
    /// <summary>The cast id.</summary>
    [JsonPropertyName("id")]
    public required string Id { get; init; }

    /// <summary>The cast name.</summary>
    [JsonPropertyName("name")]
    public required string Name { get; init; }

    /// <summary>The description, or the empty string when the cast has none (always written: the client reads a string).</summary>
    [JsonPropertyName("description")]
    public required string Description { get; init; }

    /// <summary>How many templates the cast holds (archived templates included).</summary>
    [JsonPropertyName("memberCount")]
    public required int MemberCount { get; init; }

    /// <summary><c>true</c> when the cast is archived (soft, restorable).</summary>
    [JsonPropertyName("archived")]
    public required bool Archived { get; init; }

    /// <summary>When the cast last changed (server wall clock, round-trip ISO-8601; staff-world only).</summary>
    [JsonPropertyName("updatedAt")]
    public required string UpdatedAt { get; init; }
}

/// <summary>
/// A cast with its ordered members (<c>GET /api/staff/persona-casts/{id}</c> and every write's answer, #54). STAFF world.
/// </summary>
public sealed class PersonaCastDto
{
    /// <summary>The cast id.</summary>
    [JsonPropertyName("id")]
    public required string Id { get; init; }

    /// <summary>The cast name.</summary>
    [JsonPropertyName("name")]
    public required string Name { get; init; }

    /// <summary>The description, or the empty string when the cast has none (always written: the client reads a string).</summary>
    [JsonPropertyName("description")]
    public required string Description { get; init; }

    /// <summary>How many templates the cast holds.</summary>
    [JsonPropertyName("memberCount")]
    public required int MemberCount { get; init; }

    /// <summary><c>true</c> when the cast is archived.</summary>
    [JsonPropertyName("archived")]
    public required bool Archived { get; init; }

    /// <summary>When the cast last changed (server wall clock, round-trip ISO-8601; staff-world only).</summary>
    [JsonPropertyName("updatedAt")]
    public required string UpdatedAt { get; init; }

    /// <summary>The member templates, in cast order.</summary>
    [JsonPropertyName("members")]
    public required IReadOnlyList<PersonaCastMemberDto> Members { get; init; }

    /// <summary>Projects a cast and its ordered member templates.</summary>
    /// <param name="cast">The cast row.</param>
    /// <param name="members">The member templates, already in cast order.</param>
    /// <returns>The staff wire shape.</returns>
    public static PersonaCastDto FromCast(PersonaCast cast, IReadOnlyList<PersonaTemplate> members)
    {
        ArgumentNullException.ThrowIfNull(cast);
        ArgumentNullException.ThrowIfNull(members);

        return new PersonaCastDto
        {
            Id = cast.Id.ToString(),
            Name = cast.Name,
            Description = cast.Description ?? string.Empty,
            MemberCount = members.Count,
            Archived = cast.ArchivedAt is not null,
            UpdatedAt = cast.UpdatedAt.ToString("O", CultureInfo.InvariantCulture),
            Members = [.. members.Select(PersonaCastMemberDto.FromTemplate)],
        };
    }
}

/// <summary>A member of a cast, as a template summary (#54).</summary>
public sealed class PersonaCastMemberDto
{
    /// <summary>The template id.</summary>
    [JsonPropertyName("id")]
    public required string Id { get; init; }

    /// <summary>The template's display name.</summary>
    [JsonPropertyName("displayName")]
    public required string DisplayName { get; init; }

    /// <summary>The template's handle, without a leading <c>@</c>.</summary>
    [JsonPropertyName("handle")]
    public required string Handle { get; init; }

    /// <summary>The template's <c>PersonaType</c>.</summary>
    [JsonPropertyName("personaType")]
    public required string PersonaType { get; init; }

    /// <summary>The template's SOC-054 audience band.</summary>
    [JsonPropertyName("audienceBand")]
    public required string AudienceBand { get; init; }

    /// <summary><c>true</c> when the template is archived (the seed skips it).</summary>
    [JsonPropertyName("archived")]
    public required bool Archived { get; init; }

    /// <summary>Projects a member template.</summary>
    /// <param name="template">The template row.</param>
    /// <returns>The summary.</returns>
    public static PersonaCastMemberDto FromTemplate(PersonaTemplate template)
    {
        ArgumentNullException.ThrowIfNull(template);

        return new PersonaCastMemberDto
        {
            Id = template.Id.ToString(),
            DisplayName = template.DisplayName,
            Handle = template.Handle,
            PersonaType = template.PersonaType,
            AudienceBand = template.AudienceBand,
            Archived = template.ArchivedAt is not null,
        };
    }
}

/// <summary>The answer of <c>POST /api/staff/personas/seed-cast</c> (#54).</summary>
public sealed class PersonaCastSeedResponseDto
{
    /// <summary>The personas created, in cast order.</summary>
    [JsonPropertyName("created")]
    public required IReadOnlyList<PersonaCastSeedCreatedDto> Created { get; init; }

    /// <summary>The templates skipped, in cast order, each with its reason in words.</summary>
    [JsonPropertyName("skipped")]
    public required IReadOnlyList<PersonaCastSeedSkippedDto> Skipped { get; init; }
}

/// <summary>A persona the seed created (#54).</summary>
public sealed class PersonaCastSeedCreatedDto
{
    /// <summary>The new persona's id.</summary>
    [JsonPropertyName("personaId")]
    public required string PersonaId { get; init; }

    /// <summary>Its handle, without a leading <c>@</c>.</summary>
    [JsonPropertyName("handle")]
    public required string Handle { get; init; }

    /// <summary>Its display name.</summary>
    [JsonPropertyName("displayName")]
    public required string DisplayName { get; init; }
}

/// <summary>A template the seed skipped (#54).</summary>
public sealed class PersonaCastSeedSkippedDto
{
    /// <summary>The template's id.</summary>
    [JsonPropertyName("templateId")]
    public required string TemplateId { get; init; }

    /// <summary>The template's handle, without a leading <c>@</c>.</summary>
    [JsonPropertyName("handle")]
    public required string Handle { get; init; }

    /// <summary>Why: <c>template archived</c> or <c>already in this exercise</c>.</summary>
    [JsonPropertyName("reason")]
    public required string Reason { get; init; }
}
