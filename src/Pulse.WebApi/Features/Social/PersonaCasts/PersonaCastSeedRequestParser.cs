namespace Pulse.WebApi.Features.Social.PersonaCasts;

using System.Diagnostics.CodeAnalysis;
using System.Text.Json;

/// <summary>A validated seed body (persona-management 02, #54).</summary>
/// <param name="CastId">The cast to seed from (resolved by the service in the caller's organization).</param>
/// <param name="IncludeInAiCast">Whether every created persona joins the AI cast (default <c>false</c>).</param>
public sealed record PersonaCastSeedRequest(Guid CastId, bool IncludeInAiCast);

/// <summary>
/// Parses the body of <c>POST /api/staff/personas/seed-cast</c> (#54): a JSON object naming only <c>castId</c> (required,
/// an id string) and <c>includeInAiCast</c> (optional boolean, default <c>false</c>). Any other field is a 400 naming the
/// allowed fields. No exercise field: the exercise comes only from the resolved scope (COR-001).
/// </summary>
public static class PersonaCastSeedRequestParser
{
    /// <summary>The cast field.</summary>
    public const string CastIdField = "castId";

    /// <summary>The AI-cast checkbox field.</summary>
    public const string IncludeInAiCastField = "includeInAiCast";

    /// <summary>The two fields a seed body may name.</summary>
    public static IReadOnlyList<string> Fields { get; } = [CastIdField, IncludeInAiCastField];

    /// <summary>Validates a seed body.</summary>
    /// <param name="body">The parsed body.</param>
    /// <param name="request">The validated request, when valid.</param>
    /// <param name="error">The 400 message, when invalid.</param>
    /// <returns><c>true</c> when valid.</returns>
    public static bool TryParse(
        JsonElement body,
        [NotNullWhen(true)] out PersonaCastSeedRequest? request,
        [NotNullWhen(false)] out string? error)
    {
        request = null;
        if (body.ValueKind != JsonValueKind.Object)
        {
            error = PersonaCastMessages.SeedBodyNotObject;
            return false;
        }

        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var property in body.EnumerateObject())
        {
            if (!Fields.Contains(property.Name, StringComparer.Ordinal))
            {
                error = PersonaCastMessages.UnknownSeedField(property.Name);
                return false;
            }

            if (!seen.Add(property.Name))
            {
                error = PersonaAdmin.PersonaAdminMessages.DuplicateField(property.Name);
                return false;
            }
        }

        Guid? castId = null;
        var includeInAiCast = false;
        foreach (var property in body.EnumerateObject())
        {
            if (property.Name == CastIdField)
            {
                if (property.Value.ValueKind != JsonValueKind.String
                    || !Guid.TryParse(property.Value.GetString(), out var id)
                    || id == Guid.Empty)
                {
                    error = PersonaCastMessages.SeedCastIdInvalid;
                    return false;
                }

                castId = id;
            }
            else if (property.Value.ValueKind is JsonValueKind.True or JsonValueKind.False)
            {
                includeInAiCast = property.Value.GetBoolean();
            }
            else
            {
                error = PersonaCastMessages.SeedIncludeInAiCastType;
                return false;
            }
        }

        if (castId is null)
        {
            error = PersonaCastMessages.SeedCastIdInvalid;
            return false;
        }

        request = new PersonaCastSeedRequest(castId.Value, includeInAiCast);
        error = null;
        return true;
    }
}
