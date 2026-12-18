namespace Pulse.WebApi.Tests.Features.Press.Publishing;

using System;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Press.Authoring;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press-room story 05 Gate-1 W-1: the version the human confirmed is the version that goes out. An org-mate's save that
/// commits AFTER the service's version check (during the approval gate, or just before the funnel call) must make the verb
/// a 409 with nothing published, scheduled or unscheduled: the service loads the release tracked on the scoped context the
/// funnel shares, so the funnel acts on that instance and its concurrency token catches the interleaved commit.
/// </summary>
public sealed class ReleasePublishConcurrencyTests
{
    [Fact]
    public async Task Publish_AnOrgMateSaveDuringTheGate_Is409_AndNothingIsPublished()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        var gate = new InterleavingGate(() => MateSavesAsync(world, draft.Id));

        ReleasePublishResult<ReleaseActionResultDto> result;
        using (var scope = world.Press.InA())
        {
            result = await Publisher(scope, gate).PublishAsync(
                Author, Guid.Parse(draft.Id), new ReleasePublishRequest { Confirmed = true, Version = draft.Version });
        }

        gate.Ran.Should().BeTrue();
        result.Outcome.Should().Be(ReleasePublishOutcome.Conflict, "the confirmed version is no longer the current one");
        result.Current!.Headline.Should().Be(MateHeadline);
        var item = await world.Press.Funnel.ItemAsync(draft.Id);
        item.Status.Should().Be(ChannelVocabulary.StatusDraft, "nothing is published unseen");
        item.Headline.Should().Be(MateHeadline);
        world.Press.Funnel.Broadcaster.Published.Should().BeEmpty();
        world.Press.Funnel.Observer.Calls.Should().BeEmpty();
    }

    [Fact]
    public async Task Publish_AGateThatClearsTheTracker_StillCannotLetAnInterleavedSaveThrough()
    {
        // Defence in depth: if a gate detached the checked instance, the funnel would re-read the row; the service re-loads
        // and re-checks the version after the gate instead of trusting the detached one.
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();

        ReleasePublishResult<ReleaseActionResultDto> result;
        using (var scope = world.Press.InA())
        {
            var gate = new InterleavingGate(async () =>
            {
                await MateSavesAsync(world, draft.Id);
                scope.Db.ChangeTracker.Clear();
            });
            result = await Publisher(scope, gate).PublishAsync(
                Author, Guid.Parse(draft.Id), new ReleasePublishRequest { Confirmed = true, Version = draft.Version });
        }

        result.Outcome.Should().Be(ReleasePublishOutcome.Conflict);
        result.Errors.Should().Equal([ReleasePublishService.StaleVersionMessage]);
        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusDraft);
    }

    [Fact]
    public async Task Schedule_AnOrgMateSaveDuringTheGate_Is409_AndNothingIsScheduled()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        var gate = new InterleavingGate(() => MateSavesAsync(world, draft.Id));

        ReleasePublishResult<ReleaseActionResultDto> result;
        using (var scope = world.Press.InA())
        {
            result = await Publisher(scope, gate).ScheduleAsync(Author, Guid.Parse(draft.Id), new ReleaseScheduleRequest
            {
                Confirmed = true,
                Version = draft.Version,
                ScenarioTime = FunnelHarness.ScenarioStart.AddHours(2).ToString("o", System.Globalization.CultureInfo.InvariantCulture),
            });
        }

        result.Outcome.Should().Be(ReleasePublishOutcome.Conflict);
        var item = await world.Press.Funnel.ItemAsync(draft.Id);
        item.Status.Should().Be(ChannelVocabulary.StatusDraft, "nothing is scheduled unseen");
        item.ScheduledScenarioTime.Should().BeNull();
        (await world.Press.Funnel.EventsAsync())
            .Should().NotContain(e => e.EventType == ChannelTelemetryEventTypes.PressEmbargoSet && e.Target!.EntityId == draft.Id);
    }

    [Fact]
    public async Task Unschedule_AnOrgMateSaveJustBeforeTheFunnelCall_Is409_AndTheEmbargoStands()
    {
        // Unschedule consults no gate, so the interleaving point is the funnel call itself: a funnel wrapper commits the
        // org-mate's edit from a second scope, then hands the call to the real funnel of the service's own scope.
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        int version;
        using (var scope = world.Press.InA())
        {
            var scheduled = await scope.Services.GetRequiredService<ReleasePublishService>().ScheduleAsync(
                Author,
                Guid.Parse(draft.Id),
                new ReleaseScheduleRequest
                {
                    Confirmed = true,
                    Version = draft.Version,
                    ScenarioTime = FunnelHarness.ScenarioStart.AddHours(2).ToString("o", System.Globalization.CultureInfo.InvariantCulture),
                });
            version = scheduled.Value!.Release.Version;
        }

        ReleasePublishResult<ReleaseActionResultDto> result;
        using (var scope = world.Press.InA())
        {
            var funnel = new InterleavingFunnel(scope.Funnel, () => MateEditsScheduledAsync(world, draft.Id));
            result = await Publisher(scope, funnel).UnscheduleAsync(
                Author, Guid.Parse(draft.Id), new ReleaseUnscheduleRequest { Confirmed = true, Version = version });
            funnel.Ran.Should().BeTrue();
        }

        result.Outcome.Should().Be(ReleasePublishOutcome.Conflict);
        var item = await world.Press.Funnel.ItemAsync(draft.Id);
        item.Status.Should().Be(ChannelVocabulary.StatusScheduled, "the embargo is not cancelled on a version nobody confirmed");
        item.Headline.Should().Be(MateHeadline);
        (await world.Press.Funnel.EventsAsync())
            .Should().NotContain(e => e.EventType == ChannelTelemetryEventTypes.PressEmbargoCancelled);
    }

    private const string MateHeadline = "Edited by the org-mate meanwhile";

    private static ReleasePublishService Publisher(FunnelHarness.Scope scope, params object[] seams) =>
        ActivatorUtilities.CreateInstance<ReleasePublishService>(scope.Services, seams);

    /// <summary>The org-mate's autosave of the draft, committed from its own request scope.</summary>
    private static async Task MateSavesAsync(ReleaseAuthorWorld world, string id)
    {
        var current = await world.Press.Funnel.ItemAsync(id);
        var saved = await world.UpdateAsync(OrgMate, id, Write(world.Org, headline: MateHeadline, version: current.Version));
        saved.Outcome.Should().Be(ReleaseAuthorOutcome.Ok, string.Join("; ", saved.Errors));
    }

    /// <summary>An org-mate's edit of the SCHEDULED release, through the funnel (independent of the PUT route's rules).</summary>
    private static async Task MateEditsScheduledAsync(ReleaseAuthorWorld world, string id)
    {
        using var scope = world.Press.InA();
        var authors = scope.Services.GetRequiredService<ReleaseAuthorService>();
        var release = (await authors.ResolveReleaseAsync(OrgMate, Guid.Parse(id)))!;
        var prepared = await authors.PrepareEditAsync(
            OrgMate, release, Write(world.Org, headline: MateHeadline, version: release.Item.Version));
        var edited = await scope.Funnel.UpdateDraftAsync(
            release.Item.Id,
            prepared.Write!,
            new ContentCaller { Origin = ChannelVocabulary.OriginParticipant, ActingHumanId = OrgMate },
            new DraftUpdateOptions { AcceptAttachedMedia = true });
        edited.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", edited.Errors));
    }

    private sealed class InterleavingGate : IReleaseApprovalGate
    {
        private readonly Func<Task> _meanwhile;

        public InterleavingGate(Func<Task> meanwhile) => _meanwhile = meanwhile;

        public bool Ran { get; private set; }

        public async Task<ReleaseApprovalDecision> EvaluateAsync(
            ContentItem release, string humanId, CancellationToken cancellationToken = default)
        {
            await _meanwhile();
            Ran = true;
            return ReleaseApprovalDecision.Pass;
        }
    }

    /// <summary>Runs <c>meanwhile</c> before handing each state change to the real funnel.</summary>
    private sealed class InterleavingFunnel : IContentPublishService
    {
        private readonly IContentPublishService _inner;
        private readonly Func<Task> _meanwhile;

        public InterleavingFunnel(IContentPublishService inner, Func<Task> meanwhile)
        {
            _inner = inner;
            _meanwhile = meanwhile;
        }

        public bool Ran { get; private set; }

        public Task<ContentPublishResult> CreateDraftAsync(ContentWriteRequest request, ContentCaller caller, CancellationToken cancellationToken = default) =>
            _inner.CreateDraftAsync(request, caller, cancellationToken);

        public Task<ContentPublishResult> UpdateDraftAsync(Guid id, ContentWriteRequest request, ContentCaller caller, CancellationToken cancellationToken = default) =>
            _inner.UpdateDraftAsync(id, request, caller, cancellationToken);

        public Task<ContentPublishResult> UpdateDraftAsync(
            Guid id, ContentWriteRequest request, ContentCaller caller, DraftUpdateOptions? options, CancellationToken cancellationToken = default) =>
            _inner.UpdateDraftAsync(id, request, caller, options, cancellationToken);

        public async Task<ContentPublishResult> PublishAsync(Guid id, PublishOptions? options, ContentCaller caller, CancellationToken cancellationToken = default)
        {
            await MeanwhileAsync();
            return await _inner.PublishAsync(id, options, caller, cancellationToken);
        }

        public async Task<ContentPublishResult> ScheduleAsync(
            Guid id, string scenarioTime, PublishOptions? options, ContentCaller caller, CancellationToken cancellationToken = default)
        {
            await MeanwhileAsync();
            return await _inner.ScheduleAsync(id, scenarioTime, options, caller, cancellationToken);
        }

        public async Task<ContentPublishResult> UnscheduleAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default)
        {
            await MeanwhileAsync();
            return await _inner.UnscheduleAsync(id, caller, cancellationToken);
        }

        public Task<ContentPublishResult> RetractAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
            _inner.RetractAsync(id, caller, cancellationToken);

        public Task<ContentPublishResult> RestoreAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
            _inner.RestoreAsync(id, caller, cancellationToken);

        public Task<ContentPublishResult> ReviseAsync(Guid id, ReviseOptions options, ContentCaller caller, CancellationToken cancellationToken = default) =>
            _inner.ReviseAsync(id, options, caller, cancellationToken);

        public Task<ContentPublishResult> SoftDeleteAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
            _inner.SoftDeleteAsync(id, caller, cancellationToken);

        public Task<ContentPublishResult> SoftDeleteAsync(
            Guid id, ContentCaller caller, SoftDeleteOptions? options, CancellationToken cancellationToken = default) =>
            _inner.SoftDeleteAsync(id, caller, options, cancellationToken);

        private async Task MeanwhileAsync()
        {
            await _meanwhile();
            Ran = true;
        }
    }
}
