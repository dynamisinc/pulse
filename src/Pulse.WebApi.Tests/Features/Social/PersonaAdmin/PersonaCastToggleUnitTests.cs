namespace Pulse.WebApi.Tests.Features.Social.PersonaAdmin;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using FluentAssertions;
using Pulse.Core.Features.Autonomy.Models;
using Pulse.Core.Features.Autonomy.Services;
using Pulse.Core.Features.Generation.Models;
using Pulse.Core.Features.Storylines.Models;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Roster;
using Pulse.WebApi.Features.Ops.EngineContentSeed;
using Pulse.WebApi.Features.Social.PersonaAdmin;
using Xunit;

/// <summary>
/// persona-management 07 (#971), the parts that need no database: the persona-type → engine-type map and the row
/// dossier, the live cast's admit / exclude / include precedence, the storyline merge, the cast-toggle body reader and the
/// roster workspace's binding warning.
/// </summary>
public sealed class PersonaCastToggleUnitTests
{
    [Theory]
    [InlineData("citizen", PersonaType.Resident)]
    [InlineData("agency", PersonaType.Agency)]
    [InlineData("news-outlet", PersonaType.Outlet)]
    [InlineData("influencer", PersonaType.Outlet)]
    [InlineData("bad-actor", PersonaType.Troll)]
    [InlineData("weather-scientific", PersonaType.Agency)]
    [InlineData("business", PersonaType.Helper)]
    public void EngineTypeFor_MapsEveryPersonaTypeByTomsTable(string personaType, PersonaType expected)
    {
        PersonaRowDossier.EngineTypeFor(personaType).Should().Be(expected);
    }

    [Fact]
    public void EngineTypeFor_CoversTheWholeClosedUnion_AndNothingElse()
    {
        PersonaCastSeeder.KnownPersonaTypes.Should().OnlyContain(type => PersonaRowDossier.EngineTypeFor(type) != null);
        PersonaRowDossier.EngineTypeFor("Agency").Should().BeNull("the union is lower case, compared ordinally");
        PersonaRowDossier.EngineTypeFor("cryptid").Should().BeNull();
        PersonaRowDossier.EngineTypeFor(null).Should().BeNull();
    }

    [Fact]
    public void TryBuild_TakesTheRowsFields_AndFallsBackToTheBio_ForVoiceNotes()
    {
        var persona = Row("KestrelWater", "agency");
        persona.VoiceNotes = "  Plain, procedural.  ";

        var dossier = PersonaRowDossier.TryBuild(persona)!;
        dossier.Handle.Should().Be("KestrelWater");
        dossier.DisplayName.Should().Be("Kestrel Water Authority");
        dossier.Type.Should().Be(PersonaType.Agency);
        dossier.VoiceNotes.Should().Be("Plain, procedural.");
        dossier.Style.Should().Be(new PersonaStyle(), "the default style");
        dossier.AudienceBand.Should().Be(persona.AudienceMagnitude);

        persona.VoiceNotes = null;
        PersonaRowDossier.TryBuild(persona)!.VoiceNotes.Should().Be("Water service updates.", "the bio stands in");
    }

    [Fact]
    public void TryBuild_AnUnknownType_IsNeverCast()
    {
        PersonaRowDossier.TryBuild(Row("Odd", "cryptid")).Should().BeNull();
    }

