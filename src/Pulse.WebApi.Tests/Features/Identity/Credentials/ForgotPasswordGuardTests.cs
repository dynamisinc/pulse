namespace Pulse.WebApi.Tests.Features.Identity.Credentials;

using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.Time.Testing;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Identity.Credentials;
using Xunit;

/// <summary>
/// identity-auth-roles/21 (#576, decision 9) — the forgot-password guards, model-only (no host, no SQL): the wall-clock floor
/// (its production default and its enforcement on an injected clock), the in-memory per-email limiter, the lenient body
/// reader, the multi-link credential mail, and the argument rules of the verified-holder token issue.
/// </summary>
public sealed class ForgotPasswordGuardTests
{
    [Fact]
    public void TheFloor_DefaultsToTheNonZeroProductionValue_AndOnlyAnExplicitZeroDisablesIt()
    {
        foreach (var settings in new[]
        {
            new Dictionary<string, string?>(),
            new Dictionary<string, string?> { ["Authentication:ForgotPasswordTiming:FloorMilliseconds"] = string.Empty },
            new Dictionary<string, string?> { ["Authentication:ForgotPasswordTiming:FloorMilliseconds"] = "-5" },
        })
        {
            Resolve(settings).Floor.Should().Be(
                TimeSpan.FromMilliseconds(ForgotPasswordTimingOptions.DefaultFloorMilliseconds),
                "a missing, blank or negative setting on UAT / prod must never mean 0");
        }

        ForgotPasswordTimingOptions.DefaultFloorMilliseconds.Should().BePositive();
        Resolve(new Dictionary<string, string?> { ["Authentication:ForgotPasswordTiming:FloorMilliseconds"] = "0" })
            .Floor.Should().Be(TimeSpan.Zero, "only an explicit 0 (tests) disables it");
    }

    [Fact]
    public async Task TheFloor_HoldsTheAnswerUntilItHasElapsed_AndAddsNothingPastIt()
    {
        var clock = new FakeTimeProvider(DateTimeOffset.Parse("2026-12-15T12:00:00Z", System.Globalization.CultureInfo.InvariantCulture));
        var timing = new ForgotPasswordTiming(
            Options.Create(new ForgotPasswordTimingOptions { FloorMilliseconds = 1000 }), clock);

        var start = timing.Start();
        clock.Advance(TimeSpan.FromMilliseconds(200)); // the request's own work
        var wait = timing.WaitForFloorAsync(start, default);
        wait.IsCompleted.Should().BeFalse("200 ms of work is padded up to the 1 s floor");
        clock.Advance(TimeSpan.FromMilliseconds(799));
        wait.IsCompleted.Should().BeFalse();
        clock.Advance(TimeSpan.FromMilliseconds(1));
        await wait;

        var slow = timing.Start();
        clock.Advance(TimeSpan.FromMilliseconds(1500));
        timing.WaitForFloorAsync(slow, default).IsCompleted.Should().BeTrue("work past the floor is not padded");
    }

    [Fact]
    public void TheEmailLimiter_AdmitsThreePerFifteenMinutesPerKey_ThenSlides()
    {
        var clock = new FakeTimeProvider(DateTimeOffset.Parse("2026-12-15T12:00:00Z", System.Globalization.CultureInfo.InvariantCulture));
        var limiter = new ForgotPasswordEmailLimiter(clock);
        var key = ForgotPasswordEmailLimiter.KeyFor("staff", "pat@example.com");
        var other = ForgotPasswordEmailLimiter.KeyFor("staff", "lee@example.com");

        for (var i = 0; i < ForgotPasswordEmailLimiter.PermitLimit; i++)
        {
            limiter.TryAcquire(key).Should().BeTrue("request {0} is within the budget", i + 1);
            clock.Advance(TimeSpan.FromMinutes(1));
        }

        limiter.TryAcquire(key).Should().BeFalse("the fourth request in 15 minutes sends nothing");
        limiter.TryAcquire(other).Should().BeTrue("another address has its own budget");

        clock.Advance(ForgotPasswordEmailLimiter.Window - TimeSpan.FromMinutes(3));
        limiter.TryAcquire(key).Should().BeTrue("the oldest request has left the 15-minute window");
        limiter.TryAcquire(key).Should().BeFalse("only one slot came free");
    }

    [Fact]
    public void AFullTable_RefusesNewKeys_UntilAThrottledSweepFreesTheStaleOnes()
    {
        var clock = new FakeTimeProvider(DateTimeOffset.Parse("2026-12-15T12:00:00Z", System.Globalization.CultureInfo.InvariantCulture));
        var limiter = new ForgotPasswordEmailLimiter(clock);
        for (var i = 0; i < ForgotPasswordEmailLimiter.MaxTrackedKeys; i++)
        {
            limiter.TryAcquire($"key-{i}").Should().BeTrue();
        }

        limiter.TryAcquire("late").Should().BeFalse("a full table admits no new key (fail closed: nothing is sent)");
        limiter.TryAcquire("key-0").Should().BeTrue("a key already held keeps its own budget");

        clock.Advance(ForgotPasswordEmailLimiter.Window);
        limiter.TryAcquire("late").Should().BeTrue(
            "once the window has passed, the next full-table sweep (throttled, not every call) frees the stale keys");
    }

