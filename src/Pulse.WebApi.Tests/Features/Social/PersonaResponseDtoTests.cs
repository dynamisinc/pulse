namespace Pulse.WebApi.Tests.Features.Social;

using System;
using System.Linq;
using System.Text;
using System.Text.Json;
using FluentAssertions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Social;
using Xunit;

/// <summary>
/// Model-only (no database, so plain <see cref="FactAttribute"/>) coverage of
/// <c>PersonaResponseDto.FromPersona</c> after <c>profiles-social-graph/06</c>: the projection must return the
/// PERSISTED presentation values, never the removed B1 stand-ins (<c>"citizen"</c>, <c>"micro"</c>, <c>0</c>,
/// the fixed <c>2026-01-01</c> instant, the blanket <c>bio</c> omission), while <c>avatarColor</c>/
/// <c>initials</c> stay derived and the frozen wire shape (<c>features/personas/types.ts:84-101</c>) is
/// unchanged.
/// </summary>
public sealed class PersonaResponseDtoTests
{
    private static readonly DateTimeOffset AuthoredJoinedAt = new(2024, 3, 9, 8, 30, 0, TimeSpan.Zero);

    private static Persona AuthoredPersona() => new()
    {
        Id = Guid.NewGuid(),
        ExerciseId = Guid.NewGuid(),
        DisplayName = "The Scoop",
        Handle = "TheScoopHQ",
        Kind = "org",
        Verified = false,
        PersonaTemplateId = null,
        Bio = "The stories they don't want you to see.",
        PersonaType = "influencer",
        AudienceBand = "mid",
        AudienceMagnitude = 50186,
        JoinedAt = AuthoredJoinedAt,
    };

    [Fact]
    public void FromPersona_ProjectsThePersistedPresentationValues_NotTheB1StandIns()
    {
        var persona = AuthoredPersona();

        var dto = PersonaResponseDto.FromPersona(persona);

        dto.AudienceBand.Should().Be("mid", "the band comes from the entity, not the 'micro' stand-in");
        dto.FollowerCount.Should().Be(
            50186, "followerCount is the persisted SOC-054 magnitude, not the stand-in 0");
        dto.Bio.Should().Be(
            "The stories they don't want you to see.", "bio is projected now, no longer omitted unconditionally");
        dto.JoinedAt.Should().Be(
            "2024-03-09T08:30:00.000Z",
            "joinedAt is the persisted SCENARIO instant (COR-053), emitted in the frontend mock's own "
            + "toISOString() format so the mock→live flip changes no rendered dateline (WR-004)");
    }

    [Fact]
    public void FromPersona_ComposesTheDisplayedFollowerCount_MagnitudePlusRealInboundEdges()
    {
        // profiles-social-graph/07 AC3: displayed follower count = AudienceMagnitude + real inbound edges.
        var dto = PersonaResponseDto.FromPersona(AuthoredPersona(), inboundFollowEdges: 3, outboundFollowEdges: 7);

        dto.FollowerCount.Should().Be(
            50189, "the displayed follower count is the SOC-054 magnitude PLUS the real inbound follow edges");
        dto.AudienceMagnitude.Should().Be(
            50186,
            "the magnitude term is emitted on its own so audienceReach() — which takes magnitude and edges "
            + "SEPARATELY — can never be handed the composite and double-count the edges");
        dto.FollowerCount.Should().Be(
            dto.AudienceMagnitude + 3, "edges are recoverable as followerCount - audienceMagnitude");
    }

    [Fact]
    public void FromPersona_FollowingCount_IsRealOutboundEdgesOnly_MagnitudeNeverInflatesIt()
    {
        // profiles-social-graph/07 AC3: SOC-054's magnitude is a FOLLOWER-side construct only.
        var dto = PersonaResponseDto.FromPersona(AuthoredPersona(), inboundFollowEdges: 3, outboundFollowEdges: 7);

        dto.FollowingCount.Should().Be(
            7, "the following count is real outbound edges only — the audience magnitude never contributes");

        var noEdges = PersonaResponseDto.FromPersona(AuthoredPersona());
        noEdges.FollowingCount.Should().Be(
            0,
            "a persona with a 50K audience magnitude and no outbound edges follows NOBODY — a magnitude-derived "
            + "following count would be a fabrication");
        noEdges.FollowerCount.Should().Be(50186, "with no edges the displayed count is the magnitude alone");
    }

