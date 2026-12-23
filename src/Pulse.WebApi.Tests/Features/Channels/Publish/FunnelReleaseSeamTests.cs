namespace Pulse.WebApi.Tests.Features.Channels.Publish;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// Press-room story 05 Gate-1 W-4: the three funnel additions Tom signed off on 2026-12-18
/// (<see cref="IContentKindDescriptor.AcceptsParticipantPairedPost"/>, <see cref="IContentKindDescriptor.PublishTelemetryPayload"/>
/// and <see cref="ReviseOptions.AcceptAttachedMedia"/>) on the condition that each changes nothing while unset. These pin
/// the unset defaults, the limit of the paired-post opt-in (it admits the paired post ONLY, never an alert or any other
/// option a participant sends), and the limit of the attached-media opt-in (keep what is already attached, never attach
/// another human's upload). EF in-memory, no Docker.
/// </summary>
public sealed class FunnelReleaseSeamTests
{
    // ---- The seam contract: default members, unchanged while unset ----------------------------------------------

    [Fact]
    public void TheDescriptorAdditions_AreDefaultMembers_ThatAnswerFalseAndNull()
    {
        IContentKindDescriptor bare = new BareDescriptor();
        var item = ChannelRows.ContentItem(Guid.NewGuid(), Guid.NewGuid());
        var facts = new PublishTelemetryFacts
        {
            Caller = FunnelHarness.Participant,
            PreviousStatus = ChannelVocabulary.StatusDraft,
            PairedPostRequested = true,
            OptionsFromCall = true,
        };

        bare.AcceptsParticipantPairedPost.Should().BeFalse("a kind that does not opt in keeps every participant option dropped");
        bare.PublishTelemetryPayload(item, facts).Should().BeNull("a kind that does not opt in keeps the generic payload");
        foreach (var name in new[] { nameof(IContentKindDescriptor.AcceptsParticipantPairedPost), nameof(IContentKindDescriptor.PublishTelemetryPayload) })
        {
            var member = typeof(IContentKindDescriptor).GetMember(name).Single();
            var method = member is System.Reflection.PropertyInfo property ? property.GetMethod! : (System.Reflection.MethodInfo)member;
            method.IsAbstract.Should().BeFalse($"{name} is a default member, so no existing kind has to implement it");
        }
    }

    [Fact]
    public void ReviseOptions_AcceptAttachedMedia_DefaultsToFalse()
    {
        new ReviseOptions { Kind = ChannelVocabulary.RevisionUpdate, Fields = new ContentWriteRequest() }
            .AcceptAttachedMedia.Should().BeFalse("an unset revise keeps the caller's-own-uploads rule");
    }

