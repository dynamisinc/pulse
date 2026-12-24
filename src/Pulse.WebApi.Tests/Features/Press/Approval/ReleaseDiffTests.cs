namespace Pulse.WebApi.Tests.Features.Press.Approval;

using System;
using System.Linq;
using System.Text.Json;
using FluentAssertions;
using Pulse.WebApi.Features.Press.Approval;
using Xunit;

/// <summary>Press-room story 06 (#742): the structured draft diff an approver reviews (pure).</summary>
public sealed class ReleaseDiffTests
{
    private static readonly PressDiffBaselineDto Baseline = new() { ApprovalId = Guid.NewGuid().ToString(), Outcome = "returned", ScenarioTime = "2033-09-04T08:00:00.0000000+00:00" };

    [Fact]
    public void Runs_MarkAReplacedWord_AndKeepTheRestEqual()
    {
        var runs = ReleaseDiff.Runs("Three shelters are open tonight.", "Four shelters are open tonight.");

        runs.Should().Equal(
            new PressDiffRunDto { Op = "removed", Text = "Three " },
            new PressDiffRunDto { Op = "added", Text = "Four " },
            new PressDiffRunDto { Op = "equal", Text = "shelters are open tonight." });
    }

    [Fact]
    public void Runs_RebuildBothTexts_ForAnInsertionAndADeletion()
    {
        const string before = "Shelters at Northside and Westview are open. Bring medication.";
        const string after = "Shelters at Northside, Eastside and Westview are open.";

        var runs = ReleaseDiff.Runs(before, after);

        string.Concat(runs.Where(r => r.Op != "added").Select(r => r.Text)).Should().Be(before);
        string.Concat(runs.Where(r => r.Op != "removed").Select(r => r.Text)).Should().Be(after);
        runs.Should().Contain(r => r.Op == "added" && r.Text.Contains("Eastside", StringComparison.Ordinal));
        runs.Should().Contain(r => r.Op == "removed" && r.Text.Contains("medication", StringComparison.Ordinal));
        runs.Zip(runs.Skip(1)).Should().OnlyContain(pair => pair.First.Op != pair.Second.Op, "adjacent runs of one kind are merged");
    }

    [Fact]
    public void Runs_OfEmptyTexts()
    {
        ReleaseDiff.Runs(string.Empty, string.Empty).Should().BeEmpty();
        ReleaseDiff.Runs(string.Empty, "New text").Should().Equal(new PressDiffRunDto { Op = "added", Text = "New text" });
        ReleaseDiff.Runs("Old text", string.Empty).Should().Equal(new PressDiffRunDto { Op = "removed", Text = "Old text" });
    }

    [Fact]
    public void Runs_TooLargeToDiffInBounds_AreOneRemovedAndOneAddedRun()
    {
        var before = string.Join(' ', Enumerable.Range(0, 2_000).Select(i => $"a{i}"));
        var after = string.Join(' ', Enumerable.Range(0, 2_000).Select(i => $"b{i}"));

        var runs = ReleaseDiff.Runs(before, after);

        ((long)2_000 * 2_000).Should().BeGreaterThan(ReleaseDiff.MaxCells);
        runs.Should().Equal(new PressDiffRunDto { Op = "removed", Text = before }, new PressDiffRunDto { Op = "added", Text = after });
    }

    [Fact]
    public void PlainText_StripsTags_DecodesEntities_AndKeepsParagraphBreaks()
    {
        ReleaseDiff.PlainText("<p>Fire &amp; rescue <strong>units</strong></p><p>are staged.</p>")
            .Should().Be("Fire & rescue units\nare staged.");
        ReleaseDiff.PlainText(null).Should().BeEmpty();
    }

    [Fact]
    public void Compute_ReportsHeadlineDatelineContactAndDocumentChanges()
    {
        var before = Snapshot("Shelters open", "<p>Three shelters.</p>", "FULTON COUNTY —", "404-555-0142", document: true);
        var after = Snapshot("Shelters open tonight", "<p>Three shelters.</p>", "ATLANTA —", "404-555-0199", document: false);

        var diff = ReleaseDiff.Compute(before, after, Baseline);

        diff.Baseline.Should().BeSameAs(Baseline);
        diff.Headline.Should().Be(new PressTextChangeDto { Before = "Shelters open", After = "Shelters open tonight" });
        diff.Dateline.Should().Be(new PressTextChangeDto { Before = "FULTON COUNTY —", After = "ATLANTA —" });
        diff.Contact.Should().ContainSingle().Which.Should().Be(new PressContactChangeDto { Field = "phone", Before = "404-555-0142", After = "404-555-0199" });
        diff.Document!.Before!.FileName.Should().Be("statement.pdf");
        diff.Document.After.Should().BeNull();
        diff.BodyChanged.Should().BeFalse();
        diff.Body.Should().Equal(new PressDiffRunDto { Op = "equal", Text = "Three shelters." });
    }

    [Fact]
    public void Compute_OfTheSameContent_ReportsNoChange()
    {
        var snapshot = Snapshot("Shelters open", "<p>Three shelters.</p>", "FULTON COUNTY —", "404-555-0142", document: false);

        var diff = ReleaseDiff.Compute(snapshot, snapshot, Baseline);

        diff.Headline.Should().BeNull();
        diff.Dateline.Should().BeNull();
        diff.Contact.Should().BeEmpty();
        diff.Document.Should().BeNull();
        diff.BodyChanged.Should().BeFalse();
    }

    private static string Snapshot(string headline, string body, string dateline, string phone, bool document)
    {
        var org = Guid.NewGuid().ToString();
        object payload = document
            ? new
            {
                orgPersonaId = org, org = new { name = "Fulton County EM" }, inputPath = "both", dateline, contact = new { name = "Jordan Alvarez", phone },
                document = new { mediaId = Guid.Empty.ToString().Replace('0', '1'), fileName = "statement.pdf", sizeBytes = 48_213 },
            }
            : new { orgPersonaId = org, org = new { name = "Fulton County EM" }, inputPath = "rich", dateline, contact = new { name = "Jordan Alvarez", phone } };
        return JsonSerializer.Serialize(new { headline, dek = (string?)null, bodyHtml = body, media = Array.Empty<object>(), payload });
    }
}
