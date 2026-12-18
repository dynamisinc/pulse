namespace Pulse.WebApi.Features.Social.PersonaAdmin.History;

using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Options;
using Pulse.Core.Features.Ambient.Services;
using Pulse.Core.Features.Generation.Models;
using Pulse.Core.Features.Generation.Services;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Ops.EngineContentSeed;

/// <summary>
/// Draft background-noise history for one persona with the AI (persona-management 04, #56). NOTHING is saved and no
/// telemetry is written: the drafts go back to the planner, who edits, drops and then adds the ones they keep through
/// the add route. STAFF world. Scoped.
/// </summary>
/// <remarks>
/// <para>
/// <b>The seam.</b> <see cref="GenerateStage.GenerateSetupHistoryAsync"/>: ambient-style, with the content guard, the
/// diversity gate and the ambient output filter on, so a refused chunk yields nothing. The persona's dossier (type,
/// handle, display name) and its own words (bio, backstory, voice notes) plus the planner's brief go into the trusted
/// setting text, each reduced to plain single-line text (<see cref="Flatten"/>).
/// </para>
/// <para>
/// <b>Times.</b> The window is <c>[limit − fromDaysAgo days, limit − toDaysAgo days]</c> (so every draft is before the
/// limit), cut into one slot per draft; each draft sits at a random whole minute inside its slot, so the drafts are oldest
/// first, at varied hours, and never within a minute of each other (<see cref="SpreadTimes"/>).
/// </para>
/// <para>
/// <b>Not set up.</b> When <c>Generation:Provider</c> is blank, or no <see cref="IGenerationProvider"/> is registered,
/// the answer is <see cref="PersonaHistoryOutcome.Unavailable"/> (503). The committed default (<c>Fake</c>) counts as set
/// up: it is the configured provider of every non-live environment.
/// </para>
/// </remarks>
public sealed class PersonaHistoryDraftService
{
    /// <summary>Gap the time spread keeps free at the end of each slot, in minutes (so neighbours are ≥ 2 minutes apart).</summary>
    private const int SlotTailMinutes = 2;

    /// <summary>The longest piece of persona text carried into the setting.</summary>
    private const int MaxPersonaTextLength = 1500;

    private readonly PersonaHistoryService _history;
    private readonly IServiceProvider _services;
    private readonly IOptions<GenerationOptions> _generationOptions;

    /// <summary>Creates the service.</summary>
    /// <param name="history">The shared history gate.</param>
    /// <param name="services">The request services (the generate stage is resolved only when generation is set up).</param>
    /// <param name="generationOptions">The generation configuration (<c>Generation:Provider</c>).</param>
    public PersonaHistoryDraftService(
        PersonaHistoryService history,
        IServiceProvider services,
        IOptions<GenerationOptions> generationOptions)
    {
        ArgumentNullException.ThrowIfNull(history);
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(generationOptions);

        _history = history;
        _services = services;
        _generationOptions = generationOptions;
    }