    [Fact]
    public void StaffFromPersona_ComposesTheSameCounts_TheFollowGraphIsNotStaffOnlyData()
    {
        var dto = StaffPersonaResponseDto.FromPersona(AuthoredPersona(), inboundFollowEdges: 3, outboundFollowEdges: 7);

        dto.FollowerCount.Should().Be(50189);
        dto.AudienceMagnitude.Should().Be(50186);
        dto.FollowingCount.Should().Be(
            7, "only personaType widens the staff shape — the follow counts are identical in both worlds");
    }

    [Fact]
    public void FromPersona_JoinedAt_MatchesJavaScriptToISOString_ForANonUtcOffsetToo()
    {
        var persona = AuthoredPersona();
        // A persisted instant with a non-zero offset must normalize to UTC first, exactly as Date#toISOString
        // does — otherwise the same instant would render as a different dateline than the mock's.
        persona.JoinedAt = new DateTimeOffset(2025, 7, 8, 14, 0, 0, TimeSpan.FromHours(2));

        PersonaResponseDto.FromPersona(persona).JoinedAt.Should().Be(
            "2025-07-08T12:00:00.000Z", "the wire instant is UTC with millisecond precision and a literal Z");
    }

    [Fact]
    public void FromPersona_StructurallyOmitsPersonaType_TheImpersonatorTellStaysStaffOnly()
    {
        var json = JsonSerializer.Serialize(PersonaResponseDto.FromPersona(AuthoredPersona()));

        using var document = JsonDocument.Parse(json);
        document.RootElement.TryGetProperty("personaType", out _).Should().BeFalse(
            "the archetype labels exactly one seeded account 'bad-actor' — emitting it to a participant would "
            + "be a machine-readable flag on the SOC-052 lookalike, which D1-008 forbids");
        typeof(PersonaResponseDto).GetProperty("PersonaType").Should().BeNull(
            "the omission is STRUCTURAL — there is no property to populate, so it cannot be reintroduced by "
            + "an accidental edit to the factory");
    }

    [Fact]
    public void StaffFromPersona_CarriesPersonaType_AndTheSameParticipantFields()
    {
        var persona = AuthoredPersona();

        var dto = StaffPersonaResponseDto.FromPersona(persona);

        dto.PersonaType.Should().Be(
            "influencer", "the staff console's persona picker filters and labels on the archetype (COR-020)");
        dto.AudienceBand.Should().Be("mid");
        dto.FollowerCount.Should().Be(50186);
        dto.JoinedAt.Should().Be("2024-03-09T08:30:00.000Z", "both worlds render the same scenario instant");
        dto.AvatarColor.Should().Be(
            PersonaResponseDto.FromPersona(persona).AvatarColor,
            "the derived avatar is identical in both worlds — the split is about the archetype only");
    }

