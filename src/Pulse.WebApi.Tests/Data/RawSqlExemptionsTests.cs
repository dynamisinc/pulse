namespace Pulse.WebApi.Tests.Data;

using System;
using System.Collections.Generic;
using System.Linq;
using FluentAssertions;
using Xunit;

/// <summary>
/// The raw-SQL exemption rule (<see cref="RawSqlExemptions"/>) on synthetic sources: what is accepted, each way a site is
/// refused, and each hole the reviews reproduced (string literals that look like comments or markers, a reason used as a
/// mere label, two calls on one line, the old whole-file carve-out, raw ADO.NET).
/// </summary>
public sealed class RawSqlExemptionsTests
{
    private const string File = "src/Pulse.WebApi/Features/X/WeatherCandidateQueries.cs";
    private const string Db = "private readonly PulseDbContext db;";
    private const string Lock = "src/Pulse.WebApi/Data/SqlApplicationLock.cs";
    private const string Composable = "// raw-sql-exempt(ExerciseFilteredComposable): composable over an exercise-scoped table, filter applies";
    private const string NoTable = "// raw-sql-exempt(NoTableAccess): a transaction-owned application lock, it reads and writes no table";
    private const string GuardClass = "Pulse.WebApi.Tests.Features.Weather.Read.WeatherRawSqlFilterGuardTests";
    private const string Guard = "TheZoneForecastsQuery_KeepsTheCentralFilter_AndParameterizesTheZone";

    // ---- the pattern ----------------------------------------------------------------------------------

    [Theory]
    [InlineData("db.Items.FromSql($\"SELECT 1\")")]
    [InlineData("db.Items.FromSqlRaw(\"SELECT 1\")")]
    [InlineData("db.Items.FromSqlInterpolated($\"SELECT 1\")")]
    [InlineData("db.Database.SqlQuery<int>($\"SELECT 1\")")]
    [InlineData("db.Database.SqlQueryRaw<int>(\"SELECT 1\")")]
    [InlineData("db.Database.ExecuteSql($\"DELETE\")")]
    [InlineData("db.Database.ExecuteSqlRaw(\"DELETE\")")]
    [InlineData("db.Database.ExecuteSqlInterpolated($\"DELETE\")")]
    [InlineData("await db.Database.ExecuteSqlRawAsync(\"DELETE\")")]
    [InlineData("await db.Database.ExecuteSqlAsync($\"DELETE\")")]
    public void ThePattern_SeesEveryRawSqlEntryPoint(string code) =>
        RawSqlExemptions.RawSqlCall.IsMatch(code).Should().BeTrue();

    // ---- accepted -------------------------------------------------------------------------------------

    [Fact]
    public void AComposableFromSqlOverAnExerciseScopedSet_MarkedAndInventoried_IsAccepted()
    {
        Check(File, [Db, Composable, "return db.ContentItems.FromSql($\"SELECT c.* FROM [ContentItems] AS c WHERE c.[Kind] = {kind}\");"], Composed(1))
            .Should().BeEmpty();
        Check(File, [Db, "return db.ContentItems.FromSql($\"SELECT 1\"); " + Composable], Composed(1)).Should().BeEmpty();
    }

    [Fact]
    public void AMarkerAboveTheStatement_CoversACallOnAContinuationLine()
    {
        Check(Lock, [NoTable, "var result = await database", "    .SqlQuery<int>(", "        $\"EXEC @r = sp_getapplock @Resource = {resource};\")", "    .ToListAsync();"], NoTableEntry(1))
            .Should().BeEmpty();
    }

    [Fact]
    public void TheRealApplicationLockShape_PassesTheNoTableAccessContentCheck()
    {
        string[] lines =
        [
            "        " + NoTable,
            "        var result = await database",
            "            .SqlQuery<int>(",
            "                $\"\"\"",
            "                DECLARE @result int;",
            "                EXEC @result = sp_getapplock @Resource = {resource}, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = {timeoutMilliseconds};",
            "                SELECT @result AS [Value];",
            "                \"\"\")",
            "            .ToListAsync(cancellationToken);",
        ];

        Check(Lock, lines, NoTableEntry(1)).Should().BeEmpty();
    }

    // ---- the basic refusals ---------------------------------------------------------------------------

