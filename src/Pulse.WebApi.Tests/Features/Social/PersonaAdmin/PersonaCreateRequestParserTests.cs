namespace Pulse.WebApi.Tests.Features.Social.PersonaAdmin;

using System;
using System.Text.Json;
using FluentAssertions;
using Pulse.WebApi.Features.Ops.EngineContentSeed;
using Pulse.WebApi.Features.Social.PersonaAdmin;
using Xunit;

/// <summary>
/// persona-management 03 (#55), at the parser: the strict <c>POST /api/staff/personas</c> body (required fields,
/// unknown properties, closed vocabularies), the shared handle rule, the type → kind / default band table, and the
/// handle field the persona PATCH gained. Pure, no database. The HTTP behaviour is in
/// <see cref="PersonaAdminCreateEndpointTests"/> and <see cref="PersonaAdminHandleEditTests"/>.
/// </summary>
public sealed class PersonaCreateRequestParserTests
{
    private static readonly Guid SomeMediaId = Guid.Parse("6f1c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f");

    // ---- Handle rule (decision 2) ----

    [Theory]
    [InlineData("KestrelWater", "KestrelWater")]
    [InlineData("@KestrelWater", "KestrelWater")]
    [InlineData("  @Kestrel_Water_01  ", "Kestrel_Water_01")]
    [InlineData("a", "a")]
    [InlineData("_", "_")]
    [InlineData("abcdefghijklmnopqrstuvwxyz0123", "abcdefghijklmnopqrstuvwxyz0123")]
    [InlineData("@abcdefghijklmnopqrstuvwxyz0123", "abcdefghijklmnopqrstuvwxyz0123")]
    public void HandleRule_TrimsAndStripsOneLeadingAt_ThenAccepts(string raw, string expected)
    {
        PersonaHandleRule.TryNormalize(raw, out var handle, out var error).Should().BeTrue(error);
        handle.Should().Be(expected, "the stored form never carries the @");
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("@")]
    [InlineData("@@KestrelWater")]
    [InlineData("Kestrel Water")]
    [InlineData("Kestrel-Water")]
    [InlineData("Kestrel.Water")]
    [InlineData("abcdefghijklmnopqrstuvwxyz01234")]
    [InlineData("Késtrel")]
    [InlineData("Kеstrel")] // Cyrillic е
    [InlineData("<b>x</b>")]
    [InlineData("Kes\ntrel")]
    [InlineData("Kestrel@")]
    public void HandleRule_RefusesAnythingElse_WithTheFormatMessage(string raw)
    {
        PersonaHandleRule.TryNormalize(raw, out var handle, out var error).Should().BeFalse();
        handle.Should().BeNull();
        error.Should().Be(PersonaAdminMessages.HandleFormat);
    }

    [Fact]
    public void HandleRule_RefusesAFarOversizedValue_BeforeAnyWork()
    {
        PersonaHandleRule.TryNormalize(new string('a', 10_000), out _, out var error).Should().BeFalse();
        error.Should().Be(PersonaAdminMessages.HandleFormat);
    }

    // ---- Type → kind and default band ----

    [Theory]
    [InlineData("agency", "org", "large")]
    [InlineData("news-outlet", "org", "large")]
    [InlineData("weather-scientific", "org", "mid")]
    [InlineData("business", "org", "mid")]
    [InlineData("influencer", "human", "mid")]
    [InlineData("citizen", "human", "nano")]
    [InlineData("bad-actor", "human", "micro")]
    public void TypeTable_DerivesKind_AndDefaultsTheBand(string personaType, string kind, string band)
    {
        var request = ParseValid($$"""{ "displayName": "X", "handle": "x", "personaType": "{{personaType}}" }""");

        request.AudienceBand.Should().Be(band, "the band defaults from the type when none is named");
        request.TryNormalize(out _, out var derivedKind, out _).Should().BeTrue();
        derivedKind.Should().Be(kind, "kind is derived from the type, never asked");
    }

    [Fact]
    public void TypeTable_CoversExactlyTheClosedPersonaTypeVocabulary()
    {
        PersonaTypeDefaults.PersonaTypes.Should().Equal(PersonaCastSeeder.KnownPersonaTypes,
            "every PersonaType union value needs a kind and a default band, and nothing else may be accepted");
    }

