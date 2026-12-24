namespace Pulse.WebApi.Tests.Data;

using System;
using System.Linq;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Press.Approval;

/// <summary>
/// Press-room story 06 (#742): migration <c>Channels_M2_PressApproval</c> adds <see cref="PressReleaseEvent"/> and
/// <see cref="PressApprovalSettings"/>, both exercise-scoped and soft-deleted behind the central filter (XC-001).
/// </summary>
public class ChannelsM2PressApprovalMigrationTests
{
    private const string PreviousMigration = "20261217225739_PersonaCasts";

    private const string MigrationName = "Channels_M2_PressApproval";

    // ---- model-only ----

    [Fact]
    public void TheMigration_IsTheOneM2_DirectlyAfterPersonaCasts()
    {
        using var context = ModelOnlyContext();
        var migrations = context.Database.GetMigrations().ToList();

        var index = migrations.FindIndex(m => m.EndsWith("_" + MigrationName, StringComparison.Ordinal));

        index.Should().BeGreaterThan(0, "Channels_M2_PressApproval exists");
        migrations.Count(m => m.Contains("_Channels_M2_", StringComparison.Ordinal)).Should().Be(1, "the ledger allows exactly one M2");
        migrations[index - 1].Should().Be(PreviousMigration);
    }

    [Fact]
    public void TheModelSnapshot_MatchesTheModel()
    {
        using var context = ModelOnlyContext();

        context.Database.HasPendingModelChanges().Should().BeFalse("the committed snapshot must describe the current model exactly");
    }

    [Theory]
    [InlineData(typeof(PressReleaseEvent), "PressReleaseEvents")]
    [InlineData(typeof(PressApprovalSettings), "PressApprovalSettings")]
    public void BothEntities_AreExerciseScoped_SoftDeleted_AndFiltered(Type type, string table)
    {
        using var context = ModelOnlyContext();
        var entity = context.Model.FindEntityType(type)!;

        entity.Should().NotBeNull();
        entity.GetTableName().Should().Be(table);
        typeof(IExerciseScoped).IsAssignableFrom(type).Should().BeTrue("{0} is exercise-scoped (XC-001)", type.Name);
        typeof(ISoftDeletable).IsAssignableFrom(type).Should().BeTrue("{0} is soft-deleted", type.Name);
        entity.FindProperty(nameof(IExerciseScoped.ExerciseId))!.IsNullable.Should().BeFalse();
        entity.FindDeclaredQueryFilter(null).Should().NotBeNull("the central filter covers {0}", type.Name);
    }

    [Fact]
    public void TheTrail_HasAUniqueSequencePerRelease_AndASameExerciseForeignKeyToTheRelease()
    {
        using var context = ModelOnlyContext();
        var entity = context.Model.FindEntityType(typeof(PressReleaseEvent))!;

        entity.GetIndexes().Should().Contain(i => i.IsUnique
            && i.Properties.Select(p => p.Name).SequenceEqual(new[] { "ExerciseId", "ContentItemId", "Sequence" }));
        var fk = entity.GetForeignKeys().Single(f => f.PrincipalEntityType.ClrType == typeof(ContentItem));
        fk.Properties.Select(p => p.Name).Should().Equal("ExerciseId", "ContentItemId");
        fk.DeleteBehavior.Should().Be(DeleteBehavior.Restrict);

        var settings = context.Model.FindEntityType(typeof(PressApprovalSettings))!;
        settings.GetIndexes().Should().Contain(i => i.IsUnique && i.GetFilter() == "[DeletedAt] IS NULL", "one live settings row per exercise");
        settings.FindProperty(nameof(PressApprovalSettings.Version))!.IsConcurrencyToken.Should().BeTrue();
    }

    private static PulseDbContext ModelOnlyContext() =>
        new(new DbContextOptionsBuilder<PulseDbContext>().UseSqlServer("Server=model-only;Database=none;").Options);
}

/// <summary>Press-room story 06 (#742): the M2 trail on real SQL Server (Docker).</summary>
[Collection(MsSqlCollection.Name)]
public class ChannelsM2PressApprovalSqlTests
{
    private readonly MsSqlContainerFixture _fixture;

    public ChannelsM2PressApprovalSqlTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
    }

    // ---- real SQL ----

    [RequiresDockerFact]
    public async Task ADuplicateSequence_IsAUniqueViolation_TheGateAndDecisionsDetect()
    {
        var exerciseId = Guid.NewGuid();
        var context = new ExerciseContext { CurrentExerciseId = exerciseId };
        var item = ChannelRows.ContentItem(exerciseId, Guid.NewGuid());
        item.Kind = "release";
        await using (var db = _fixture.CreateContext(context))
        {
            db.Exercises.Add(new Exercise { Id = exerciseId, OrganizationId = Guid.NewGuid(), Name = "M2 test" });
            var outlet = ChannelRows.Outlet(exerciseId);
            outlet.Id = item.OutletId;
            db.Outlets.Add(outlet);
            db.ContentItems.Add(item);
            db.PressReleaseEvents.Add(Row(exerciseId, item.Id, 1));
            await db.SaveChangesAsync();
        }

        await using (var db = _fixture.CreateContext(context))
        {
            db.PressReleaseEvents.Add(Row(exerciseId, item.Id, 1));
            var act = () => db.SaveChangesAsync();
            var thrown = await act.Should().ThrowAsync<DbUpdateException>();
            PressApprovalJson.IsUniqueViolation(thrown.Which).Should().BeTrue("a racing writer collides on (ExerciseId, ContentItemId, Sequence)");
        }

        await using (var other = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = Guid.NewGuid() }))
        {
            (await other.PressReleaseEvents.CountAsync(e => e.ContentItemId == item.Id)).Should().Be(0, "fail closed across exercises");
        }
    }

    private static PressReleaseEvent Row(Guid exerciseId, Guid itemId, int sequence) => new()
    {
        Id = Guid.NewGuid(),
        ExerciseId = exerciseId,
        ContentItemId = itemId,
        ApprovalId = null,
        Sequence = sequence,
        Kind = PressApprovalVocabulary.KindEmbargoCancelled,
        OrgPersonaId = Guid.NewGuid(),
        ActingHumanId = "human-1",
        ActorKind = PressApprovalVocabulary.ActorParticipant,
        ScenarioTime = DateTimeOffset.UtcNow,
        WallClock = DateTimeOffset.UtcNow,
        ReleaseVersion = 1,
    };
}
