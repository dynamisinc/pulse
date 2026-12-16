namespace Pulse.WebApi.Tests.Features.Weather.Timeline;

using System;
using FluentAssertions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Timeline;
using Xunit;

/// <summary>
/// Weather story 05 (#756) AC-3: the pure pre-fill of a follow-up draft (<see cref="WeatherFollowUpDraft"/>), the same rules as
/// the staff editor's mock path (<c>followUp.ts</c> <c>buildFollowUpDraft</c>). The funnel round trip is
/// <c>WeatherIssueUpdateServiceTests</c>.
/// </summary>
public sealed class WeatherFollowUpDraftTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 2, 14, 0, 0, TimeSpan.Zero);

    [Fact]
    public void Upgrade_SetsWarning_CopiesZonesHazardIbwAndActions_AndNamesTheOriginal()
    {
        var original = Original();

        var draft = WeatherFollowUpDraft.Build(original, Payload("watch"), WeatherVocabulary.ActionUpgrade, Now);

        draft.Kind.Should().Be(ChannelVocabulary.KindWeatherProduct);
        draft.OutletId.Should().Be(original.OutletId.ToString());
        draft.Headline.Should().Be(original.Headline);
        draft.Dek.Should().Be(original.Dek);
        draft.BodyHtml.Should().Be(original.BodyHtml);
        draft.Background.Should().BeTrue();
        draft.Payload["productType"]!.GetValue<string>().Should().Be("warning");
        draft.Payload["action"]!.GetValue<string>().Should().Be("upgrade");
        draft.Payload["hazard"]!.GetValue<string>().Should().Be("flash_flood");
        draft.Payload["supersedesContentId"]!.GetValue<string>().Should().Be(original.Id.ToString());
        draft.Payload.ContainsKey("supersedesPermalink").Should().BeFalse("the permalink is server-derived during validation");
        draft.Payload["zoneSlugs"]!.AsArray().Should().HaveCount(2);
        draft.Payload["ibw"]!["impacts"]!.GetValue<string>().Should().Be("Roads will flood.");
        draft.Payload["actions"]!.AsArray().Should().ContainSingle();
        draft.Payload["delivery"]!["raiseAlert"]!.GetValue<bool>().Should().BeTrue();
        draft.Payload["delivery"]!["post"]!["enabled"]!.GetValue<bool>().Should().BeTrue("a warning posts from @WeatherDesk by default");
        draft.Payload["delivery"]!["post"]!["text"].Should().BeNull("the post follows the headline verbatim");
    }

    [Fact]
    public void Times_AreScenarioNowAndTheOriginalsExpiry_OrAnHourWhenTheExpiryIsNotAhead()
    {
        var ahead = WeatherFollowUpDraft.Build(Original(), Payload("watch"), WeatherVocabulary.ActionUpdate, Now);
        ahead.Payload["effectiveScenarioTime"]!.GetValue<string>().Should().Be("2026-12-02T14:00:00.0000000+00:00");
        ahead.Payload["expiresScenarioTime"]!.GetValue<string>().Should().Be("2026-12-02T19:00:00Z");

        var behind = WeatherFollowUpDraft.Build(Original(), Payload("watch"), WeatherVocabulary.ActionUpdate, Now.AddHours(6));
        behind.Payload["expiresScenarioTime"]!.GetValue<string>().Should().Be("2026-12-02T21:00:00.0000000+00:00");
    }

    [Theory]
    [InlineData(WeatherVocabulary.ActionUpdate, "2026-12-02T16:00:00Z")]
    [InlineData(WeatherVocabulary.ActionUpgrade, "2026-12-02T16:00:00Z")]
    [InlineData(WeatherVocabulary.ActionCancel, "2026-12-02T14:00:00.0000000+00:00")]
    public void AFollowUpOfAPendingProduct_KeepsItsLaterStart_ExceptACancel(string action, string effective)
    {
        var pending = Payload("watch") with { EffectiveScenarioTime = "2026-12-02T16:00:00Z" };

        var draft = WeatherFollowUpDraft.Build(Original(), pending, action, Now);

        draft.Payload["effectiveScenarioTime"]!.GetValue<string>().Should().Be(effective,
            "effective = max(now, the original's effective) for an update or upgrade (Gate 1 L-3); a cancel takes effect now");
        draft.Payload["expiresScenarioTime"]!.GetValue<string>().Should().Be("2026-12-02T19:00:00Z");
    }

    [Fact]
    public void WithNoKnownScenarioNow_TheOriginalsTimesAreKept_NeverTheWallClock()
    {
        var draft = WeatherFollowUpDraft.Build(Original(), Payload("watch"), WeatherVocabulary.ActionUpdate, now: null);

        draft.Payload["effectiveScenarioTime"]!.GetValue<string>().Should().Be("2026-12-02T13:30:00Z");
        draft.Payload["expiresScenarioTime"]!.GetValue<string>().Should().Be("2026-12-02T19:00:00Z");
    }

    [Theory]
    [InlineData("watch", false)]
    [InlineData("advisory", false)]
    [InlineData("warning", true)]
    public void Cancel_SeedsTheCancelledBody_RaisesNoAlert_AndClearsTheIbwExceptOnAWarning(string productType, bool keepsIbw)
    {
        var draft = WeatherFollowUpDraft.Build(Original(), Payload(productType), WeatherVocabulary.ActionCancel, Now);

        draft.BodyHtml.Should().Be(WeatherFollowUpDraft.CancelledBody);
        draft.Payload["productType"]!.GetValue<string>().Should().Be(productType);
        draft.Payload["delivery"]!["raiseAlert"]!.GetValue<bool>().Should().BeFalse();
        (draft.Payload["ibw"] is not null).Should().Be(keepsIbw, "a published warning carries its IBW (story 01, as amended by Gate 1 M-1)");
    }

    [Fact]
    public void MediaScheduleRankAndTheExternalKey_AreNotCarried()
    {
        var draft = WeatherFollowUpDraft.Build(Original(), Payload("advisory"), WeatherVocabulary.ActionUpdate, Now);

        draft.HeroMediaId.Should().BeNull();
        draft.Media.Should().BeEmpty();
        draft.FeaturedRank.Should().BeNull();
        draft.ScheduledScenarioTime.Should().BeNull();
        draft.ExternalSource.Should().BeNull();
        draft.ExternalRef.Should().BeNull();
        draft.Payload["delivery"]!["post"]!["enabled"]!.GetValue<bool>().Should().BeFalse("an advisory does not post by default");
    }

    private static ContentItem Original() => new()
    {
        Id = Guid.NewGuid(),
        ExerciseId = Guid.NewGuid(),
        ChannelId = ChannelVocabulary.Weather,
        Kind = ChannelVocabulary.KindWeatherProduct,
        OutletId = Guid.NewGuid(),
        Slug = "flash-flood-watch",
        Status = ChannelVocabulary.StatusPublished,
        Headline = "Flash Flood Watch for Kestrel County",
        Dek = "Heavy rain tonight.",
        BodyHtml = "Rain totals of 3 inches are possible.",
        HeroMediaId = Guid.NewGuid(),
        Background = true,
        FeaturedRank = 2,
        ExternalSource = "cadence",
        ExternalRef = "inj-7",
        CreatedScenarioTime = Now.AddHours(-1),
        CreatedWallClock = Now,
        Origin = ChannelVocabulary.OriginController,
        ActingHumanId = "someone",
    };

    private static WeatherProductPayload Payload(string productType) => new()
    {
        ProductType = productType,
        Hazard = "flash_flood",
        Action = WeatherVocabulary.ActionNew,
        ZoneSlugs = ["kestrel-county-north", "harbor-point"],
        EffectiveScenarioTime = "2026-12-02T13:30:00Z",
        ExpiresScenarioTime = "2026-12-02T19:00:00Z",
        Ibw = new WeatherIbw { What = "Heavy rain.", Where = "Low-lying areas.", When = "Tonight.", Impacts = "Roads will flood." },
        Actions = ["Turn around, don't drown."],
        Delivery = new WeatherDelivery(),
    };
}
