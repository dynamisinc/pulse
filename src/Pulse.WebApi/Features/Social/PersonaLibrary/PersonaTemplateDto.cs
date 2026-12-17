namespace Pulse.WebApi.Features.Social.PersonaLibrary;

using System.Globalization;
using System.Text.Json.Serialization;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// The STAFF wire shape of an org-library persona template (persona-management 01, #53) — the frontend's
/// <c>PersonaLibraryTemplate</c> (<c>features/personas/types.ts</c>), field for field. Served only behind the persona
/// library gates; there is no participant projection of a template at all (voice notes and backstory are staff-world
/// authoring data, XC-002). Carries no organization id and no creator id.
/// </summary>
public sealed class PersonaTemplateDto
{
    /// <summary>The template id.</summary>
    [JsonPropertyName("id")]
    public required string Id { get; init; }

    /// <summary>The display name.</summary>
    [JsonPropertyName("displayName")]
    public required string DisplayName { get; init; }

    /// <summary>The handle, without a leading <c>@</c>.</summary>
    [JsonPropertyName("handle")]
    public required string Handle { get; init; }

    /// <summary>The <c>PersonaKind</c>, derived from <see cref="PersonaType"/>.</summary>
    [JsonPropertyName("kind")]
    public required string Kind { get; init; }

    /// <summary>The <c>PersonaType</c> union value.</summary>
    [JsonPropertyName("personaType")]
    public required string PersonaType { get; init; }

    /// <summary>The SOC-052 verified mark.</summary>
    [JsonPropertyName("verified")]
    public required bool Verified { get; init; }

    /// <summary>The SOC-054 audience band.</summary>
    [JsonPropertyName("audienceBand")]
    public required string AudienceBand { get; init; }

    /// <summary>The bio; OMITTED when the template has none.</summary>
    [JsonPropertyName("bio")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Bio { get; init; }

    /// <summary>The voice / personality notes (never empty).</summary>
    [JsonPropertyName("voiceNotes")]
    public required string VoiceNotes { get; init; }

    /// <summary>The backstory; OMITTED when the template has none.</summary>
    [JsonPropertyName("backstory")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Backstory { get; init; }

    /// <summary><c>true</c> when the template is archived (soft, restorable).</summary>
    [JsonPropertyName("archived")]
    public required bool Archived { get; init; }

    /// <summary>When the template was created (server wall clock, round-trip ISO-8601; staff-world only).</summary>
    [JsonPropertyName("createdAt")]
    public required string CreatedAt { get; init; }

    /// <summary>When the template last changed (server wall clock, round-trip ISO-8601; staff-world only).</summary>
    [JsonPropertyName("updatedAt")]
    public required string UpdatedAt { get; init; }

    /// <summary>
    /// The template's avatar (persona-management 05, #57), or <c>null</c> when it has none (always written, so the client
    /// reads an explicit <c>null</c>).
    /// </summary>
    [JsonPropertyName("avatar")]
    public PersonaTemplateAvatarDto? Avatar { get; init; }

    /// <summary>Projects a persisted template with no avatar projection.</summary>
    /// <param name="template">The template row.</param>
    /// <returns>The staff wire shape.</returns>
    public static PersonaTemplateDto FromTemplate(PersonaTemplate template) => FromTemplate(template, avatar: null);

    /// <summary>Projects a persisted template.</summary>
    /// <param name="template">The template row.</param>
    /// <param name="avatar">The template's projected avatar (<see cref="PersonaTemplateAvatarService.ProjectAsync"/>), or <c>null</c>.</param>
    /// <returns>The staff wire shape.</returns>
    public static PersonaTemplateDto FromTemplate(PersonaTemplate template, PersonaTemplateAvatarDto? avatar)
    {
        ArgumentNullException.ThrowIfNull(template);

        return new PersonaTemplateDto
        {
            Id = template.Id.ToString(),
            DisplayName = template.DisplayName,
            Handle = template.Handle,
            Kind = template.Kind,
            PersonaType = template.PersonaType,
            Verified = template.Verified,
            AudienceBand = template.AudienceBand,
            Bio = template.Bio,
            VoiceNotes = template.VoiceNotes,
            Backstory = template.Backstory,
            Archived = template.ArchivedAt is not null,
            CreatedAt = template.CreatedAt.ToString("O", CultureInfo.InvariantCulture),
            UpdatedAt = template.UpdatedAt.ToString("O", CultureInfo.InvariantCulture),
            Avatar = avatar,
        };
    }
}
