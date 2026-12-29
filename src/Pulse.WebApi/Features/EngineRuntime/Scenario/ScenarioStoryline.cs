namespace Pulse.WebApi.Features.EngineRuntime.Scenario;

using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Serialization;
using Pulse.Core.Features.Generation.Models;
using Pulse.Core.Features.Storylines.Models;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Ops.EngineContentSeed;

/// <summary>Turns a stored <see cref="ExerciseScenario"/> into the storyline the reaction loop runs, and back into JSON. Pure.</summary>
public static class ScenarioStoryline
{
    private static readonly JsonSerializerOptions SnapshotJson = new() { Converters = { new JsonStringEnumConverter() } };

    /// <summary>
    /// Builds the scenario's storyline over a cast. With a readable stored snapshot the story continues where it was;
    /// otherwise it starts fresh at <paramref name="scenarioMinute"/>.
    /// </summary>
    /// <param name="scenario">The stored scenario.</param>
    /// <param name="cast">The personas the AI may voice.</param>
    /// <param name="scenarioMinute">The exercise clock's current minute.</param>
    /// <returns>The storyline.</returns>
    public static Storyline Build(ExerciseScenario scenario, IReadOnlyList<EnginePersona> cast, int scenarioMinute)
    {
        ArgumentNullException.ThrowIfNull(scenario);
        ArgumentNullException.ThrowIfNull(cast);

        var handles = scenario.IsStarter
            ? StarterStorylineFactory.OrderCitizensFirst(cast.Select(persona => persona.Dossier.Handle).ToList())
            : cast
                .Select((persona, index) => (persona.Dossier, index))
                .OrderBy(entry => VoiceRank(entry.Dossier.Type))
                .ThenBy(entry => entry.index)
                .Select(entry => entry.Dossier.Handle)
                .ToList();

        var storyline = Storyline.Create(
            scenario.ExerciseId,
            title: scenario.Concern,
            expectation: scenario.Expectation,
            curveName: scenario.CurveName,
            responseWindowMin: scenario.ResponseWindowMinutes,
            participatingPersonas: handles,
            hashtags: scenario.Hashtag is { } hashtag ? [hashtag] : [],
            id: scenario.StorylineId);

        if (Deserialize(scenario.StorylineStateJson) is { } snapshot)
        {
            try
            {
                storyline.Restore(snapshot);
                return storyline;
            }
            catch (ArgumentException)
            {
                // A snapshot of another storyline, or one out of range, applies nothing: start the story fresh.
            }
        }

        storyline.Seed(scenarioMinute);
        return storyline;
    }

    /// <summary>Serializes a storyline's runtime state for <see cref="ExerciseScenario.StorylineStateJson"/>.</summary>
    /// <param name="snapshot">The snapshot.</param>
    /// <returns>The JSON.</returns>
    public static string Serialize(StorylineRuntimeSnapshot snapshot) => JsonSerializer.Serialize(snapshot, SnapshotJson);

    /// <summary>Reads a stored snapshot; null when there is none or it is not readable.</summary>
    /// <param name="json">The stored JSON.</param>
    /// <returns>The snapshot, or null.</returns>
    public static StorylineRuntimeSnapshot? Deserialize(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return null;
        }

        try
        {
            return JsonSerializer.Deserialize<StorylineRuntimeSnapshot>(json, SnapshotJson);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    // The public speaks first and official accounts last, so a small burst is never all agencies.
    private static int VoiceRank(PersonaType type) => type switch
    {
        PersonaType.Resident => 0,
        PersonaType.Helper => 1,
        PersonaType.Agency => 3,
        _ => 2,
    };
}
