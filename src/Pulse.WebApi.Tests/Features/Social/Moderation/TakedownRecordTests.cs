namespace Pulse.WebApi.Tests.Features.Social.Moderation;

using System;
using System.Data.Common;
using System.Linq;
using System.Net;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Social;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Social.Moderation;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Helpers;
using Xunit;

/// <summary>
/// Evaluation-timeline story 07: the server-authored takedown record. Every real takedown commits exactly one
/// <c>post_taken_down</c> XC-004 event atomically with <c>Post.DeletedAt</c>; a repeat or a lost race writes none; a failure
/// before the commit leaves neither; another exercise's post id writes nothing. Real SQL Server (Docker, or LocalDB through
/// <c>PULSE_TEST_SQL_CONNECTION</c>); the HTTP cases run the real <c>Program</c> pipeline with real session tokens.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class TakedownRecordTests
{
    private static readonly DateTimeOffset ClockStart = new(2033, 9, 4, 14, 0, 0, TimeSpan.Zero);

    private readonly MsSqlContainerFixture _fixture;
    private readonly ModerationSeeder _seed;

    public TakedownRecordTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _seed = new ModerationSeeder(fixture);
    }

    // ---------------------------------------------------------------------------------------------------------------
    // AC-1: exactly one event per real takedown, carrying who, why, what and when
    // ---------------------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task ATakedown_CommitsExactlyOnePostTakenDownEvent_WithTheStaffUserCategoryTargetScenarioTimeAndZone()
    {
        var exercise = await _seed.SeedExerciseAsync(timeZone: "America/Chicago");
        var postId = await _seed.SeedPostAsync(exercise.Id);
        var (controller, staffUserId) = await _seed.SeedControllerWithIdAsync(exercise.Id);

        using var factory = new ModerationWebApplicationFactory(_seed.ConnectionString);
        var clock = factory.Services.GetRequiredService<IExerciseClock>();
        clock.Start(exercise.Id, ClockStart, TimeZoneInfo.Utc);
        clock.Freeze(exercise.Id);
        var frozen = clock.CurrentScenarioTime(exercise.Id) ?? throw new InvalidOperationException("The exercise clock did not start.");
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var before = DateTimeOffset.UtcNow;
        var response = await client.DeleteAsync(new Uri($"/api/staff/posts/{postId}?category=pii", UriKind.Relative));
        var after = DateTimeOffset.UtcNow;

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        var post = await _seed.ReadSurvivingPostAsync(postId);
        var recorded = (await _seed.ReadTakenDownEventsAsync(postId)).Should().ContainSingle(
            "one real takedown is one server-written record (XC-004)").Subject;

        recorded.ExerciseId.Should().Be(exercise.Id, "stamped with the resolved exercise (XC-001)");
        recorded.SchemaVersion.Should().Be("v0");
        recorded.Channel.Should().Be("social");
        recorded.Actor.Kind.Should().Be("system", "the staff-action events' actor shape");
        recorded.Actor.ActingHumanId.Should().Be(staffUserId.ToString(), "the acting staff user, from the session (COR-018)");
        recorded.Actor.ParticipantId.Should().BeNull();
        recorded.Target.Should().NotBeNull();
        recorded.Target!.EntityType.Should().Be("post");
        recorded.Target.EntityId.Should().Be(postId.ToString());
        recorded.ScenarioTime.Should().Be(post.DeletedAt!.Value, "the record's scenario time IS the takedown's DeletedAt");
        recorded.ScenarioTime.Should().Be(frozen, "DeletedAt is the running exercise clock's scenario time (COR-053)");
        recorded.TimeZone.Should().Be("America/Chicago", "the exercise's own zone (XC-008)");
        recorded.WallClockTime.Should().BeOnOrAfter(before).And.BeOnOrBefore(after, "the server wall clock");
        recorded.EmittedAt.Should().Be(recorded.WallClockTime, "one wall-clock read per takedown");
        recorded.Origin.Should().BeNull();
        recorded.InjectId.Should().BeNull();
        using (var payload = JsonDocument.Parse(recorded.Payload!))
        {
            payload.RootElement.EnumerateObject().Select(p => p.Name).Should().Equal(
                new[] { "category" }, "the payload carries the category and nothing else (no text, no names)");
            payload.RootElement.GetProperty("category").GetString().Should().Be("pii");
        }

        (await _seed.CountTakenDownEventsAsync(exercise.Id)).Should().Be(1, "and no other takedown record exists in the exercise");
    }

    [RequiresDockerFact]
    public async Task ARepeatedTakedown_WritesNoSecondEvent_AndAnAbsentCategoryIsRecordedAsOther()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var postId = await _seed.SeedPostAsync(exercise.Id);
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        using var factory = new ModerationWebApplicationFactory(_seed.ConnectionString);
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var first = await client.DeleteAsync(new Uri($"/api/staff/posts/{postId}", UriKind.Relative));
        var repeat = await client.DeleteAsync(new Uri($"/api/staff/posts/{postId}?category=pii", UriKind.Relative));

        first.StatusCode.Should().Be(HttpStatusCode.NoContent);
        repeat.StatusCode.Should().Be(HttpStatusCode.NoContent);
        var recorded = (await _seed.ReadTakenDownEventsAsync(postId)).Should().ContainSingle(
            "the idempotent repeat changes nothing and records nothing").Subject;
        recorded.Payload.Should().Be("{\"category\":\"other\"}", "an absent category is the default, other");
    }

    [RequiresDockerFact]
    public async Task APostAlreadyTakenDown_WritesNoEvent()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var postId = await _seed.SeedPostAsync(exercise.Id, deletedAt: ModerationSeeder.PostCreatedAt.AddMinutes(5));
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        using var factory = new ModerationWebApplicationFactory(_seed.ConnectionString);
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var response = await client.DeleteAsync(new Uri($"/api/staff/posts/{postId}", UriKind.Relative));

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await _seed.CountTakenDownEventsAsync(exercise.Id)).Should().Be(0, "nothing happened, so nothing is recorded");
    }

    [RequiresDockerFact]
    public async Task TwoRacingTakedowns_StampOnce_AndWriteExactlyOneEvent_TheLosersNone()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var postId = await _seed.SeedPostAsync(exercise.Id);
        var winnerStaff = Guid.NewGuid();
        var loserStaff = Guid.NewGuid();
        var broadcaster = new RecordingModerationBroadcaster();

        // The winner lands its whole takedown just before the loser's conditional UPDATE runs: after the loser has read
        // the post as live, inside the loser's transaction.
        PostTakedownResult? winner = null;
        var hook = new BeforeCommandHook(
            sql => sql.Contains("UPDATE", StringComparison.Ordinal) && sql.Contains("[Posts]", StringComparison.Ordinal),
            async () =>
            {
                var (winnerService, winnerDb) = Service(exercise.Id, broadcaster);
                await using (winnerDb)
                {
                    winner = await winnerService.TakeDownAsync(postId, TakedownCategories.Pii, winnerStaff);
                }
            });

        var (loserService, loserDb) = Service(exercise.Id, broadcaster, hook);
        PostTakedownResult loser;
        await using (loserDb)
        {
            loser = await loserService.TakeDownAsync(postId, TakedownCategories.Inappropriate, loserStaff);
        }

        hook.Fired.Should().BeTrue("the competing takedown ran between the loser's read and its update");
        winner!.Outcome.Should().Be(PostTakedownOutcome.Removed);
        loser.Outcome.Should().Be(PostTakedownOutcome.AlreadyRemoved, "the loser's conditional update matched no row");

        var recorded = (await _seed.ReadTakenDownEventsAsync(postId)).Should().ContainSingle(
            "only the takedown that stamped the row records it; the loser's transaction rolled back empty").Subject;
        recorded.Actor.ActingHumanId.Should().Be(winnerStaff.ToString());
        recorded.ScenarioTime.Should().Be((await _seed.ReadSurvivingPostAsync(postId)).DeletedAt!.Value);
        broadcaster.Removed.Should().ContainSingle("only the winner broadcasts PostRemoved");
    }

    [RequiresDockerFact]
    public async Task AFailureAfterTheStamp_RollsBackBoth_AndARetryOnTheSameContextWritesExactlyOneEvent()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var postId = await _seed.SeedPostAsync(exercise.Id);
        var staffUserId = Guid.NewGuid();
        var broadcaster = new RecordingModerationBroadcaster();
        var failOnce = new FailFirstTelemetryInsert();

        var (service, db) = Service(exercise.Id, broadcaster, failOnce);
        await using (db)
        {
            var attempt = () => service.TakeDownAsync(postId, TakedownCategories.Pii, staffUserId);

            (await attempt.Should().ThrowAsync<DbUpdateException>("the event's insert failed after the stamp"))
                .WithInnerException<InvalidOperationException>();
            failOnce.Failed.Should().BeTrue();

            (await _seed.ReadSurvivingPostAsync(postId)).DeletedAt.Should().BeNull(
                "the soft delete rolled back with the failed insert: the post is still live");
            (await _seed.ReadTakenDownEventsAsync(postId)).Should().BeEmpty("and no event exists");
            broadcaster.Removed.Should().BeEmpty("nothing committed, so nothing is broadcast");

            // The same context again (what a retrying execution strategy, or the console's retry in the same scope, does):
            // the failed attempt's event must not be carried along and inserted a second time.
            var retry = await service.TakeDownAsync(postId, TakedownCategories.Pii, staffUserId);
            retry.Outcome.Should().Be(PostTakedownOutcome.Removed);
        }

        (await _seed.ReadSurvivingPostAsync(postId)).DeletedAt.Should().NotBeNull();
        (await _seed.ReadTakenDownEventsAsync(postId)).Should().ContainSingle(
            "the retry records the takedown once; the failed attempt left nothing behind");
        broadcaster.Removed.Should().ContainSingle();
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Technical note: a retraction hide goes through the same service (IPairedPostTakedown, category other)
    // ---------------------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task ARetractionHide_ThroughThePairedSeam_RecordsCategoryOther_WithNoActingHumanWhenThereIsNone()
    {
        var exercise = await _seed.SeedExerciseAsync(timeZone: "America/New_York");
        var postId = await _seed.SeedPostAsync(exercise.Id);
        var broadcaster = new RecordingModerationBroadcaster();

        var (service, db) = Service(exercise.Id, broadcaster);
        await using (db)
        {
            var result = await new ModerationPairedPostTakedown(service).TakeDownAsync(postId, staffUserId: null);
            result.Outcome.Should().Be(PostTakedownOutcome.Removed);
        }

        var recorded = (await _seed.ReadTakenDownEventsAsync(postId)).Should().ContainSingle().Subject;
        recorded.Payload.Should().Be("{\"category\":\"other\"}", "the paired hide always takes the post down as other");
        recorded.Actor.ActingHumanId.Should().BeNull("no human: null-omitted, never an empty string");
        recorded.ScenarioTime.Should().Be((await _seed.ReadSurvivingPostAsync(postId)).DeletedAt!.Value);
        recorded.TimeZone.Should().Be("America/New_York");
    }

    // ---------------------------------------------------------------------------------------------------------------
    // AC-4: isolation (XC-001)
    // ---------------------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task AnotherExercisesPostId_Is404_AndWritesNoEventInEitherExercise()
    {
        var exerciseA = await _seed.SeedExerciseAsync();
        var exerciseB = await _seed.SeedExerciseAsync();
        var postB = await _seed.SeedPostAsync(exerciseB.Id);
        var controllerA = await _seed.SeedControllerSessionAsync(exerciseA.Id);

        using var factory = new ModerationWebApplicationFactory(_seed.ConnectionString);
        using var client = factory.CreateClientFor(exerciseA.Host, controllerA);

        var response = await client.DeleteAsync(new Uri($"/api/staff/posts/{postB}?category=pii", UriKind.Relative));

        response.StatusCode.Should().Be(HttpStatusCode.NotFound, "B's post does not resolve under A's scope (COR-001)");
        (await _seed.ReadSurvivingPostAsync(postB)).DeletedAt.Should().BeNull();
        (await _seed.ReadTakenDownEventsAsync(postB)).Should().BeEmpty("no record of B's post anywhere");
        (await _seed.CountTakenDownEventsAsync(exerciseA.Id)).Should().Be(0, "nothing is written into A either");
        (await _seed.CountTakenDownEventsAsync(exerciseB.Id)).Should().Be(0, "nor into B");
    }

    [RequiresDockerFact]
    public async Task TheEvent_IsVisibleOnlyThroughItsOwnExercisesScope()
    {
        var exerciseA = await _seed.SeedExerciseAsync();
        var exerciseB = await _seed.SeedExerciseAsync();
        var postA = await _seed.SeedPostAsync(exerciseA.Id);

        var (service, db) = Service(exerciseA.Id, new RecordingModerationBroadcaster());
        await using (db)
        {
            (await service.TakeDownAsync(postA, TakedownCategories.Pii, Guid.NewGuid())).Outcome.Should().Be(PostTakedownOutcome.Removed);
        }

        var target = postA.ToString();
        await using var inA = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseA.Id });
        await using var inB = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseB.Id });
        await using var unscoped = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = null });
        (await inA.TelemetryEvents.CountAsync(e => e.Target!.EntityId == target)).Should().Be(1);
        (await inB.TelemetryEvents.CountAsync(e => e.Target!.EntityId == target)).Should().Be(0, "B's scope never sees A's record");
        (await unscoped.TelemetryEvents.CountAsync(e => e.Target!.EntityId == target)).Should().Be(0, "an unresolved scope sees nothing");
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Fixtures
    // ---------------------------------------------------------------------------------------------------------------

    /// <summary>
    /// The real <see cref="PostTakedownService"/> over its own context bound to <paramref name="exerciseId"/>, with the
    /// given command interceptors (race and failure staging). No running clock: the stored or post time is stamped.
    /// </summary>
    private (PostTakedownService Service, PulseDbContext Db) Service(
        Guid exerciseId, RecordingModerationBroadcaster broadcaster, params IInterceptor[] interceptors)
    {
        var options = new DbContextOptionsBuilder<PulseDbContext>()
            .UseSqlServer(_seed.ConnectionString)
            .AddInterceptors(interceptors)
            .Options;
        var exerciseContext = new ExerciseContext { CurrentExerciseId = exerciseId };
        var organizationContext = new OrganizationContext { CurrentOrganizationId = Organization.DefaultOrganizationId };
        var db = new PulseDbContext(options, exerciseContext, organizationContext);
        var service = new PostTakedownService(
            db,
            exerciseContext,
            organizationContext,
            new ExerciseClockService(TimeProvider.System),
            new ExerciseFactsReader(db),
            broadcaster,
            NullLogger<PostTakedownService>.Instance);
        return (service, db);
    }

    /// <summary>Fails the FIRST command that inserts into <c>TelemetryEvents</c>, after the soft delete has run.</summary>
    private sealed class FailFirstTelemetryInsert : DbCommandInterceptor
    {
        public bool Failed { get; private set; }

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            FailIfTelemetryInsert(command);
            return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
        }

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            FailIfTelemetryInsert(command);
            return base.NonQueryExecutingAsync(command, eventData, result, cancellationToken);
        }

        private void FailIfTelemetryInsert(DbCommand command)
        {
            if (!Failed && command.CommandText.Contains("INSERT INTO [TelemetryEvents]", StringComparison.Ordinal))
            {
                Failed = true;
                throw new InvalidOperationException("Simulated failure inserting the post_taken_down event.");
            }
        }
    }
}