    [Fact]
    public void ExplicitBand_OverridesTheTypeDefault()
    {
        ParseValid("""{ "displayName": "X", "handle": "x", "personaType": "agency", "audienceBand": "mega" }""")
            .AudienceBand.Should().Be("mega");
        ParseValid("""{ "displayName": "X", "handle": "x", "personaType": "agency", "audienceBand": null }""")
            .AudienceBand.Should().Be("large", "null means the type's default, like an absent band");
    }

    // ---- Full body ----

    [Fact]
    public void FullBody_ParsesEveryField_Normalized()
    {
        var request = ParseValid($$"""
            {
              "displayName": "  Kestrel <b>Water</b> Authority ",
              "handle": "@KestrelWater",
              "personaType": "agency",
              "audienceBand": "large",
              "verified": true,
              "avatarMediaId": "{{SomeMediaId}}"
            }
            """);

        request.DisplayName.Should().Be("Kestrel Water Authority", "markup is stripped and the value trimmed (NFR-004)");
        request.Handle.Should().Be("KestrelWater");
        request.PersonaType.Should().Be("agency");
        request.AudienceBand.Should().Be("large");
        request.Verified.Should().BeTrue();
        request.AvatarMediaId.Should().Be(SomeMediaId);
    }

    [Fact]
    public void OptionalFields_Default_VerifiedFalse_NoAvatar()
    {
        var request = ParseValid("""{ "displayName": "Resident", "handle": "res1", "personaType": "citizen", "avatarMediaId": null }""");

        request.Verified.Should().BeFalse();
        request.AvatarMediaId.Should().BeNull();
    }

    [Theory]
    [InlineData("""{ "handle": "x", "personaType": "agency" }""", PersonaAdminMessages.DisplayNameRequired)]
    [InlineData("""{ "displayName": "X", "personaType": "agency" }""", PersonaAdminMessages.HandleRequired)]
    [InlineData("""{ "displayName": "X", "handle": "x" }""", PersonaAdminMessages.PersonaTypeRequired)]
    [InlineData("""{}""", PersonaAdminMessages.DisplayNameRequired)]
    [InlineData("""{ "displayName": null, "handle": "x", "personaType": "agency" }""", PersonaAdminMessages.DisplayNameNull)]
    [InlineData("""{ "displayName": "X", "handle": null, "personaType": "agency" }""", PersonaAdminMessages.HandleRequired)]
    [InlineData("""{ "displayName": "X", "handle": "x", "personaType": null }""", PersonaAdminMessages.PersonaTypeRequired)]
    [InlineData("""{ "displayName": "X", "handle": 5, "personaType": "agency" }""", PersonaAdminMessages.HandleType)]
    [InlineData("""{ "displayName": "X", "handle": "a b", "personaType": "agency" }""", PersonaAdminMessages.HandleFormat)]
    [InlineData("""{ "displayName": "   ", "handle": "x", "personaType": "agency" }""", PersonaAdminMessages.DisplayNameLength)]
    [InlineData("""{ "displayName": "X", "handle": "x", "personaType": "agency", "verified": null }""", PersonaAdminMessages.VerifiedNull)]
    [InlineData("""{ "displayName": "X", "handle": "x", "personaType": "agency", "verified": "yes" }""", PersonaAdminMessages.VerifiedType)]
    [InlineData("""{ "displayName": "X", "handle": "x", "personaType": "agency", "avatarMediaId": "nope" }""", PersonaAdminMessages.AvatarMediaNotFound)]
    [InlineData("""{ "displayName": "X", "handle": "x", "personaType": "agency", "avatarMediaId": "00000000-0000-0000-0000-000000000000" }""", PersonaAdminMessages.AvatarMediaNotFound)]
    public void InvalidValues_AreRefused_WithTheirMessage(string json, string expected)
    {
        ParseInvalid(json).Should().Be(expected);
    }

    [Theory]
    [InlineData("Agency")]
    [InlineData("bad_actor")]
    [InlineData("journalist")]
    [InlineData("")]
    public void PersonaType_OutsideTheUnion_IsRefused(string personaType)
    {
        ParseInvalid($$"""{ "displayName": "X", "handle": "x", "personaType": "{{personaType}}" }""")
            .Should().Be(PersonaAdminMessages.PersonaTypeInvalid);
        PersonaAdminMessages.PersonaTypeInvalid.Should().Be(
            "personaType must be one of: agency, bad-actor, business, citizen, influencer, news-outlet, weather-scientific.");
    }

