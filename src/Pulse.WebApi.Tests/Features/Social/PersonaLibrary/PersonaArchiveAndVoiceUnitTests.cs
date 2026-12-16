namespace Pulse.WebApi.Tests.Features.Social.PersonaLibrary;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using FluentAssertions;
using Pulse.Core.Features.Autonomy.Models;
using Pulse.Core.Features.Autonomy.Services;
using Pulse.Core.Features.Generation.Models;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Injects.Import;
using Pulse.WebApi.Features.Ops.EngineContentSeed;
using Pulse.WebApi.Features.Social;
using Xunit;

/// <summary>
/// persona-management 01 (#53), the parts that need no database: the engine's voice-notes rule, the live cast's archive
/// exclusion, the staff/participant DTO split for the new persona fields (XC-002), and the MSEL planner's archived refusal.
/// </summary>
public sealed class PersonaArchiveAndVoiceUnitTests
{
    [Theory]
    [InlineData(null, "catalog notes")]
    [InlineData("", "catalog notes")]
    [InlineData("   ", "catalog notes")]
    [InlineData("  Staff-authored notes  ", "Staff-authored notes")]
    public void ResolveVoiceNotes_UsesThePersonasOwnNotesWhenNonBlank_ElseTheCatalogs(string? own, string expected)
    {
        PersonaCastSeeder.ResolveVoiceNotes(own, "catalog notes").Should().Be(expected);
    }

    [Fact]
    public void CatalogVoiceNotes_FitTheColumn_AndAnOverlongValueIsCut()
    {
        PersonaCastSeeder.LongestCatalogVoiceNotes.Should().BeLessThanOrEqualTo(
            Persona.MaxVoiceNotesLength, "every catalog entry must fit Personas.VoiceNotes as written");
        PersonaCastSeeder.FitVoiceNotes(new string('v', Persona.MaxVoiceNotesLength + 10)).Should().HaveLength(Persona.MaxVoiceNotesLength);
        PersonaCastSeeder.FitVoiceNotes("short").Should().Be("short");
    }

    [Fact]
    public void LiveCast_ExcludePersona_RemovesItFromEveryEngineRead_AndIncludeRestoresIt_KeepingTheComparer()
    {
        var kept = new EnginePersona(Guid.NewGuid(), Dossier("KeptVoice"));
        var archived = new EnginePersona(Guid.NewGuid(), Dossier("ArchivedVoice"));
        var registration = Registration(new Dictionary<string, EnginePersona>(StringComparer.OrdinalIgnoreCase)
        {
            ["KeptVoice"] = kept,
            ["ArchivedVoice"] = archived,
        });

        registration.ExcludePersona(archived.InstanceId).Should().BeTrue();
        registration.ExcludePersona(archived.InstanceId).Should().BeFalse("idempotent");

        registration.PersonasByHandle.Values.Should().ContainSingle().Which.Should().Be(kept, "an archived persona is never cast");
        registration.PersonasByHandle.ContainsKey("archivedvoice").Should().BeFalse();
        registration.PersonasByHandle.ContainsKey("keptvoice").Should().BeTrue("the filtered view keeps the case-insensitive comparer");

        registration.IncludePersona(archived.InstanceId).Should().BeTrue();
        registration.PersonasByHandle.Should().HaveCount(2, "restore re-admits a persona the seed had cast");
        registration.IncludePersona(archived.InstanceId).Should().BeFalse("idempotent");
    }

