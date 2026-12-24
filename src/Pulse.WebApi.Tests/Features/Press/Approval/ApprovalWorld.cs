namespace Pulse.WebApi.Tests.Features.Press.Approval;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Channels.Content.Scheduling;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.Press.Approval;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Press.Authoring;

/// <summary>
/// Press-room story 06 test world: story 04's <see cref="ReleaseAuthorWorld"/> (the org, <c>Author</c> and <c>OrgMate</c>,
/// both PIOs playing the org persona) plus an approver persona ("County Counsel") played by <see cref="Approver"/>, and the
/// approval settings routed to it.
/// </summary>
internal sealed class ApprovalWorld : IDisposable
{
    /// <summary>The routed approver (plays the Counsel persona, participant role).</summary>
    public const string Approver = "human-approver";

    /// <summary>The approver's display name.</summary>
    public const string ApproverName = "Riley Chen";

    private ApprovalWorld(ReleaseAuthorWorld world, Guid counsel)
    {
        World = world;
        Counsel = counsel;
    }

    public ReleaseAuthorWorld World { get; }

    public PressHarness Press => World.Press;

    public Guid Org => World.Org;

    public Guid ExerciseId => World.ExerciseId;

    /// <summary>The approver persona.</summary>
    public Guid Counsel { get; }

    /// <summary>The staff user who edits the settings.</summary>
    public Guid StaffUserId { get; } = Guid.NewGuid();

    public static async Task<ApprovalWorld> CreateAsync(bool enabled = true, bool allowSelfApproval = false, bool realPairedPoster = false)
    {
        var world = await ReleaseAuthorWorld.CreateAsync(realPairedPoster);
        var counsel = await world.Press.AddOrgAsync(world.ExerciseId, "County Counsel", "countycounsel", pio: false);
        await world.Press.AddAuthorAsync(world.ExerciseId, counsel, Approver, ApproverName, role: EnrollmentRoles.Participant);
        var approval = new ApprovalWorld(world, counsel);
        if (enabled)
        {
            await approval.RouteAsync(new PressApproverRouteDto { PersonaId = counsel.ToString() }, allowSelfApproval);
        }

        return approval;
    }

    /// <summary>Switches approval on for every org, routed to <paramref name="route"/> (a full replace at the current version).</summary>
    public async Task RouteAsync(PressApproverRouteDto route, bool allowSelfApproval = false, IReadOnlyList<PressApprovalOrgSettingWrite>? orgs = null)
    {
        var current = await SettingsAsync();
        var result = await SaveSettingsAsync(new PressApprovalSettingsWriteRequest
        {
            Enabled = true,
            DefaultApprover = route,
            AllowSelfApproval = allowSelfApproval,
            Orgs = orgs,
            Version = current.Version,
        });
        result.Outcome.Should().Be(PressSettingsOutcome.Ok, string.Join("; ", result.Errors));
    }

    public async Task<PressApprovalSettingsDto> SettingsAsync()
    {
        using var scope = Press.InA();
        return (await scope.Services.GetRequiredService<PressApprovalSettingsService>().GetAsync())!;
    }

    public async Task<PressSettingsResult> SaveSettingsAsync(PressApprovalSettingsWriteRequest request)
    {
        using var scope = Press.InA();
        return await scope.Services.GetRequiredService<PressApprovalSettingsService>().UpdateAsync(StaffUserId, request);
    }

    /// <summary>A draft by <see cref="ReleaseAuthorWorld.Author"/>.</summary>
    public Task<ReleaseAuthorDto> DraftAsync(string headline = "Shelters open at three county schools", string body = "<p>Fulton County has opened three shelters.</p>") =>
        World.CreateAsync(ReleaseAuthorWorld.Author, ReleaseAuthorWorld.Write(Org, headline, body));

