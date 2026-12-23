namespace Pulse.WebApi.Tests.Features.Press.Publishing;

using System;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Press.Authoring;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press-room story 05 Gate-1 W-2 (story 04's committed-but-unprojected rule, carried to the publish verbs): a publish,
/// schedule, unschedule or revise that COMMITTED but whose release no longer projects answers a logged, detail-free 500,
/// never a 404 that would tell the client the release it just changed is gone. The funnel is wrapped so the item it returns
/// is spoiled (the real write still happens). Also pins revise's outcome-by-outcome mapping of a preparation refusal.
/// </summary>
public sealed class ReleasePublishUnprojectedTests
{
    public enum Verb
    {
        Publish,
        Schedule,
        Unschedule,
        Revise,
    }

    [Theory]
    [InlineData(Verb.Publish, ChannelVocabulary.StatusPublished)]
    [InlineData(Verb.Schedule, ChannelVocabulary.StatusScheduled)]
    [InlineData(Verb.Unschedule, ChannelVocabulary.StatusDraft)]
    [InlineData(Verb.Revise, ChannelVocabulary.StatusPublished)]
    public async Task ACommittedVerb_ThatNoLongerProjects_Is500_NotA404_AndTheChangeStands(Verb verb, string committedStatus)
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        var id = Guid.Parse(draft.Id);
        var version = draft.Version;
        if (verb is Verb.Unschedule or Verb.Revise)
        {
            using var setup = world.Press.InA();
            var publisher = setup.Services.GetRequiredService<ReleasePublishService>();
            var ready = verb == Verb.Unschedule
                ? await publisher.ScheduleAsync(Author, id, Scheduled(version))
                : await publisher.PublishAsync(Author, id, new ReleasePublishRequest { Confirmed = true, Version = version });
            version = ready.Value!.Release.Version;
        }

        ReleasePublishResult<ReleaseActionResultDto> result;
        using (var scope = world.Press.InA())
        {
            var service = Broken(scope, Breakage.BlankPayload);
            result = verb switch
            {
                Verb.Publish => await service.PublishAsync(Author, id, new ReleasePublishRequest { Confirmed = true, Version = version }),
                Verb.Schedule => await service.ScheduleAsync(Author, id, Scheduled(version)),
                Verb.Unschedule => await service.UnscheduleAsync(Author, id, new ReleaseUnscheduleRequest { Confirmed = true, Version = version }),
                _ => await service.ReviseAsync(
                    Author, id, new ReleaseReviseRequest { Fields = Write(world.Org, headline: "Revised", version: version) }),
            };
        }

        result.Outcome.Should().Be(ReleasePublishOutcome.ServerError, "the change committed; a 404 would say the release is gone");
        result.Value.Should().BeNull();
        result.Errors.Should().BeEmpty("nothing about the failure reaches the client");
        PressEndpoints.ToPublishResult(result).Should().BeOfType<StatusCodeHttpResult>().Which.StatusCode.Should().Be(500);
        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(committedStatus, "the write itself happened");
    }

    [Fact]
    public async Task AFunnelOkWithoutAnItem_Is500_NotA404()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        using var scope = world.Press.InA();

        var result = await Broken(scope, Breakage.DropItem).PublishAsync(
            Author, Guid.Parse(draft.Id), new ReleasePublishRequest { Confirmed = true, Version = draft.Version });

        result.Outcome.Should().Be(ReleasePublishOutcome.ServerError);
        result.Errors.Should().BeEmpty();
    }

    [Fact]
    public async Task ARevisePreparationRefusal_MapsOutcomeByOutcome()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var current = await world.CreateAsync();

        var invalid = ReleasePublishService.FromPrepareRefusal(
            ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.Invalid, "bad field"));
        invalid.Outcome.Should().Be(ReleasePublishOutcome.Invalid);
        invalid.Errors.Should().Equal("bad field");

        var conflict = ReleasePublishService.FromPrepareRefusal(ReleaseAuthorResult.Conflict<ReleaseAuthorDto>(current, ["stale"]));
        conflict.Outcome.Should().Be(ReleasePublishOutcome.Conflict);
        conflict.Current.Should().BeSameAs(current, "a 409 carries the release as it is now");
        conflict.Errors.Should().Equal("stale");

        ReleasePublishService.FromPrepareRefusal(ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.NotFound))
            .Outcome.Should().Be(ReleasePublishOutcome.NotFound);
        ReleasePublishService.FromPrepareRefusal(ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.Unauthorized))
            .Outcome.Should().Be(ReleasePublishOutcome.Unauthorized);
        foreach (var fault in new[] { ReleaseAuthorOutcome.ServerError, ReleaseAuthorOutcome.Forbidden, ReleaseAuthorOutcome.Ok })
        {
            var mapped = ReleasePublishService.FromPrepareRefusal(ReleaseAuthorResult.Refused<ReleaseAuthorDto>(fault, "internal detail"));
            mapped.Outcome.Should().Be(ReleasePublishOutcome.ServerError, $"{fault} is never a 404");
            mapped.Errors.Should().BeEmpty("a 500 is detail-free");
        }
    }

    [Fact]
    public async Task ARevisePreparationRefusal_ReachesTheCaller_AsItsOwnStatus()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        var otherOrg = await world.Press.AddOrgAsync(world.ExerciseId, "Red Cross", "redcross", pio: false);
        await world.Press.AddAuthorAsync(world.ExerciseId, otherOrg, Author);
        using var scope = world.Press.InA();
        var publisher = scope.Services.GetRequiredService<ReleasePublishService>();
        var published = await publisher.PublishAsync(
            Author, Guid.Parse(draft.Id), new ReleasePublishRequest { Confirmed = true, Version = draft.Version });

        var moved = await publisher.ReviseAsync(Author, Guid.Parse(draft.Id), new ReleaseReviseRequest
        {
            Fields = Write(otherOrg, version: published.Value!.Release.Version),
        });

        moved.Outcome.Should().Be(ReleasePublishOutcome.Invalid, "an org the human may release as is still not a move (400)");
        moved.Errors.Should().Equal(ReleaseAuthorService.OrgFixedMessage);
    }

    private static ReleaseScheduleRequest Scheduled(int version) => new()
    {
        Confirmed = true,
        Version = version,
        ScenarioTime = FunnelHarness.ScenarioStart.AddHours(2).ToString("o", System.Globalization.CultureInfo.InvariantCulture),
    };

    private static ReleasePublishService Broken(FunnelHarness.Scope scope, Breakage breakage) =>
        ActivatorUtilities.CreateInstance<ReleasePublishService>(
            scope.Services, new ProjectionBreakingFunnel(scope.Services.GetRequiredService<IContentPublishService>(), breakage));

    /// <summary>How the wrapped funnel spoils a state-change result (the real write still happens).</summary>
    private enum Breakage
    {
        BlankPayload,
        DropItem,
    }

    /// <summary>Forwards every call; the result of publish / schedule / unschedule / revise is spoiled.</summary>
    private sealed class ProjectionBreakingFunnel(IContentPublishService inner, Breakage breakage) : IContentPublishService
    {
        public Task<ContentPublishResult> CreateDraftAsync(ContentWriteRequest request, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.CreateDraftAsync(request, caller, cancellationToken);

        public Task<ContentPublishResult> UpdateDraftAsync(Guid id, ContentWriteRequest request, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.UpdateDraftAsync(id, request, caller, cancellationToken);

        public Task<ContentPublishResult> UpdateDraftAsync(
            Guid id, ContentWriteRequest request, ContentCaller caller, DraftUpdateOptions? options, CancellationToken cancellationToken = default) =>
            inner.UpdateDraftAsync(id, request, caller, options, cancellationToken);

        public async Task<ContentPublishResult> PublishAsync(Guid id, PublishOptions? options, ContentCaller caller, CancellationToken cancellationToken = default) =>
            Break(await inner.PublishAsync(id, options, caller, cancellationToken));

        public async Task<ContentPublishResult> ScheduleAsync(
            Guid id, string scenarioTime, PublishOptions? options, ContentCaller caller, CancellationToken cancellationToken = default) =>
            Break(await inner.ScheduleAsync(id, scenarioTime, options, caller, cancellationToken));

        public async Task<ContentPublishResult> UnscheduleAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
            Break(await inner.UnscheduleAsync(id, caller, cancellationToken));

        public Task<ContentPublishResult> RetractAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.RetractAsync(id, caller, cancellationToken);

        public Task<ContentPublishResult> RestoreAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.RestoreAsync(id, caller, cancellationToken);

        public async Task<ContentPublishResult> ReviseAsync(Guid id, ReviseOptions options, ContentCaller caller, CancellationToken cancellationToken = default) =>
            Break(await inner.ReviseAsync(id, options, caller, cancellationToken));

        public Task<ContentPublishResult> SoftDeleteAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.SoftDeleteAsync(id, caller, cancellationToken);

        public Task<ContentPublishResult> SoftDeleteAsync(
            Guid id, ContentCaller caller, SoftDeleteOptions? options, CancellationToken cancellationToken = default) =>
            inner.SoftDeleteAsync(id, caller, options, cancellationToken);

        private ContentPublishResult Break(ContentPublishResult result) =>
            result.Item is not { } item ? result
            : breakage == Breakage.DropItem ? result with { Item = null }
            : result with { Item = item with { Payload = new JsonObject() } };
    }
}