    [Fact]
    public void LiveCast_ReadsAreASnapshot_RebuiltOnlyWhenTheWithdrawnSetChanges()
    {
        var kept = new EnginePersona(Guid.NewGuid(), Dossier("KeptVoice"));
        var archived = new EnginePersona(Guid.NewGuid(), Dossier("ArchivedVoice"));
        var cast = new Dictionary<string, EnginePersona>(StringComparer.OrdinalIgnoreCase) { ["KeptVoice"] = kept, ["ArchivedVoice"] = archived };
        var registration = Registration(cast);

        registration.PersonasByHandle.Should().BeSameAs(cast, "with nothing withdrawn the seeded cast is served as is");

        registration.ExcludePersona(archived.InstanceId);
        var filtered = registration.PersonasByHandle;
        registration.PersonasByHandle.Should().BeSameAs(filtered, "the tick path reads a cached view, never a fresh copy");
        registration.ExcludePersona(archived.InstanceId);
        registration.PersonasByHandle.Should().BeSameAs(filtered, "a repeat withdraw changes nothing, so nothing is rebuilt");

        registration.IncludePersona(archived.InstanceId);
        registration.PersonasByHandle.Should().BeSameAs(cast, "with the set empty again the seeded cast is served");
        filtered.Should().ContainSingle("a reader's earlier snapshot is never mutated under it");
    }

    [Fact]
    public void StaffDto_CarriesVoiceNotesBackstoryAndArchived_TheParticipantDtoCarriesNoneOfThem()
    {
        var persona = new Persona
        {
            Id = Guid.NewGuid(),
            ExerciseId = Guid.NewGuid(),
            DisplayName = "County EM",
            Handle = "CountyEM",
            Kind = "org",
            VoiceNotes = "Calm and factual.",
            Backstory = "Founded after the 2019 flood.",
            ArchivedAt = DateTimeOffset.UtcNow,
        };

        var staff = JsonSerializer.SerializeToElement(StaffPersonaResponseDto.FromPersona(persona));
        staff.GetProperty("voiceNotes").GetString().Should().Be("Calm and factual.");
        staff.GetProperty("backstory").GetString().Should().Be("Founded after the 2019 flood.");
        staff.GetProperty("archived").GetBoolean().Should().BeTrue();

        var participant = JsonSerializer.SerializeToElement(PersonaResponseDto.FromPersona(persona));
        var names = participant.EnumerateObject().Select(property => property.Name).ToList();
        names.Should().NotContain(["voiceNotes", "backstory", "archived", "archivedAt"], "XC-002: staff authoring data never reaches a participant");
    }

    [Fact]
    public void StaffDto_OmitsAbsentVoiceNotesAndBackstory_AndReportsActiveAsNotArchived()
    {
        var persona = new Persona { Id = Guid.NewGuid(), ExerciseId = Guid.NewGuid(), DisplayName = "X", Handle = "x", Kind = "human" };

        var staff = JsonSerializer.SerializeToElement(StaffPersonaResponseDto.FromPersona(persona));

        staff.TryGetProperty("voiceNotes", out _).Should().BeFalse();
        staff.TryGetProperty("backstory", out _).Should().BeFalse();
        staff.GetProperty("archived").GetBoolean().Should().BeFalse();
    }

    [Fact]
    public void MselPlanner_RefusesARowNamingAnArchivedPersona_ByHandleOrName()
    {
        var archivedId = Guid.NewGuid();
        var facts = new MselImportFacts(
            [new ImportPersona(archivedId, "OldVoice", "Old Voice", Archived: true)],
            [],
            []);

        var table = new MselTable(
            ["Inject #", "Delivery Method", "From / Source", "Description"],
            [
                new MselRow(2, ["1", "Social Media", "@OldVoice", "A post."]),
                new MselRow(3, ["2", "Social Media", "Old Voice", "Another post."]),
            ]);

        var plan = MselImportPlanner.Plan(table, facts);

        plan.Rows.Should().HaveCount(2);
        plan.Rows.Should().OnlyContain(row => row.Message == "persona '@OldVoice' is archived.");
        MselImportPlanner.ArchivedPersonaMessage("x").Should().Be("persona '@x' is archived.");
    }

    private static PersonaDossier Dossier(string handle) => new()
    {
        Handle = handle,
        DisplayName = handle,
        Type = PersonaType.Resident,
        VoiceNotes = "notes",
    };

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