    [Fact]
    public void AnUnmarkedCall_IsRefused() =>
        Check(File, [Db, "return db.ContentItems.FromSql($\"SELECT 1\");"], Composed(1)).Should().NotBeEmpty();

    [Fact]
    public void AMarkerSeparatedByABlankLine_DoesNotCoverTheCall() =>
        Check(File, [Db, Composable, string.Empty, "return db.ContentItems.FromSql($\"SELECT 1\");"], Composed(1)).Should().NotBeEmpty();

    [Fact]
    public void AnUnknownReason_IsRefused() =>
        Check(File, [Db, "// raw-sql-exempt(ItIsFine): trust me, this one is really fine", "db.ContentItems.FromSql($\"x\");"], Composed(1))
            .Should().NotBeEmpty();

    [Fact]
    public void AReasonWithoutJustification_IsRefused() =>
        Check(File, [Db, "// raw-sql-exempt(ExerciseFilteredComposable): ok", "db.ContentItems.FromSql($\"x\");"], Composed(1))
            .Should().NotBeEmpty();

    [Fact]
    public void AMarkerWithNoCall_IsRefused() =>
        Check(File, [Db, Composable, "return db.ContentItems.Where(x => true);"], []).Should().NotBeEmpty();

    [Fact]
    public void ACallMissingFromTheInventory_OrMiscounted_IsRefused()
    {
        Check(File, [Db, Composable, "db.ContentItems.FromSql($\"x\");"], []).Should().NotBeEmpty();
        Check(File, [Db, "var x = 1;"], Composed(1)).Should().NotBeEmpty();
    }

    [Fact]
    public void ACommentMentioningFromSql_IsNotACall() =>
        Check(File, [Db, "/// uses <c>FromSql</c> under the filter", "var x = 1;"], []).Should().BeEmpty();

    // ---- H-2 / M-2: string literals are not comments, and a marker must be a real comment ------------

    [Fact]
    public void H2_ADoubleSlashInsideAString_DoesNotHideTheCallAfterIt() =>
        Check(File, [Db, "var u = \"http://x\"; await db.Database.ExecuteSqlRawAsync(\"DELETE FROM ContentItems\");"], [])
            .Should().NotBeEmpty("the `//` is inside a string literal, so the call after it is code");

    [Theory]
    [InlineData("var u = @\"http://x\"; await db.Database.ExecuteSqlRawAsync(\"DELETE\");")]
    [InlineData("var u = $\"http://{host}\"; await db.Database.ExecuteSqlRawAsync(\"DELETE\");")]
    [InlineData("var u = $@\"http://{host}\"; await db.Database.ExecuteSqlRawAsync(\"DELETE\");")]
    [InlineData("var u = \"\"\"http://x\"\"\"; await db.Database.ExecuteSqlRawAsync(\"DELETE\");")]
    [InlineData("var c = '/'; var d = '/'; await db.Database.ExecuteSqlRawAsync(\"DELETE\");")]
    [InlineData("/* // */ await db.Database.ExecuteSqlRawAsync(\"DELETE\");")]
    public void H2_EveryLiteralAndBlockCommentForm_IsLexed(string line) =>
        Check(File, [Db, line], []).Should().NotBeEmpty();

    [Fact]
    public void H2_AStringMentioningARawSqlMethod_IsNotACall() =>
        Check(File, [Db, "var hint = \"use FromSqlRaw carefully\";", "var raw = \"\"\"", "ExecuteSqlRaw is banned", "\"\"\";"], [])
            .Should().BeEmpty();

    [Fact]
    public void M2_AMarkerInsideAStringLiteral_DoesNotExemptTheCall() =>
        Check(File, [Db, "db.ContentItems.FromSql($\"x\"); var s = \"" + Composable + "\";"], Composed(1))
            .Should().NotBeEmpty("the marker text is a string literal, not a comment");

    // ---- H-3: the reason is enforced, not a label ----------------------------------------------------

    [Fact]
    public void H3_ExerciseFilteredComposable_OverExecuteSqlRaw_IsRefused() =>
        Check(File, [Db, Composable, "await db.Database.ExecuteSqlRawAsync(\"DELETE FROM ContentItems\");"], Composed(1)).Should().NotBeEmpty();

