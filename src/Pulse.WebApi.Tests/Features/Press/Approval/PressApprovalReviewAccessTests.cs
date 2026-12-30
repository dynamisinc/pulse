namespace Pulse.WebApi.Tests.Features.Press.Approval;

using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Press.Approval;
using Xunit;

/// <summary>
/// The review detail (and so the release's PDF link on the review page) belongs to the approver ROUTED for the release's
/// org: an approver routed for a different org is told the one 404, exactly as an unknown id, though they are an approver.
/// The rest of the access matrix (ordinary participants, the author, another org's PIO, staff, another exercise) is in
/// <c>PressAuthorizationConformanceTests</c>, <c>PressIsolationConformanceTests</c> and
/// <c>PressApprovalDocumentConformanceTests</c>.
/// </summary>
public sealed class PressApprovalReviewAccessTests
{
    private const string WaterApprover = "human-water-approver";

    [Fact]
    public async Task AnApproverRoutedForAnotherOrg_GetsTheOne404_ForThisOrgsReview()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var water = await world.Press.AddOrgAsync(world.ExerciseId, "Atlanta Water", "atlwater", pio: false);
        var waterCounsel = await world.Press.AddOrgAsync(world.ExerciseId, "Water Counsel", "watercounsel", pio: false);
        await world.Press.AddAuthorAsync(world.ExerciseId, waterCounsel, WaterApprover, "Pat Lin", role: EnrollmentRoles.Participant);
        await world.RouteAsync(
            new PressApproverRouteDto { PersonaId = world.Counsel.ToString() },
            orgs:
            [
                new PressApprovalOrgSettingWrite
                {
                    OrgPersonaId = water.ToString(),
                    Required = true,
                    Approver = new PressApproverRouteDto { PersonaId = waterCounsel.ToString() },
                },
            ]);
        var (draft, _) = await world.SubmittedAsync();

        var routed = await world.DetailAsync(ApprovalWorld.Approver, draft.Id);
        routed.Outcome.Should().Be(PressApprovalOutcome.Ok, "the positive control: this org's routed approver reads it");
        routed.Value!.Release.Id.Should().Be(draft.Id);

        var inbox = (await world.InboxAsync(WaterApprover)).Value!;
        inbox.IsApprover.Should().BeTrue("the probe is meaningful: Water Counsel IS an approver, of another org");
        inbox.Pending.Should().BeEmpty();

        var other = await world.DetailAsync(WaterApprover, draft.Id);
        other.Outcome.Should().Be(PressApprovalOutcome.NotFound, "another org's approver gets the one 404");
        other.Value.Should().BeNull("no review, so no media and no document URL");
        (await world.DetailAsync(WaterApprover, System.Guid.NewGuid().ToString())).Outcome.Should().Be(
            PressApprovalOutcome.NotFound, "the same answer as an unknown id");
    }
}
