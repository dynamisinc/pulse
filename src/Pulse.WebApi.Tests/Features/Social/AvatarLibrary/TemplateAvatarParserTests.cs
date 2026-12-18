namespace Pulse.WebApi.Tests.Features.Social.AvatarLibrary;

using System;
using System.Text.Json;
using FluentAssertions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Social.PersonaLibrary;
using Xunit;

/// <summary>
/// persona-management 05 (#57): the two template avatar fields in the strict template parser. Pure, Docker-free.
/// </summary>
public sealed class TemplateAvatarParserTests
{
    private const string Both = "Send either avatarLibraryId or avatarOrganizationMediaId, not both.";

    private static readonly Guid MediaId = Guid.Parse("6f1c2b4e-1111-4a2b-9c3d-0123456789ab");

    [Fact]
    public void Create_AcceptsALibraryIdOrAnOrganizationImage()
    {
        Create("""{ "avatarLibraryId": "citizen/citizen-01" }""").AvatarLibraryId.Should().Be("citizen/citizen-01");
        Create($$"""{ "avatarOrganizationMediaId": "{{MediaId}}" }""").AvatarOrganizationMediaId.Should().Be(MediaId);
        var none = Create("""{ "avatarLibraryId": null, "avatarOrganizationMediaId": null }""");
        none.AvatarLibraryId.Should().BeNull();
        none.AvatarOrganizationMediaId.Should().BeNull();
    }

    [Fact]
    public void Create_WithBothSources_Is400_WithTheAgreedWords()
    {
        PersonaTemplateRequestParser.TryParseCreate(
                Body($$"""{ "avatarLibraryId": "citizen/citizen-01", "avatarOrganizationMediaId": "{{MediaId}}" }"""), out _, out var error)
            .Should().BeFalse();
        error.Should().Be(Both);
        PersonaTemplateMessages.AvatarSourceConflict.Should().Be(Both, "the frontend mock matches this text");
    }

    [Fact]
    public void Patch_WithBothSourcesNonNull_Is400()
    {
        PersonaTemplateRequestParser.TryParsePatch(
                Parse($$"""{ "avatarLibraryId": "citizen/citizen-01", "avatarOrganizationMediaId": "{{MediaId}}" }"""), out _, out var error)
            .Should().BeFalse();
        error.Should().Be(Both);
    }

    [Fact]
    public void Patch_ThatSwitchesSource_SendsTheNewIdAndNullForTheOther_AndIsAccepted()
    {
        var template = new PersonaTemplate { DisplayName = "X", Handle = "x", AvatarLibraryId = "citizen/citizen-01" };

        Patch($$"""{ "avatarLibraryId": null, "avatarOrganizationMediaId": "{{MediaId}}" }""").ApplyTo(template).Should().BeTrue();

        template.AvatarLibraryId.Should().BeNull();
        template.AvatarOrganizationMediaId.Should().Be(MediaId);

        Patch("""{ "avatarLibraryId": "agency/agency-01", "avatarOrganizationMediaId": null }""").ApplyTo(template).Should().BeTrue();

        template.AvatarLibraryId.Should().Be("agency/agency-01");
        template.AvatarOrganizationMediaId.Should().BeNull();
    }

    [Fact]
    public void Patch_SettingOneSourceAlone_ClearsTheOther_AndNullClears()
    {
        var template = new PersonaTemplate { DisplayName = "X", Handle = "x", AvatarOrganizationMediaId = MediaId };

        Patch("""{ "avatarLibraryId": "citizen/citizen-01" }""").ApplyTo(template).Should().BeTrue();
        template.AvatarOrganizationMediaId.Should().BeNull("one avatar source at a time (CK_PersonaTemplates_OneAvatarSource)");

        Patch("""{ "avatarLibraryId": null }""").ApplyTo(template).Should().BeTrue();
        template.AvatarLibraryId.Should().BeNull();
    }

    [Theory]
    [InlineData("""{ "avatarLibraryId": 7 }""", "avatarLibraryId must be a library item id or null.")]
    [InlineData("""{ "avatarOrganizationMediaId": "not-a-guid" }""", "avatarOrganizationMediaId must be an image id or null.")]
    public void Patch_AWrongShape_Is400(string json, string expected)
    {
        PersonaTemplateRequestParser.TryParsePatch(Parse(json), out _, out var error).Should().BeFalse();
        error.Should().Be(expected);
    }

    private static PersonaTemplateInput Create(string avatarFields)
    {
        PersonaTemplateRequestParser.TryParseCreate(Body(avatarFields), out var input, out var error).Should().BeTrue(error);
        return input!;
    }

    private static PersonaTemplatePatch Patch(string json)
    {
        PersonaTemplateRequestParser.TryParsePatch(Parse(json), out var patch, out var error).Should().BeTrue(error);
        return patch!;
    }

    /// <summary>A minimal valid create body with the given avatar members merged in.</summary>
    private static JsonElement Body(string avatarFields)
    {
        var avatar = avatarFields.Trim().TrimStart('{').TrimEnd('}').Trim();
        return Parse($$"""{ "displayName": "X", "handle": "x_avatar", "personaType": "citizen", "voiceNotes": "v", {{avatar}} }""");
    }

    private static JsonElement Parse(string json)
    {
        using var document = JsonDocument.Parse(json);
        return document.RootElement.Clone();
    }
}
