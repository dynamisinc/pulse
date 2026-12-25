namespace Pulse.WebApi.Tests.Features.Press.Evaluation;

using System;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Evaluation;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Press.Authoring;
using Xunit;

/// <summary>
/// Press-room story 12 (#748): the pure "what changed" rules of the edit timeline (AC "Edit timeline (PRS-004)") and the
/// capture disclosure source (AC "Capture disclosure (NFR-007)"): the default text, an exercise-configured text, the plain-text
/// cleaning and the per-exercise scope.
/// </summary>
public sealed class ReleaseEditDiffAndDisclosureTests
{
    // ---- ReleaseEditDiff ----

    [Fact]
    public void Summarize_ReportsTheTextDelta_AndTheChangedFields_TopLevelAndPayload()
    {
        var before = Snapshot("Shelters open", "<p>Three shelters are open.</p>", contact: "Jordan", document: null);
        var after = Snapshot("Shelters open now", "<p>Three shelters are open. More may open.</p>", contact: "Sam", document: "m-1");
        after["slug"] = "shelters-open-now";
        after["payload"]!["org"] = new JsonObject { ["name"] = "Renamed" };

        var change = ReleaseEditDiff.Summarize(before, after);

        change.TextLengthBefore.Should().Be("Three shelters are open.".Length);
        change.TextLengthAfter.Should().Be("Three shelters are open. More may open.".Length);
        change.TextLengthDelta.Should().Be(" More may open.".Length);
        change.ChangedFields.Should().BeEquivalentTo(["headline", "bodyHtml", "contact", "document"],
            "slug and payload.org are server-derived and never reported");
    }

    [Fact]
    public void Summarize_OfIdenticalStates_ChangesNothing_AndTextLengthIgnoresMarkupAndEntities()
    {
        var state = Snapshot("Shelters", "<p>A &amp; B</p>\n<p>  C  </p>", contact: "Jordan", document: "m-1");

        var change = ReleaseEditDiff.Summarize(state, state.DeepClone().AsObject());

        change.ChangedFields.Should().BeEmpty();
        change.TextLengthDelta.Should().Be(0);
        ReleaseEditDiff.TextLength("<p>A &amp; B</p>\n<p>  C  </p>").Should().Be("A & B C".Length);
        ReleaseEditDiff.TextLength(null).Should().Be(0);
    }

    [Fact]
    public void HasDocument_And_Parse_AreDefensive()
    {
        ReleaseEditDiff.HasDocument(Snapshot("h", "", "c", document: "m-1")).Should().BeTrue();
        ReleaseEditDiff.HasDocument(Snapshot("h", "", "c", document: null)).Should().BeFalse();
        ReleaseEditDiff.HasDocument([]).Should().BeFalse();
        ReleaseEditDiff.Parse("not json").Should().BeEmpty();
        ReleaseEditDiff.Parse(null).Should().BeEmpty();
        ReleaseEditDiff.Parse("[1,2]").Should().BeEmpty();
    }

    [Fact]
    public void CurrentSnapshot_HasF04sSnapshotShape()
    {
        var item = ChannelRows.ContentItem(Guid.NewGuid(), Guid.NewGuid());
        item.PayloadJson = "{\"orgPersonaId\":\"x\"}";
        var media = new ContentItemMedia { Id = Guid.NewGuid(), ExerciseId = item.ExerciseId, ContentItemId = item.Id, MediaAssetId = Guid.NewGuid(), Role = "inline" };

        var snapshot = ReleaseEditDiff.CurrentSnapshot(item, [media]);

        snapshot.Select(p => p.Key).Should().BeEquivalentTo(
            ["outletId", "slug", "headline", "dek", "kicker", "category", "bylineName", "bylinePersonaId", "bodyHtml", "heroMediaId", "media", "payload", "background", "featuredRank"],
            "it must compare key-for-key with ContentPublishService's revision snapshot");
        snapshot["media"]!.AsArray().Single()!["mediaId"]!.GetValue<string>().Should().Be(media.MediaAssetId.ToString());
        snapshot["payload"]!["orgPersonaId"]!.GetValue<string>().Should().Be("x");
    }

    // ---- disclosure ----

    [Fact]
    public async Task TheDisclosure_IsTheDefault_UntilTheExerciseConfiguresOne_AndIsScopedToItsExercise()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();

        (await TextAsync(world, world.ExerciseId)).Should().Be(
            "Your drafting activity, including drafts and edit timing, is recorded for the exercise evaluation");

        await ConfigureAsync(world, "Drafts and edit timing are recorded for the after-action review.");
        (await TextAsync(world, world.ExerciseId)).Should().Be("Drafts and edit timing are recorded for the after-action review.");
        (await TextAsync(world, world.Press.OtherExerciseId)).Should().Be(PressDisclosure.DefaultText, "another exercise's text is invisible (XC-001)");
    }

    [Fact]
    public async Task AConfiguredDisclosure_IsCleanedToPlainText_AndAnUnusableOneFallsBackToTheDefault()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();

        await ConfigureAsync(world, "<b>Recorded</b> for evaluation<script>alert(1)</script>");
        (await TextAsync(world, world.ExerciseId)).Should().NotContain("<").And.Contain("Recorded").And.Contain("for evaluation");

        await ConfigureAsync(world, new string('x', PressDisclosure.MaxLength + 1));
        (await TextAsync(world, world.ExerciseId)).Should().Be(PressDisclosure.DefaultText, "an over-long text is ignored");

        await ConfigureAsync(world, "   ");
        (await TextAsync(world, world.ExerciseId)).Should().Be(PressDisclosure.DefaultText);

        WireRoomPressDisclosureSource.Configured("{\"ext\":{\"press\":{\"disclosure\":42}}}").Should().BeNull();
        WireRoomPressDisclosureSource.Configured("garbage").Should().BeNull();
        WireRoomPressDisclosureSource.Configured(null).Should().BeNull();
    }

    private static async Task<string> TextAsync(ReleaseAuthorWorld world, Guid exerciseId)
    {
        using var scope = world.Press.In(exerciseId);
        return await scope.Services.GetRequiredService<IPressDisclosureSource>().GetTextAsync();
    }

    private static async Task ConfigureAsync(ReleaseAuthorWorld world, string text)
    {
        using var scope = world.Press.InA();
        var wireRoom = await scope.Db.Outlets.SingleAsync(o => o.Id == world.Press.WireRoomId);
        wireRoom.SkinOverridesJson = new JsonObject
        {
            ["ext"] = new JsonObject { ["press"] = new JsonObject { [PressDisclosure.ExtKey] = text } },
        }.ToJsonString();
        await scope.Db.SaveChangesAsync();
    }

    private static JsonObject Snapshot(string headline, string bodyHtml, string contact, string? document) => new()
    {
        ["slug"] = "slug",
        ["headline"] = headline,
        ["bodyHtml"] = bodyHtml,
        ["media"] = new JsonArray(),
        ["payload"] = new JsonObject
        {
            ["orgPersonaId"] = "org-1",
            ["inputPath"] = "rich",
            ["contact"] = new JsonObject { ["name"] = contact },
            ["document"] = document is null ? null : new JsonObject { ["mediaId"] = document },
            ["org"] = new JsonObject { ["name"] = "Fulton County EM" },
        },
    };
}