    [Fact]
    public void AdmitPersona_PutsANeverSeededPersonaIntoTheCastAndEveryStoryline_ExclusionWins()
    {
        var seeded = new EnginePersona(Guid.NewGuid(), Dossier("mvega_fh"));
        var registration = Registration(Cast(seeded));
        var storyline = Storyline.Create(Guid.NewGuid(), "t", "e", participatingPersonas: ["mvega_fh"]);
        var admitted = new EnginePersona(Guid.NewGuid(), Dossier("KestrelWater", PersonaType.Agency));

        registration.AdmitPersona(admitted);

        registration.PersonasByHandle.Should().ContainKey("kestrelwater", "the seeded comparer (case-insensitive) is kept");
        registration.AdmittedHandles.Should().Equal("KestrelWater");
        registration.StorylineParticipants(storyline).Select(p => p.InstanceId).Should().Equal(
            [seeded.InstanceId, admitted.InstanceId], "storyline participants first, then the live admissions");

        registration.ExcludePersona(admitted.InstanceId).Should().BeTrue();
        registration.PersonasByHandle.Should().NotContainKey("KestrelWater", "exclusion always wins");
        registration.AdmittedHandles.Should().BeEmpty();
        registration.StorylineParticipants(storyline).Select(p => p.InstanceId).Should().Equal([seeded.InstanceId]);

        registration.IncludePersona(admitted.InstanceId).Should().BeTrue();
        registration.PersonasByHandle["KestrelWater"].InstanceId.Should().Be(admitted.InstanceId, "an admitted persona can come back");

        registration.AdmitPersona(admitted);
        registration.AdmittedHandles.Should().Equal(["KestrelWater"], "admitting twice is idempotent");
    }

    [Fact]
    public void AdmitPersona_ASeededPersona_IsReIncluded_KeepingItsSeededDossier()
    {
        var seeded = new EnginePersona(Guid.NewGuid(), Dossier("FairhavenWaterUpd", PersonaType.Troll));
        var registration = Registration(Cast(seeded));
        registration.ExcludePersona(seeded.InstanceId);

        registration.AdmitPersona(new EnginePersona(seeded.InstanceId, Dossier("FairhavenWaterUpd", PersonaType.Resident)));

        registration.PersonasByHandle["FairhavenWaterUpd"].Should().BeSameAs(seeded);
        registration.AdmittedHandles.Should().BeEmpty("a seeded persona is not a live admission");
    }

    [Fact]
    public void AdmitPersona_UnderANewHandle_ReplacesTheSeededEntry_AndAnEarlierAdmission()
    {
        var seeded = new EnginePersona(Guid.NewGuid(), Dossier("OldHandle"));
        var registration = Registration(Cast(seeded));

        registration.AdmitPersona(new EnginePersona(seeded.InstanceId, Dossier("Renamed")));
        registration.AdmitPersona(new EnginePersona(seeded.InstanceId, Dossier("RenamedAgain")));

        registration.PersonasByHandle.Keys.Should().BeEquivalentTo(["RenamedAgain"]);
        registration.AdmittedHandles.Should().Equal(["RenamedAgain"]);
    }

    [Fact]
    public void AdmitPersona_AHandleCollidingWithAnotherSeededInstance_LosesToTheSeededOne()
    {
        var seeded = new EnginePersona(Guid.NewGuid(), Dossier("Taken"));
        var registration = Registration(Cast(seeded));

        registration.AdmitPersona(new EnginePersona(Guid.NewGuid(), Dossier("taken")));

        registration.PersonasByHandle["Taken"].Should().BeSameAs(seeded);
        registration.AdmittedHandles.Should().BeEmpty();
    }

    [Fact]
    public void StorylineParticipants_NamesEachPersonaOnce_AndSkipsAWithdrawnStorylineParticipant()
    {
        var a = new EnginePersona(Guid.NewGuid(), Dossier("a"));
        var b = new EnginePersona(Guid.NewGuid(), Dossier("b"));
        var registration = Registration(Cast(a, b));
        var storyline = Storyline.Create(Guid.NewGuid(), "t", "e", participatingPersonas: ["b", "a", "B"]);
        registration.ExcludePersona(b.InstanceId);

        registration.StorylineParticipants(storyline).Should().Equal([a]);
    }

    [Theory]
    [InlineData("""{ "castable": true }""", true)]
    [InlineData("""{"castable":false}""", false)]
    public void TryReadCastable_AcceptsExactlyTheContract(string body, bool expected)
    {
        PersonaAdminEndpoints.TryReadCastable(Encoding.UTF8.GetBytes(body), out var castable).Should().BeTrue();
        castable.Should().Be(expected);
    }

