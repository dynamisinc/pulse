namespace Pulse.WebApi.Tests.Features.ReadyScenarios;

using System;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using FluentAssertions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ReadyScenarios;
using Xunit;

/// <summary>
/// Checks every shipped scenario file (exercise-build-golive story 13), so a content edit that would not load, or would
/// break the fiction, fails here and not in front of a planner.
/// </summary>
public sealed partial class ReadyScenarioPackTests
{
    private static readonly string[] OutletSlugs = ["metro-desk-9", "courier-ledger", "national-wire", "the-scoop"];

    public static TheoryData<string> Keys => new(ReadyScenarioPacks.All.Select(pack => pack.Key));

    [Fact]
    public void All_HoldsTheThreeScenariosCadenceShips() =>
        ReadyScenarioPacks.All.Select(pack => pack.Key).Should().BeEquivalentTo("dark-switch", "quiet-line", "red-signal");

    [Theory, MemberData(nameof(Keys))]
    public void Personas_HaveUniqueHandles_AndAPictureInTheLibrary(string key)
    {
        var pack = ReadyScenarioPacks.Find(key)!;

        pack.Personas.Select(p => p.Handle.ToUpperInvariant()).Should().OnlyHaveUniqueItems();
        pack.Personas.Select(p => p.DisplayName).Should().OnlyHaveUniqueItems("Cadence may name a source by display name");
        pack.Personas.Should().OnlyContain(p =>
            File.Exists(Path.Combine(AppContext.BaseDirectory, "AvatarLibrary", p.PersonaType, p.Avatar + ".png")));
        pack.Personas.Should().Contain(p => p.InAiCast, "live AI needs someone to post as");
    }

    [Theory, MemberData(nameof(Keys))]
    public void Personas_IncludeAnUnverifiedLookalike_ThatTheAiNeverPlays(string key)
    {
        var impostors = ReadyScenarioPacks.Find(key)!.Personas.Where(p => p.PersonaType == "bad-actor").ToList();

        impostors.Should().NotBeEmpty("spotting an impostor is part of the training (SOC-052)");
        impostors.Should().OnlyContain(p => !p.Verified && !p.InAiCast);
    }

    [Theory, MemberData(nameof(Keys))]
    public void OfficialPersonas_AreNotInTheAiCast(string key) =>
        ReadyScenarioPacks.Find(key)!.Personas.Where(p => p.PersonaType == "agency")
            .Should().OnlyContain(p => !p.InAiCast, "players speak for the officials");

    [Theory, MemberData(nameof(Keys))]
    public void Posts_ComeFromAnAccountInThePack_AndFitThePostLimit(string key)
    {
        var pack = ReadyScenarioPacks.Find(key)!;

        pack.OpeningPosts.Should().OnlyContain(post =>
            pack.Personas.Any(p => p.Handle == post.Author) && post.Text.Length <= 280 && post.HoursBefore > 0);
    }

    [Theory, MemberData(nameof(Keys))]
    public void Articles_HaveUniqueRefs_AndAKnownOutlet(string key)
    {
        var pack = ReadyScenarioPacks.Find(key)!;

        pack.ExternalSource.Length.Should().BeLessThanOrEqualTo(32);
        pack.Articles.Select(a => a.Ref).Should().OnlyHaveUniqueItems();
        pack.Articles.Should().OnlyContain(a => OutletSlugs.Contains(a.Outlet));
        pack.Articles.Should().Contain(a => a.PublishOnLoad).And.Contain(a => !a.PublishOnLoad);
    }

    [Theory, MemberData(nameof(Keys))]
    public void AiScenario_FitsTheLiveAiPanel(string key)
    {
        var scenario = ReadyScenarioPacks.Find(key)!.AiScenario;

        scenario.Situation.Length.Should().BeInRange(1, ExerciseScenario.MaxSituationLength);
        scenario.Concern.Length.Should().BeInRange(1, ExerciseScenario.MaxConcernLength);
        scenario.Expectation.Length.Should().BeInRange(1, ExerciseScenario.MaxExpectationLength);
        scenario.Pace.Should().BeOneOf("slow", "standard", "fast");
    }

    [Theory, MemberData(nameof(Keys))]
    public void ParticipantText_NeverBreaksTheFiction(string key)
    {
        var pack = ReadyScenarioPacks.Find(key)!;
        var visible = pack.OpeningPosts.Select(p => p.Text)
            .Concat(pack.Personas.SelectMany(p => new[] { p.DisplayName, p.Bio }))
            .Concat(pack.Articles.SelectMany(a => new[] { a.Headline, a.Dek, a.BodyHtml, a.Breaking ?? string.Empty }))
            .Append(pack.WorldName);

        visible.Should().OnlyContain(text => !BreaksTheFiction().IsMatch(text));
    }

    [GeneratedRegex(@"\b(exercise|drill|simulat\w*|inject|scenario|player)\b", RegexOptions.IgnoreCase)]
    private static partial Regex BreaksTheFiction();
}