    [Fact]
    public void H3_ExerciseFilteredComposable_OverFromSqlRawWithConcatenation_IsRefused() =>
        Check(File, [Db, Composable, "var e = db.Exercises.FromSqlRaw(\"SELECT * FROM Exercises WHERE Id = \" + id);"], Composed(1)).Should().NotBeEmpty();

    [Fact]
    public void H3_ExerciseFilteredComposable_OverASetThatIsNotExerciseScoped_IsRefused() =>
        Check(File, [Db, Composable, "var e = db.Exercises.FromSql($\"SELECT * FROM Exercises\");"], Composed(1)).Should().NotBeEmpty();

    [Fact]
    public void H3_ExerciseFilteredComposable_WithIgnoreQueryFiltersInTheStatement_IsRefused() =>
        Check(File, [Db, Composable, "var e = db.ContentItems.FromSql($\"SELECT * FROM ContentItems\").IgnoreQueryFilters();"], Composed(1))
            .Should().NotBeEmpty();

    [Fact]
    public void H3_ExerciseFilteredComposable_OverSetOfAnExerciseScopedType_IsAccepted() =>
        Check(File, [Db, Composable, "var e = db.Set<ContentItem>().FromSql($\"SELECT 1\");"], Composed(1)).Should().BeEmpty();

    [Fact]
    public void H3_AnExerciseFilteredComposableEntry_WithoutAnExistingGuardTest_IsRefused() =>
        Check(File, [Db, Composable, "db.ContentItems.FromSql($\"x\");"], Composed(1, "Pulse.WebApi.Tests.Nowhere.MissingGuard")).Should().NotBeEmpty();

    // ---- M-1: count calls, not lines ----------------------------------------------------------------

    [Fact]
    public void M1_TwoCallsOnOneLine_NeedTwoMarkers() =>
        Check(File, [Db, Composable, "var q = db.ContentItems.FromSql($\"a\").Concat(db.ContentItems.FromSql($\"b\"));"], Composed(2))
            .Should().NotBeEmpty("one marker covers one call");

    [Fact]
    public void M1_TwoCallsOnOneLine_WithTwoMarkers_AreAccepted() =>
        Check(File, [Db, Composable, Composable, "var q = db.ContentItems.FromSql($\"a\").Concat(db.ContentItems.FromSql($\"b\"));"], Composed(2))
            .Should().BeEmpty();

    // ---- H-1: no whole-file carve-out; NoTableAccess is checked ---------------------------------------

    [Fact]
    public void H1_AFileMerelyNamedSqlApplicationLock_ElsewhereInTheTree_IsSwept() =>
        Check("src/Pulse.WebApi/Features/Foo/Data/SqlApplicationLock.cs", ["await db.Database.SqlQuery<int>($\"SELECT * FROM ContentItems\").ToListAsync();"], [])
            .Should().NotBeEmpty();

    [Fact]
    public void H1_TheLockFileItself_ReadingATable_IsRefused() =>
        Check(Lock, [NoTable, "await db.Database.SqlQuery<int>($\"EXEC sp_getapplock @Resource = {r}; SELECT COUNT(*) AS [Value] FROM ContentItems\").ToListAsync();"], NoTableEntry(1))
            .Should().NotBeEmpty("NoTableAccess SQL may not contain FROM");

    [Theory]
    [InlineData("await db.Database.SqlQueryRaw<int>(\"EXEC sp_getapplock @Resource = \" + name).ToListAsync();")]
    [InlineData("await db.Database.SqlQueryRaw<int>(sql).ToListAsync();")]
    [InlineData("await db.Database.SqlQuery<int>($\"EXEC sp_executesql {sql}\").ToListAsync();")]
    [InlineData("await db.Database.SqlQuery<int>($\"EXEC (@dynamic); EXEC sp_getapplock @Resource = {r}\").ToListAsync();")]
    [InlineData("await db.Database.SqlQuery<int>($\"EXEC sp_getapplock @Resource = {r}; DELETE persons\").ToListAsync();")]
    [InlineData("await db.Database.SqlQuery<int>($\"SELECT 1\").ToListAsync();")]
    [InlineData("await db.Database.SqlQueryRaw<int>($\"EXEC sp_getapplock @Resource = {r}\").ToListAsync();")]
    public void H1_NoTableAccess_RefusesAnythingButALiteralApplicationLockCall(string line) =>
        Check(Lock, [NoTable, line], NoTableEntry(1)).Should().NotBeEmpty();