    [Theory]
    [InlineData("")]
    [InlineData("null")]
    [InlineData("true")]
    [InlineData("{}")]
    [InlineData("""{ "castable": "true" }""")]
    [InlineData("""{ "castable": null }""")]
    [InlineData("""{ "castable": 1 }""")]
    [InlineData("""{ "Castable": true }""")]
    [InlineData("""{ "castable": true, "reason": "x" }""")]
    [InlineData("""{ "castable": true, "castable": false }""")]
    [InlineData("""{ "castable": tru""")]
    public void TryReadCastable_RefusesAnyOtherBody(string body)
    {
        PersonaAdminEndpoints.TryReadCastable(Encoding.UTF8.GetBytes(body), out _).Should().BeFalse();
    }

    [Fact]
    public void CastMessages_AreTheContractTexts()
    {
        PersonaAdminMessages.CastParticipantBound.Should().Be(
            "This persona is a participant's account, so the AI cannot also post as it.");
        PersonaAdminMessages.CastArchived.Should().Be("This persona is archived. Restore it before adding it to the AI cast.");
        PersonaAdminMessages.CastRemovedByBinding("@KestrelCoEM").Should().Be(
            "@KestrelCoEM was taken out of the AI cast because a participant now posts as it.");
    }

    [Fact]
    public void RosterWorkspace_BindingACastableOrgPersona_WarnsOnce_AndListsItAsLeavingTheCast()
    {
        var org = new RosterPersonaRef(Guid.NewGuid(), "KestrelCoEM", "Kestrel County EM", "org", Archived: false, Castable: true);
        var workspace = new RosterWorkspace([], [], [org]);

        var outcomes = workspace.ApplyFile(
        [
            (1, Row("Pat Lee", "pat", "KestrelCoEM")),
            (2, Row("Sam Roe", "sam", "KestrelCoEM")),
        ]);

        outcomes[0].Message.Should().Be("@KestrelCoEM was taken out of the AI cast because a participant now posts as it.");
        outcomes[1].Message.Should().BeNull("the persona is already out of the cast for the second row");
        workspace.PersonasLeavingCast.Should().ContainKey(org.Id);
    }

    [Fact]
    public void RosterWorkspace_BindingANonCastableOrgPersona_SaysNothingAboutTheCast()
    {
        var org = new RosterPersonaRef(Guid.NewGuid(), "KestrelCoEM", "Kestrel County EM", "org");
        var workspace = new RosterWorkspace([], [], [org]);

        workspace.ApplyFile([(1, Row("Pat Lee", "pat", "KestrelCoEM"))])[0].Message.Should().BeNull();
        workspace.PersonasLeavingCast.Should().BeEmpty();
    }

    private static RosterRowInput Row(string name, string signInName, string personaHandle) =>
        RosterRowRules.Normalize(new RosterRowWrite { Name = name, SignInName = signInName, PersonaHandle = personaHandle });

    private static Persona Row(string handle, string personaType) => new()
    {
        Id = Guid.NewGuid(),
        ExerciseId = Guid.NewGuid(),
        DisplayName = "Kestrel Water Authority",
        Handle = handle,
        Kind = "org",
        PersonaType = personaType,
        AudienceBand = "large",
        AudienceMagnitude = 220500,
        Bio = "Water service updates.",
    };

    private static PersonaDossier Dossier(string handle, PersonaType type = PersonaType.Resident) => new()
    {
        Handle = handle,
        DisplayName = handle,
        Type = type,
        VoiceNotes = "notes",
    };

    private static Dictionary<string, EnginePersona> Cast(params EnginePersona[] personas) =>
        personas.ToDictionary(persona => persona.Dossier.Handle, persona => persona, StringComparer.OrdinalIgnoreCase);

    private static ReactionLoopRegistration Registration(IReadOnlyDictionary<string, EnginePersona> cast) => new()
    {
        ExerciseId = Guid.NewGuid(),
        ExerciseBrief = "brief",
        TimeZone = "UTC",
        ScenarioStart = DateTimeOffset.UtcNow,
        TimeZoneInfo = TimeZoneInfo.Utc,
        Storylines = [],
        PersonasByHandle = cast,
        Autonomy = EngineAutonomyState.Create(Guid.NewGuid(), AutonomyLevel.Suggest),
        ControllerDeskId = Guid.NewGuid(),
    };
}
