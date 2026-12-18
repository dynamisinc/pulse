namespace Pulse.WebApi.Tests.Features.Press.Authoring;

using System;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press-room story 04 (cold review S-3): a write that COMMITTED but whose release no longer projects answers a logged,
/// detail-free 500, never a bare 404 that would hide a draft the caller just created. The funnel is wrapped so the item it
/// returns carries an unreadable payload (the real write still happens).
/// </summary>
public sealed class ReleaseAuthorUnprojectedTests
{
    [Fact]
    public async Task ACommittedCreate_ThatNoLongerProjects_Is500_NotA404_AndTheDraftExists()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        using var scope = world.Press.InA();

        var result = await BrokenProjection(scope).CreateAsync(Author, Write(world.Org));

        result.Outcome.Should().Be(ReleaseAuthorOutcome.ServerError, "the draft was written; a 404 would orphan it silently");
        result.Errors.Should().BeEmpty("nothing about the failure reaches the client");
        var draft = await scope.Db.ContentItems.SingleAsync(i => i.Kind == ChannelVocabulary.KindRelease);
        result.CommittedId.Should().Be(draft.Id.ToString(), "the client adopts the committed draft instead of re-creating it");
    }

    [Fact]
    public async Task ACommittedUpdate_ThatNoLongerProjects_Is500()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var created = await world.CreateAsync();
        using var scope = world.Press.InA();

        var result = await BrokenProjection(scope).UpdateAsync(
            Author, Guid.Parse(created.Id), Write(world.Org, headline: "Edited", version: created.Version));

        result.Outcome.Should().Be(ReleaseAuthorOutcome.ServerError);
        result.CommittedId.Should().BeNull("only a committed CREATE names an id; an update's id is already the caller's");
        (await scope.Db.ContentItems.SingleAsync(i => i.Id == Guid.Parse(created.Id))).Headline.Should().Be("Edited");
    }

    [Fact]
    public async Task ACreateWhoseFunnelResultHasNoItem_IsRefusedBeforeTheCommit_AndOffersNoId()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        using var scope = world.Press.InA();

        var result = await BrokenProjection(scope, dropItem: true).CreateAsync(Author, Write(world.Org));

        result.Outcome.Should().Be(ReleaseAuthorOutcome.ServerError);
        result.CommittedId.Should().BeNull("the create returned before its commit (rolled back on SQL): there is no id to adopt");
        (await world.Press.Funnel.EventsAsync()).Should().NotContain(
            e => e.EventType == ChannelTelemetryEventTypes.PressDraftCreated, "no draft event for a create that was not committed");
    }

    private static ReleaseAuthorService BrokenProjection(FunnelHarness.Scope scope, bool dropItem = false)
    {
        var services = scope.Services;
        return new ReleaseAuthorService(
            services.GetRequiredService<PulseDbContext>(),
            services.GetRequiredService<IExerciseContext>(),
            new ProjectionBreakingFunnel(services.GetRequiredService<IContentPublishService>(), dropItem),
            services.GetRequiredService<IReleaseOrgResolver>(),
            services.GetRequiredService<ContentProjector>(),
            services.GetRequiredService<ISanitizerProfileRegistry>(),
            services.GetRequiredService<IExerciseClock>(),
            services.GetRequiredService<ExerciseFactsReader>(),
            services.GetRequiredService<TimeProvider>(),
            services.GetRequiredService<ILogger<ReleaseAuthorService>>());
    }

    /// <summary>
    /// Forwards every call; the item a draft create/update returns has its payload blanked, or (with
    /// <paramref name="dropItem"/>) is dropped from an otherwise Ok result.
    /// </summary>
    private sealed class ProjectionBreakingFunnel(IContentPublishService inner, bool dropItem) : IContentPublishService
    {
        public async Task<ContentPublishResult> CreateDraftAsync(
            ContentWriteRequest request, ContentCaller caller, CancellationToken cancellationToken = default) =>
            Break(await inner.CreateDraftAsync(request, caller, cancellationToken));

        public async Task<ContentPublishResult> UpdateDraftAsync(
            Guid id, ContentWriteRequest request, ContentCaller caller, CancellationToken cancellationToken = default) =>
            Break(await inner.UpdateDraftAsync(id, request, caller, cancellationToken));

        public async Task<ContentPublishResult> UpdateDraftAsync(
            Guid id, ContentWriteRequest request, ContentCaller caller, DraftUpdateOptions? options, CancellationToken cancellationToken = default) =>
            Break(await inner.UpdateDraftAsync(id, request, caller, options, cancellationToken));

        public Task<ContentPublishResult> PublishAsync(
            Guid id, PublishOptions? options, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.PublishAsync(id, options, caller, cancellationToken);

        public Task<ContentPublishResult> ScheduleAsync(
            Guid id, string scenarioTime, PublishOptions? options, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.ScheduleAsync(id, scenarioTime, options, caller, cancellationToken);

        public Task<ContentPublishResult> UnscheduleAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.UnscheduleAsync(id, caller, cancellationToken);

        public Task<ContentPublishResult> RetractAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.RetractAsync(id, caller, cancellationToken);

        public Task<ContentPublishResult> RestoreAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.RestoreAsync(id, caller, cancellationToken);

        public Task<ContentPublishResult> ReviseAsync(
            Guid id, ReviseOptions options, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.ReviseAsync(id, options, caller, cancellationToken);

        public Task<ContentPublishResult> SoftDeleteAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.SoftDeleteAsync(id, caller, cancellationToken);

        public Task<ContentPublishResult> SoftDeleteAsync(
            Guid id, ContentCaller caller, SoftDeleteOptions? options, CancellationToken cancellationToken = default) =>
            inner.SoftDeleteAsync(id, caller, options, cancellationToken);

        private ContentPublishResult Break(ContentPublishResult result) =>
            result.Item is not { } item ? result
            : dropItem ? result with { Item = null }
            : result with { Item = item with { Payload = new JsonObject() } };
    }
}