    // ---- AcceptsParticipantPairedPost: the paired post, and only the paired post -----------------------------------

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ParticipantPublish_AnOptedInKind_DropsTheAlert_AndKeepsOnlyThePairedPost(bool optedIn)
    {
        using var harness = FunnelHarness.Create();
        harness.Release.AcceptsParticipantPairedPost = optedIn;
        var draft = await harness.CreateAsync(FunnelHarness.Participant, harness.Request(kind: "release"));

        using var scope = harness.InA();
        var result = await scope.Funnel.PublishAsync(Guid.Parse(draft.Id), Everything(), FunnelHarness.Participant);

        result.Outcome.Should().Be(ContentPublishOutcome.Ok);
        harness.AlertRaiser!.Raised.Should().BeEmpty("a participant never raises an alert, opted in or not");
        if (optedIn)
        {
            harness.PairedPoster!.Posts.Should().ContainSingle().Which.Should().Be((Guid.Parse(draft.Id), "Read the release", FunnelHarness.Participant));
        }
        else
        {
            harness.PairedPoster!.Posts.Should().BeEmpty("unset, the participant's options are all dropped, as before");
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ParticipantSchedule_AnOptedInKind_PersistsOnlyThePairedPost(bool optedIn)
    {
        using var harness = FunnelHarness.Create();
        harness.Clock.Start(harness.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        harness.Release.AcceptsParticipantPairedPost = optedIn;
        var draft = await harness.CreateAsync(FunnelHarness.Participant, harness.Request(kind: "release"));

        using var scope = harness.InA();
        var result = await scope.Funnel.ScheduleAsync(
            Guid.Parse(draft.Id), "2033-09-04T10:00:00Z", Everything(), FunnelHarness.Participant);

        result.Outcome.Should().Be(ContentPublishOutcome.Ok);
        var persisted = (await harness.ItemAsync(draft.Id)).PublishOptionsJson;
        if (optedIn)
        {
            var options = JsonNode.Parse(persisted!)!.AsObject();
            options["pairedPost"]!["text"]!.GetValue<string>().Should().Be("Read the release");
            options.Where(property => property.Value is not null).Select(property => property.Key)
                .Should().Equal(["pairedPost"], "the alert the participant sent is never persisted for the runner");
        }
        else
        {
            persisted.Should().BeNull("unset, a participant schedule persists no options, as before");
        }
    }

    [Fact]
    public async Task ControllerPublish_IsUntouchedByTheOptIn_AndKeepsEveryOption()
    {
        using var harness = FunnelHarness.Create();
        harness.Release.AcceptsParticipantPairedPost = true;
        var draft = await harness.CreateAsync(FunnelHarness.Controller, harness.Request(kind: "release"));

        using var scope = harness.InA();
        await scope.Funnel.PublishAsync(Guid.Parse(draft.Id), Everything(), FunnelHarness.Controller);

        harness.AlertRaiser!.Raised.Should().ContainSingle("the opt-in narrows only a participant's options");
        harness.PairedPoster!.Posts.Should().ContainSingle();
    }

    // ---- PublishTelemetryPayload: only replaces the payload when the kind answers one ------------------------------

    [Fact]
    public async Task PublishTelemetryPayload_Null_KeepsTheGenericPayload_AndAnAnswerReplacesIt_WithTheFacts()
    {
        using var harness = FunnelHarness.Create();
        var generic = await harness.CreateAsync(FunnelHarness.Participant, harness.Request(kind: "release"));
        var kinded = await harness.CreateAsync(FunnelHarness.Participant, harness.Request("Second", kind: "release"));
        var seen = new List<PublishTelemetryFacts>();

        using (var scope = harness.InA())
        {
            await scope.Funnel.PublishAsync(Guid.Parse(generic.Id), null, FunnelHarness.Participant);
        }

        var genericPayload = (await harness.EventsAsync()).Single().Payload;
        harness.Release.TelemetryPayload = (_, facts) =>
        {
            seen.Add(facts);
            return new JsonObject { ["kindOwned"] = true };
        };
        using (var scope = harness.InA())
        {
            await scope.Funnel.PublishAsync(Guid.Parse(kinded.Id), null, FunnelHarness.Participant);
        }

        var events = await harness.EventsAsync();
        events.Should().HaveCount(2, "the kind payload replaces the payload; it never adds an event");
        events[0].Payload.Should().Be(genericPayload);
        events[1].EventType.Should().Be(events[0].EventType);
        JsonNode.Parse(events[1].Payload!)!["kindOwned"]!.GetValue<bool>().Should().BeTrue();
        seen.Should().ContainSingle().Which.Should().BeEquivalentTo(new PublishTelemetryFacts
        {
            Caller = FunnelHarness.Participant,
            PreviousStatus = ChannelVocabulary.StatusDraft,
            PairedPostRequested = false,
            OptionsFromCall = false,
        });
    }

    // ---- ReviseOptions.AcceptAttachedMedia: keep what is attached, never attach another human's upload -------------

    [Fact]
    public async Task AcceptAttachedMedia_False_KeepsTheOwnUploadsRule_AndTrue_StillRefusesAnotherHumansUnattachedImage()
    {
        using var harness = FunnelHarness.Create();
        var authorImage = await ImageAsync(harness, uploadedBy: FunnelHarness.Participant.ActingHumanId!);
        var otherImage = await ImageAsync(harness, uploadedBy: FunnelHarness.Participant.ActingHumanId!);
        var orgMate = FunnelHarness.Participant with { ActingHumanId = "human-org-mate" };
        var withImage = harness.Request(kind: "release") with
        {
            Media = [new ContentMediaWriteRequest { MediaId = authorImage.ToString(), Alt = "Shelter entrance" }],
        };
        var draft = await harness.CreateAsync(FunnelHarness.Participant, withImage);
        var id = Guid.Parse(draft.Id);
        int version;
        using (var scope = harness.InA())
        {
            version = (await scope.Funnel.PublishAsync(id, null, FunnelHarness.Participant)).Item!.Version;
        }

        using (var scope = harness.InA())
        {
            var unset = await scope.Funnel.ReviseAsync(id, Revise(withImage with { Headline = "B", Version = version }), orgMate);
            var accepted = await scope.Funnel.ReviseAsync(
                id, Revise(withImage with { Headline = "B", Version = version }) with { AcceptAttachedMedia = true }, orgMate);
            var newImage = await scope.Funnel.ReviseAsync(
                id,
                Revise(withImage with
                {
                    Headline = "C",
                    Version = accepted.Item!.Version,
                    Media = [.. withImage.Media, new ContentMediaWriteRequest { MediaId = otherImage.ToString(), Alt = "Map" }],
                }) with { AcceptAttachedMedia = true },
                orgMate);

            unset.Errors.Should().Equal([ContentPublishService.MediaNotFoundMessage], "unset, a participant revises with only their own uploads");
            accepted.Outcome.Should().Be(ContentPublishOutcome.Ok, "an image already on the release may be kept by an org-mate");
            newImage.Errors.Should().Equal(
                [ContentPublishService.MediaNotFoundMessage], "an id not already attached must still be the caller's own upload");
        }

        (await harness.ItemAsync(draft.Id)).Headline.Should().Be("B", "the refused revise changed nothing");
    }

    private static PublishOptions Everything() => new()
    {
        Alert = new PublishAlertOptions { Severity = "emergency", Headline = "Evacuate now" },
        PairedPost = new PairedPostOptions { Text = "Read the release" },
    };

    private static ReviseOptions Revise(ContentWriteRequest fields) => new()
    {
        Kind = ChannelVocabulary.RevisionUpdate,
        Note = "Adds the shelter address.",
        Fields = fields,
    };

    private static async Task<Guid> ImageAsync(FunnelHarness harness, string uploadedBy)
    {
        using var scope = harness.InA();
        var asset = ChannelRows.MediaAsset(harness.ExerciseId);
        asset.UploadedByHumanId = uploadedBy;
        scope.Db.MediaAssets.Add(asset);
        await scope.Db.SaveChangesAsync();
        return asset.Id;
    }

    /// <summary>Implements only the abstract members, so every default member answers as the interface does.</summary>
    private sealed class BareDescriptor : IContentKindDescriptor
    {
        public string Kind => "bare";

        public string ChannelId => "news";

        public string BodyPolicy => ISanitizerProfileRegistry.RichBasic;

        public IReadOnlySet<string> AllowedMediaKinds { get; } = new HashSet<string>();

        public PublishAlertOptions? DefaultAlertMapping => null;

        public Task<PayloadValidationResult> ValidatePayloadAsync(
            JsonObject payload, PayloadValidationContext context, CancellationToken cancellationToken = default) =>
            Task.FromResult(PayloadValidationResult.Valid);

        public JsonObject ProjectPayload(JsonObject payload) => payload;
    }
}