    /// <summary>Generates drafts for <paramref name="personaId"/>.</summary>
    /// <param name="personaId">The persona (route).</param>
    /// <param name="request">The validated request.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome and, when <see cref="PersonaHistoryOutcome.Ok"/>, the drafts.</returns>
    public async Task<PersonaHistoryDraftResult> GenerateAsync(
        Guid personaId,
        PersonaHistoryGenerateRequest request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        var gate = await _history.OpenWriteGateAsync(personaId, cancellationToken);
        if (gate.Outcome != PersonaHistoryOutcome.Ok)
        {
            return new PersonaHistoryDraftResult(gate.Outcome, Error: gate.Error);
        }

        if (string.IsNullOrWhiteSpace(_generationOptions.Value.Provider)
            || _services.GetService(typeof(IGenerationProvider)) is null
            || _services.GetService(typeof(GenerateStage)) is not GenerateStage stage)
        {
            return new PersonaHistoryDraftResult(PersonaHistoryOutcome.Unavailable, Error: PersonaHistoryMessages.GenerationUnavailable);
        }

        var persona = gate.Persona!;
        var generated = await stage.GenerateSetupHistoryAsync(
            new SetupHistoryRequest
            {
                ExerciseId = gate.ExerciseId,
                Persona = BuildDossier(persona),
                SettingBrief = BuildSetting(persona, request.Brief),
                Count = request.Count,
                TopicOffset = RandomNumberGenerator.GetInt32(0, 1024),
            },
            cancellationToken);

        // Sanitize (NFR-004: strip, never encode) and bound every draft exactly like a post; drop blanks and repeats.
        var texts = generated.Texts
            .Select(text => PostSanitizer.Sanitize(text).Trim())
            .Where(text => text.Length > 0 && text.Length <= PostIngestService.TextLengthCeiling)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .Take(request.Count)
            .ToList();

        var times = SpreadTimes(texts.Count, gate.Limit, request.FromDaysAgo, request.ToDaysAgo, RandomNumberGenerator.GetInt32);
        var drafts = texts
            .Select((text, index) => new PersonaHistoryDraftDto { Text = text, ScenarioTime = times[index].ToString("O") })
            .ToList();

        var note = drafts.Count == 0
            ? PersonaHistoryMessages.NoteNoDrafts
            : drafts.Count < request.Count
                ? PersonaHistoryMessages.NoteFewerDrafts(drafts.Count, request.Count)
                : null;

        return new PersonaHistoryDraftResult(
            PersonaHistoryOutcome.Ok,
            new PersonaHistoryDraftsResponseDto { Drafts = drafts, Note = note });
    }

    /// <summary>
    /// Spreads <paramref name="count"/> instants across <c>[limit − fromDaysAgo days, limit − toDaysAgo days]</c>: one
    /// equal slot per instant, each at a random whole minute in its slot, keeping the last
    /// <see cref="SlotTailMinutes"/> minutes of every slot free. The result is ascending (oldest first), strictly before
    /// <paramref name="limit"/>, and consecutive instants are at least two minutes apart. A window of at least one day
    /// gives every slot at least 72 minutes for up to 20 instants.
    /// </summary>
    /// <param name="count">How many instants (0 or more).</param>
    /// <param name="limit">The history limit.</param>
    /// <param name="fromDaysAgo">The window's far edge, in days before the limit.</param>
    /// <param name="toDaysAgo">The window's near edge, in days before the limit (less than <paramref name="fromDaysAgo"/>).</param>
    /// <param name="next">
    /// A random source: <c>next(min, maxExclusive)</c>. Production passes <see cref="RandomNumberGenerator.GetInt32(int, int)"/>;
    /// tests pass a seeded generator.
    /// </param>
    /// <returns>The instants, UTC, oldest first.</returns>
    public static IReadOnlyList<DateTimeOffset> SpreadTimes(
        int count, DateTimeOffset limit, int fromDaysAgo, int toDaysAgo, Func<int, int, int> next)
    {
        ArgumentNullException.ThrowIfNull(next);
        ArgumentOutOfRangeException.ThrowIfNegative(count);
        ArgumentOutOfRangeException.ThrowIfLessThanOrEqual(fromDaysAgo, toDaysAgo);

        var times = new List<DateTimeOffset>(count);
        if (count == 0)
        {
            return times;
        }

        var start = limit.ToUniversalTime().AddDays(-fromDaysAgo);
        var windowMinutes = (fromDaysAgo - toDaysAgo) * 24 * 60;
        var slotMinutes = windowMinutes / count;
        var spread = Math.Max(1, slotMinutes - SlotTailMinutes);

        for (var index = 0; index < count; index++)
        {
            var minute = (index * slotMinutes) + next(0, spread);
            times.Add(start.AddMinutes(minute));
        }

        return times;
    }

    /// <summary>The persona's engine dossier; a persona type outside the engine's map is voiced as a resident.</summary>
    private static PersonaDossier BuildDossier(Persona persona) =>
        PersonaRowDossier.TryBuild(persona) ?? new PersonaDossier
        {
            Handle = persona.Handle,
            DisplayName = persona.DisplayName,
            Type = PersonaType.Resident,
            AudienceBand = persona.AudienceMagnitude,
        };

