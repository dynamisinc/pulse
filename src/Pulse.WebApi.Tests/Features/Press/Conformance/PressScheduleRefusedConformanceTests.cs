namespace Pulse.WebApi.Tests.Features.Press.Conformance;

using System;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Xunit;

/// <summary>
/// The refused-schedule notice over the real pipeline, so its two reads (the approval trail, then the
/// <c>content_schedule_failed</c> telemetry) run on the deployed provider in the SQL twin
/// (<see cref="PressConformanceSqlTests"/>): a release of the approval org, approved for an embargo, then refused by the
/// funnel's own scheduler entry point, reads back to its author as a draft with the due time and no reason; another org's
/// PIO gets the bare 404; and the author's next attempt (a reschedule, still covered by the approval) retires it.
/// </summary>
public sealed class PressScheduleRefusedConformanceTests
{
    private const string StaffReason = "Held by the controller: brief the mayor first (staff note 91c2).";

    [Fact]
    public async Task ARefusedEmbargo_ReadsBackToItsAuthor_WithTheDueTimeOnly_AndRetiresOnTheNextAttempt()
    {
        using var host = new PressConformanceHost();
        await ARefusedEmbargo_ReadsBackToItsAuthor_WithTheDueTimeOnly_AndRetiresOnTheNextAttemptCore(host);
    }

    /// <summary>The body of <see cref="ARefusedEmbargo_ReadsBackToItsAuthor_WithTheDueTimeOnly_AndRetiresOnTheNextAttempt"/>.</summary>
    internal static async Task ARefusedEmbargo_ReadsBackToItsAuthor_WithTheDueTimeOnly_AndRetiresOnTheNextAttemptCore(PressConformanceHost host)
    {
        var world = await PressConformanceWorld.SeedAsync(host);
        using var author = await world.ClientAsync(PressCaller.PioGranted);
        await world.EnableApprovalAsync();
        var draft = await world.CreateDraftAsync(author, world.Write(headline: "Embargoed then refused") with
        {
            OrgPersonaId = world.ApprovalOrg.ToString(),
        });

        // The embargo is held for approval, then approved: the approval schedules it (an approval-trail row older than the
        // refusal, so the telemetry read runs and the notice still shows).
        string approvalId;
        using (var held = await author.PostAsJsonAsync(
            $"/api/press/releases/{draft.Id}/schedule",
            new { confirmed = true, version = draft.Version, scenarioTime = PressConformanceWorld.FarFuture }))
        {
            var body = await held.Content.ReadAsStringAsync();
            held.StatusCode.Should().Be(HttpStatusCode.Accepted, body);
            using var json = JsonDocument.Parse(body);
            approvalId = json.RootElement.GetProperty("approvalId").GetString()!;
        }

        using (var approver = await world.ClientAsync(PressCaller.Approver))
        using (var approve = await approver.PostAsJsonAsync(
            $"/api/press/approvals/{draft.Id}/approve",
            new { confirmed = true, version = (await world.RawRowAsync(draft.Id)).Version, approvalId }))
        {
            approve.StatusCode.Should().Be(HttpStatusCode.OK, await approve.Content.ReadAsStringAsync());
        }

        var scheduled = await world.RawRowAsync(draft.Id);
        scheduled.Status.Should().Be(ChannelVocabulary.StatusScheduled, "the approval scheduled the embargo");

        // The funnel's own refusal entry point, in the exercise's scope exactly as the scheduler sets it up.
        await using (var scope = host.Services.CreateAsyncScope())
        {
            ((ExerciseContext)scope.ServiceProvider.GetRequiredService<IExerciseContext>()).CurrentExerciseId = world.ExerciseId;
            if (scope.ServiceProvider.GetService<IOrganizationContext>() is OrganizationContext organization)
            {
                organization.CurrentOrganizationId = Organization.DefaultOrganizationId;
            }

            var recorded = await scope.ServiceProvider.GetRequiredService<IScheduledContentPublisher>().RecordScheduleFailureAsync(
                Guid.Parse(draft.Id),
                scheduled.Version,
                StaffReason,
                new ContentCaller { Origin = ChannelVocabulary.OriginParticipant, ActingHumanId = world.AuthorHumanId });
            recorded.Should().BeTrue("the refusal is recorded once");
        }

        var refused = await ReadAsync(author, draft.Id);
        refused.Should().Contain("\"state\":\"draft\"");
        using (var json = JsonDocument.Parse(refused))
        {
            var notice = json.RootElement.GetProperty("scheduleRefused");
            notice.ValueKind.Should().Be(JsonValueKind.Object, "refused after the approval: the notice shows");
            DateTimeOffset.Parse(notice.GetProperty("dueScenarioTime").GetString()!, System.Globalization.CultureInfo.InvariantCulture)
                .Should().Be(DateTimeOffset.Parse(PressConformanceWorld.FarFuture, System.Globalization.CultureInfo.InvariantCulture));
        }

        refused.Should().NotContain(StaffReason).And.NotContain("91c2").And.NotContain("was refused");

        using (var otherOrg = await world.ClientAsync(PressCaller.OtherOrgPio))
        using (var cross = await otherOrg.GetAsync(new Uri($"/api/press/releases/{draft.Id}", UriKind.Relative)))
        {
            await PressConformanceAssertions.AssertBare404Async(cross, "another org's PIO never reads the refused draft");
        }

        // The next attempt: schedule it again. The approval still stands (the content is unchanged), so it is scheduled
        // straight away, and the new schedule clears the refusal.
        int version;
        using (var json = JsonDocument.Parse(refused))
        {
            version = json.RootElement.GetProperty("version").GetInt32();
        }

        using (var again = await author.PostAsJsonAsync(
            $"/api/press/releases/{draft.Id}/schedule",
            new { confirmed = true, version, scenarioTime = PressConformanceWorld.FarFuture }))
        {
            again.StatusCode.Should().Be(HttpStatusCode.OK, await again.Content.ReadAsStringAsync());
        }

        using (var json = JsonDocument.Parse(await ReadAsync(author, draft.Id)))
        {
            json.RootElement.GetProperty("state").GetString().Should().Be("scheduled");
            json.RootElement.GetProperty("scheduleRefused").ValueKind.Should().Be(JsonValueKind.Null);
        }
    }

    private static async Task<string> ReadAsync(HttpClient author, string id)
    {
        using var response = await author.GetAsync(new Uri($"/api/press/releases/{id}", UriKind.Relative));
        var body = await response.Content.ReadAsStringAsync();
        response.StatusCode.Should().Be(HttpStatusCode.OK, body);
        return body;
    }
}
