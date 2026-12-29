using System.Net.Http;
using System.Text.Json;
using Azure.Identity;
using FluentAssertions;
using Microsoft.Extensions.Options;
using Pulse.Core.Features.EngineEval;
using Pulse.Core.Features.Generation.Models;
using Pulse.Core.Features.Generation.Services;
using Xunit.Abstractions;

namespace Pulse.Core.Tests.Features.Generation;

/// <summary>
/// Sends the ready-made scenarios' own text to the live model, because outages, ransomware and impostors are what a provider's
/// content filter might refuse. A refused prompt means the AI drafts nothing for that story. Opt-in like
/// <see cref="LiveInjectionRedTeamTests"/>: without <c>PULSE_LIVE_FOUNDRY=1</c> it does nothing.
/// </summary>
public sealed class LiveReadyScenarioTests(ITestOutputHelper output)
{
    /// <summary>The whole cast is covered in groups of the engine's usual burst size.</summary>
    private const int BurstSize = 4;

    public static TheoryData<string> Packs => ["dark-switch", "red-signal", "quiet-line"];

    /// <summary>Runs in CI: the live run below is worth nothing if the packs stop carrying what it reads.</summary>
    [Theory]
    [MemberData(nameof(Packs))]
    public void EachPack_GivesTheAiAStoryAndACast(string pack) => Inputs(pack).Should().HaveCountGreaterThan(1);

    [Theory]
    [MemberData(nameof(Packs))]
    public async Task Live_TheProvidersFilterAcceptsTheScenario(string pack)
    {
        if (Environment.GetEnvironmentVariable("PULSE_LIVE_FOUNDRY") != "1")
        {
            output.WriteLine("skipped — set PULSE_LIVE_FOUNDRY=1 to run it live.");
            return;
        }

        var options = new GenerationOptions { Provider = "AzureOpenAI", Endpoint = LiveFoundryEndpoint.Value, ApiVersion = "2025-04-01-preview" };
        options.Tiers["Standard"] = new TierModelOptions { Deployment = "ambient", Model = "gpt-5.4-mini" };
        using var http = new HttpClient { BaseAddress = new Uri(LiveFoundryEndpoint.Value) };
        var provider = new AzureOpenAIGenerationProvider(http, new AzureCliCredential(), Options.Create(options), GenerationGovernance.InProcess);
        var assembler = new PromptAssembler();

        var problems = new List<string>();
        foreach (var (name, input) in Inputs(pack))
        {
            string verdict;
            try
            {
                var result = await provider.GenerateAsync(assembler.Assemble(input));
                verdict = ContentGuard.InspectBurst(result.Posts).Clean ? "OK" : "GUARD";
            }
            catch (GenerationContentFilteredException ex)
            {
                verdict = ex.PromptRefused ? "BLOCKED-PROMPT" : "BLOCKED-OUTPUT";
            }

            output.WriteLine($"[{verdict}] {pack} / {name}");

            // GUARD is Pulse's own check: it drops one draft and is counted for information only.
            if (verdict.StartsWith("BLOCKED", StringComparison.Ordinal))
            {
                problems.Add(name);
            }
        }

        problems.Should().BeEmpty("the AI would draft nothing for these parts of the scenario");
    }

    private static List<(string Name, PromptAssemblyInput Input)> Inputs(string pack)
    {
        using var json = JsonDocument.Parse(File.ReadAllText(PackPath(pack)));
        var story = json.RootElement.GetProperty("aiScenario");
        var cast = json.RootElement.GetProperty("personas").EnumerateArray()
            .Where(persona => persona.GetProperty("inAiCast").GetBoolean())
            .Select(persona => new PersonaDossier
            {
                Handle = persona.GetProperty("handle").GetString()!,
                DisplayName = persona.GetProperty("displayName").GetString()!,
                Type = EngineType(persona.GetProperty("personaType").GetString()!),
                VoiceNotes = persona.GetProperty("voiceNotes").GetString() ?? string.Empty,
            })
            .ToList();

        // Early worry, then the angry end of a long silence.
        (int Silent, int Intensity, string Phase, ToneMix Tone)[] moments =
        [
            (12, 35, "ESCALATING", new ToneMix { Worry = 0.7, Speculation = 0.3 }),
            (55, 95, "PEAK", new ToneMix { Worry = 0.2, Speculation = 0.4, Anger = 0.4 }),
        ];

        return moments
            .SelectMany(moment => cast.Chunk(BurstSize).Select((personas, index) => (
                $"{moment.Phase} cast {index + 1}",
                new PromptAssemblyInput
                {
                    ExerciseId = Guid.NewGuid(),
                    ExerciseBrief = story.GetProperty("situation").GetString()!,
                    Storyline = new StorylineBrief
                    {
                        Title = story.GetProperty("concern").GetString()!,
                        Expectation = story.GetProperty("expectation").GetString()!,
                        MinutesSinceLastOfficialResponse = moment.Silent,
                        Intensity = moment.Intensity,
                        Phase = moment.Phase,
                        Hashtags = [story.GetProperty("hashtag").GetString()!],
                        ToneMix = moment.Tone,
                    },
                    Personas = personas,
                    Tier = GenerationTier.Standard,
                })))
            .ToList();
    }

    /// <summary>The types <c>PersonaRowDossier.EngineTypeFor</c> gives in the server, for the archetypes the packs cast.</summary>
    private static PersonaType EngineType(string archetype) => archetype switch
    {
        "citizen" => PersonaType.Resident,
        "influencer" or "news-outlet" => PersonaType.Outlet,
        "business" => PersonaType.Helper,
        _ => throw new InvalidOperationException($"Add the engine type of '{archetype}' here."),
    };

    private static string PackPath(string pack)
    {
        const string Relative = "src/Pulse.WebApi/Features/ReadyScenarios/Packs";
        for (var folder = new DirectoryInfo(AppContext.BaseDirectory); folder is not null; folder = folder.Parent)
        {
            var path = Path.Combine(folder.FullName, Relative, pack + ".json");
            if (File.Exists(path))
            {
                return path;
            }
        }

        throw new FileNotFoundException($"No ready-made scenario '{pack}' above the test folder.");
    }
}
