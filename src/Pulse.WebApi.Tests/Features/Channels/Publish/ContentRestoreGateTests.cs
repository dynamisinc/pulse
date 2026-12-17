namespace Pulse.WebApi.Tests.Features.Channels.Publish;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Xunit;

/// <summary>
/// The additive F04 restore seam (weather-source story 13 cold review): <see cref="IContentRestoreGate"/> is asked before a
/// restore changes state, and a hold is a 409 <c>held</c> with the item still retracted. Default-off: with no restore gate
/// registered, restore is exactly as before, and the publish gates are still NOT replayed on restore (FC-2).
/// </summary>
public sealed class ContentRestoreGateTests
{
    [Fact]
    public async Task WithNoRestoreGate_RestoreIsUnchanged_AndThePublishGatesAreNotAsked()
    {
        using var harness = FunnelHarness.Create();
        var id = await RetractedAsync(harness);
        var publishGate = new TestGate(ContentPublishGateDecision.Hold("Awaiting approval"));
        harness.Gates.Add(publishGate);

        using var scope = harness.InA();
        var restore = await scope.Funnel.RestoreAsync(id, FunnelHarness.Controller);

        restore.Outcome.Should().Be(ContentPublishOutcome.Ok);
        restore.Item!.Status.Should().Be(ChannelVocabulary.StatusPublished);
        publishGate.Seen.Should().BeEmpty("a restore never replays the publish gates (FC-2)");
    }

    [Fact]
    public async Task AHoldingRestoreGate_IsA409HeldWithTheItemStillRetracted()
    {
        var gate = new TestRestoreGate(ContentPublishGateDecision.Hold("Its zone was deleted."));
        using var harness = FunnelHarness.Create(services => services.AddScoped<IContentRestoreGate>(_ => gate));
        var id = await RetractedAsync(harness);
        var before = await harness.ItemAsync(id.ToString());
        var eventsBefore = (await harness.EventsAsync()).Count;
        var publishedBefore = harness.Broadcaster.Published.Count;

        ContentPublishResult restore;
        using (var scope = harness.InA())
        {
            restore = await scope.Funnel.RestoreAsync(id, FunnelHarness.Controller);
        }

        restore.Outcome.Should().Be(ContentPublishOutcome.Held);
        restore.Errors.Should().Equal("Its zone was deleted.");
        restore.Item!.Status.Should().Be(ChannelVocabulary.StatusRetracted);
        gate.Seen.Select(c => (c.Action, c.Origin, c.ActingHumanId)).Should().Equal(("restore", "controller", "human-ctl"));
        var after = await harness.ItemAsync(id.ToString());
        after.Status.Should().Be(ChannelVocabulary.StatusRetracted);
        after.Version.Should().Be(before.Version, "nothing changed");
        (await harness.EventsAsync()).Should().HaveCount(eventsBefore, "no content_restored event");
        harness.Broadcaster.Published.Should().HaveCount(publishedBefore, "nothing re-broadcast");
    }

    [Fact]
    public async Task AnAllowingRestoreGate_LetsTheRestoreThrough()
    {
        var gate = new TestRestoreGate(ContentPublishGateDecision.Allow());
        using var harness = FunnelHarness.Create(services => services.AddScoped<IContentRestoreGate>(_ => gate));
        var id = await RetractedAsync(harness);

        using var scope = harness.InA();
        var restore = await scope.Funnel.RestoreAsync(id, FunnelHarness.Controller);

        restore.Outcome.Should().Be(ContentPublishOutcome.Ok);
        gate.Seen.Should().ContainSingle();
    }

    private static async Task<Guid> RetractedAsync(FunnelHarness harness)
    {
        var id = Guid.Parse((await harness.CreatePublishedAsync()).Id);
        using var scope = harness.InA();
        (await scope.Funnel.RetractAsync(id, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        return id;
    }

    private sealed class TestRestoreGate(ContentPublishGateDecision decision) : IContentRestoreGate
    {
        public List<PublishContext> Seen { get; } = [];

        public Task<ContentPublishGateDecision> EvaluateRestoreAsync(
            ContentItem item, PublishContext context, CancellationToken cancellationToken = default)
        {
            Seen.Add(context);
            return Task.FromResult(decision);
        }
    }
}
