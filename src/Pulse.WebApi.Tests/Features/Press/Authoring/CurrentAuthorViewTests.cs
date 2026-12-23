namespace Pulse.WebApi.Tests.Features.Press.Authoring;

using System;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press-room story 05 re-review S-3: <see cref="ReleaseAuthorService.CurrentAuthorViewAsync"/> (a 409's <c>item</c>)
/// re-reads only a live, participant-origin release in the caller's exercise. A deleted release, a staff-origin release
/// filed as the org, and another exercise's release are all null (fail closed), while the rows do exist.
/// </summary>
public sealed class CurrentAuthorViewTests
{
    [Fact]
    public async Task ALiveParticipantRelease_IsTheCurrentView()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        using var scope = world.Press.InA();

        var current = await Service(scope).CurrentAuthorViewAsync(Guid.Parse(draft.Id));

        current.Should().NotBeNull();
        current!.Id.Should().Be(draft.Id);
        current.Version.Should().Be(draft.Version);
    }

    [Fact]
    public async Task ADeletedRelease_IsNull()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        using (var scope = world.Press.InA())
        {
            (await Service(scope).DeleteAsync(Author, Guid.Parse(draft.Id))).Outcome.Should().Be(ReleaseAuthorOutcome.Deleted);
        }

        using var read = world.Press.InA();
        (await Service(read).CurrentAuthorViewAsync(Guid.Parse(draft.Id))).Should().BeNull("a soft-deleted release is gone");
        (await world.Press.Funnel.ItemAsync(draft.Id)).DeletedAt.Should().NotBeNull("the row exists, soft-deleted");
    }

    [Fact]
    public async Task AStaffOriginReleaseFiledAsTheOrg_IsNull()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        await world.CreateAsync(); // the org's own draft provisions its newsroom
        var newsroom = await world.NewsroomAsync();
        Guid staffId;
        using (var scope = world.Press.InA())
        {
            var created = await scope.Funnel.CreateDraftAsync(
                new ContentWriteRequest
                {
                    Kind = ChannelVocabulary.KindRelease,
                    OutletId = newsroom.Id.ToString(),
                    Headline = "Queued: county declares a local emergency",
                    BodyHtml = "<p>Scripted for 14:30.</p>",
                    Payload = PressHarness.Payload(world.Org),
                },
                FunnelHarness.Controller);
            created.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", created.Errors));
            staffId = Guid.Parse(created.Item!.Id);
        }

        using var read = world.Press.InA();
        (await Service(read).CurrentAuthorViewAsync(staffId)).Should().BeNull("author views are participant-origin only");
    }

    [Fact]
    public async Task AnotherExercisesRelease_IsNull()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();

        using var otherExercise = world.Press.In(world.Press.OtherExerciseId);
        (await Service(otherExercise).CurrentAuthorViewAsync(Guid.Parse(draft.Id))).Should().BeNull("scope comes from the context");
        using var noScope = world.Press.In(null);
        (await Service(noScope).CurrentAuthorViewAsync(Guid.Parse(draft.Id))).Should().BeNull("an unresolved scope fails closed");
        (await world.Press.Funnel.ItemAsync(draft.Id)).ExerciseId.Should().Be(world.ExerciseId, "the row exists, in exercise A");
    }
}
