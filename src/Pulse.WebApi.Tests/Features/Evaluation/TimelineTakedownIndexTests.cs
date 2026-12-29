namespace Pulse.WebApi.Tests.Features.Evaluation;

using System;
using System.Linq;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Evaluation;
using Pulse.WebApi.Features.Social.Moderation;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// Evaluation-timeline story 07, Gate 1 W-001: the timeline's <c>post_taken_down</c> read (most 10 s polls) is served by the
/// filtered index <c>IX_TelemetryEvents_PostTakenDown</c>. SQL Server can match a filtered index only when the query states
/// the filter's value as a literal, so these pin the model's index, the literal in the generated SQL, and the index's
/// presence in the migrated database.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class TimelineTakedownIndexTests
{
    private const string IndexName = "IX_TelemetryEvents_PostTakenDown";

    private readonly MsSqlContainerFixture _fixture;

    public TimelineTakedownIndexTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [Fact]
    public void TheModel_HasTheFilteredIndex_KeyedByExercise_OnThePostTakenDownType()
    {
        using var context = ModelOnlyContext();
        var entity = context.Model.FindEntityType(typeof(TelemetryEvent))!;

        var index = entity.GetIndexes().Should().ContainSingle(candidate => candidate.GetDatabaseName() == IndexName).Subject;
        index.Properties.Select(property => property.Name).Should().Equal(nameof(TelemetryEvent.ExerciseId));
        index.GetFilter().Should().Be(
            $"[EventType] = N'{PostTakedownService.TakenDownEventType}'",
            "the filter is the exact type PostTakedownService writes");
    }

    [Fact]
    public void TheTimelinesTakedownRead_InlinesTheEventTypeAsALiteral_SoTheFilteredIndexCanBeUsed()
    {
        using var context = ModelOnlyContext();

        var sql = TimelineService.TakedownRecordsQuery(context, [Guid.NewGuid().ToString()]).ToQueryString();

        sql.Should().Contain(
            $"[EventType] = N'{PostTakedownService.TakenDownEventType}'",
            "a literal matches the index filter; a parameter would not");
        sql.Should().Contain("[ExerciseId] =", "the central exercise filter supplies the index's key column");
    }

    [RequiresDockerFact]
    public async Task TheMigratedDatabase_HasTheFilteredIndex()
    {
        await using var context = _fixture.CreateContext();
        var filters = await context.Database
            .SqlQuery<string>($"SELECT i.filter_definition AS [Value] FROM sys.indexes i WHERE i.object_id = OBJECT_ID(N'TelemetryEvents') AND i.name = {IndexName}")
            .ToListAsync();

        filters.Should().ContainSingle("the migration creates the index once")
            .Which.Should().Be("([EventType]=N'post_taken_down')");
    }

    private static PulseDbContext ModelOnlyContext() =>
        new(
            new DbContextOptionsBuilder<PulseDbContext>().UseSqlServer("Server=model-only;Database=none;").Options,
            new ExerciseContext { CurrentExerciseId = Guid.NewGuid() },
            organizationContext: null);
}
