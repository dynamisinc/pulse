namespace Pulse.WebApi.Tests.Features.Social.PersonaLibrary;

using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using FluentAssertions;
using Pulse.WebApi.Features.Social.PersonaAdmin;
using Pulse.WebApi.Features.Social.PersonaLibrary;
using Xunit;

/// <summary>
/// persona-management 01 (#53): the strict template body parser and the clone handle rule. Pure (no host, no SQL), so
/// these run on every machine.
/// </summary>
public sealed class PersonaTemplateRequestParserTests
{
    private const string Minimal =
        """{ "displayName": "County EM", "handle": "@CountyEM", "personaType": "agency", "voiceNotes": "Calm, factual." }""";

    [Fact]
    public void Create_Minimal_ResolvesTheTypeDefaults_AndStripsTheAt()
    {
        var input = ParseCreate(Minimal);

        input.Handle.Should().Be("CountyEM", "a leading @ is stripped (the persona handle rule)");
        input.AudienceBand.Should().Be("large", "an agency defaults to the large band (PersonaTypeDefaults)");
        input.Verified.Should().BeTrue("agency is a verified-by-default type (COR-020: type drives verification defaults)");
        input.VoiceNotes.Should().Be("Calm, factual.");
        input.Bio.Should().BeNull();
        input.Backstory.Should().BeNull();
    }

    [Theory]
    [InlineData("citizen", false, "nano")]
    [InlineData("news-outlet", true, "large")]
    [InlineData("weather-scientific", true, "mid")]
    [InlineData("bad-actor", false, "micro")]
    public void Create_TypeDrivesTheVerifiedAndBandDefaults(string type, bool verified, string band)
    {
        var input = ParseCreate($$"""{ "displayName": "X", "handle": "x", "personaType": "{{type}}", "voiceNotes": "v" }""");

        input.Verified.Should().Be(verified);
        input.AudienceBand.Should().Be(band);
    }

    [Fact]
    public void Create_ExplicitVerifiedFalse_OverridesTheTypeDefault_SoALookalikeStaysPossible()
    {
        var input = ParseCreate("""{ "displayName": "X", "handle": "x", "personaType": "agency", "verified": false, "voiceNotes": "v" }""");

        input.Verified.Should().BeFalse("SOC-052: an unverified lookalike of a verified-by-default type must stay possible");
    }

    [Fact]
    public void Create_EveryTextField_IsSanitized_NFR004()
    {
        var input = ParseCreate("""
            {
              "displayName": "<b>County</b> EM",
              "handle": "county_em",
              "personaType": "agency",
              "bio": "Official <script>alert(1)</script>updates",
              "voiceNotes": "Calm.<img src=x onerror=alert(1)> Factual.",
              "backstory": "Line one\nLine <i>two</i>"
            }
            """);

        input.DisplayName.Should().NotContain("<");
        input.Bio.Should().NotContain("<script").And.NotContain("alert(1)</script>");
        input.VoiceNotes.Should().NotContain("<img").And.NotContain("onerror");
        input.Backstory.Should().Contain("\n", "voice notes and backstory may span lines").And.NotContain("<i>");
    }

    [Theory]
    [InlineData("""{ "displayName": "X", "handle": "x", "personaType": "agency" }""")]
    [InlineData("""{ "displayName": "X", "handle": "x", "personaType": "agency", "voiceNotes": null }""")]
    [InlineData("""{ "displayName": "X", "handle": "x", "personaType": "agency", "voiceNotes": "   " }""")]
    [InlineData("""{ "displayName": "X", "handle": "x", "personaType": "agency", "voiceNotes": "<b></b>" }""")]
    public void Create_VoiceNotes_AreRequiredAndNonBlank(string json)
    {
        ParseCreateInvalid(json).Should().Be(PersonaTemplateMessages.VoiceNotesRequired);
    }

    [Fact]
    public void Create_OverLongVoiceNotes_AreRefused()
    {
        var json = JsonSerializer.Serialize(new Dictionary<string, object>
        {
            ["displayName"] = "X",
            ["handle"] = "x",
            ["personaType"] = "agency",
            ["voiceNotes"] = new string('v', 4001),
        });

        ParseCreateInvalid(json).Should().Be(PersonaAdminMessages.VoiceNotesLength);
    }

    [Theory]
    [InlineData("organizationId")]
    [InlineData("kind")]
    [InlineData("id")]
    [InlineData("archived")]
    [InlineData("avatarMediaId")]
    public void Create_UnknownField_IsRefused_NeverIgnored(string field)
    {
        var message = ParseCreateInvalid(
            $$"""{ "displayName": "X", "handle": "x", "personaType": "agency", "voiceNotes": "v", "{{field}}": "z" }""");

        message.Should().Be(PersonaTemplateMessages.UnknownField(field));
        message.Should().Be(
            $"Unknown field '{field}'. Allowed fields: displayName, handle, personaType, audienceBand, verified, bio, voiceNotes, backstory, avatarLibraryId, avatarOrganizationMediaId.");
    }