    public async Task<ReleasePublishResult<ReleaseActionResultDto>> PublishAsync(
        string human, string id, int version, string? crossPostText = null, bool crossPost = false)
    {
        using var scope = Press.InA();
        return await scope.Services.GetRequiredService<ReleasePublishService>().PublishAsync(
            human,
            Guid.Parse(id),
            new ReleasePublishRequest
            {
                Confirmed = true,
                Version = version,
                CrossPost = crossPost || crossPostText is not null ? new ReleaseCrossPostRequest { Text = crossPostText } : null,
            });
    }

    public async Task<ReleasePublishResult<ReleaseActionResultDto>> ScheduleAsync(
        string human, string id, int version, DateTimeOffset at, string? crossPostText = null, bool crossPost = false)
    {
        using var scope = Press.InA();
        return await scope.Services.GetRequiredService<ReleasePublishService>().ScheduleAsync(
            human,
            Guid.Parse(id),
            new ReleaseScheduleRequest
            {
                Confirmed = true,
                Version = version,
                ScenarioTime = Iso(at),
                CrossPost = crossPost || crossPostText is not null ? new ReleaseCrossPostRequest { Text = crossPostText } : null,
            });
    }

    /// <summary>A draft by the author, submitted (held) for approval; returns the draft and the approval id.</summary>
    public async Task<(ReleaseAuthorDto Draft, string ApprovalId)> SubmittedAsync(string? crossPostText = null)
    {
        var draft = await DraftAsync();
        var held = await PublishAsync(ReleaseAuthorWorld.Author, draft.Id, draft.Version, crossPostText);
        held.Outcome.Should().Be(ReleasePublishOutcome.Held, string.Join("; ", held.Errors));
        return (draft, held.Value!.ApprovalId!);
    }

    public async Task<T> WithServiceAsync<T>(Func<PressApprovalService, Task<T>> act, Guid? exerciseId = null)
    {
        using var scope = Press.In(exerciseId ?? ExerciseId);
        return await act(scope.Services.GetRequiredService<PressApprovalService>());
    }

    /// <summary>
    /// Approves, naming <paramref name="version"/> and <paramref name="approvalId"/>, or the release's current version and its
    /// latest request (what a review opened now would show).
    /// </summary>
    public async Task<PressApprovalResult<PressApprovalDecisionDto>> ApproveAsync(string human, string id, int? version = null, string? approvalId = null)
    {
        var reviewed = version ?? (await Press.Funnel.ItemAsync(id)).Version;
        var request = approvalId ?? await OpenRequestIdAsync(id);
        return await WithServiceAsync(s => s.ApproveAsync(
            human, Guid.Parse(id), new PressApproveRequest { Confirmed = true, Version = reviewed, ApprovalId = request }));
    }

    /// <summary>The id of the release's latest approval request (what a review opened now names), or null when it has none.</summary>
    public async Task<string?> OpenRequestIdAsync(string id) =>
        (await TrailAsync(id)).LastOrDefault(e => e.Kind == PressApprovalVocabulary.KindApprovalRequested)?.Id.ToString();

    /// <summary>
    /// CR-1: runs <paramref name="act"/> on an approval service whose clock read first runs <paramref name="interleave"/> (a
    /// competing write between the decision's trail read and its save).
    /// </summary>
    public async Task<T> InterleavedAsync<T>(Func<Task> interleave, Func<PressApprovalService, Task<T>> act)
    {
        using var scope = Press.InA();
        var sp = scope.Services;
        var service = new PressApprovalService(
            sp.GetRequiredService<PulseDbContext>(),
            sp.GetRequiredService<IExerciseContext>(),
            sp.GetRequiredService<PressReleaseTrail>(),
            sp.GetRequiredService<PressApproverDirectory>(),
            sp.GetRequiredService<PressApprovalSettingsService>(),
            Clock(sp, interleave),
            sp.GetRequiredService<ReleaseAuthorService>(),
            sp.GetRequiredService<ReleasePublishService>(),
            sp.GetRequiredService<ContentProjector>(),
            sp.GetRequiredService<ExerciseFactsReader>(),
            NullLogger<PressApprovalService>.Instance);
        return await act(service);
    }

