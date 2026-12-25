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
using Pulse.WebApi.Data.Entities;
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

        var result = await BrokenProjection(scope, Breakage.DropItem).CreateAsync(Author, Write(world.Org));

        result.Outcome.Should().Be(ReleaseAuthorOutcome.ServerError);
        result.CommittedId.Should().BeNull("the create returned before its commit (rolled back on SQL): there is no id to adopt");
        (await world.Press.Funnel.EventsAsync()).Should().NotContain(
            e => e.EventType == ChannelTelemetryEventTypes.PressDraftCreated, "no draft event for a create that was not committed");
    }

    [Fact]
    public async Task AConflictAtTheAttachInsideTheCreate_NeverShowsTheRolledBackItem_OrAnId()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var pdf = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author);
        using var scope = world.Press.InA();

        var result = await BrokenProjection(scope, Breakage.ConflictOnUpdate)
            .CreateAsync(Author, Write(world.Org) with { DocumentMediaId = pdf.ToString() });

        result.Outcome.Should().Be(ReleaseAuthorOutcome.ServerError, "the funnel's item is about to be rolled back: no 409 item");
        result.Current.Should().BeNull();
        result.CommittedId.Should().BeNull("nothing survives the rollback, so there is no id to adopt");
        result.Errors.Should().BeEmpty();
        (await world.Press.Funnel.EventsAsync()).Should().NotContain(e => e.EventType == ChannelTelemetryEventTypes.PressDraftCreated);
    }

    [Fact]
    public async Task AProjectionThatThrowsAfterTheCommit_StillNamesTheCommittedDraft()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        using var scope = world.Press.InA();

        var result = await BrokenProjection(scope, Breakage.NullPayload).CreateAsync(Author, Write(world.Org));

        var draft = await scope.Db.ContentItems.SingleAsync(i => i.Kind == ChannelVocabulary.KindRelease);
        result.Outcome.Should().Be(ReleaseAuthorOutcome.ServerError);
        result.CommittedId.Should().Be(draft.Id.ToString(), "an exception after the commit must not become an id-less 500");
        (await world.Press.Funnel.EventsAsync()).Should().ContainSingle(e => e.EventType == ChannelTelemetryEventTypes.PressDraftCreated);
    }

    private static ReleaseAuthorService BrokenProjection(FunnelHarness.Scope scope, Breakage breakage = Breakage.BlankPayload)
    {
        var services = scope.Services;
        return new ReleaseAuthorService(
            services.GetRequiredService<PulseDbContext>(),
            services.GetRequiredService<IExerciseContext>(),
            new ProjectionBreakingFunnel(services.GetRequiredService<IContentPublishService>(), breakage),
            services.GetRequiredService<IReleaseOrgResolver>(),
            services.GetRequiredService<ContentProjector>(),
            services.GetRequiredService<ISanitizerProfileRegistry>(),
            services.GetRequiredService<IExerciseClock>(),
            services.GetRequiredService<ExerciseFactsReader>(),
            services.GetRequiredService<TimeProvider>(),
            services.GetRequiredService<IReleaseApprovalStates>(),
            services.GetRequiredService<IPressApprovalSettings>(),
            services.GetRequiredService<ILogger<ReleaseAuthorService>>());
    }

    /// <summary>How the wrapped funnel spoils a draft create/update result (the real write still happens).</summary>
    private enum Breakage
    {
        BlankPayload,
        DropItem,
        NullPayload,
        ConflictOnUpdate,
    }

    /// <summary>Forwards every call; the result of a draft create/update is spoiled as <paramref name="breakage"/> says.</summary>
    private sealed class ProjectionBreakingFunnel(IContentPublishService inner, Breakage breakage) : IContentPublishService
    {
        public async Task<ContentPublishResult> CreateDraftAsync(
            ContentWriteRequest request, ContentCaller caller, CancellationToken cancellationToken = default) =>
            Break(await inner.CreateDraftAsync(request, caller, cancellationToken));

        public async Task<ContentPublishResult> UpdateDraftAsync(
            Guid id, ContentWriteRequest request, ContentCaller caller, CancellationToken cancellationToken = default) =>
            Break(await inner.UpdateDraftAsync(id, request, caller, cancellationToken));

        public async Task<ContentPublishResult> UpdateDraftAsync(
            Guid id, ContentWriteRequest request, ContentCaller caller, DraftUpdateOptions? options, CancellationToken cancellationToken = default)
        {
            var result = await inner.UpdateDraftAsync(id, request, caller, options, cancellationToken);
            return breakage == Breakage.ConflictOnUpdate
                ? result with { Outcome = ContentPublishOutcome.Conflict, Errors = [ContentPublishService.StaleVersionMessage] }
                : Break(result);
        }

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
            : breakage switch
            {
                Breakage.DropItem => result with { Item = null },
                Breakage.NullPayload => result with { Item = item with { Payload = null! } },
                Breakage.ConflictOnUpdate => result,
                _ => result with { Item = item with { Payload = new JsonObject() } },
            };
    }
}