    [Fact]
    public void LimiterKeys_AreScopedHashes_AndTheLogHandleIsShort_NeverTheAddress()
    {
        var staff = ForgotPasswordEmailLimiter.KeyFor("staff", "pat@example.com");
        var participant = ForgotPasswordEmailLimiter.KeyFor($"participant:{Guid.NewGuid():N}", "pat@example.com");

        staff.Should().HaveLength(64).And.MatchRegex("^[0-9A-F]+$").And.NotContain("pat");
        participant.Should().NotBe(staff, "the staff and each exercise's participant budget are separate");
        ForgotPasswordEmailLimiter.KeyFor("staff:acme", "pat@example.com").Should().NotBe(
            staff, "a request naming an org slug spends that slug's budget, not the no-slug one");
        ForgotPasswordEmailLimiter.LogHandle("pat@example.com").Should().HaveLength(12).And.NotContain("pat");
    }

    [Theory]
    [InlineData("", false, null, null)]
    [InlineData("not json", false, null, null)]
    [InlineData("{\"email\":", false, null, null)]
    [InlineData("[]", true, null, null)]
    [InlineData("5", true, null, null)]
    [InlineData("{\"email\":5,\"orgSlug\":true}", true, null, null)]
    [InlineData("{}", true, null, null)]
    [InlineData("{\"email\":\"pat@example.com\",\"orgSlug\":\"acme\"}", true, "pat@example.com", "acme")]
    public async Task TheBodyReader_AcceptsAnyWellFormedJson_AndRefusesOnlyAMissingOrNonJsonBody(
        string body, bool accepted, string? email, string? orgSlug)
    {
        var context = new DefaultHttpContext();
        context.Request.Body = new MemoryStream(Encoding.UTF8.GetBytes(body));

        var request = await ForgotPasswordRequest.ReadAsync(context.Request, default);

        if (!accepted)
        {
            request.Should().BeNull("only a missing or non-JSON body is the route's 400");
            return;
        }

        request.Should().NotBeNull("any well-formed JSON body is answered 202");
        request!.Email.Should().Be(email);
        request.OrgSlug.Should().Be(orgSlug);
        request.ToString().Should().NotContain("example.com", "the email never reaches a log through ToString");
    }

    [Fact]
    public void ACredentialMail_CarriesSeveralLabelledLinks_AndWithholdsThemAll()
    {
        var mail = new CredentialMail
        {
            Purpose = "reset",
            RecipientAddress = "pat@example.com",
            Link = "https://spa.test/staff/reset#token=one",
            Links = [new CredentialMailLink("Acme", "https://spa.test/staff/reset#token=one"), new CredentialMailLink("Beta", "https://spa.test/staff/reset#token=two")],
        };

        mail.Links.Should().HaveCount(2);
        mail.ToString().Should().NotContain("token").And.NotContain("example.com");
        mail.Links![1].ToString().Should().NotContain("token").And.NotContain("Beta");
    }

    [Fact]
    public async Task TheVerifiedHolderIssue_IsForAnAccount_WithAResetLifetimeAtMost()
    {
        await using var context = new PulseDbContext(
            new DbContextOptionsBuilder<PulseDbContext>().UseSqlServer("Server=model-only;Database=none;").Options);
        var service = new CredentialTokenService(context, TimeProvider.System);
        var now = DateTimeOffset.UtcNow;

        await FluentActions.Awaiting(() => service.StageIssueToVerifiedHolderAsync(
                CredentialSubject.ForPerson(Guid.NewGuid()), Guid.NewGuid(), now, TimeSpan.FromMinutes(15)))
            .Should().ThrowAsync<ArgumentException>("staff have no temporary password, so no person token is issued this way");
        await FluentActions.Awaiting(() => service.StageIssueToVerifiedHolderAsync(
                CredentialSubject.ForAccount(Guid.NewGuid()), Guid.NewGuid(), now, CredentialTokenService.ResetLifetime + TimeSpan.FromTicks(1)))
            .Should().ThrowAsync<ArgumentException>("never longer than a reset link");
        await FluentActions.Awaiting(() => service.StageIssueToVerifiedHolderAsync(
                CredentialSubject.ForAccount(Guid.NewGuid()), Guid.Empty, now, TimeSpan.FromMinutes(15)))
            .Should().ThrowAsync<ArgumentException>("a token always belongs to a resolved organization");
    }

    private static ForgotPasswordTiming Resolve(Dictionary<string, string?> settings)
    {
        var services = new ServiceCollection();
        services.AddSingleton<IConfiguration>(new ConfigurationBuilder().AddInMemoryCollection(settings).Build());
        services.AddOptions<ForgotPasswordTimingOptions>().BindConfiguration(ForgotPasswordTimingOptions.SectionName);
        services.AddSingleton(TimeProvider.System);
        services.AddSingleton<ForgotPasswordTiming>();
        return services.BuildServiceProvider().GetRequiredService<ForgotPasswordTiming>();
    }
}