    [Theory]
    [InlineData("\"Large\"")]
    [InlineData("\"huge\"")]
    [InlineData("3")]
    public void AudienceBand_OutsideTheUnion_IsRefused(string band)
    {
        ParseInvalid($$"""{ "displayName": "X", "handle": "x", "personaType": "agency", "audienceBand": {{band}} }""")
            .Should().Be(PersonaAdminMessages.AudienceBandInvalid);
        PersonaAdminMessages.AudienceBandInvalid.Should().Be("audienceBand must be one of: nano, micro, mid, large, mega.");
    }

    [Theory]
    [InlineData("exerciseId")]
    [InlineData("kind")]
    [InlineData("castable")]
    [InlineData("location")]
    [InlineData("Handle")]
    [InlineData("createdByStaffUserId")]
    public void UnknownProperty_IsRefused_NamingTheAllowedFields(string field)
    {
        var message = ParseInvalid($$"""{ "displayName": "X", "handle": "x", "personaType": "agency", "{{field}}": "v" }""");

        message.Should().Be(PersonaAdminMessages.UnknownCreateField(field));
        message.Should().Be(
            $"Unknown field '{field}'. Allowed fields: displayName, handle, personaType, audienceBand, verified, avatarMediaId, "
            + "templateId, bio, voiceNotes, backstory.");
    }

    [Fact]
    public void RepeatedField_IsRefused()
    {
        ParseInvalid("""{ "displayName": "X", "handle": "x", "handle": "y", "personaType": "agency" }""")
            .Should().Be(PersonaAdminMessages.DuplicateField("handle"));
    }

    [Theory]
    [InlineData("[]")]
    [InlineData("\"x\"")]
    [InlineData("null")]
    public void NonObjectBody_IsRefused(string json)
    {
        ParseInvalid(json).Should().Be(PersonaAdminMessages.CreateBodyNotObject);
    }

    [Fact]
    public void TryNormalize_IsIdempotent_SoTheServiceCanReapplyIt()
    {
        var parsed = ParseValid("""{ "displayName": " Kestrel <i>EM</i> ", "handle": "@Kestrel", "personaType": "influencer" }""");

        parsed.TryNormalize(out var again, out _, out _).Should().BeTrue();
        again.Should().Be(parsed);
    }

    [Fact]
    public void TryNormalize_OnADirectlyBuiltRequest_AppliesEveryRule()
    {
        // The future content-pack applier builds the request in process (ADMIN-IDENTITY-MODEL §6.1).
        var request = new PersonaCreateRequest { DisplayName = "X", Handle = "@has space", PersonaType = "agency" };

        request.TryNormalize(out _, out _, out var error).Should().BeFalse();
        error.Should().Be(PersonaAdminMessages.HandleFormat);
    }

    // ---- The PATCH's handle field (decision 4) ----

    [Fact]
    public void Patch_Handle_IsParsed_Normalized()
    {
        using var document = JsonDocument.Parse("""{ "handle": "  @Kestrel_Fixed " }""");
        PersonaProfilePatchParser.TryParse(document.RootElement, out var patch, out var error).Should().BeTrue(error);

        patch!.Handle.Should().Be(new PatchField<string>(true, "Kestrel_Fixed"));
        patch.PresentFieldNames.Should().Equal("handle");
    }

    [Theory]
    [InlineData("""{ "handle": null }""", PersonaAdminMessages.HandleNull)]
    [InlineData("""{ "handle": 3 }""", PersonaAdminMessages.HandleType)]
    [InlineData("""{ "handle": "bad handle" }""", PersonaAdminMessages.HandleFormat)]
    public void Patch_Handle_InvalidValues_AreRefused(string json, string expected)
    {
        using var document = JsonDocument.Parse(json);
        PersonaProfilePatchParser.TryParse(document.RootElement, out _, out var error).Should().BeFalse();
        error.Should().Be(expected);
    }

    [Fact]
    public void HandleMessages_AreTheContractTexts()
    {
        PersonaAdminMessages.HandleTaken("KestrelWater").Should().Be("@KestrelWater is already used in this exercise.");
        PersonaAdminMessages.HandleLocked.Should().Be("This handle can no longer change: the persona has already been used.");
    }

    private static PersonaCreateRequest ParseValid(string json)
    {
        using var document = JsonDocument.Parse(json);
        PersonaCreateRequestParser.TryParse(document.RootElement, out var request, out var error).Should().BeTrue(error);
        return request!;
    }

    private static string ParseInvalid(string json)
    {
        using var document = JsonDocument.Parse(json);
        PersonaCreateRequestParser.TryParse(document.RootElement, out var request, out var error).Should().BeFalse();
        request.Should().BeNull();
        return error!;
    }
}
