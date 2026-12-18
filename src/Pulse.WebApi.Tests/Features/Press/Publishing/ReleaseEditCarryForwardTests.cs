namespace Pulse.WebApi.Tests.Features.Press.Publishing;

using System;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Press.Authoring;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press-room story 05 cold review W-1: the fields an edit carries forward (<c>boilerplate</c>, <c>crossPost</c>, the
/// document, the attached images) come from the row the funnel then writes, never from an earlier untracked read. An
/// org-mate commit that lands while an autosave or a revise is being prepared, by a client whose version already names
/// that commit, is a 409 with the org-mate's fields intact, not a silent overwrite of them with the older values. The
/// interleaving point is the body sanitizer, which <see cref="ReleaseAuthorService.PrepareEditAsync"/> calls after reading
/// the carried fields and before the funnel writes.
/// </summary>
public sealed class ReleaseEditCarryForwardTests
{
    private const string MateBoilerplate = "Issued by the county joint information center.";

    [Fact]
    public async Task Autosave_AnOrgMateCommitDuringPreparation_Is409_AndKeepsTheirCarriedFields()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        var id = Guid.Parse(draft.Id);

        ReleaseAuthorResult<ReleaseAuthorDto> result;
        using (var scope = world.Press.InA())
        {
            var authors = Authors(scope, () => MateCommits(world, id));
            result = await authors.UpdateAsync(
                Author, id, Write(world.Org, headline: "Author edit", version: draft.Version + 1));
        }

        result.Outcome.Should().Be(ReleaseAuthorOutcome.Conflict, "the carried fields were read before the org-mate's commit");
        await TheMatesCommitStandsAsync(world, draft.Id, draft.Version + 1);
        TheConflictShowsTheRowAsItIsNow(result.Current, draft.Version + 1);
    }

    [Fact]
    public async Task Autosave_TheTokenBranch_AClientOnTheVersionItRead_Is409_AndTheMatesCommitStands()
    {
        // Re-review S-2: the client sends the version it read, so the funnel's version check passes against the tracked
        // instance and the race is caught by the Version concurrency token at SaveChanges instead.
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        var id = Guid.Parse(draft.Id);

        ReleaseAuthorResult<ReleaseAuthorDto> result;
        using (var scope = world.Press.InA())
        {
            var authors = Authors(scope, () => MateCommits(world, id));
            result = await authors.UpdateAsync(Author, id, Write(world.Org, headline: "Author edit", version: draft.Version));
        }

        result.Outcome.Should().Be(ReleaseAuthorOutcome.Conflict, "the row changed under the save");
        await TheMatesCommitStandsAsync(world, draft.Id, draft.Version + 1);
        TheConflictShowsTheRowAsItIsNow(result.Current, draft.Version + 1);
    }

    [Fact]
    public async Task Revise_AnOrgMateCommitDuringPreparation_Is409_AndKeepsTheirCarriedFields()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        var id = Guid.Parse(draft.Id);
        int version;
        using (var scope = world.Press.InA())
        {
            var published = await scope.Services.GetRequiredService<ReleasePublishService>().PublishAsync(
                Author, id, new ReleasePublishRequest { Confirmed = true, Version = draft.Version });
            version = published.Value!.Release.Version;
        }

        ReleasePublishResult<ReleaseActionResultDto> result;
        using (var scope = world.Press.InA())
        {
            var authors = Authors(scope, () => MateCommits(world, id));
            var publisher = ActivatorUtilities.CreateInstance<ReleasePublishService>(scope.Services, authors);
            result = await publisher.ReviseAsync(Author, id, new ReleaseReviseRequest
            {
                Fields = Write(world.Org, headline: "Author revise", version: version + 1),
            });
        }

        result.Outcome.Should().Be(ReleasePublishOutcome.Conflict, "the carried fields were read before the org-mate's commit");
        await TheMatesCommitStandsAsync(world, draft.Id, version + 1);
        (await world.Press.Funnel.RevisionsAsync(draft.Id)).Should().NotContain(r => r.Kind == ChannelVocabulary.RevisionUpdate);
        TheConflictShowsTheRowAsItIsNow(result.Current, version + 1);
    }

    [Fact]
    public async Task Revise_TheTokenBranch_AClientOnTheVersionItRead_Is409_AndTheMatesCommitStands()
    {
        // Re-review S-2, the revise twin. No "no update revision" assertion here: the EF in-memory provider has no
        // transaction, so the revision row the funnel staged before its failed SaveChanges cannot be rolled back in this
        // harness (on SQL the whole SaveChanges fails together).
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        var id = Guid.Parse(draft.Id);
        int version;
        using (var scope = world.Press.InA())
        {
            var published = await scope.Services.GetRequiredService<ReleasePublishService>().PublishAsync(
                Author, id, new ReleasePublishRequest { Confirmed = true, Version = draft.Version });
            version = published.Value!.Release.Version;
        }

        ReleasePublishResult<ReleaseActionResultDto> result;
        using (var scope = world.Press.InA())
        {
            var authors = Authors(scope, () => MateCommits(world, id));
            var publisher = ActivatorUtilities.CreateInstance<ReleasePublishService>(scope.Services, authors);
            result = await publisher.ReviseAsync(Author, id, new ReleaseReviseRequest
            {
                Fields = Write(world.Org, headline: "Author revise", version: version),
            });
        }

        result.Outcome.Should().Be(ReleasePublishOutcome.Conflict, "the row changed under the save");
        await TheMatesCommitStandsAsync(world, draft.Id, version + 1);
        TheConflictShowsTheRowAsItIsNow(result.Current, version + 1);
    }

    private static ReleaseAuthorService Authors(FunnelHarness.Scope scope, Action meanwhile) =>
        ActivatorUtilities.CreateInstance<ReleaseAuthorService>(
            scope.Services, new InterleavingSanitizers(scope.Services.GetRequiredService<ISanitizerProfileRegistry>(), meanwhile));

    /// <summary>An org-mate's commit of new carried fields (any writer: a version bump and a new boilerplate).</summary>
    private static void MateCommits(ReleaseAuthorWorld world, Guid id)
    {
        using var scope = world.Press.InA();
        var row = scope.Db.ContentItems.Single(item => item.Id == id);
        var payload = JsonNode.Parse(row.PayloadJson)!.AsObject();
        payload["boilerplate"] = MateBoilerplate;
        row.PayloadJson = payload.ToJsonString();
        row.Version++;
        scope.Db.SaveChanges();
    }

    private static async Task TheMatesCommitStandsAsync(ReleaseAuthorWorld world, string id, int version)
    {
        var item = await world.Press.Funnel.ItemAsync(id);
        item.Version.Should().Be(version, "nothing was written over the org-mate's commit");
        JsonNode.Parse(item.PayloadJson)!["boilerplate"]!.GetValue<string>().Should().Be(MateBoilerplate);
        item.Headline.Should().NotStartWith("Author");
    }

    /// <summary>Re-review S-1: a 409's item is the row as it is now, not the older copy the preparation read.</summary>
    private static void TheConflictShowsTheRowAsItIsNow(ReleaseAuthorDto? current, int version)
    {
        current.Should().NotBeNull("a 409 carries the release as it is now");
        current!.Version.Should().Be(version);
        current.Payload.Boilerplate.Should().Be(MateBoilerplate);
    }

    /// <summary>Runs <c>meanwhile</c> on the first sanitize, then sanitizes as the real registry does.</summary>
    private sealed class InterleavingSanitizers(ISanitizerProfileRegistry inner, Action meanwhile) : ISanitizerProfileRegistry
    {
        private bool _ran;

        public void Register(string name, SanitizerProfile profile) => inner.Register(name, profile);

        public bool Contains(string name) => inner.Contains(name);

        public string Sanitize(string name, string untrustedHtml)
        {
            if (!_ran)
            {
                _ran = true;
                meanwhile();
            }

            return inner.Sanitize(name, untrustedHtml);
        }
    }
}
