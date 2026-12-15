namespace Pulse.WebApi.Tests.Data;

using System;
using System.Collections.Generic;
using FluentAssertions;
using Xunit;

/// <summary>
/// The raw-SQL exemption rule (<see cref="RawSqlExemptions"/>) on synthetic sources: what is accepted, and each way a site
/// is refused (no marker, unknown reason, no justification, marker without a call, missing from or miscounted in the
/// inventory), plus every raw-SQL entry point the pattern must see.
/// </summary>
public sealed class RawSqlExemptionsTests
{
    private const string File = "src/Pulse.WebApi/Features/X/Reader.cs";
    private const string Justified = "// raw-sql-exempt(ExerciseFilteredComposable): composable over an exercise-scoped table, filter applies";

    private static readonly Dictionary<string, int> OneInFile = new(StringComparer.OrdinalIgnoreCase) { [File] = 1 };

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

    [Fact]
    public void AMarkedInventoriedCall_IsAccepted_OnTheLineAbove_OrTrailing()
    {
        Violations([Justified, "return db.Items.FromSql($\"SELECT 1\");"]).Should().BeEmpty();
        Violations(["return db.Items.FromSql($\"SELECT 1\"); " + Justified]).Should().BeEmpty();
    }

    [Fact]
    public void AnUnmarkedCall_IsRefused() =>
        Violations(["return db.Items.FromSql($\"SELECT 1\");"]).Should().Contain(v => v.Contains("no `// raw-sql-exempt"));

    [Fact]
    public void AMarkerSeparatedByABlankLine_DoesNotCoverTheCall() =>
        Violations([Justified, string.Empty, "return db.Items.FromSql($\"SELECT 1\");"])
            .Should().Contain(v => v.Contains("no `// raw-sql-exempt")).And.Contain(v => v.Contains("with no raw-SQL call"));

    [Fact]
    public void AnUnknownReason_IsRefused() =>
        Violations(["// raw-sql-exempt(ItIsFine): trust me, this one is really fine", "db.Items.FromSql($\"x\");"])
            .Should().Contain(v => v.Contains("not in the vocabulary"));

    [Fact]
    public void AReasonWithoutJustification_IsRefused() =>
        Violations(["// raw-sql-exempt(ExerciseFilteredComposable): ok", "db.Items.FromSql($\"x\");"])
            .Should().Contain(v => v.Contains("no written justification"));

    [Fact]
    public void AMarkerWithNoCall_IsRefused() =>
        Violations([Justified, "return db.Items.Where(x => true);"]).Should().Contain(v => v.Contains("with no raw-SQL call"));

    [Fact]
    public void ACallMissingFromTheInventory_OrMiscounted_IsRefused()
    {
        RawSqlExemptions.Violations([(File, [Justified, "db.Items.FromSql($\"x\");"])], _ => false, new Dictionary<string, int>())
            .Should().Contain(v => v.Contains("1 marked raw-SQL call(s), but the pinned inventory says 0"));
        Violations([]).Should().Contain(v => v.Contains("0 marked raw-SQL call(s), but the pinned inventory says 1"));
    }

    [Fact]
    public void ACommentMentioningFromSql_IsNotACall() =>
        RawSqlExemptions.Violations([(File, ["/// uses <c>FromSql</c> under the filter", "var x = 1;"])], _ => false, new Dictionary<string, int>())
            .Should().BeEmpty();

    private static List<string> Violations(string[] lines) =>
        RawSqlExemptions.Violations([(File, lines)], _ => false, OneInFile);
}
