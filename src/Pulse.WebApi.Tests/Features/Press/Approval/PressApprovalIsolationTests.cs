namespace Pulse.WebApi.Tests.Features.Press.Approval;

using System;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Press.Approval;
using Pulse.WebApi.Features.Press.Contracts;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press-room story 06 (#742), the always-Critical guarantee (COR-001 / XC-001, XC-002): approval records are exercise-scoped
/// behind the central filter, every approval route fails closed to the one bare 404 across exercises and for a human who is
/// not routed, and participant shapes never carry wall clock, human ids, the actor kind or any staff field.
/// </summary>
public sealed class PressApprovalIsolationTests
{
    private static readonly string[] StaffKeys =
    [
        "wallClock", "requestedWallClock", "actingHumanId", "requestedByHumanId", "actorKind", "origin", "injectId", "exerciseId",
        "routing", "lastError", "gateNote", "fingerprint", "snapshotJson", "intentJson",
    ];

    [Fact]
    public async Task EveryApprovalRoute_FromAnotherExercise_IsTheBare404_AndTheInboxIsEmpty()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, approvalId) = await world.SubmittedAsync();
        var other = world.Press.OtherExerciseId;

        // The same human id holds the approver persona's role in exercise B too: still nothing of exercise A.
        var counselB = await world.Press.AddOrgAsync(other, "County Counsel", "countycounsel", pio: false);
        await world.Press.AddAuthorAsync(other, counselB, ApprovalWorld.Approver, ApprovalWorld.ApproverName, role: EnrollmentRoles.Participant);
        var id = Guid.Parse(draft.Id);

        (await world.DetailAsync(ApprovalWorld.Approver, draft.Id, other)).Outcome.Should().Be(PressApprovalOutcome.NotFound);
        (await world.WithServiceAsync(s => s.ApproveAsync(ApprovalWorld.Approver, id, new PressApproveRequest { Confirmed = true, Version = draft.Version, ApprovalId = approvalId }), other))
            .Outcome.Should().Be(PressApprovalOutcome.NotFound);
        (await world.WithServiceAsync(s => s.ReturnAsync(ApprovalWorld.Approver, id, new PressReturnRequest { Note = "x", ApprovalId = approvalId }), other))
            .Outcome.Should().Be(PressApprovalOutcome.NotFound);
        (await world.WithServiceAsync(s => s.AuthorAuditAsync(Author, id), other)).Outcome.Should().Be(PressApprovalOutcome.NotFound);
        (await world.WithServiceAsync(s => s.StaffAuditAsync(id), other)).Outcome.Should().Be(PressApprovalOutcome.NotFound);
        (await world.InboxAsync(ApprovalWorld.Approver, other)).Value!.Pending.Should().BeEmpty();

        // Nothing changed in exercise A.
        (await world.TrailAsync(draft.Id)).Should().ContainSingle();
        (await world.InboxAsync(ApprovalWorld.Approver)).Value!.Pending.Should().ContainSingle();
    }

    [Fact]
    public async Task AnUnresolvedScope_FailsClosed()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();
        var id = Guid.Parse(draft.Id);

        using var scope = world.Press.In(null);
        var service = scope.Services.GetRequiredService<PressApprovalService>();
        (await service.InboxAsync(ApprovalWorld.Approver)).Outcome.Should().Be(PressApprovalOutcome.Unauthorized);
        (await service.DetailAsync(ApprovalWorld.Approver, id)).Outcome.Should().Be(PressApprovalOutcome.Unauthorized);
        (await service.ApproveAsync(ApprovalWorld.Approver, id, new PressApproveRequest { Confirmed = true })).Outcome
            .Should().Be(PressApprovalOutcome.Unauthorized);
        (await service.StaffAuditAsync(id)).Outcome.Should().Be(PressApprovalOutcome.Unauthorized);
        (await scope.Services.GetRequiredService<PressApprovalSettingsService>().GetAsync()).Should().BeNull();
        (await scope.Services.GetRequiredService<IPressApprovalSettings>().IsApprovalRequiredAsync(world.Org)).Should().BeFalse();
    }

    [Fact]
    public async Task TheApprovalRecords_AreBehindTheCentralFilter()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync();
        var id = Guid.Parse(draft.Id);

        using (var b = world.Press.In(world.Press.OtherExerciseId))
        {
            (await b.Db.PressReleaseEvents.CountAsync()).Should().Be(0, "exercise B sees none of A's approval records");
            (await b.Db.PressApprovalSettings.CountAsync()).Should().Be(0);
            (await b.Db.PressReleaseEvents.FirstOrDefaultAsync(e => e.ContentItemId == id)).Should().BeNull("IDOR by a known id");
            (await b.Db.PressReleaseEvents.IgnoreQueryFilters().CountAsync(e => e.ContentItemId == id))
                .Should().Be(1, "the rows exist: the zero is the filter closing the door");
            (await b.Services.GetRequiredService<IReleaseApprovalStates>().ReadAsync([id])).Should().BeEmpty();
        }

        using (var none = world.Press.In(Guid.Empty))
        {
            (await none.Db.PressReleaseEvents.CountAsync()).Should().Be(0, "an empty scope matches nothing");
        }

        using (var a = world.Press.InA())
        {
            var soft = await a.Db.PressReleaseEvents.SingleAsync(e => e.ContentItemId == id);
            soft.DeletedAt = DateTimeOffset.UtcNow;
            await a.Db.SaveChangesAsync();
        }

        using (var a = world.Press.InA())
        {
            (await a.Db.PressReleaseEvents.CountAsync(e => e.ContentItemId == id)).Should().Be(0, "a soft-deleted record is filtered");
        }
    }

    [Fact]
    public async Task ParticipantShapes_CarryNoWallClockHumanIdsActorKindOrStaffField()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, _) = await world.SubmittedAsync(crossPostText: "Shelters are open.");
        (await world.ReturnAsync(ApprovalWorld.Approver, draft.Id, "Add the addresses.")).Outcome.Should().Be(PressApprovalOutcome.Ok);
        var view = await world.AuthorViewAsync(draft.Id);
        (await world.PublishAsync(Author, draft.Id, view.Version)).Outcome.Should()
            .Be(Pulse.WebApi.Features.Press.Publishing.ReleasePublishOutcome.Held);

        var payloads = new object[]
        {
            (await world.InboxAsync(ApprovalWorld.Approver)).Value!,
            (await world.DetailAsync(ApprovalWorld.Approver, draft.Id)).Value!,
            (await world.WithServiceAsync(s => s.AuthorAuditAsync(Author, Guid.Parse(draft.Id)))).Value!,
            view,
        };

        foreach (var payload in payloads)
        {
            var json = JsonSerializer.Serialize(payload);
            using var document = JsonDocument.Parse(json);
            Keys(document.RootElement).Should().NotContain(StaffKeys, "{0} is a participant shape (XC-002)", payload.GetType().Name);
            json.Should().NotContain(Author).And.NotContain(ApprovalWorld.Approver, "display names only, never a human id");
            json.Should().NotContain(world.ExerciseId.ToString());
        }
    }

    [Fact]
    public async Task TheStaffAudit_CarriesTheStaffFacts()
    {
        using var world = await ApprovalWorld.CreateAsync();
        var (draft, approvalId) = await world.SubmittedAsync(crossPostText: "Shelters are open.");

        var audit = await world.WithServiceAsync(s => s.StaffAuditAsync(Guid.Parse(draft.Id)));

        var entry = audit.Value!.Should().ContainSingle().Subject;
        entry.ApprovalId.Should().Be(approvalId);
        entry.ActingHumanId.Should().Be(Author);
        entry.ActorDisplayName.Should().Be("Jordan Alvarez");
        entry.ActorKind.Should().Be(PressApprovalVocabulary.ActorParticipant);
        entry.WallClock.Should().NotBeNullOrEmpty();
        entry.CrossPost.Should().BeTrue();
        entry.Routing!.PersonaId.Should().Be(world.Counsel.ToString());
    }

    private static string[] Keys(JsonElement element) => element.ValueKind switch
    {
        JsonValueKind.Object => element.EnumerateObject().SelectMany(p => Keys(p.Value).Prepend(p.Name)).ToArray(),
        JsonValueKind.Array => element.EnumerateArray().SelectMany(Keys).ToArray(),
        _ => [],
    };
}
