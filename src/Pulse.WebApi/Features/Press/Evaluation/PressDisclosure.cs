namespace Pulse.WebApi.Features.Press.Evaluation;

using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Kind;

/// <summary>
/// The standing capture disclosure (press-room story 12, #748; NFR-007, PRS-004): the composer tells the PIO that drafting is
/// recorded. Exercise-configurable text with a default (<see cref="PressDisclosure.DefaultText"/>).
/// </summary>
public interface IPressDisclosureSource
{
    /// <summary>The disclosure text for the resolved exercise (never empty: the default when none is configured).</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The text.</returns>
    Task<string> GetTextAsync(CancellationToken cancellationToken = default);
}

/// <summary>The disclosure vocabulary.</summary>
public static class PressDisclosure
{
    /// <summary>The default text (NFR-007), served when the exercise configures none.</summary>
    public const string DefaultText =
        "Your drafting activity, including drafts and edit timing, is recorded for the exercise evaluation";

    /// <summary>
    /// The flat <c>ext.press</c> skin-override key on the exercise's Wire Room outlet that carries a configured text (F03's
    /// allowlisted namespace, the same bag as the newsroom letterhead).
    /// </summary>
    public const string ExtKey = "disclosure";

    /// <summary>The longest configured text (under F03's 500-character <c>ext</c> string cap); a longer one is ignored.</summary>
    public const int MaxLength = 400;
}

/// <summary>
/// The default <see cref="IPressDisclosureSource"/>: the exercise's Wire Room outlet's <c>ext.press.disclosure</c> (set through
/// the F03 outlet admin), cleaned to plain text, else <see cref="PressDisclosure.DefaultText"/>. Reads through the request's
/// exercise-scoped context, so it can only ever see its own exercise's Wire Room (XC-001).
/// </summary>
public sealed class WireRoomPressDisclosureSource : IPressDisclosureSource
{
    private readonly PulseDbContext _dbContext;

    /// <summary>Creates the source.</summary>
    /// <param name="dbContext">The exercise-scoped unit of work.</param>
    public WireRoomPressDisclosureSource(PulseDbContext dbContext)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        _dbContext = dbContext;
    }

    /// <inheritdoc />
    public async Task<string> GetTextAsync(CancellationToken cancellationToken = default)
    {
        var overrides = await _dbContext.Outlets
            .AsNoTracking()
            .Where(o => o.ChannelId == ChannelVocabulary.Press && o.Slug == PressVocabulary.WireRoomSlug && o.ParentOutletId == null)
            .Select(o => o.SkinOverridesJson)
            .FirstOrDefaultAsync(cancellationToken);
        return Configured(overrides) ?? PressDisclosure.DefaultText;
    }

    /// <summary>The configured text in <paramref name="skinOverridesJson"/>, or null when there is none usable.</summary>
    /// <param name="skinOverridesJson">The Wire Room's stored skin overrides.</param>
    /// <returns>The cleaned text, or null.</returns>
    internal static string? Configured(string? skinOverridesJson)
    {
        var bag = ReleasePayloadReader.TryParseObject(skinOverridesJson)?["ext"]?[PressVocabulary.SkinExtNamespace] as JsonObject;
        if (bag?[PressDisclosure.ExtKey] is not JsonValue value || value.GetValueKind() != JsonValueKind.String)
        {
            return null;
        }

        var cleaned = PressPlainText.Clean(value.GetValue<string>(), multiline: false);
        return cleaned.Length == 0 || PressPlainText.CodePointLength(cleaned) > PressDisclosure.MaxLength ? null : cleaned;
    }
}

/// <summary><c>GET /api/press/disclosure</c>: the composer header's capture disclosure (participant-safe: text only).</summary>
public sealed class PressDisclosureDto
{
    /// <summary>The disclosure text.</summary>
    [JsonPropertyName("text")]
    public required string Text { get; init; }
}