    /// <summary>CR-1: the release approval gate (the author's confirm) with the same interleaving clock.</summary>
    public async Task<ReleaseApprovalDecision> InterleavedConfirmAsync(string id, Func<Task> interleave)
    {
        using var scope = Press.InA();
        var sp = scope.Services;
        var gate = new ReleaseApprovalGate(
            sp.GetRequiredService<PulseDbContext>(),
            sp.GetRequiredService<IExerciseContext>(),
            sp.GetRequiredService<PressReleaseTrail>(),
            sp.GetRequiredService<PressApprovalSettingsService>(),
            sp.GetRequiredService<PressApproverDirectory>(),
            Clock(sp, interleave),
            NullLogger<ReleaseApprovalGate>.Instance);
        var release = await scope.Db.ContentItems.AsNoTracking().SingleAsync(i => i.Id == Guid.Parse(id));
        return await gate.EvaluateAsync(release, ReleaseAuthorWorld.Author, ReleaseApprovalIntent.PublishNow);
    }

    private static InterleavingClock Clock(IServiceProvider sp, Func<Task> interleave) => new(
        sp.GetRequiredService<IExerciseClock>(),
        sp.GetRequiredService<ExerciseFactsReader>(),
        sp.GetRequiredService<TimeProvider>(),
        new InterleaveHook { Action = interleave });

    /// <summary>Returns, naming <paramref name="approvalId"/> or the release's latest request.</summary>
    public async Task<PressApprovalResult<PressApprovalDecisionDto>> ReturnAsync(
        string human, string id, string? note, int? version = null, string? approvalId = null)
    {
        var request = approvalId ?? await OpenRequestIdAsync(id);
        return await WithServiceAsync(s => s.ReturnAsync(
            human, Guid.Parse(id), new PressReturnRequest { Note = note, Version = version, ApprovalId = request }));
    }

    public Task<PressApprovalResult<PressApprovalDetailDto>> DetailAsync(string human, string id, Guid? exerciseId = null) =>
        WithServiceAsync(s => s.DetailAsync(human, Guid.Parse(id)), exerciseId);

    public Task<PressApprovalResult<PressApprovalInboxDto>> InboxAsync(string human, Guid? exerciseId = null) =>
        WithServiceAsync(s => s.InboxAsync(human), exerciseId);

    public async Task<ReleaseAuthorDto> AuthorViewAsync(string id, string human = ReleaseAuthorWorld.Author)
    {
        using var scope = Press.InA();
        var result = await ReleaseAuthorWorld.Service(scope).GetAsync(human, Guid.Parse(id));
        result.Outcome.Should().Be(ReleaseAuthorOutcome.Ok);
        return result.Value!;
    }

    public async Task<List<PressReleaseEvent>> TrailAsync(string id)
    {
        using var scope = Press.InA();
        var releaseId = Guid.Parse(id);
        return await scope.Db.PressReleaseEvents.AsNoTracking().Where(e => e.ContentItemId == releaseId).OrderBy(e => e.Sequence).ToListAsync();
    }

    public async Task<List<TelemetryEvent>> EventsForAsync(string id) =>
        (await Press.Funnel.EventsAsync()).Where(e => e.Target?.EntityId == id).ToList();

    /// <summary>The F05 runner over this world's harness (story 05's ReleaseScheduledRunnerTests pattern).</summary>
    public ContentScheduleRunner Runner() => new(
        Press.Funnel.ScopeFactory,
        new PauseTierRegistry(Press.Funnel.Clock, new NullPauseOverlayPublisher(), NullLogger<PauseTierRegistry>.Instance),
        Press.Funnel.Clock,
        Press.Funnel.Time,
        new ContentScheduleSignal(),
        new ContentScheduleRunnerOptions(),
        NullLogger<ContentScheduleRunner>.Instance);

    public static string Iso(DateTimeOffset value) => value.ToString("o", System.Globalization.CultureInfo.InvariantCulture);

    public static string Json(object value) => JsonSerializer.Serialize(value);

    public void Dispose() => World.Dispose();
}