    /// <summary>
    /// The trusted setting text: the place (the persona's location), who is posting in their own words, the planner's
    /// direction, and that these are older everyday posts. Every staff-authored piece is flattened first.
    /// </summary>
    private static string BuildSetting(Persona persona, string? brief)
    {
        var setting = new StringBuilder();
        setting.AppendLine(AmbientSettingBrief.Build(persona.Location));

        setting.Append("The person posting: ").Append(Flatten(persona.DisplayName, 120)).Append('.');
        AppendPart(setting, "About them", persona.Bio);
        AppendPart(setting, "Their background", persona.Backstory);
        AppendPart(setting, "How they write", persona.VoiceNotes);
        setting.AppendLine();

        if (!string.IsNullOrWhiteSpace(brief))
        {
            setting.Append("Planner's direction for these posts: ").Append(Flatten(brief, PersonaHistoryRequestParser.MaxBriefLength)).AppendLine();
        }

        setting.Append("These are this person's older everyday posts, written weeks or months before any recent events.");
        return setting.ToString();

        static void AppendPart(StringBuilder builder, string label, string? text)
        {
            var flat = Flatten(text, MaxPersonaTextLength);
            if (flat.Length > 0)
            {
                builder.Append(' ').Append(label).Append(": ").Append(flat).Append('.');
            }
        }
    }

    /// <summary>
    /// Reduces staff-authored text to plain single-line prose: markup stripped (<see cref="PostSanitizer"/>), line breaks
    /// and control characters to spaces, the characters that could open a prompt section or a fence (<c># &lt; &gt; `</c>)
    /// removed, whitespace collapsed, and capped at <paramref name="maxLength"/>.
    /// </summary>
    /// <param name="text">The text, or <c>null</c>.</param>
    /// <param name="maxLength">The cap.</param>
    /// <returns>The flattened text (possibly empty).</returns>
    internal static string Flatten(string? text, int maxLength)
    {
        if (string.IsNullOrWhiteSpace(text))
        {
            return string.Empty;
        }

        var sanitized = PostSanitizer.Sanitize(text.Length > 4 * maxLength ? text[..(4 * maxLength)] : text);
        var builder = new StringBuilder(sanitized.Length);
        var lastWasSpace = true;
        foreach (var ch in sanitized)
        {
            if (ch is '#' or '<' or '>' or '`')
            {
                continue;
            }

            if (char.IsWhiteSpace(ch) || char.IsControl(ch))
            {
                if (!lastWasSpace)
                {
                    builder.Append(' ');
                    lastWasSpace = true;
                }

                continue;
            }

            builder.Append(ch);
            lastWasSpace = false;
        }

        var flat = builder.ToString().Trim();
        return flat.Length > maxLength ? flat[..maxLength].TrimEnd() : flat;
    }
}

/// <summary>The result of a draft generation.</summary>
/// <param name="Outcome">The outcome.</param>
/// <param name="Response">The drafts (when <see cref="PersonaHistoryOutcome.Ok"/>).</param>
/// <param name="Error">The refusal text (409 / 503).</param>
public sealed record PersonaHistoryDraftResult(
    PersonaHistoryOutcome Outcome,
    PersonaHistoryDraftsResponseDto? Response = null,
    string? Error = null);

/// <summary>The <c>POST …/history/generate</c> response: <c>{ drafts, note? }</c>.</summary>
public sealed class PersonaHistoryDraftsResponseDto
{
    /// <summary>The drafts, oldest first.</summary>
    [JsonPropertyName("drafts")]
    public required IReadOnlyList<PersonaHistoryDraftDto> Drafts { get; init; }

    /// <summary>Why fewer drafts came back than were asked for, in words; omitted when all came back.</summary>
    [JsonPropertyName("note")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Note { get; init; }
}

/// <summary>One draft: <c>{ text, scenarioTime }</c>.</summary>
public sealed class PersonaHistoryDraftDto
{
    /// <summary>The sanitized draft text.</summary>
    [JsonPropertyName("text")]
    public required string Text { get; init; }

    /// <summary>The proposed scenario instant, round-trip ISO-8601 UTC.</summary>
    [JsonPropertyName("scenarioTime")]
    public required string ScenarioTime { get; init; }
}
