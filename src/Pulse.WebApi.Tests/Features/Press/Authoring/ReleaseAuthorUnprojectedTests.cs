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
        (await scope.Db.ContentItems.CountAsync(i => i.Kind == ChannelVocabulary.KindRelease)).Should().Be(1);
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
        (await scope.Db.ContentItems.SingleAsync(i => i.Id == Guid.Parse(created.Id))).Headline.Should().Be("Edited");
    }

    private static ReleaseAuthorService BrokenProjection(FunnelHarness.Scope scope)
    {
        var services = scope.Services;
        return new ReleaseAuthorService(
            services.GetRequiredService<PulseDbContext>(),
            services.GetRequiredService<IExerciseContext>(),
            new ProjectionBreakingFunnel(services.GetRequiredService<IContentPublishService>()),
            services.GetRequiredService<IReleaseOrgResolver>(),
            services.GetRequiredService<ContentProjector>(),
            services.GetRequiredService<ISanitizerProfileRegistry>(),
            services.GetRequiredService<IExerciseClock>(),
            services.GetRequiredService<ExerciseFactsReader>(),
            services.GetRequiredService<TimeProvider>(),
            services.GetRequiredService<ILogger<ReleaseAuthorService>>());
    }

    /// <summary>Forwards every call; the item a draft create/update returns has its payload blanked.</summary>
    private sealed class ProjectionBreakingFunnel(IContentPublishService inner) : IContentPublishService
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

        private static ContentPublishResult Break(ContentPublishResult result) =>
            result.Item is { } item ? result with { Item = item with { Payload = new JsonObject() } } : result;
    }
}
