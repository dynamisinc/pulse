namespace Pulse.WebApi.Tests.Data;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// Evaluator-tools story 02: migration <c>Evaluation_EvaluatorNotes</c> adds the one table <see cref="EvaluatorNote"/>,
/// exercise-scoped and soft-deleted behind the central filter (XC-001), with exactly the approved columns and the one
/// filtered timeline index.
/// </summary>
public class EvaluatorNotesMigrationTests
{
    private const string MigrationName = "Evaluation_EvaluatorNotes";

    [Fact]
    public void TheMigration_SortsAfterDeletedExerciseCleanUp()
    {
        using var context = ModelOnlyContext();
        var migrations = context.Database.GetMigrations().ToList();

        var index = migrations.FindIndex(m => m.EndsWith("_" + MigrationName, StringComparison.Ordinal));
        index.Should().BeGreaterThan(0, "Evaluation_EvaluatorNotes exists");
        migrations.Count(m => m.EndsWith("_" + MigrationName, StringComparison.Ordinal)).Should().Be(1);
        string.CompareOrdinal(migrations[index], "20261231000022_DeletedExerciseCleanUp").Should().BePositive("it is applied after DeletedExerciseCleanUp");
    }

    [Fact]
    public void TheEntity_IsExerciseScoped_SoftDeleted_AndFiltered_WithTheApprovedColumns()
    {
        using var context = ModelOnlyContext();
        var entity = context.Model.FindEntityType(typeof(EvaluatorNote))!;

        entity.GetTableName().Should().Be("EvaluatorNotes");
        typeof(IExerciseScoped).IsAssignableFrom(typeof(EvaluatorNote)).Should().BeTrue();
        typeof(ISoftDeletable).IsAssignableFrom(typeof(EvaluatorNote)).Should().BeTrue();
        entity.FindDeclaredQueryFilter(null).Should().NotBeNull("the central exercise-and-soft-delete filter covers it");

        var table = StoreObjectIdentifier.Table("EvaluatorNotes", null);
        entity.GetProperties()
            .Select(p => $"{p.GetColumnName(table)} {p.GetColumnType(table)} {(p.IsNullable ? "NULL" : "NOT NULL")}")
            .Should().BeEquivalentTo(
            [
                "Id uniqueidentifier NOT NULL",
                "ExerciseId uniqueidentifier NOT NULL",
                "AuthorStaffUserId uniqueidentifier NOT NULL",
                "Category nvarchar(16) NOT NULL",
                "Body nvarchar(500) NOT NULL",
                "AnchorKind nvarchar(16) NOT NULL",
                "AnchorPostId uniqueidentifier NULL",
                "AnchorScenarioTime datetimeoffset NOT NULL",
                "CreatedScenarioTime datetimeoffset NOT NULL",
                "CreatedWallClock datetimeoffset NOT NULL",
                "DeletedAt datetimeoffset NULL",
            ]);
        entity.GetProperties().Should().OnlyContain(
            p => p.FindAnnotation(RelationalAnnotationNames.DefaultValue) == null && p.GetDefaultValueSql() == null,
            "no column carries a database default: the app supplies observation");
    }

    [Fact]
    public void TheOnlyIndex_IsTheFilteredTimelineKeyset_AndTheOnlyForeignKey_IsARestrictToExercises()
    {
        using var context = ModelOnlyContext();
        var entity = context.Model.FindEntityType(typeof(EvaluatorNote))!;

        var index = entity.GetIndexes().Should().ContainSingle("no index beyond the timeline keyset (it also serves the foreign key)").Subject;
        index.GetDatabaseName().Should().Be("IX_EvaluatorNotes_Timeline");
        index.Properties.Select(p => p.Name).Should().Equal("ExerciseId", "CreatedScenarioTime", "CreatedWallClock", "Id");
        index.GetFilter().Should().Be("[DeletedAt] IS NULL");
        index.IsUnique.Should().BeFalse();

        var fk = entity.GetForeignKeys().Should().ContainSingle().Subject;
        fk.PrincipalEntityType.ClrType.Should().Be(typeof(Exercise));
        fk.Properties.Select(p => p.Name).Should().Equal("ExerciseId");
        fk.DeleteBehavior.Should().Be(DeleteBehavior.Restrict);
    }

    private static PulseDbContext ModelOnlyContext() =>
        new(new DbContextOptionsBuilder<PulseDbContext>().UseSqlServer("Server=model-only;Database=none;").Options);
}

/// <summary>Evaluator-tools story 02: the migrated <c>EvaluatorNotes</c> table on real SQL Server.</summary>
[Collection(MsSqlCollection.Name)]
public class EvaluatorNotesSqlSchemaTests
{
    private readonly MsSqlContainerFixture _fixture;

    public EvaluatorNotesSqlSchemaTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task TheTable_HasTheFilteredTimelineIndex_AndNoDefaultConstraint()
    {
        await using var connection = new SqlConnection(_fixture.ConnectionString);
        await connection.OpenAsync();

        var indexes = new List<string>();
        await using (var command = new SqlCommand(
            @"SELECT i.name + '|' + ISNULL(i.filter_definition, '') + '|' +
                     STRING_AGG(c.name, ',') WITHIN GROUP (ORDER BY ic.key_ordinal)
              FROM sys.indexes i
              JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
              JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
              WHERE i.object_id = OBJECT_ID(N'dbo.EvaluatorNotes') AND i.is_primary_key = 0
              GROUP BY i.name, i.filter_definition",
            connection))
        await using (var reader = await command.ExecuteReaderAsync())
        {
            while (await reader.ReadAsync())
            {
                indexes.Add(reader.GetString(0));
            }
        }

        indexes.Should().Equal(["IX_EvaluatorNotes_Timeline|([DeletedAt] IS NULL)|ExerciseId,CreatedScenarioTime,CreatedWallClock,Id"]);

        await using var defaults = new SqlCommand(
            "SELECT COUNT(*) FROM sys.default_constraints WHERE parent_object_id = OBJECT_ID(N'dbo.EvaluatorNotes')",
            connection);
        ((int)(await defaults.ExecuteScalarAsync())!).Should().Be(0, "the approved schema has no default constraint");
    }
}