    // ---- re-review H-1: NoTableAccess is an allowlist of statement shapes -----------------------------

    [Theory]
    [InlineData("await db.Database.SqlQuery<int>($\"EXEC sp_getapplock @Resource = {r}; TRUNCATE TABLE ContentItems\").ToListAsync();")]
    [InlineData("await db.Database.SqlQuery<int>($\"EXEC sp_getapplock @Resource = {r}; DROP TABLE ContentItems\").ToListAsync();")]
    [InlineData("await db.Database.SqlQuery<int>($\"EXEC sp_getapplock @Resource = {r}; ALTER TABLE ContentItems ADD x int\").ToListAsync();")]
    [InlineData("await db.Database.SqlQuery<int>($\"EXEC sp_getapplock @Resource = {r}; GRANT CONTROL TO public\").ToListAsync();")]
    [InlineData("await db.Database.SqlQuery<int>($\"EXEC sp_getapplock @Resource = {r}; SELECT dbo.ReadAll() AS [Value]\").ToListAsync();")]
    [InlineData("await db.Database.SqlQuery<int>($\"xp_cmdshell 'calc'; -- sp_getapplock\").ToListAsync();")]
    [InlineData("await db.Database.SqlQuery<int>($\"sp_who2 /* sp_getapplock */\").ToListAsync();")]
    [InlineData("await db.Database.ExecuteSqlRawAsync(\"EXEC sp_getapplock @r=1; TRUNCATE TABLE ContentItems\");")]
    [InlineData("await db.Database.SqlQuery<int>($\"EXEC sp_getapplock @Resource = {r} -- trailing\").ToListAsync();")]
    [InlineData("await db.Database.SqlQuery<int>($\"EXEC [dbo].[sp_getapplock] @Resource = {r}\").ToListAsync();")]
    [InlineData("await db.Database.SqlQuery<int>($\"EXEC sp_getapplock @Resource = {r}, @LockMode = (SELECT TOP 1 Mode FROM Locks)\").ToListAsync();")]
    public void ReReviewH1_NoTableAccess_IsAnAllowlist_NotADenylist(string line) =>
        Check(Lock, [NoTable, line], NoTableEntry(1)).Should().NotBeEmpty();

    [Fact]
    public void ReReviewH1_TheReleaseShape_IsAlsoAllowed() =>
        Check(Lock, [NoTable, "await db.Database.ExecuteSqlAsync($\"EXEC sp_releaseapplock @Resource = {r}, @LockOwner = 'Transaction';\");"], NoTableEntry(1))
            .Should().BeEmpty();

    [Fact]
    public void ReReviewH1_NoTableAccess_CoversOnlySqlQueryAndExecuteSql() =>
        Check(Lock, [NoTable, "var x = modelBuilder.Entity<Foo>().ToSqlQuery(\"EXEC sp_getapplock @Resource = 'x'\");"], NoTableEntry(1))
            .Should().NotBeEmpty();

    // ---- re-review M-1..M-4 ------------------------------------------------------------------------

    [Fact]
    public void ReReviewM1_IgnoreQueryFiltersLaterInAComposableFile_IsRefused() =>
        Check(File, [Db, Composable, "var q = db.ContentItems.FromSql($\"x\");", "q = q.IgnoreQueryFilters();"], Composed(1)).Should().NotBeEmpty();

    [Theory]
    [InlineData("var q = other.ContentItems.FromSql($\"x\");")]
    [InlineData("var q = other.Set<ContentItem>().FromSql($\"x\");")]
    [InlineData("var q = ContentItems.FromSql($\"x\");")]
    public void ReReviewM2_AReceiverRootThatIsNotADeclaredPulseDbContext_IsRefused(string line) =>
        Check(File, [Db, Composable, line], Composed(1)).Should().NotBeEmpty();

    [Fact]
    public void ReReviewM2_AFieldOrParameterOfTypePulseDbContext_IsAccepted() =>
        Check(File, ["public Q(PulseDbContext context) {", Composable, "return context.ContentItems.FromSql($\"x\");", "}"], Composed(1)).Should().BeEmpty();

