namespace Pulse.WebApi.Tests.Features.Injects.Import;

using System;
using System.Collections.Generic;
using System.Linq;
using FluentAssertions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Injects;
using Pulse.WebApi.Features.Injects.Import;
using Xunit;

/// <summary>Post-demo-feedback PDF-13: the <c>Reserve</c> column of an MSEL file, pure.</summary>
public sealed class MselImportReserveTests
{
    private static readonly MselImportFacts Facts =
        new([new ImportPersona(Guid.NewGuid(), "KestrelFire", "Kestrel County Fire")], [], []);

    [Theory]
    [InlineData("Yes", true)]
    [InlineData(" yes ", true)]
    [InlineData("TRUE", true)]
    [InlineData("1", true)]
    [InlineData("x", true)]
    [InlineData("Reserve", true)]
    [InlineData("", false)]
    [InlineData("No", false)]
    [InlineData("false", false)]
    [InlineData("0", false)]
    public void TheCell_SaysWhereTheRowGoes(string cell, bool expected) =>
        Plan(["Reserve"], ["1", "08:00", cell]).Single().Candidate!.IsReserve.Should().Be(expected);

    [Fact]
    public void ACellThatIsNeither_FailsTheRow() =>
        Plan(["Reserve"], ["1", "08:00", "maybe"]).Single().ToFinalReport().Message.Should().Be("Reserve 'maybe' is not Yes or No.");

    [Fact]
    public void AFileWithoutTheColumn_SaysNothing() =>
        Plan([], ["1", "08:00"]).Single().Candidate!.IsReserve.Should().BeNull();

    [Fact]
    public void AReserveRow_HasNoPlannedMinute_AndDoesNotMoveTheStart()
    {
        var rows = Plan(["Reserve"], ["1", "07:00", "Yes"], ["2", "08:00", ""], ["3", "08:15", ""]);

        rows.Select(row => row.PlannedMinute).Should().Equal(null, 0, 15);
    }

    [Fact]
    public void AnUpdate_KeepsTheItemWhereItIs_WhenTheFileSaysNothing_OrItHasBeenReleased()
    {
        var silent = Plan([], ["1", "08:00"]).Single().Candidate!;
        var toTimeline = Plan(["Reserve"], ["1", "08:00", "No"]).Single().Candidate!;

        ImportRequests.ForUpdate(silent, Item()).IsReserve.Should().BeTrue();
        ImportRequests.ForUpdate(toTimeline, Item()).IsReserve.Should().BeFalse();
        ImportRequests.ForUpdate(toTimeline, Item(released: true)).IsReserve.Should().BeTrue();
    }

    [Fact]
    public void AReserveItem_IsNoLandmark_WhenPlacingATimelineItem()
    {
        var reserve = Item();
        reserve.PlannedMinute = 30;
        var later = Item();
        later.IsReserve = false;
        later.PlannedMinute = 40;
        var created = Item();
        created.IsReserve = false;
        created.PlannedMinute = 20;

        ImportQueuePlacement.Place([reserve, later], [created]).Should().Equal(reserve, created, later);
    }

    private static IReadOnlyList<PlannedImportRow> Plan(string[] extraHeaders, params string[][] rows)
    {
        string[] headers = ["Inject #", "Scenario Time", "Delivery Method", "From / Source", "Description", .. extraHeaders];
        return MselImportPlanner.Plan(
            new MselTable(
                headers,
                rows.Select((row, index) =>
                    new MselRow(index + 2, [row[0], row[1], "Social Media", "@KestrelFire", "hello", .. row[2..]])).ToList()),
            Facts).Rows;
    }

    private static InjectItem Item(bool released = false) => new()
    {
        Id = Guid.NewGuid(),
        Kind = InjectKinds.Post,
        Title = "Held back",
        Status = InjectStatuses.Pending,
        IsReserve = true,
        ReleasedAt = released ? DateTimeOffset.UtcNow : null,
    };
}
