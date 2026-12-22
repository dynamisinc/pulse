namespace Pulse.WebApi.Tests.Features.Channels.Publish;

using System;
using System.Linq;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Xunit;

/// <summary>
/// Press-room story 04 (Gate 1 fold W-2): the opt-in <see cref="SoftDeleteOptions"/> on the funnel's soft delete. A
/// required status and an expected version are re-checked on the item the funnel loads, so a publish between a caller's
/// read and its delete is a conflict and nothing is deleted (no participant retract, Q6). Null options are pinned
/// unchanged: a soft delete of any status, as the staff editors rely on. EF in-memory, no Docker.
/// </summary>
public sealed class SoftDeleteOptionsTests
{
    [Fact]
    public async Task NoOptions_SoftDeletesAPublishedItem_AsToday()
    {
        using var harness = FunnelHarness.Create();
        var published = await harness.CreatePublishedAsync();

        using (var scope = harness.InA())
        {
            (await scope.Funnel.SoftDeleteAsync(Guid.Parse(published.Id), FunnelHarness.Controller)).Outcome
                .Should().Be(ContentPublishOutcome.Ok);
        }

        (await harness.ItemAsync(published.Id)).DeletedAt.Should().NotBeNull("the overload without options is unchanged");
    }

    [Fact]
    public async Task NullOptions_BehaveLikeNoOptions()
    {
        using var harness = FunnelHarness.Create();
        var published = await harness.CreatePublishedAsync();

        using (var scope = harness.InA())
        {
            (await scope.Funnel.SoftDeleteAsync(Guid.Parse(published.Id), FunnelHarness.Controller, options: null)).Outcome
                .Should().Be(ContentPublishOutcome.Ok);
        }

        (await harness.ItemAsync(published.Id)).DeletedAt.Should().NotBeNull();
    }

    [Fact]
    public async Task StalePreconditions_AStatusOrVersionChangedSinceTheRead_AreAConflict_AndNothingIsDeleted()
    {
        using var harness = FunnelHarness.Create();
        var draft = await harness.CreateAsync();
        var id = Guid.Parse(draft.Id);
        var readVersion = draft.Version;

        // Between the caller's read (a draft at readVersion) and its delete, someone publishes.
        using (var scope = harness.InA())
        {
            (await scope.Funnel.PublishAsync(id, null, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        int eventsBefore = (await harness.EventsAsync()).Count;
        ContentPublishResult byStatus;
        ContentPublishResult byVersion;
        using (var scope = harness.InA())
        {
            byStatus = await scope.Funnel.SoftDeleteAsync(
                id, FunnelHarness.Controller, new SoftDeleteOptions { RequireStatus = ChannelVocabulary.StatusDraft });
            byVersion = await scope.Funnel.SoftDeleteAsync(
                id, FunnelHarness.Controller, new SoftDeleteOptions { ExpectedVersion = readVersion });
        }

        byStatus.Outcome.Should().Be(ContentPublishOutcome.Conflict);
        byStatus.Item!.Status.Should().Be(ChannelVocabulary.StatusPublished, "the conflict carries the item as it is");
        byVersion.Outcome.Should().Be(ContentPublishOutcome.Conflict);
        byVersion.Errors.Should().Equal(ContentPublishService.StaleVersionMessage);
        (await harness.ItemAsync(draft.Id)).DeletedAt.Should().BeNull("a failed precondition writes nothing");
        (await harness.EventsAsync()).Should().HaveCount(eventsBefore, "no delete event is emitted either");
    }

    [Fact]
    public async Task ARealRace_TheItemChangesAfterTheFunnelLoadedIt_IsAConflict_AndNothingIsDeleted()
    {
        using var harness = FunnelHarness.Create();
        var draft = await harness.CreateAsync();
        var id = Guid.Parse(draft.Id);

        using var deleter = harness.InA();

        // The deleter's context already tracks the draft, so the funnel's load inside SoftDeleteAsync resolves to this
        // (now stale) instance: its precondition check passes on stale values, exactly as in a real race.
        var stale = await deleter.Db.ContentItems.SingleAsync(i => i.Id == id);
        stale.Status.Should().Be(ChannelVocabulary.StatusDraft);

        using (var publisher = harness.InA())
        {
            var row = await publisher.Db.ContentItems.SingleAsync(i => i.Id == id);
            row.Status = ChannelVocabulary.StatusPublished;
            row.Version++;
            await publisher.Db.SaveChangesAsync();
        }

        var result = await deleter.Funnel.SoftDeleteAsync(
            id, FunnelHarness.Controller, new SoftDeleteOptions { RequireStatus = ChannelVocabulary.StatusDraft });

        result.Outcome.Should().Be(ContentPublishOutcome.Conflict, "the save loses on the concurrency token");
        (await harness.ItemAsync(draft.Id)).DeletedAt.Should().BeNull("the published release is not deleted (no participant retract)");
    }

    [Fact]
    public void TheRowVersion_IsAConfiguredConcurrencyToken_SoAChangeAfterThePreconditionCheckStillLosesTheSave()
    {
        using var harness = FunnelHarness.Create();
        using var scope = harness.InA();

        var version = scope.Db.Model.FindEntityType(typeof(ContentItem))!.FindProperty(nameof(ContentItem.Version))!;

        version.IsConcurrencyToken.Should().BeTrue(
            "the preconditions are checked on the loaded item; the save's concurrency token closes the window after the check");
    }

    [Fact]
    public async Task MetPreconditions_SoftDelete()
    {
        using var harness = FunnelHarness.Create();
        var draft = await harness.CreateAsync();

        using (var scope = harness.InA())
        {
            var result = await scope.Funnel.SoftDeleteAsync(
                Guid.Parse(draft.Id),
                FunnelHarness.Controller,
                new SoftDeleteOptions { RequireStatus = ChannelVocabulary.StatusDraft, ExpectedVersion = draft.Version });
            result.Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        (await harness.ItemAsync(draft.Id)).DeletedAt.Should().NotBeNull();
    }
}
