namespace Pulse.WebApi.Tests.Features.Press.Authoring;

using System;
using System.Linq;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Tests.Features.Channels.Publish;

/// <summary>
/// Press-room story 04 test support over the in-memory <see cref="PressHarness"/>: an org persona ("Fulton County EM") in
/// exercise A, its PIO author and an org-mate (two accounts holding the org's grant), and an outsider with no grant.
/// Exercise A is <c>live</c> with the press channel on (participant writes accepted, so a granted org is provisioned).
/// </summary>
internal sealed class ReleaseAuthorWorld : IDisposable
{
    public const string Author = "human-author";
    public const string OrgMate = "human-mate";
    public const string Outsider = "human-outsider";
    public const string OrgName = "Fulton County EM";

    private ReleaseAuthorWorld(PressHarness press, Guid org)
    {
        Press = press;
        Org = org;
    }

    public PressHarness Press { get; }

    public Guid Org { get; }

    public Guid ExerciseId => Press.ExerciseId;

    public static async Task<ReleaseAuthorWorld> CreateAsync(
        bool realPairedPoster = false, Action<Microsoft.Extensions.DependencyInjection.IServiceCollection>? configure = null)
    {
        var press = new PressHarness(realPairedPoster, configure);
        var world = new ReleaseAuthorWorld(press, Guid.Empty);
        await world.SetExerciseAsync("live", "social,press");
        var org = await press.AddOrgAsync(press.ExerciseId, OrgName, "fultonem", pio: false);
        await press.AddAuthorAsync(press.ExerciseId, org, Author, "Jordan Alvarez");
        await press.AddAuthorAsync(press.ExerciseId, org, OrgMate, "Sam Okafor");
        return new ReleaseAuthorWorld(press, org);
    }

    /// <summary>Sets exercise A's lifecycle status and stored enabled channels.</summary>
    public async Task SetExerciseAsync(string status, string enabledChannels)
    {
        using var scope = Press.InA();
        var exercise = await scope.Db.Exercises.SingleAsync(e => e.Id == Press.ExerciseId);
        exercise.Status = status;
        exercise.EnabledChannels = enabledChannels;
        await scope.Db.SaveChangesAsync();
    }

    public static ReleaseAuthorService Service(FunnelHarness.Scope scope) =>
        scope.Services.GetRequiredService<ReleaseAuthorService>();

    public static ReleaseWriteRequest Write(
        Guid org,
        string headline = "Shelters open at three county schools",
        string body = "<p>Fulton County has opened three shelters.</p>",
        int version = 0) => new()
    {
        OrgPersonaId = org.ToString(),
        Headline = headline,
        BodyHtml = body,
        Dateline = "FULTON COUNTY, Ga. —",
        Contact = new ReleaseContactDto { Name = "Jordan Alvarez", Phone = "404-555-0142" },
        Version = version,
    };

    /// <summary>Creates a release as <paramref name="humanId"/> and returns it (throws on refusal).</summary>
    public async Task<ReleaseAuthorDto> CreateAsync(string humanId = Author, ReleaseWriteRequest? request = null)
    {
        using var scope = Press.InA();
        var result = await Service(scope).CreateAsync(humanId, request ?? Write(Org));
        if (result.Outcome != ReleaseAuthorOutcome.Created)
        {
            throw new InvalidOperationException($"Create failed: {result.Outcome} {string.Join("; ", result.Errors)}");
        }

        return result.Value!;
    }

    public async Task<ReleaseAuthorResult<ReleaseAuthorDto>> UpdateAsync(string humanId, string id, ReleaseWriteRequest request)
    {
        using var scope = Press.InA();
        return await Service(scope).UpdateAsync(humanId, Guid.Parse(id), request);
    }

    /// <summary>The org's newsroom id, provisioning it through the orgs read first (as a PIO's first visit does).</summary>
    public async Task<Guid> NewsroomOrProvisionAsync()
    {
        using (var scope = Press.InA())
        {
            (await Service(scope).ListOrgsAsync(Author)).Outcome.Should().Be(ReleaseAuthorOutcome.Ok);
        }

        return (await NewsroomAsync()).Id;
    }

    /// <summary>The org's newsroom (provisioned on the first orgs read).</summary>
    public async Task<Outlet> NewsroomAsync()
    {
        using var scope = Press.InA();
        return await scope.Db.Outlets.AsNoTracking()
            .SingleAsync(o => o.ChannelId == ChannelVocabulary.Press && o.PairedPersonaId == Org);
    }

    public void Dispose() => Press.Dispose();
}
