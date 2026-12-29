namespace Pulse.WebApi.Tests.Features.Ops.EngineContentSeed;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Pulse.Core.Core.Extensions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Data.Extensions;
using Pulse.Core.Features.ReactionLoop.Models;
using Pulse.Core.Features.Storylines.Models;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.EngineRuntime.Addressing;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.EngineRuntime.Scenario;
using Pulse.WebApi.Features.Ops.Bootstrap;
using Pulse.WebApi.Features.Ops.EngineContentSeed;
using Pulse.WebApi.Features.Realtime;
using Pulse.WebApi.Features.Social;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.EngineRuntime;
using Pulse.WebApi.Tests.Features.EngineRuntime.Clock;
using Xunit;

/// <summary>
/// Story 03 service + end-to-end coverage against a REAL SQL Server (Testcontainers). It proves: an unknown
/// hostname 404s without creating an exercise (AC2); a resolved exercise seeds the six-persona cast + registers
/// the loop (AC3); the registration's autonomy is the SHARED <see cref="EngineAutonomyRegistry"/> instance, not
/// a detached one (AC3, the load-bearing correctness point); an idempotent re-run reuses personas and REPLACES
/// (never duplicates) the registration (AC4); COR-001 isolation — seeding A never touches B (AC6); exactly one
/// <c>engine.content_seeded</c> XC-004 event per successful seed (AC7); and — the feature's success criterion
/// (AC5) — the full offline path: seed → advance the clock past the response window → tick → a review item
/// enqueues → a controller approve publishes a <see cref="Post"/> into the feed, with NO live AI. Every test is
/// <see cref="RequiresDockerFactAttribute"/>.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class EngineContentSeedServiceTests
{
    private const string ConfiguredSecret = "s3cr3t-bootstrap-value";
    private static readonly DateTimeOffset ScenarioStart = new(2033, 6, 1, 9, 0, 0, TimeSpan.Zero);

    private readonly MsSqlContainerFixture _fixture;

    public EngineContentSeedServiceTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
    }

    private static string UniqueHostname() => $"seed-{Guid.NewGuid():N}.example.com";

    private async Task<Guid> InsertExerciseAsync(
        string hostname, string timeZone = "UTC", DateTimeOffset? currentScenarioTime = null)
    {
        var exerciseId = Guid.NewGuid();
        await using var seed = _fixture.CreateContext();
        seed.Exercises.Add(new Exercise
        {
            OrganizationId = Organization.DefaultOrganizationId,
            Id = exerciseId,
            Name = "Seed E2E",
            Hostname = hostname,
            TimeZone = timeZone,
            Status = "active",
            CurrentScenarioTime = currentScenarioTime,
        });
        await seed.SaveChangesAsync();
        return exerciseId;
    }

    private EngineContentSeedService BuildService(
        PulseDbContext db,
        IReactionLoopRegistry registry,
        EngineAutonomyRegistry autonomy,
        string configuredSecret = ConfiguredSecret,
        TimeProvider? timeProvider = null,
        IAddressingInbox? addressingInbox = null,
        IExerciseClock? exerciseClock = null) =>
        new(
            db,
            Options.Create(new BootstrapOptions { Secret = configuredSecret }),
            new PersonaCastSeeder(db),
            new ScenarioLoopStarter(
                new ServiceCollection().BuildServiceProvider().GetRequiredService<IServiceScopeFactory>(),
                registry,
                autonomy,
                addressingInbox ?? new AddressingInbox(),
                exerciseClock ?? new ExerciseClockService(TimeProvider.System),
                timeProvider ?? TimeProvider.System,
                NullLogger<ScenarioLoopStarter>.Instance),
            exerciseClock ?? new ExerciseClockService(TimeProvider.System),
            timeProvider ?? TimeProvider.System,
            NullLogger<EngineContentSeedService>.Instance);

    // ---- Resolve / seed / register --------------------------------------------------------------

    [RequiresDockerFact]
    public async Task Seed_UnknownHostname_Returns404_WithoutCreatingAnExercise()
    {
        var unknownHost = UniqueHostname();
        var registry = new ReactionLoopRegistry();

        await using var db = _fixture.CreateContext();
        var service = BuildService(db, registry, new EngineAutonomyRegistry());
        var result = await service.SeedAsync(new EngineContentSeedRequest { Hostname = unknownHost }, ConfiguredSecret);

        result.Outcome.Should().Be(EngineContentSeedOutcome.HostNotFound, "an unknown host must not resolve to any exercise");
        registry.Active.Should().BeEmpty("no loop is registered when the host resolves to nothing");

        await using var verify = _fixture.CreateContext();
        (await verify.Exercises.IgnoreQueryFilters().AnyAsync(e => e.Hostname == unknownHost)).Should().BeFalse(
            "this endpoint never creates an exercise — only bootstrap does (AC2)");
    }

    /// <summary>
    /// engine-runtime/09: Start can have been running the clock for an hour before the engine is seeded. That hour is
    /// not silence on the new storyline, so its first tick must not open the window (default 3 minutes).
    /// </summary>
    [RequiresDockerFact]
    public async Task Seed_AfterStartRanTheClock_CountsSilenceFromTheSeed_NotFromStart()
    {
        var hostname = UniqueHostname();
        var exerciseId = await InsertExerciseAsync(hostname);
        var registry = new ReactionLoopRegistry();
        var clock = new ExerciseClockService(TimeProvider.System);
        clock.Start(exerciseId, DateTimeOffset.UtcNow, TimeZoneInfo.Utc);
        clock.Jump(exerciseId, 60);

        await using var db = _fixture.CreateContext();
        await BuildService(db, registry, new EngineAutonomyRegistry(), exerciseClock: clock)
            .SeedAsync(new EngineContentSeedRequest { Hostname = hostname }, ConfiguredSecret);

        var storyline = registry.Active.Single().Storylines.Single();
        storyline.Tick(new ScenarioClockAdapter(clock, new ExerciseContext { CurrentExerciseId = exerciseId }));
        storyline.Phase.Should().Be(StorylinePhase.Seeded);
        storyline.MinutesSinceLastOfficialResponse.Should().BeLessThan(3);
    }

    /// <summary>The seed starts the clock by the rule Start, Freeze and a reset use: the stored scenario time first.</summary>
    [RequiresDockerFact]
    public async Task Seed_WithAStoredScenarioTime_RegistersTheLoopToStartThere()
    {
        var hostname = UniqueHostname();
        await InsertExerciseAsync(hostname, currentScenarioTime: ScenarioStart);
        var registry = new ReactionLoopRegistry();

        await using var db = _fixture.CreateContext();
        await BuildService(db, registry, new EngineAutonomyRegistry())
            .SeedAsync(new EngineContentSeedRequest { Hostname = hostname }, ConfiguredSecret);

        registry.Active.Single().ScenarioStart.Should().Be(ScenarioStart);
    }

    [RequiresDockerFact]
    public async Task Seed_ResolvesExistingExercise_SeedsNinePersonas_AndRegistersTheLoop()
    {
        var hostname = UniqueHostname();
        var exerciseId = await InsertExerciseAsync(hostname);
        var registry = new ReactionLoopRegistry();

        await using var db = _fixture.CreateContext();
        var service = BuildService(db, registry, new EngineAutonomyRegistry());
        var result = await service.SeedAsync(new EngineContentSeedRequest { Hostname = hostname }, ConfiguredSecret);

        result.Outcome.Should().Be(EngineContentSeedOutcome.Provisioned);
        result.ExerciseId.Should().Be(exerciseId, "the loop is registered for the resolved exercise (COR-001)");
        result.PersonasCreated.Should().Be(9);
        result.PersonasReused.Should().Be(0);

        registry.Active.Should().ContainSingle().Which.ExerciseId.Should().Be(exerciseId);

        await using var verify = _fixture.CreateContext();
        (await verify.Personas.IgnoreQueryFilters().CountAsync(p => p.ExerciseId == exerciseId)).Should().Be(
            9, "story 01's cast is seeded for the resolved exercise");
    }

    [RequiresDockerFact]
    public async Task Seed_EligibleCast_ExcludesTheNonCastablePersonas_TheEngineCannotVoiceTheImpersonator()
    {
        // profiles-social-graph/06: all nine personas are seeded as ROWS, but the SOC-052 lookalike and the
        // low-credibility outlet ship Castable = false, so the reaction loop's eligible cast (and the
        // storyline's participating personas) must contain neither — the engine literally cannot generate as
        // them until a scenario opts in. This is the real gate replacing an ordering-only mitigation.
        var hostname = UniqueHostname();
        var exerciseId = await InsertExerciseAsync(hostname);
        var registry = new ReactionLoopRegistry();

        await using var db = _fixture.CreateContext();
        var service = BuildService(db, registry, new EngineAutonomyRegistry());
        await service.SeedAsync(new EngineContentSeedRequest { Hostname = hostname }, ConfiguredSecret);

        var registration = registry.Active.Single(r => r.ExerciseId == exerciseId);

        registration.PersonasByHandle.Keys.Should().NotContain(
            ["FairhavenWaterUpd", "TheScoopHQ"],
            "a non-castable persona must never reach the engine's eligible cast");
        registration.PersonasByHandle.Should().HaveCount(
            7, "the seven castable personas remain available to the loop");
        registration.Storylines.Single().ParticipatingPersonas.Should().NotContain(
            ["FairhavenWaterUpd", "TheScoopHQ"],
            "the starter storyline is built from the castable handles only");

        await using var verify = _fixture.CreateContext();
        (await verify.Personas.IgnoreQueryFilters()
            .CountAsync(p => p.ExerciseId == exerciseId && !p.Castable)).Should().Be(
            2, "both accounts still EXIST as rows — participants must be able to browse the lookalike (SOC-052)");
    }

    [RequiresDockerFact]
    public async Task Seed_CastsAStaffPersonaSwitchedOn_AndLeavesABoundPersonaOut()
    {
        // persona-management 07 (#971): the cast and the starter storyline hold every castable, unarchived, unbound
        // persona in the exercise — a staff-created agency switched on joins both; the PIO's bound @KestrelCoEM is
        // left out (a human-voiced persona is never also voiced by the engine). The catalog counts do not move.
        var hostname = UniqueHostname();
        var exerciseId = await InsertExerciseAsync(hostname);
        var registry = new ReactionLoopRegistry();
        var staffAgency = Guid.NewGuid();
        var kestrel = Guid.NewGuid();

        await using (var seed = _fixture.CreateContext())
        {
            seed.Personas.Add(new Persona
            {
                Id = staffAgency,
                ExerciseId = exerciseId,
                DisplayName = "Kestrel Water Authority",
                Handle = "KestrelWater",
                Kind = "org",
                Verified = true,
                PersonaType = "agency",
                AudienceBand = "large",
                AudienceMagnitude = 220500,
                JoinedAt = Persona.DefaultJoinedAt,
                Castable = true,
            });
            seed.Personas.Add(new Persona
            {
                Id = kestrel,
                ExerciseId = exerciseId,
                DisplayName = "Kestrel County EM",
                Handle = "KestrelCoEM",
                Kind = "org",
                Verified = true,
                PersonaType = "agency",
                AudienceBand = "mid",
                AudienceMagnitude = PersonaCastSeeder.DeriveAudienceMagnitude("mid", "KestrelCoEM"),
                JoinedAt = PersonaCastSeeder.DeriveJoinedAt("agency", "KestrelCoEM"),
                Castable = true,
            });
            seed.Accounts.Add(new Account
            {
                Id = Guid.NewGuid(),
                ExerciseId = exerciseId,
                Username = $"pio-{Guid.NewGuid():N}",
                DisplayName = "PIO",
                CreatedAt = DateTimeOffset.UtcNow,
                Enrollment = new Enrollment { Id = Guid.NewGuid(), ExerciseId = exerciseId, Role = "pio", PersonaId = kestrel },
            });
            await seed.SaveChangesAsync();
        }

        await using var db = _fixture.CreateContext();
        var result = await BuildService(db, registry, new EngineAutonomyRegistry())
            .SeedAsync(new EngineContentSeedRequest { Hostname = hostname }, ConfiguredSecret);

        result.PersonasCreated.Should().Be(8, "the staff persona is not a catalog row");
        result.PersonasReused.Should().Be(1);

        var registration = registry.Active.Single(r => r.ExerciseId == exerciseId);
        registration.PersonasByHandle.Should().ContainKey("KestrelWater");
        registration.PersonasByHandle["KestrelWater"].InstanceId.Should().Be(staffAgency);
        registration.PersonasByHandle.Keys.Should().NotContain("KestrelCoEM", "the PIO posts as it");
        registration.Storylines.Single().ParticipatingPersonas.Should().Contain("KestrelWater")
            .And.NotContain("KestrelCoEM");
    }

    [RequiresDockerFact]
    public async Task Seed_RegistrationAutonomy_IsTheSharedRegistryInstance_NotADetachedOne()
    {
        var hostname = UniqueHostname();
        var exerciseId = await InsertExerciseAsync(hostname);
        var registry = new ReactionLoopRegistry();
        var autonomyRegistry = new EngineAutonomyRegistry();

        await using var db = _fixture.CreateContext();
        var service = BuildService(db, registry, autonomyRegistry);
        await service.SeedAsync(new EngineContentSeedRequest { Hostname = hostname }, ConfiguredSecret);

        var registration = registry.Active.Single(r => r.ExerciseId == exerciseId);
        registration.Autonomy.Should().BeSameAs(
            autonomyRegistry.GetOrCreate(exerciseId),
            "the registration MUST route on the exact per-exercise EngineAutonomyState the cockpit's "
            + "kill-switch/swamped-mode/auto-HOLD read and mutate — never a fresh, detached instance (AC3, the "
            + "single most important correctness detail in this feature)");
    }

    [RequiresDockerFact]
    public async Task Seed_AutoConfirmResponses_IsOffByDefault_AndOnlyAnExplicitOptInTurnsItOn()
    {
        // engine-runtime/06: the response-matching trust curve is only ever enabled by a human (§8.2). A seed
        // that says nothing must leave it OFF; only the operator's explicit opt-in turns it on, and the opt-in
        // is recorded in the durable audit trail, not just in the response.
        var hostname = UniqueHostname();
        var exerciseId = await InsertExerciseAsync(hostname);
        var registry = new ReactionLoopRegistry();
        var autonomyRegistry = new EngineAutonomyRegistry();

        await using (var db1 = _fixture.CreateContext())
        {
            var result = await BuildService(db1, registry, autonomyRegistry)
                .SeedAsync(new EngineContentSeedRequest { Hostname = hostname }, ConfiguredSecret);
            result.AutoConfirmResponses.Should().BeFalse();
            registry.Active.Single(r => r.ExerciseId == exerciseId).ResponseMatching.AutoConfirmEnabled
                .Should().BeFalse("a seed that does not opt in must never auto-confirm a response match");
        }

        await using (var db2 = _fixture.CreateContext())
        {
            var result = await BuildService(db2, registry, autonomyRegistry).SeedAsync(
                new EngineContentSeedRequest { Hostname = hostname, AutoConfirmResponses = true }, ConfiguredSecret);
            result.AutoConfirmResponses.Should().BeTrue();
            registry.Active.Single(r => r.ExerciseId == exerciseId).ResponseMatching.AutoConfirmEnabled
                .Should().BeTrue("the operator's explicit opt-in enables auto-confirm on the fresh registration");
        }

        await using var verify = _fixture.CreateContext();
        var payloads = await verify.TelemetryEvents.IgnoreQueryFilters()
            .Where(e => e.ExerciseId == exerciseId && e.EventType == "engine.content_seeded")
            .Select(e => e.Payload!)
            .ToListAsync();
        payloads.Select(p => JsonDocument.Parse(p).RootElement.GetProperty("autoConfirmResponses").GetBoolean())
            .Should().BeEquivalentTo([false, true], "each seed's opt-in decision is in its own audit event");
    }

    [RequiresDockerFact]
    public async Task Seed_ClearsTheExercisesOfficialPostInbox_SoAnEarlierRunsPostCannotAnswerTheNewStoryline()
    {
        var hostname = UniqueHostname();
        var exerciseId = await InsertExerciseAsync(hostname);
        var otherExerciseId = Guid.NewGuid();
        var inbox = new AddressingInbox();

        // Posts queued before this seed belong to the previous run's storyline.
        inbox.Enqueue(exerciseId, new AddressingObservation(AddressingSource.OfficialPost, "earlier-run", "#WaterIssues update"));
        inbox.Enqueue(otherExerciseId, new AddressingObservation(AddressingSource.OfficialPost, "other", "#WaterIssues update"));

        await using var db = _fixture.CreateContext();
        await BuildService(db, new ReactionLoopRegistry(), new EngineAutonomyRegistry(), addressingInbox: inbox)
            .SeedAsync(new EngineContentSeedRequest { Hostname = hostname }, ConfiguredSecret);

        inbox.Drain(exerciseId).Should().BeEmpty(
            "a re-seed builds a fresh storyline; a post made during the earlier run must never satisfy it");
        inbox.Drain(otherExerciseId).Should().ContainSingle(
            "seeding exercise A never touches exercise B's pending posts (COR-001)");
    }

    [RequiresDockerFact]
    public async Task Seed_RunTwice_ReusesPersonas_AndReplacesRegistration_NeverDuplicates()
    {
        var hostname = UniqueHostname();
        var exerciseId = await InsertExerciseAsync(hostname);
        var registry = new ReactionLoopRegistry();
        var autonomyRegistry = new EngineAutonomyRegistry();

        await using (var db1 = _fixture.CreateContext())
        {
            var first = BuildService(db1, registry, autonomyRegistry);
            (await first.SeedAsync(new EngineContentSeedRequest { Hostname = hostname }, ConfiguredSecret))
                .PersonasCreated.Should().Be(9);
        }

        await using (var db2 = _fixture.CreateContext())
        {
            var second = BuildService(db2, registry, autonomyRegistry);
            var result = await second.SeedAsync(new EngineContentSeedRequest { Hostname = hostname }, ConfiguredSecret);
            result.PersonasReused.Should().Be(9, "the second seed reuses story 01's rows (idempotent)");
            result.PersonasCreated.Should().Be(0);
            result.PersonasBackfilled.Should().Be(
                0, "an ordinary re-seed of correctly-authored rows mutates nothing — the counts stay quiet (S-B)");
            result.PersonasCastableClosed.Should().Be(0, "no gate needed closing");
        }

        registry.Active.Where(r => r.ExerciseId == exerciseId).Should().ContainSingle(
            "IReactionLoopRegistry.Register overwrites by exerciseId — the registration is replaced, never duplicated (AC4)");

        await using var verify = _fixture.CreateContext();
        (await verify.Personas.IgnoreQueryFilters().CountAsync(p => p.ExerciseId == exerciseId)).Should().Be(
            9, "re-running the seed creates zero additional persona rows (AC4)");
    }

    [RequiresDockerFact]
    public async Task Seed_EmitsExactlyOneContentSeededEvent_InTheSameUnitOfWork()
    {
        var hostname = UniqueHostname();
        var exerciseId = await InsertExerciseAsync(hostname);
        var registry = new ReactionLoopRegistry();

        await using var db = _fixture.CreateContext();
        var service = BuildService(db, registry, new EngineAutonomyRegistry());
        await service.SeedAsync(new EngineContentSeedRequest { Hostname = hostname }, ConfiguredSecret);

        await using var verify = _fixture.CreateContext();
        var events = await verify.TelemetryEvents
            .IgnoreQueryFilters()
            .Where(e => e.ExerciseId == exerciseId && e.EventType == "engine.content_seeded")
            .ToListAsync();

        events.Should().ContainSingle("exactly one engine.content_seeded audit event per successful seed (AC7)");
        var evt = events[0];
        evt.Actor.Kind.Should().Be("system");
        evt.Actor.ActingHumanId.Should().Be("engine-content-seed");
        evt.Target!.EntityId.Should().Be(exerciseId.ToString());

        using var payload = JsonDocument.Parse(evt.Payload!);
        payload.RootElement.GetProperty("personasCreated").GetInt32().Should().Be(9);
        payload.RootElement.GetProperty("personasBackfilled").GetInt32().Should().Be(
            0, "a fresh seed mutates no existing row — but the key is always present in the audit payload (S-B)");
        payload.RootElement.GetProperty("personasCastableClosed").GetInt32().Should().Be(0);
        payload.RootElement.GetProperty("personasRenamed").GetInt32().Should().Be(
            0, "a fresh seed renames nothing — but the key is always present in the audit payload (S-B)");
        payload.RootElement.GetProperty("renamedPersonas").GetArrayLength().Should().Be(0);
        payload.RootElement.GetProperty("personasOnRetiredHandle").GetInt32().Should().Be(0);
        payload.RootElement.GetProperty("storylineTitle").GetString().Should().Be("Water main contamination fears");
    }

    [RequiresDockerFact]
    public async Task Seed_OverAnUnmigratedLookingCast_ReportsTheBackfill_AndKeepsAStaffOnLookalikeInTheCast()
    {
        // S-B: the mutations the seeder may make to EXISTING rows must be visible in the seed's own output.
        // Before this, a re-seed that rewrote five columns on six rows reported a flat "6 reused" — which is
        // exactly why CR-001 (the inverted SOC-052 join dates) went unnoticed for a whole review cycle. Here: one
        // row carrying only the schema defaults (backfill) and the impersonator row a staff user switched INTO the
        // AI cast (#971: the staff choice wins, so the re-seed keeps it on and casts it; no gate is closed).
        var hostname = UniqueHostname();
        var exerciseId = await InsertExerciseAsync(hostname);
        var registry = new ReactionLoopRegistry();

        await using (var seed = _fixture.CreateContext())
        {
            seed.Personas.Add(new Persona
            {
                Id = Guid.NewGuid(),
                ExerciseId = exerciseId,
                DisplayName = "Kestrel County EM",
                Handle = "KestrelCoEM",
                Kind = "org",
                Verified = true,

                // Exactly what the PersonaPresentationFields migration leaves on a pre-existing row.
                AudienceMagnitude = 0,
                JoinedAt = Persona.DefaultJoinedAt,
            });
            seed.Personas.Add(new Persona
            {
                Id = Guid.NewGuid(),
                ExerciseId = exerciseId,
                DisplayName = "Fairhaven Water Update",
                Handle = "FairhavenWaterUpd",
                Kind = "org",
                Verified = false,
                PersonaType = "bad-actor",
                AudienceBand = "nano",
                AudienceMagnitude = PersonaCastSeeder.DeriveAudienceMagnitude("nano", "FairhavenWaterUpd"),
                JoinedAt = PersonaCastSeeder.DeriveJoinedAt("bad-actor", "FairhavenWaterUpd"),
                Castable = true, // switched on by a staff user (#971)
            });
            await seed.SaveChangesAsync();
        }

        await using var db = _fixture.CreateContext();
        var service = BuildService(db, registry, new EngineAutonomyRegistry());
        var result = await service.SeedAsync(new EngineContentSeedRequest { Hostname = hostname }, ConfiguredSecret);

        result.PersonasReused.Should().Be(2, "both pre-existing rows are reused, not duplicated");
        result.PersonasCreated.Should().Be(7, "the remaining catalog handles are created");
        result.PersonasBackfilled.Should().Be(
            1, "the row carrying only the schema defaults was rewritten — reported, never silent (S-B)");
        result.PersonasCastableClosed.Should().Be(
            0, "the seeder no longer closes an existing row's gate (#971); the count stays on the wire as 0");
        registry.Active.Single(r => r.ExerciseId == exerciseId).PersonasByHandle.Keys.Should().Contain(
            "FairhavenWaterUpd", "a staff user's 'on' survives the re-seed and the engine may voice it");
        registry.Active.Single(r => r.ExerciseId == exerciseId).Storylines.Single().ParticipatingPersonas.Should().Contain(
            "FairhavenWaterUpd");

        // The operator-facing response carries the counts AND says so in plain language.
        var response = EngineContentSeedResponseDto.From(result);
        response.PersonasBackfilled.Should().Be(1);
        response.PersonasCastableClosed.Should().Be(0);
        response.Note.Should().Contain(
            "MODIFIED EXISTING ROWS", "an operator reading the response should not have to diff counts to notice");

        // …and so does the durable XC-004 audit trail.
        await using var verify = _fixture.CreateContext();
        var evt = await verify.TelemetryEvents
            .IgnoreQueryFilters()
            .SingleAsync(e => e.ExerciseId == exerciseId && e.EventType == "engine.content_seeded");

        using var payload = JsonDocument.Parse(evt.Payload!);
        payload.RootElement.GetProperty("personasBackfilled").GetInt32().Should().Be(1);
        payload.RootElement.GetProperty("personasCastableClosed").GetInt32().Should().Be(0);
        payload.RootElement.GetProperty("personasReused").GetInt32().Should().Be(
            2, "the backfilled count is a SUBSET of reused, not an addition to it");

        (await verify.Personas.IgnoreQueryFilters().SingleAsync(p => p.ExerciseId == exerciseId && p.Handle == "FairhavenWaterUpd"))
            .Castable.Should().BeTrue("the seeder never writes an existing row's castable column");
    }

    [RequiresDockerFact]
    public async Task Seed_OverACastSeededBeforeTheFictionRename_ReportsTheRename_AndTheLoopUsesTheNewHandles()
    {
        // 2026-10-13 fiction rename: an exercise seeded by an earlier build still holds @FulcoEM / @Newsline7.
        // The re-seed renames them in place (same ids), says so in the response, the note, the log and the
        // XC-004 audit event, and hands the engine the NEW handles only. The county row carries a staff-edited
        // bio and a location naming the old county (W-1): the bio is kept, and both are reported.
        var hostname = UniqueHostname();
        var exerciseId = await InsertExerciseAsync(hostname);
        var registry = new ReactionLoopRegistry();
        var countyId = Guid.NewGuid();
        var stationId = Guid.NewGuid();

        await using (var seed = _fixture.CreateContext())
        {
            seed.Personas.Add(new Persona
            {
                Id = countyId,
                ExerciseId = exerciseId,
                DisplayName = "Fulton County EM",
                Handle = "FulcoEM",
                Kind = "org",
                Verified = true,
                Bio = "Staff-written bio for the tabletop.",
                Location = "Fulton County",
                PersonaType = "agency",
                AudienceBand = "mid",
                AudienceMagnitude = PersonaCastSeeder.DeriveAudienceMagnitude("mid", "FulcoEM"),
                JoinedAt = PersonaCastSeeder.DeriveJoinedAt("agency", "FulcoEM"),
            });
            seed.Personas.Add(new Persona
            {
                Id = stationId,
                ExerciseId = exerciseId,
                DisplayName = "Newsline 7",
                Handle = "Newsline7",
                Kind = "org",
                Verified = true,
                Bio = "Fairhaven’s breaking-news source. Newsline 7 — on your side.",
                PersonaType = "news-outlet",
                AudienceBand = "large",
                AudienceMagnitude = PersonaCastSeeder.DeriveAudienceMagnitude("large", "Newsline7"),
                JoinedAt = PersonaCastSeeder.DeriveJoinedAt("news-outlet", "Newsline7"),
            });
            await seed.SaveChangesAsync();
        }

        await using var db = _fixture.CreateContext();
        var result = await BuildService(db, registry, new EngineAutonomyRegistry())
            .SeedAsync(new EngineContentSeedRequest { Hostname = hostname }, ConfiguredSecret);

        result.PersonasRenamed.Should().Be(2, "both retired handles were renamed in place — reported, never silent (S-B)");
        result.PersonasReused.Should().Be(2, "the renamed rows are reused, not duplicated");
        result.PersonasCreated.Should().Be(7);
        result.PersonasBackfilled.Should().Be(0);

        result.PersonasOnRetiredHandle.Should().Be(0);

        var response = EngineContentSeedResponseDto.From(result);
        response.PersonasRenamed.Should().Be(2);
        response.Note.Should().Contain("renamed in place")
            .And.Contain("renamed @FulcoEM→@KestrelCoEM; kept staff-edited bio; location still mentions Fulton")
            .And.Contain("renamed @Newsline7→@MetroDesk9")
            .And.NotContain("ATTENTION", "no row is left on a retired handle");
        var wire = JsonSerializer.SerializeToElement(response);
        wire.GetProperty("personasRenamed").GetInt32().Should().Be(2, "the wire field is camelCase personasRenamed");
        wire.GetProperty("personasOnRetiredHandle").GetInt32().Should().Be(0);

        await using (var read = _fixture.CreateContext())
        {
            var county = await read.Personas.IgnoreQueryFilters().SingleAsync(p => p.Id == countyId);
            county.Bio.Should().Be("Staff-written bio for the tabletop.", "a staff-edited bio is never overwritten (W-1)");
            county.Location.Should().Be("Fulton County", "the location is reported, not edited");
            county.DisplayName.Should().Be("Kestrel County EM", "the untouched catalog display name is renamed");
        }

        var registration = registry.Active.Single(r => r.ExerciseId == exerciseId);
        registration.PersonasByHandle["KestrelCoEM"].InstanceId.Should().Be(
            countyId, "the engine voices the renamed row, not a new one");
        registration.PersonasByHandle["MetroDesk9"].InstanceId.Should().Be(stationId);
        registration.PersonasByHandle.Keys.Should().NotContain(["FulcoEM", "Newsline7"]);
        registration.Storylines.Single().ParticipatingPersonas.Should().Contain(["KestrelCoEM", "MetroDesk9"])
            .And.NotContain(["FulcoEM", "Newsline7"]);

        await using var verify = _fixture.CreateContext();
        var evt = await verify.TelemetryEvents
            .IgnoreQueryFilters()
            .SingleAsync(e => e.ExerciseId == exerciseId && e.EventType == "engine.content_seeded");
        using var payload = JsonDocument.Parse(evt.Payload!);
        payload.RootElement.GetProperty("personasRenamed").GetInt32().Should().Be(
            2, "the rename is part of the durable audit trail (XC-004)");

        // S-4: per row, old → new handle and the persona id, plus what the rename kept (additive).
        var renamed = payload.RootElement.GetProperty("renamedPersonas").EnumerateArray()
            .ToDictionary(e => e.GetProperty("oldHandle").GetString()!);
        renamed.Should().HaveCount(2);
        renamed["FulcoEM"].GetProperty("personaId").GetString().Should().Be(countyId.ToString());
        renamed["FulcoEM"].GetProperty("newHandle").GetString().Should().Be("KestrelCoEM");
        renamed["FulcoEM"].GetProperty("keptStaffEditedBio").GetBoolean().Should().BeTrue();
        renamed["FulcoEM"].GetProperty("keptStaffEditedDisplayName").GetBoolean().Should().BeFalse();
        renamed["FulcoEM"].GetProperty("locationMentions").EnumerateArray().Select(e => e.GetString())
            .Should().Equal("Fulton");
        renamed["Newsline7"].GetProperty("personaId").GetString().Should().Be(stationId.ToString());
        renamed["Newsline7"].GetProperty("newHandle").GetString().Should().Be("MetroDesk9");
        payload.RootElement.GetProperty("personasOnRetiredHandle").GetInt32().Should().Be(0);
    }

    [RequiresDockerFact]
    public async Task Seed_WhenARowStaysOnARetiredHandle_SaysSoInTheResponseNoteAndAuditEvent()
    {
        // S-1: the replacement handle already exists, so the old row cannot be renamed. It still shows the old
        // fiction to participants and the engine no longer voices it, so the seed calls it out.
        var hostname = UniqueHostname();
        var exerciseId = await InsertExerciseAsync(hostname);

        await using (var seed = _fixture.CreateContext())
        {
            foreach (var handle in new[] { "FulcoEM", "KestrelCoEM" })
            {
                seed.Personas.Add(new Persona
                {
                    Id = Guid.NewGuid(),
                    ExerciseId = exerciseId,
                    DisplayName = "County EM",
                    Handle = handle,
                    Kind = "org",
                    Verified = true,
                    PersonaType = "agency",
                    AudienceBand = "mid",
                    AudienceMagnitude = PersonaCastSeeder.DeriveAudienceMagnitude("mid", handle),
                    JoinedAt = PersonaCastSeeder.DeriveJoinedAt("agency", handle),
                });
            }

            await seed.SaveChangesAsync();
        }

        await using var db = _fixture.CreateContext();
        var result = await BuildService(db, new ReactionLoopRegistry(), new EngineAutonomyRegistry())
            .SeedAsync(new EngineContentSeedRequest { Hostname = hostname }, ConfiguredSecret);

        result.PersonasRenamed.Should().Be(0);
        result.PersonasOnRetiredHandle.Should().Be(1);
        result.RetiredHandlesRemaining.Should().Equal("FulcoEM");

        var response = EngineContentSeedResponseDto.From(result);
        response.PersonasOnRetiredHandle.Should().Be(1);
        response.Note.Should().Contain("ATTENTION: 1 persona row(s) are still on a retired handle (@FulcoEM)");

        await using var verify = _fixture.CreateContext();
        var evt = await verify.TelemetryEvents
            .IgnoreQueryFilters()
            .SingleAsync(e => e.ExerciseId == exerciseId && e.EventType == "engine.content_seeded");
        using var payload = JsonDocument.Parse(evt.Payload!);
        payload.RootElement.GetProperty("personasOnRetiredHandle").GetInt32().Should().Be(1);
    }

    [RequiresDockerFact]
    public async Task Seed_ForExerciseA_NeverWritesOrRegistersExerciseB()
    {
        var hostA = UniqueHostname();
        var hostB = UniqueHostname();
        var exerciseA = await InsertExerciseAsync(hostA);
        var exerciseB = await InsertExerciseAsync(hostB);
        var registry = new ReactionLoopRegistry();

        await using var db = _fixture.CreateContext();
        var service = BuildService(db, registry, new EngineAutonomyRegistry());
        await service.SeedAsync(new EngineContentSeedRequest { Hostname = hostA }, ConfiguredSecret);

        registry.Active.Select(r => r.ExerciseId).Should().Equal(
            new[] { exerciseA }, "seeding A activates exactly one exercise's loop — never B's (COR-001, AC6)");

        await using var verify = _fixture.CreateContext();
        (await verify.Personas.IgnoreQueryFilters().CountAsync(p => p.ExerciseId == exerciseB)).Should().Be(
            0, "seeding A must never write a persona into B (COR-001)");
        (await verify.TelemetryEvents.IgnoreQueryFilters().CountAsync(e => e.ExerciseId == exerciseB)).Should().Be(
            0, "seeding A must never write telemetry into B (COR-001)");
    }

    [RequiresDockerFact]
    public async Task Seed_UnconfiguredSecret_Rejected_WritesNothing()
    {
        var hostname = UniqueHostname();
        var exerciseId = await InsertExerciseAsync(hostname);
        var registry = new ReactionLoopRegistry();

        await using var db = _fixture.CreateContext();
        // Empty configured secret disables the endpoint entirely — fail closed regardless of the presented value.
        var service = BuildService(db, registry, new EngineAutonomyRegistry(), configuredSecret: string.Empty);
        var result = await service.SeedAsync(new EngineContentSeedRequest { Hostname = hostname }, "any-value");

        result.Outcome.Should().Be(EngineContentSeedOutcome.Rejected);
        registry.Active.Should().BeEmpty();

        await using var verify = _fixture.CreateContext();
        (await verify.Personas.IgnoreQueryFilters().CountAsync(p => p.ExerciseId == exerciseId)).Should().Be(
            0, "an unauthorized call must write nothing (fail closed before any seed)");
    }

    // ---- End-to-end: the feature's success criterion (AC5) --------------------------------------

    [RequiresDockerFact]
    public async Task Seed_ThenTickPastWindow_EnqueuesReviewItem_ThenApprove_LandsPostInFeed()
    {
        var hostname = UniqueHostname();
        var exerciseId = await InsertExerciseAsync(hostname);
        var manualTime = new ManualTimeProvider(ScenarioStart);

        await using var host = BuildFullHost(manualTime, ConfiguredSecret);

        // 1. Seed engine content through the real service (resolves the exercise, seeds cast, registers loop).
        await using (var seedScope = host.CreateAsyncScope())
        {
            var seedService = seedScope.ServiceProvider.GetRequiredService<EngineContentSeedService>();
            var seedResult = await seedService.SeedAsync(
                new EngineContentSeedRequest { Hostname = hostname }, ConfiguredSecret);
            seedResult.Outcome.Should().Be(EngineContentSeedOutcome.Provisioned);
            seedResult.ResponseWindowMinutes.Should().Be(3, "the demo-tuned default silence window");
        }

        var registry = host.GetRequiredService<IReactionLoopRegistry>();
        var registration = registry.Active.Single(r => r.ExerciseId == exerciseId);

        // 2. Start the clock at the registration's scenario start, then advance past the 3-minute window.
        var clock = host.GetRequiredService<IExerciseClock>();
        clock.Start(exerciseId, registration.ScenarioStart, registration.TimeZoneInfo);
        manualTime.Advance(TimeSpan.FromMinutes(4));

        // 3. One tick surfaces the blown storyline as a review item (the unmodified loop + Fake provider).
        var tick = await RunOneTickAsync(host, registration);
        tick.ReviewItemsEnqueued.Should().BeGreaterThan(
            0, "the default 3-minute silence window blew, so the offline Fake provider produced a burst → one review item");

        // 4. A controller approves the queued burst through the unmodified review cockpit service.
        await using (var approveScope = host.CreateAsyncScope())
        {
            ((ExerciseContext)approveScope.ServiceProvider.GetRequiredService<IExerciseContext>())
                .CurrentExerciseId = exerciseId;
            var reviewService = approveScope.ServiceProvider.GetRequiredService<EngineReviewService>();

            var queue = await reviewService.GetQueueAsync();
            queue.Outcome.Should().Be(EngineReviewOutcome.Ok);
            queue.Items.Should().NotBeEmpty("the tick enqueued at least one review item");

            var draftId = Guid.Parse(queue.Items[0].DraftId);
            var approve = await reviewService.ApproveAsync(draftId, new EngineReviewActionInput("controller-e2e", "UTC"));
            approve.Outcome.Should().Be(
                EngineReviewOutcome.Ok,
                "approve resolves the seeded persona handles and publishes the burst end-to-end — no live AI touched (AC5)");
        }

        // 5. The approved burst's posts landed in the participant feed.
        await using var read = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseId });
        (await read.Posts.CountAsync()).Should().BeGreaterThan(
            0, "the offline Fake-provider path flowed all the way to GET /api/feed (the feature's success criterion, AC5)");
    }

    private static async Task<ReactionTickResult> RunOneTickAsync(ServiceProvider host, ReactionLoopRegistration registration)
    {
        var driver = host.GetRequiredService<ReactionLoopDriver>();
        using var scope = host.CreateScope();
        ((ExerciseContext)scope.ServiceProvider.GetRequiredService<IExerciseContext>()).CurrentExerciseId =
            registration.ExerciseId;
        return await driver.RunTickAsync(registration, scope.ServiceProvider);
    }

    /// <summary>
    /// Builds a full engine host DI graph (mirroring <c>ReactionLoopHostTests.BuildHost</c>) plus the review
    /// cockpit (<c>AddEngineReview</c>, so approve can publish), SignalR (the review broadcaster's hub context),
    /// and this feature's own <c>AddEngineContentSeed</c> — all against the shared real SQL Server. The
    /// generation provider is the offline <see cref="Pulse.Core.Features.Generation.Services.FakeGenerationProvider"/>
    /// (config-default), so no live AI endpoint is reached.
    /// </summary>
    private ServiceProvider BuildFullHost(TimeProvider timeProvider, string configuredSecret)
    {
        var seedConfig = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                [$"{BootstrapOptions.SectionName}:Secret"] = configuredSecret,
            })
            .Build();

        var services = new ServiceCollection();
        services.AddLogging();
        services.AddSignalR(); // the review broadcaster resolves IHubContext<ExerciseRealtimeHub>
        services.AddSingleton(timeProvider);
        services.AddScoped<IExerciseContext, ExerciseContext>();
        services.AddDbContext<PulseDbContext>(o => o.UseSqlServer(_fixture.ConnectionString));
        services.AddScoped<PostIngestService>();
        services.AddSingleton<IFeedBroadcaster, RecordingFeedBroadcaster>();
        services.AddEngineGeneration(new ConfigurationBuilder().Build()); // Fake (config default)
        services.AddExerciseScoping();
        services.AddExerciseClock();
        services.AddEngineRuntimeSeams();
        services.AddReactionLoopHost();
        services.AddPauseTierSteering(); // the PauseTierRegistry the driver requires (CTL-023)
        services.AddEngineReview();
        services.AddEngineContentSeed(seedConfig);

        return services.BuildServiceProvider();
    }
}
