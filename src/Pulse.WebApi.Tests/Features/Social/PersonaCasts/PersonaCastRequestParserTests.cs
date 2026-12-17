namespace Pulse.WebApi.Tests.Features.Social.PersonaCasts;

using System;
using System.Linq;
using System.Text.Json;
using FluentAssertions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Features.Ops.EngineContentSeed;
using Pulse.WebApi.Features.Social.PersonaAdmin;
using Pulse.WebApi.Features.Social.PersonaCasts;
using Xunit;

/// <summary>
/// persona-management 02 (#54): the pure rules of the cast and seed bodies, the lifecycle window and the derived join
/// date. Docker-free.
/// </summary>
public sealed class PersonaCastRequestParserTests
{
    [Fact]
    public void Create_Valid_CleansNameAndDescription_KeepsTemplateOrder()
    {
        var first = Guid.NewGuid();
        var second = Guid.NewGuid();

        var ok = PersonaCastRequestParser.TryParseCreate(
            Parse($$"""{ "name": "  City <script>x</script>baseline ", "description": "Two outlets.\nSix agencies.", "templateIds": ["{{second}}", "{{first}}"] }"""),
            out var input,
            out var error);

        ok.Should().BeTrue(error);
        input!.Name.Should().StartWith("City").And.EndWith("baseline").And.NotContain("<", "NFR-004: stripped, not encoded, then trimmed");
        input.Description.Should().Be("Two outlets.\nSix agencies.", "line breaks are allowed in a description");
        input.TemplateIds.Should().Equal([second, first], "membership keeps the given order");
    }

    [Fact]
    public void Create_UnknownField_Is400_NamingTheAllowedFields()
    {
        PersonaCastRequestParser.TryParseCreate(
            Parse("""{ "name": "A", "templateIds": [], "organizationId": "x" }"""), out _, out var error).Should().BeFalse();

        error.Should().Be("Unknown field 'organizationId'. Allowed fields: name, description, templateIds.");
    }

    [Fact]
    public void Create_MissingNameOrTemplateIds_AndANonObject_Are400()
    {
        PersonaCastRequestParser.TryParseCreate(Parse("""{ "templateIds": [] }"""), out _, out var noName).Should().BeFalse();
        noName.Should().Be(PersonaCastMessages.NameRequired);

        PersonaCastRequestParser.TryParseCreate(Parse("""{ "name": "A" }"""), out _, out var noIds).Should().BeFalse();
        noIds.Should().Be(PersonaCastMessages.TemplateIdsRequired);

        PersonaCastRequestParser.TryParseCreate(Parse("[]"), out _, out var notObject).Should().BeFalse();
        notObject.Should().Be(PersonaCastMessages.CreateBodyNotObject);
    }

    [Theory]
    [InlineData("\"\"")]
    [InlineData("\"   \"")]
    [InlineData("\"<b></b>\"")]
    public void Create_BlankName_Is400(string name)
    {
        PersonaCastRequestParser.TryParseCreate(Parse($$"""{ "name": {{name}}, "templateIds": [] }"""), out _, out var error)
            .Should().BeFalse();
        error.Should().Be("name must be 1 to 80 characters.");
    }

    [Fact]
    public void Create_NameOver80_DescriptionOver500_AndControlCharacters_Are400()
    {
        PersonaCastRequestParser.TryParseCreate(
            Parse($$"""{ "name": "{{new string('n', 81)}}", "templateIds": [] }"""), out _, out var longName).Should().BeFalse();
        longName.Should().Be("name must be 1 to 80 characters.");

        PersonaCastRequestParser.TryParseCreate(
            Parse($$"""{ "name": "A", "description": "{{new string('d', 501)}}", "templateIds": [] }"""), out _, out var longDescription)
            .Should().BeFalse();
        longDescription.Should().Be("description must be at most 500 characters.");

        PersonaCastRequestParser.TryParseCreate(
            Parse("""{ "name": "A\u0007B", "templateIds": [] }"""), out _, out var control).Should().BeFalse();
        control.Should().Be(PersonaCastMessages.NameForbiddenCharacter);

        PersonaCastRequestParser.TryParseCreate(
            Parse("""{ "name": "A\nB", "templateIds": [] }"""), out _, out var lineBreak).Should().BeFalse();
        lineBreak.Should().Be(PersonaCastMessages.NameForbiddenCharacter, "a name is one line");
    }

    [Fact]
    public void Create_Over200Members_Is400()
    {
        var ids = string.Join(", ", Enumerable.Range(0, PersonaCast.MaxMembers + 1).Select(_ => $"\"{Guid.NewGuid()}\""));

        PersonaCastRequestParser.TryParseCreate(Parse($$"""{ "name": "Big", "templateIds": [{{ids}}] }"""), out _, out var error)
            .Should().BeFalse();

        error.Should().Be("A cast can hold at most 200 templates.");
    }

    [Fact]
    public void Create_Exactly200Members_IsValid()
    {
        var ids = string.Join(", ", Enumerable.Range(0, PersonaCast.MaxMembers).Select(_ => $"\"{Guid.NewGuid()}\""));

        PersonaCastRequestParser.TryParseCreate(Parse($$"""{ "name": "Big", "templateIds": [{{ids}}] }"""), out var input, out _)
            .Should().BeTrue();
        input!.TemplateIds.Should().HaveCount(200);
    }

