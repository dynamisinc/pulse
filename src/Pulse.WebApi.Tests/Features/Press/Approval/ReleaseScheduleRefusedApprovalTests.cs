namespace Pulse.WebApi.Tests.Features.Press.Approval;

using System;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Approval;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Press.Authoring;
using Pulse.WebApi.Tests.Features.Press.Publishing;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// The refused-schedule notice against the approval trail (story 06): the author's next attempt through approval retires it
/// (the request is after the refusal), while the approval that let the release be scheduled in the first place (before the
/// refusal) does not. Wall-clock order between the trail and the refusal event decides; the harness clock is moved on
/// between requests, as real time is.
/// </summary>
public sealed class ReleaseScheduleRefusedApprovalTests
{
    [Fact]
    public async Task ASubmissionForApprovalAfterTheRefusal_RetiresTheNotice_ThroughPendingReturnedAndTheNextEdit()
    {
        using var world = await ApprovalWorld.CreateAsync(enabled: false);
        var id = await ReleaseScheduleRefusedTests.RefusedAsync(world.World);
        (await world.AuthorViewAsync(id)).ScheduleRefused.Should().NotBeNull("the positive control: refused, nothing since");

        await world.RouteAsync(new PressApproverRouteDto { PersonaId = world.Counsel.ToString() });
        var version = (await world.AuthorViewAsync(id)).Version;
        var held = await world.PublishAsync(Author, id, version);
        held.Outcome.Should().Be(ReleasePublishOutcome.Held, string.Join("; ", held.Errors));
        held.Value!.Release.State.Should().Be(PressVocabulary.StatePendingApproval);
        held.Value.Release.ScheduleRefused.Should().BeNull("pending approval is not a draft");
        world.Press.Funnel.Time.Advance(TimeSpan.FromMinutes(1));

        (await world.ReturnAsync(ApprovalWorld.Approver, id, "Check the shelter list.")).Outcome.Should().Be(PressApprovalOutcome.Ok);
        world.Press.Funnel.Time.Advance(TimeSpan.FromMinutes(1));
        var returned = await world.AuthorViewAsync(id);
        returned.State.Should().Be(PressVocabulary.StateReturned);
        returned.ScheduleRefused.Should().BeNull("the return banner speaks for it now");

        var edited = await world.World.UpdateAsync(Author, id, Write(world.Org, headline: "Shelter list checked", version: returned.Version));
        edited.Outcome.Should().Be(ReleaseAuthorOutcome.Ok);
        edited.Value!.State.Should().Be(PressVocabulary.StateDraft);
        edited.Value.ScheduleRefused.Should().BeNull("the author already tried again after the refusal (the request is newer)");
        (await world.AuthorViewAsync(id)).ScheduleRefused.Should().BeNull();
    }

    [Fact]
    public async Task TheApprovalThatLetItBeScheduled_DoesNotHideALaterRefusal()
    {
        using var world = await ApprovalWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.DraftAsync();
        var due = FunnelHarness.ScenarioStart.AddMinutes(10);

        var held = await world.ScheduleAsync(Author, draft.Id, draft.Version, due);
        held.Outcome.Should().Be(ReleasePublishOutcome.Held, string.Join("; ", held.Errors));
        world.Press.Funnel.Time.Advance(TimeSpan.FromMinutes(1));
        var approved = await world.ApproveAsync(ApprovalWorld.Approver, draft.Id);
        approved.Outcome.Should().Be(PressApprovalOutcome.Ok, string.Join("; ", approved.Errors));
        (await world.AuthorViewAsync(draft.Id)).State.Should().Be(PressVocabulary.StateScheduled, "the approval scheduled it");
        world.Press.Funnel.Time.Advance(TimeSpan.FromMinutes(1));

        world.Press.Funnel.Gates.Add(new TestGate(ContentPublishGateDecision.Hold("Withheld by the controller.")));
        world.Press.Funnel.Clock.Jump(world.ExerciseId, 20);
        await world.Runner().RunTickAsync();
        world.Press.Funnel.Gates.Clear();
        world.Press.Funnel.Time.Advance(TimeSpan.FromMinutes(1));
        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusDraft);

        var view = await world.AuthorViewAsync(draft.Id);
        view.State.Should().Be(PressVocabulary.StateDraft);
        view.ScheduleRefused.Should().NotBeNull("the only approval-trail rows are from before the refusal");
        view.ScheduleRefused!.DueScenarioTime.Should().Be(ContentProjector.Iso(due));
        System.Text.Json.JsonSerializer.Serialize(view).Should().NotContain("Withheld by the controller.");

        // With a trail row to order against, the refusal event IS read: pruned, the notice fails closed.
        await ReleaseScheduleRefusedTests.DeleteRefusalEventsAsync(world.World, draft.Id);
        (await world.AuthorViewAsync(draft.Id)).ScheduleRefused.Should().BeNull("no refusal event to compare the trail with");
    }
}