    [Fact]
    public void StaffFromPersona_ProjectsTheCastableGate_TheParticipantShapeNever()
    {
        // persona-management 07 (#971): the staff shape carries `castable` for the "Include in AI cast" switch. The
        // participant shape never does (XC-002): it would single out the lookalike on the wire, the same defect as
        // leaking personaType to a participant. Pinned by reflection so a future edit cannot add it by accident.
        var persona = AuthoredPersona();
        persona.Castable = false;

        using var staff = JsonDocument.Parse(JsonSerializer.Serialize(StaffPersonaResponseDto.FromPersona(persona)));
        staff.RootElement.GetProperty("castable").GetBoolean().Should().BeFalse();
        persona.Castable = true;
        StaffPersonaResponseDto.FromPersona(persona).Castable.Should().BeTrue();

        using var participant = JsonDocument.Parse(JsonSerializer.Serialize(PersonaResponseDto.FromPersona(persona)));
        participant.RootElement.TryGetProperty("castable", out _).Should().BeFalse();
        typeof(PersonaResponseDto).GetProperties()
            .Select(property => property.Name)
            .Should().NotContain(name => name.Contains("Castable", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public void StaffFromPersona_CarriesImitatesPersonaId_AndEmitsNullWhenUnset()
    {
        // demo-feedback story 33 (DF-49): the client types it `string | null`, so an unset value is sent as null.
        var target = Guid.NewGuid();
        var persona = AuthoredPersona();
        persona.ImitatesPersonaId = target;

        StaffPersonaResponseDto.FromPersona(persona).ImitatesPersonaId.Should().Be(target.ToString());

        using var unset = JsonDocument.Parse(JsonSerializer.Serialize(StaffPersonaResponseDto.FromPersona(AuthoredPersona())));
        unset.RootElement.GetProperty("imitatesPersonaId").ValueKind.Should().Be(
            JsonValueKind.Null, "the staff shape always carries the key, null for none");
    }

    [Fact]
    public void FromPersona_StructurallyOmitsImitatesPersonaId_TheNamedPairStaysStaffOnly()
    {
        var persona = AuthoredPersona();
        persona.ImitatesPersonaId = Guid.NewGuid();

        using var document = JsonDocument.Parse(JsonSerializer.Serialize(PersonaResponseDto.FromPersona(persona)));
        document.RootElement.TryGetProperty("imitatesPersonaId", out _).Should().BeFalse(
            "naming what an account imitates would be a machine-readable flag on the lookalike (XC-002, SOC-052)");
        typeof(PersonaResponseDto).GetProperty("ImitatesPersonaId").Should().BeNull(
            "the omission is structural: there is no property to populate");
    }

    [Fact]
    public void StaffFromPersona_CarriesCreatedByStaff_AsABooleanOnly()
    {
        // persona-management 03 (#55): the edit dialog offers the handle field only for a staff-created persona.
        var created = AuthoredPersona();
        created.CreatedByStaffUserId = Guid.NewGuid();

        StaffPersonaResponseDto.FromPersona(created).CreatedByStaff.Should().BeTrue();
        StaffPersonaResponseDto.FromPersona(AuthoredPersona()).CreatedByStaff.Should().BeFalse("a seeded persona was not created by staff");

        using var document = JsonDocument.Parse(JsonSerializer.Serialize(StaffPersonaResponseDto.FromPersona(created)));
        document.RootElement.GetProperty("createdByStaff").GetBoolean().Should().BeTrue();
        document.RootElement.TryGetProperty("createdByStaffUserId", out _).Should().BeFalse("never the staff user's id");
        document.RootElement.GetRawText().Should().NotContain(created.CreatedByStaffUserId.Value.ToString());
    }

    [Fact]
    public void FromPersona_StructurallyOmitsCreatedByStaff_AuthoringStateStaysStaffOnly()
    {
        var persona = AuthoredPersona();
        persona.CreatedByStaffUserId = Guid.NewGuid();

        using var document = JsonDocument.Parse(JsonSerializer.Serialize(PersonaResponseDto.FromPersona(persona)));
        document.RootElement.TryGetProperty("createdByStaff", out _).Should().BeFalse("XC-002: staff authoring state never reaches a participant");
        document.RootElement.TryGetProperty("createdByStaffUserId", out _).Should().BeFalse();
        typeof(PersonaResponseDto).GetProperty("CreatedByStaff").Should().BeNull("the omission is structural");
        typeof(PersonaResponseDto).GetProperty("CreatedByStaffUserId").Should().BeNull();
    }

    [Fact]
    public void FromPersona_KeepsAvatarColorAndInitials_DerivedAndStable()
    {
        var persona = AuthoredPersona();

        var first = PersonaResponseDto.FromPersona(persona);
        var second = PersonaResponseDto.FromPersona(persona);

        first.Initials.Should().Be("TS", "initials stay DERIVED from displayName — no column stores them");
        first.AvatarColor.Should().MatchRegex("^#[0-9A-Fa-f]{6}$");
        second.AvatarColor.Should().Be(
            first.AvatarColor, "the avatar color stays DERIVED from the handle and is stable across reads");
    }

    [Theory]
    [InlineData("The Scoop", "TS")] // ordinary names are unchanged
    [InlineData("mayor's office", "MO")]
    [InlineData("Fairhaven", "F")]
    [InlineData("\U0001F30A Fairhaven Water", "FW")] // emoji-leading: no lone surrogate (it serialized as U+FFFD)
    [InlineData("\U0001F30A\U0001F525 \U0001F4A7", "")] // all emoji: empty, never U+FFFD
    [InlineData("(Fairhaven) -- water", "FW")] // punctuation-leading word, and a word with no letter skipped
    [InlineData("Пожарная служба", "ПС")] // non-Latin script, uppercased invariantly
    [InlineData("東京 消防庁", "東消")] // no case: kept as is
    [InlineData("\U00010428\U0001042F test", "\U00010400T")] // astral letter: a whole Rune, uppercased
    [InlineData("911 Dispatch", "9D")]
    [InlineData("  spaced\tout\nname ", "SO")] // any whitespace separates words
    public void Initials_AreTheFirstLetterOrDigitRuneOfUpToTwoWords_NeverALoneSurrogate(string displayName, string expected)
    {
        var persona = AuthoredPersona();
        persona.DisplayName = displayName;

        var dto = PersonaResponseDto.FromPersona(persona);

        dto.Initials.Should().Be(expected);
        dto.Initials.EnumerateRunes().Should().NotContain(Rune.ReplacementChar, "no ill-formed UTF-16 reaches the wire");
        JsonSerializer.Serialize(dto).Should().NotContain("\\uFFFD").And.NotContain("\uFFFD");
    }

    [Fact]
    public void FromPersona_NullBio_OmitsTheKeyEntirely_RatherThanEmittingNull()
    {
        var persona = AuthoredPersona();
        persona.Bio = null;

        var json = JsonSerializer.Serialize(PersonaResponseDto.FromPersona(persona));

        using var document = JsonDocument.Parse(json);
        document.RootElement.TryGetProperty("bio", out _).Should().BeFalse(
            "bio is OPTIONAL in the frozen client contract — an absent bio is omitted, never emitted as null");
    }

    [Fact]
    public void FromPersona_CarriesNoProvenanceOrOperatorField_XC002()
    {
        var json = JsonSerializer.Serialize(PersonaResponseDto.FromPersona(AuthoredPersona()));

        using var document = JsonDocument.Parse(json);
        foreach (var forbidden in new[]
                 { "origin", "actingHumanId", "createdWallClock", "injectId", "operatorId", "sessionId" })
        {
            document.RootElement.TryGetProperty(forbidden, out _).Should().BeFalse(
                $"'{forbidden}' must be wire-ABSENT on a participant-facing persona payload (XC-002)");
        }
    }

    [Fact]
    public void FromPersona_NeverFlagsAnUnverifiedLookalike_TheAbsentSealIsTheOnlySignal()
    {
        // SOC-052 / D1-008, asserted on the field that actually carried the tell: a bad-actor persona and an
        // ordinary citizen must serialize to payloads that differ in NOTHING a client could branch on except
        // `verified`. Before the WR-001 fix this was false — `personaType: "bad-actor"` was on the wire.
        var lookalike = AuthoredPersona();
        lookalike.DisplayName = "Fairhaven Water Update";
        lookalike.Handle = "FairhavenWaterUpd";
        lookalike.PersonaType = "bad-actor";
        lookalike.Verified = false;

        // Identical in EVERY respect except the archetype — same ids, so any byte of difference in the two
        // payloads can only come from personaType.
        var ordinary = AuthoredPersona();
        ordinary.Id = lookalike.Id;
        ordinary.ExerciseId = lookalike.ExerciseId;
        ordinary.DisplayName = "Fairhaven Water Update";
        ordinary.Handle = "FairhavenWaterUpd";
        ordinary.PersonaType = "citizen";
        ordinary.Verified = false;

        var lookalikeJson = JsonSerializer.Serialize(PersonaResponseDto.FromPersona(lookalike));
        var ordinaryJson = JsonSerializer.Serialize(PersonaResponseDto.FromPersona(ordinary));

        lookalikeJson.Should().Be(
            ordinaryJson,
            "the archetype must make NO difference to a participant payload — otherwise the platform is "
            + "flagging the lookalike for any client that reads the field (D1-008)");
        lookalikeJson.Should().NotContain(
            "bad-actor", "the bad-actor archetype must never appear anywhere in a participant response");

        using var document = JsonDocument.Parse(lookalikeJson);
        document.RootElement.GetProperty("verified").GetBoolean().Should().BeFalse(
            "the ABSENT verified seal is the only trust signal a participant ever sees (SOC-052)");
        foreach (var forbidden in new[]
                 { "personaType", "castable", "suspected", "impersonator", "flagged", "trustWarning", "isFake" })
        {
            document.RootElement.TryGetProperty(forbidden, out _).Should().BeFalse(
                $"the platform never flags a lookalike — '{forbidden}' must not exist on the wire (D1-008)");
        }
    }
}