    [Fact]
    public void Create_ATemplateListedTwice_OrANonIdEntry_Is400()
    {
        var id = Guid.NewGuid();
        PersonaCastRequestParser.TryParseCreate(
            Parse($$"""{ "name": "A", "templateIds": ["{{id}}", "{{id}}"] }"""), out _, out var twice).Should().BeFalse();
        twice.Should().Be($"Template {id} is listed more than once.");

        PersonaCastRequestParser.TryParseCreate(
            Parse("""{ "name": "A", "templateIds": ["not-an-id"] }"""), out _, out var notId).Should().BeFalse();
        notId.Should().Be(PersonaCastMessages.TemplateIdsType);

        PersonaCastRequestParser.TryParseCreate(
            Parse("""{ "name": "A", "templateIds": "x" }"""), out _, out var notArray).Should().BeFalse();
        notArray.Should().Be(PersonaCastMessages.TemplateIdsType);
    }

    [Fact]
    public void Patch_EmptyObject_ChangesNothing_AndADuplicateFieldIs400()
    {
        PersonaCastRequestParser.TryParsePatch(Parse("{}"), out var patch, out _).Should().BeTrue();
        patch!.Name.IsPresent.Should().BeFalse();
        patch.Description.IsPresent.Should().BeFalse();
        patch.TemplateIds.IsPresent.Should().BeFalse();

        PersonaCastRequestParser.TryParsePatch(Parse("""{ "description": null }"""), out var clear, out _).Should().BeTrue();
        clear!.Description.Should().Be(new PatchField<string?>(true, null), "null clears the description");

        PersonaCastRequestParser.TryParsePatch(Parse("""{ "name": "A", "name": "B" }"""), out _, out var duplicate).Should().BeFalse();
        duplicate.Should().Be(PersonaAdminMessages.DuplicateField("name"));
    }

    [Fact]
    public void Seed_Valid_DefaultsIncludeInAiCastToFalse()
    {
        var castId = Guid.NewGuid();

        PersonaCastSeedRequestParser.TryParse(Parse($$"""{ "castId": "{{castId}}" }"""), out var off, out _).Should().BeTrue();
        off.Should().Be(new PersonaCastSeedRequest(castId, IncludeInAiCast: false));

        PersonaCastSeedRequestParser.TryParse(Parse($$"""{ "castId": "{{castId}}", "includeInAiCast": true }"""), out var on, out _)
            .Should().BeTrue();
        on.Should().Be(new PersonaCastSeedRequest(castId, IncludeInAiCast: true));
    }

    [Fact]
    public void Seed_UnknownField_MissingCast_AndABadCheckbox_Are400()
    {
        PersonaCastSeedRequestParser.TryParse(
            Parse($$"""{ "castId": "{{Guid.NewGuid()}}", "exerciseId": "x" }"""), out _, out var unknown).Should().BeFalse();
        unknown.Should().Be("Unknown field 'exerciseId'. Allowed fields: castId, includeInAiCast.");

        PersonaCastSeedRequestParser.TryParse(Parse("{}"), out _, out var missing).Should().BeFalse();
        missing.Should().Be(PersonaCastMessages.SeedCastIdInvalid);

        PersonaCastSeedRequestParser.TryParse(
            Parse($$"""{ "castId": "{{Guid.NewGuid()}}", "includeInAiCast": "yes" }"""), out _, out var checkbox).Should().BeFalse();
        checkbox.Should().Be(PersonaCastMessages.SeedIncludeInAiCastType);

        PersonaCastSeedRequestParser.TryParse(Parse("\"x\""), out _, out var notObject).Should().BeFalse();
        notObject.Should().Be(PersonaCastMessages.SeedBodyNotObject);
    }

    [Theory]
    [InlineData(ExerciseLifecycleStates.Build, true)]
    [InlineData(ExerciseLifecycleStates.Staged, true)]
    [InlineData(ExerciseLifecycleStates.LegacyScheduled, true)]
    [InlineData(ExerciseLifecycleStates.Live, false)]
    [InlineData(ExerciseLifecycleStates.Paused, false)]
    [InlineData(ExerciseLifecycleStates.Completed, false)]
    [InlineData(ExerciseLifecycleStates.Archived, false)]
    [InlineData("nonsense", false)]
    [InlineData(null, false)]
    public void SeedingIsOpen_OnlyInBuildAndStaged(string? status, bool open) =>
        PersonaCastSeedService.IsSeedingOpen(status).Should().Be(open);

    [Fact]
    public void EveryTemplateType_MapsToADerivedJoinDateBeforeTheExercise_ABadActorDaysOld()
    {
        foreach (var type in PersonaCastSeeder.KnownPersonaTypes)
        {
            var joined = PersonaCastSeeder.DeriveJoinedAt(type, "some_handle");
            joined.Should().BeBefore(Persona.DefaultJoinedAt, "{0} joins before the exercise (COR-021)", type);
        }

        (Persona.DefaultJoinedAt - PersonaCastSeeder.DeriveJoinedAt(PersonaCastSeeder.BadActorProfileType, "imposter"))
            .TotalDays.Should().BeInRange(3, 6, "a bad actor's account is days old (SOC-052)");
    }

    private static JsonElement Parse(string json)
    {
        using var document = JsonDocument.Parse(json);
        return document.RootElement.Clone();
    }
}