    [Fact]
    public void ReReviewM3_AGuardClassThatNeverNamesTheProductionClass_IsRefused() =>
        RawSqlExemptions.Violations(
            [("src/Pulse.WebApi/Features/X/Reader.cs", [Db, Composable, "return db.ContentItems.FromSql($\"x\");"])],
            [new("src/Pulse.WebApi/Features/X/Reader.cs", "ExerciseFilteredComposable", 1, "Pulse.WebApi.Tests.Data.RawSqlExemptionsTests", ["AnUnmarkedCall_IsRefused"])])
            .Should().NotBeEmpty("the guard must be a ToQueryString test of THIS production class, not any [Fact]");

    [Fact]
    public void ReReviewM3_AGuardMethodOutsideTheDeclaredClass_IsRefused() =>
        Check(File, [Db, Composable, "return db.ContentItems.FromSql($\"x\");"], Composed(1, "AnUnmarkedCall_IsRefused")).Should().NotBeEmpty();

    [Theory]
    [InlineData("builder.Entity<Foo>().ToSqlQuery(\"SELECT * FROM ContentItems\");")]
    [InlineData("builder.Entity<Foo>().ToFunction(\"ReadAll\");")]
    public void ReReviewM4_ModelLevelRawSql_IsSwept(string line) =>
        Check(File, [line], []).Should().NotBeEmpty();

    // ---- M-3: raw ADO.NET --------------------------------------------------------------------------

    [Theory]
    [InlineData("using var command = db.Database.GetDbConnection().CreateCommand();")]
    [InlineData("var command = new SqlCommand(\"DELETE FROM ContentItems\", connection);")]
    [InlineData("await using var connection = new SqlConnection(connectionString);")]
    [InlineData("DbCommand command = factory.Make();")]
    [InlineData("var rows = await connection.QueryAsync<int>(\"SELECT 1\");")]
    [InlineData("await _dbConnection.ExecuteAsync(\"DELETE FROM ContentItems\");")]
    [InlineData("var n = await command.ExecuteNonQueryAsync();")]
    [InlineData("using var bulk = new SqlBulkCopy(connectionString);")]
    [InlineData("IDbCommand command = Make();")]
    [InlineData("SqlConnection c = new(connectionString);")]
    public void M3_RawAdoNet_IsRefused(string line) =>
        Check(File, [Db, line], []).Should().NotBeEmpty();

    [Theory]
    [InlineData("protected override async Task ExecuteAsync(CancellationToken stoppingToken)")]
    [InlineData("await Results.Problem(detail: Message).ExecuteAsync(httpContext).ConfigureAwait(false);")]
    [InlineData("catch (SqlException exception) when (exception.Number == 1205)")]
    public void M3_TodaysLegitimateLookalikes_AreNotRawAdoNet(string line) =>
        Check(File, [Db, line], []).Should().BeEmpty();

    [Fact]
    public void M3_TheWebApiProject_ReferencesNoDapper()
    {
        var csproj = System.IO.File.ReadAllText(System.IO.Path.Combine(RepositoryRoot(), "src", "Pulse.WebApi", "Pulse.WebApi.csproj"));

        csproj.Should().NotContainEquivalentOf("Dapper", "a micro-ORM would add raw-SQL entry points the sweep does not model");
    }

    // ---- helpers ------------------------------------------------------------------------------------

    private static List<RawSqlInventoryEntry> Composed(int count, string guard = Guard) =>
        [new(File, "ExerciseFilteredComposable", count, GuardClass, [guard])];

    private static List<RawSqlInventoryEntry> NoTableEntry(int count) => [new(Lock, "NoTableAccess", count, null, [])];

    private static List<string> Check(string path, string[] lines, IReadOnlyList<RawSqlInventoryEntry> inventory) =>
        RawSqlExemptions.Violations([(path, lines)], inventory);

    private static string RepositoryRoot()
    {
        var directory = new System.IO.DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !System.IO.File.Exists(System.IO.Path.Combine(directory.FullName, "pulse.slnx")))
        {
            directory = directory.Parent;
        }

        return directory?.FullName ?? throw new InvalidOperationException("pulse.slnx not found");
    }
}