    [Theory]
    [InlineData("""{ "handle": "x", "personaType": "agency", "voiceNotes": "v" }""", "displayName is required.")]
    [InlineData("""{ "displayName": "X", "personaType": "agency", "voiceNotes": "v" }""", "handle is required.")]
    [InlineData("""{ "displayName": "X", "handle": "x", "voiceNotes": "v" }""", "personaType is required.")]
    [InlineData("""{ "displayName": "X", "handle": "bad handle!", "personaType": "agency", "voiceNotes": "v" }""", PersonaAdminMessages.HandleFormat)]
    [InlineData("[]", PersonaTemplateMessages.CreateBodyNotObject)]
    public void Create_InvalidBodies_AreRefused(string json, string expected)
    {
        ParseCreateInvalid(json).Should().Be(expected);
    }

    [Fact]
    public void Patch_Empty_IsAValidNoOp()
    {
        var patch = ParsePatch("{}");

        patch.PresentFieldNames.Should().BeEmpty();
    }

    [Fact]
    public void Patch_NullBioAndBackstory_Clear_AndNullBand_MeansTheTypeDefault()
    {
        var patch = ParsePatch("""{ "bio": null, "backstory": null, "audienceBand": null }""");

        patch.Bio.Should().Be(new PatchField<string?>(true, null));
        patch.Backstory.Should().Be(new PatchField<string?>(true, null));
        patch.AudienceBand.Should().Be(new PatchField<string?>(true, null));
    }

    [Theory]
    [InlineData("""{ "voiceNotes": null }""", PersonaTemplateMessages.VoiceNotesRequired)]
    [InlineData("""{ "voiceNotes": "" }""", PersonaTemplateMessages.VoiceNotesRequired)]
    [InlineData("""{ "handle": null }""", PersonaAdminMessages.HandleNull)]
    [InlineData("""{ "verified": null }""", PersonaAdminMessages.VerifiedNull)]
    [InlineData("""{ "kind": "org" }""", null)]
    public void Patch_InvalidValues_AreRefused(string json, string? expected)
    {
        var refused = PersonaTemplateRequestParser.TryParsePatch(Parse(json), out _, out var error);

        refused.Should().BeFalse();
        error.Should().Be(expected ?? PersonaTemplateMessages.UnknownField("kind"));
    }

    [Fact]
    public void Patch_PersonaTypeChange_ReDerivesKind_AndANullBandTakesTheNewTypesDefault()
    {
        var template = new Pulse.WebApi.Data.Entities.PersonaTemplate
        {
            DisplayName = "X",
            Handle = "x",
            Kind = "human",
            PersonaType = "citizen",
            AudienceBand = "nano",
            VoiceNotes = "v",
        };

        ParsePatch("""{ "personaType": "news-outlet", "audienceBand": null }""").ApplyTo(template).Should().BeTrue();

        template.Kind.Should().Be("org", "kind is derived from the type, never authored");
        template.AudienceBand.Should().Be("large");
    }

    [Theory]
    [InlineData("county_em", new string[0], "county_em_copy")]
    [InlineData("county_em", new[] { "county_em_copy" }, "county_em_copy2")]
    [InlineData("county_em", new[] { "COUNTY_EM_COPY", "county_em_copy2" }, "county_em_copy3")]
    [InlineData("@legacy_handle", new string[0], "legacy_handle_copy")]
    [InlineData("abcdefghijklmnopqrstuvwxyz0123", new string[0], "abcdefghijklmnopqrstuvwxy_copy")]
    [InlineData("abcdefghijklmnopqrstuvwxyz0123", new[] { "abcdefghijklmnopqrstuvwxy_copy" }, "abcdefghijklmnopqrstuvwx_copy2")]
    public void CloneHandle_AppendsCopy_ThenCopyN_CuttingTheBaseToStayWithin30(string source, string[] taken, string expected)
    {
        var handle = PersonaTemplateService.CloneHandle(source, taken.ToHashSet(System.StringComparer.OrdinalIgnoreCase));

        handle.Should().Be(expected);
        handle.Length.Should().BeLessThanOrEqualTo(PersonaHandleRule.MaxLength);
        PersonaHandleRule.TryNormalize(handle, out _, out _).Should().BeTrue("a clone's handle must itself follow the handle rule");
    }

    private static JsonElement Parse(string json)
    {
        using var document = JsonDocument.Parse(json);
        return document.RootElement.Clone();
    }

    private static PersonaTemplateInput ParseCreate(string json)
    {
        PersonaTemplateRequestParser.TryParseCreate(Parse(json), out var input, out var error).Should().BeTrue(error);
        return input!;
    }

    private static string ParseCreateInvalid(string json)
    {
        PersonaTemplateRequestParser.TryParseCreate(Parse(json), out _, out var error).Should().BeFalse();
        return error!;
    }

    private static PersonaTemplatePatch ParsePatch(string json)
    {
        PersonaTemplateRequestParser.TryParsePatch(Parse(json), out var patch, out var error).Should().BeTrue(error);
        return patch!;
    }
}
