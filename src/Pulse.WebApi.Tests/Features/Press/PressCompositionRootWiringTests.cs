namespace Pulse.WebApi.Tests.Features.Press;

using System;
using System.Collections.Generic;
using System.Linq;
using FluentAssertions;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Media.Documents;
using Pulse.WebApi.Features.Press;
using Pulse.WebApi.Features.Press.Approval;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Evaluation;
using Pulse.WebApi.Features.Press.Kind;
using Pulse.WebApi.Features.Press.Outlets;
using Pulse.WebApi.Features.Press.Publishing;

/// <summary>
/// Composition-root guard for the press room (FC-9.10; plain facts, no Docker): boots the REAL <c>Program</c> host and
/// proves <c>AddPress()</c> is wired: the <c>release</c> descriptor is registered with the funnel (once, scoped), and the
/// PC-4 seam defaults and the provisioner resolve from a request scope. Later press backend stories (02, 04, 05, 06, 12)
/// extend this file as they fill <c>AddPress()</c>.
/// </summary>
public sealed class PressCompositionRootWiringTests
{
    [Fact]
    public void ProgramCs_RegistersTheReleaseKind_AndResolvesTheSeamDefaults()
    {
        using var factory = new WiringProbeFactory();
        using var scope = factory.Services.CreateScope();
        ((ExerciseContext)scope.ServiceProvider.GetRequiredService<IExerciseContext>()).CurrentExerciseId = Guid.NewGuid();

        var descriptors = scope.ServiceProvider.GetServices<IContentKindDescriptor>().ToList();
        descriptors.Where(d => d.Kind == ChannelVocabulary.KindRelease).Should().ContainSingle()
            .Which.Should().BeOfType<ReleaseKindDescriptor>();
        descriptors.GroupBy(d => d.Kind).Should().OnlyContain(g => g.Count() == 1, "a kind is registered once");

        // Story 06: the real approval gate replaces story 01's pass-through.
        scope.ServiceProvider.GetRequiredService<IReleaseApprovalGate>().Should().BeOfType<ReleaseApprovalGate>();
        scope.ServiceProvider.GetRequiredService<IReleaseReactionHook>().Should().BeOfType<NoOpReleaseReactionHook>();
        scope.ServiceProvider.GetRequiredService<IOrgNewsroomProvisioner>().Should().BeOfType<OrgNewsroomProvisioner>();

        // Story 04: the author service resolves, and the document gate is press's (not story 02's default deny).
        scope.ServiceProvider.GetRequiredService<IReleaseOrgResolver>().Should().BeOfType<ReleaseOrgResolver>();
        scope.ServiceProvider.GetRequiredService<ReleaseAuthorService>().Should().NotBeNull();
        scope.ServiceProvider.GetRequiredService<IDocumentUploadAuthorizer>().Should().BeOfType<PressDocumentUploadAuthorizer>(
            "AddPress() replaces the default deny, whatever order the slices register in");

        // Story 05: the publish service resolves (with F06's link-card projector); story 06 implements the seams it calls.
        scope.ServiceProvider.GetRequiredService<ReleasePublishService>().Should().NotBeNull();
        scope.ServiceProvider.GetRequiredService<IPressApprovalSettings>().Should().BeOfType<PressApprovalSettingsService>();
        scope.ServiceProvider.GetRequiredService<IApprovalNotifier>().Should().BeOfType<WireApprovalNotifier>();
        scope.ServiceProvider.GetRequiredService<IPressAuditTrail>().Should().BeOfType<PressAuditTrail>();

        // Story 06: the approval service, the approval-state read, the publish-time gate (F05's runner hits it) and the
        // after-commit bypass observer, each exactly once.
        scope.ServiceProvider.GetRequiredService<PressApprovalService>().Should().NotBeNull();
        scope.ServiceProvider.GetRequiredService<IReleaseApprovalStates>().Should().BeOfType<PressReleaseTrail>();
        scope.ServiceProvider.GetServices<IContentPublishGate>().OfType<ReleaseApprovalPublishGate>().Should().ContainSingle();
        scope.ServiceProvider.GetServices<IContentPublishedObserver>().OfType<ReleaseApprovalBypassObserver>().Should().ContainSingle();
    }

    [Fact]
    public void ProgramCs_MapsThePressRoutes_Once()
    {
        using var factory = new WiringProbeFactory();

        var routes = factory.Services.GetRequiredService<EndpointDataSource>().Endpoints
            .OfType<RouteEndpoint>()
            .Where(e => e.RoutePattern.RawText?.StartsWith("/api/press", StringComparison.Ordinal) == true)
            .SelectMany(e => (e.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods ?? []).Select(m => $"{m} {e.RoutePattern.RawText}"))
            .ToList();

        routes.Should().BeEquivalentTo(
            [
                "GET /api/press/orgs",
                "GET /api/press/releases",
                "POST /api/press/releases",
                "GET /api/press/releases/{id:guid}",
                "PUT /api/press/releases/{id:guid}",
                "DELETE /api/press/releases/{id:guid}",
                "POST /api/press/documents",
                "POST /api/press/releases/{id:guid}/publish",
                "POST /api/press/releases/{id:guid}/schedule",
                "POST /api/press/releases/{id:guid}/unschedule",
                "POST /api/press/releases/{id:guid}/revise",
                "POST /api/press/releases/{id:guid}/crosspost-preview",
                "GET /api/press/approvals",
                "GET /api/press/approvals/{releaseId:guid}",
                "POST /api/press/approvals/{releaseId:guid}/approve",
                "POST /api/press/approvals/{releaseId:guid}/return",
                "GET /api/press/releases/{id:guid}/audit",
                "GET /api/press/settings",
                "PUT /api/press/settings",
                "GET /api/press/staff/releases/{id:guid}/audit",
                "GET /api/press/releases/{id:guid}/revisions/{number:int}",
                "GET /api/press/evaluation/releases",
                "GET /api/press/evaluation/releases/{id:guid}",
                "GET /api/press/evaluation/releases/{id:guid}/revisions/{number}",
                "GET /api/press/disclosure",
            ],
            "stories 04, 05, 06, 11 and 12's routes are mapped exactly once, and there is no participant retract route (Q6)");
    }

    [Fact]
    public void ProgramCs_WiresStory12_TheObserverTheAuditSeamTheDisclosureAndTheReadModel()
    {
        using var factory = new WiringProbeFactory();
        using var scope = factory.Services.CreateScope();
        ((ExerciseContext)scope.ServiceProvider.GetRequiredService<IExerciseContext>()).CurrentExerciseId = Guid.NewGuid();

        scope.ServiceProvider.GetServices<IContentPublishedObserver>().OfType<PressReleaseObserver>()
            .Should().ContainSingle("the reaction observer is registered with the funnel once (PRS-022)");
        scope.ServiceProvider.GetServices<IReleaseReactionHook>().Should().ContainSingle()
            .Which.Should().BeOfType<NoOpReleaseReactionHook>("E8 is not a prerequisite: the no-op default is the only hook");
        scope.ServiceProvider.GetRequiredService<IReleaseAuditReader>().Should().BeOfType<TelemetryReleaseAuditReader>(
            "the embargo and approval trail is read from the PC-5 events in the telemetry store");
        scope.ServiceProvider.GetRequiredService<IPressDisclosureSource>().Should().BeOfType<WireRoomPressDisclosureSource>();
        scope.ServiceProvider.GetRequiredService<ReleaseEvaluationService>().Should().NotBeNull();
    }

    [Fact]
    public void ProgramCs_TheRevisionRead_IsAnAuthorRead_WithNoRateLimit()
    {
        // Story 11: an author read like GET /api/press/releases/{id}: open in a paused world and, like the other author GETs, no
        // rate limit, so browsing earlier versions can never spend the autosave's press-write budget (or press-confirm's).
        using var factory = new WiringProbeFactory();

        var endpoint = factory.Services.GetRequiredService<EndpointDataSource>().Endpoints
            .OfType<RouteEndpoint>()
            .Should().ContainSingle(e => e.RoutePattern.RawText == PressEndpoints.RevisionRoute).Subject;

        endpoint.Metadata.GetMetadata<IHttpMethodMetadata>()!.HttpMethods.Should().Equal("GET");
        endpoint.Metadata.GetMetadata<Microsoft.AspNetCore.RateLimiting.EnableRateLimitingAttribute>()
            .Should().BeNull("the author GETs carry no rate limit");
        var authorView = factory.Services.GetRequiredService<EndpointDataSource>().Endpoints
            .OfType<RouteEndpoint>()
            .Single(e => e.RoutePattern.RawText == PressEndpoints.ReleaseRoute
                && e.Metadata.GetMetadata<IHttpMethodMetadata>()!.HttpMethods.Contains("GET"));
        authorView.Metadata.GetMetadata<Microsoft.AspNetCore.RateLimiting.EnableRateLimitingAttribute>()
            .Should().BeNull("the control: the author view it matches has none either");
        endpoint.Metadata.GetMetadata<Pulse.WebApi.Features.Identity.SharedAccess.ParticipantWritePauseMetadata>()
            .Should().BeNull("a read stays open in a paused world, like the author view");
    }

    [Fact]
    public void ProgramCs_TheConfirmVerbs_HaveTheirOwnRateLimit_SeparateFromTheAutosave()
    {
        // Story 05 cold review S-3: autosave and live-preview traffic on press-write can never 429 a publish.
        using var factory = new WiringProbeFactory();

        var policies = factory.Services.GetRequiredService<EndpointDataSource>().Endpoints
            .OfType<RouteEndpoint>()
            .Where(e => e.RoutePattern.RawText?.StartsWith(PressEndpoints.ReleasesRoute, StringComparison.Ordinal) == true)
            .SelectMany(e => (e.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods ?? []).Select(m => (
                Route: $"{m} {e.RoutePattern.RawText}",
                Policy: e.Metadata.GetMetadata<Microsoft.AspNetCore.RateLimiting.EnableRateLimitingAttribute>()?.PolicyName)))
            .Where(r => !r.Route.StartsWith("GET ", StringComparison.Ordinal))
            .ToDictionary(r => r.Route, r => r.Policy);

        policies.Should().BeEquivalentTo(new Dictionary<string, string?>
        {
            ["POST /api/press/releases"] = PressWriteRateLimiterPolicy.PolicyName,
            ["PUT /api/press/releases/{id:guid}"] = PressWriteRateLimiterPolicy.PolicyName,
            ["DELETE /api/press/releases/{id:guid}"] = PressWriteRateLimiterPolicy.PolicyName,
            ["POST /api/press/releases/{id:guid}/publish"] = PressConfirmRateLimiterPolicy.PolicyName,
            ["POST /api/press/releases/{id:guid}/schedule"] = PressConfirmRateLimiterPolicy.PolicyName,
            ["POST /api/press/releases/{id:guid}/unschedule"] = PressConfirmRateLimiterPolicy.PolicyName,
            ["POST /api/press/releases/{id:guid}/revise"] = PressConfirmRateLimiterPolicy.PolicyName,
            ["POST /api/press/releases/{id:guid}/crosspost-preview"] = PressWriteRateLimiterPolicy.PolicyName,
        });
        PressConfirmRateLimiterPolicy.PolicyName.Should().NotBe(PressWriteRateLimiterPolicy.PolicyName);

        // Both policies are registered by name (AddPolicy<TKey, TPolicy> keeps them in the options' unactivated map until
        // the middleware activates them); a missing one would throw on the first request instead.
        // This reads ASP.NET Core internals on purpose (there is no public registry); if they are renamed, nothing is found
        // and the assertion fails, never passes vacuously.
        var options = factory.Services.GetRequiredService<Microsoft.Extensions.Options.IOptions<Microsoft.AspNetCore.RateLimiting.RateLimiterOptions>>().Value;
        var registered = new[] { "PolicyMap", "UnactivatedPolicyMap" }
            .Select(name => typeof(Microsoft.AspNetCore.RateLimiting.RateLimiterOptions)
                .GetProperty(name, System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)?.GetValue(options))
            .OfType<System.Collections.IDictionary>()
            .SelectMany(map => map.Keys.Cast<string>())
            .ToList();
        registered.Should().Contain([PressWriteRateLimiterPolicy.PolicyName, PressConfirmRateLimiterPolicy.PolicyName]);
    }

    [Fact]
    public void PressConfirmRateLimiterPolicy_AdmitsASmallBurstPerAccount_ThenRefuses()
    {
        var policy = new PressConfirmRateLimiterPolicy();
        var author = Context("participant", Guid.NewGuid().ToString());
        var sameAccountNewSession = Context("participant", SessionPrincipal.Read(author.User)!.PrincipalId);
        var orgMate = Context("participant", Guid.NewGuid().ToString());

        // One bucket per account: a second session of the same account shares it, another account has its own.
        policy.GetPartition(sameAccountNewSession).PartitionKey.Should().Be(policy.GetPartition(author).PartitionKey);
        policy.GetPartition(orgMate).PartitionKey.Should().NotBe(policy.GetPartition(author).PartitionKey);

        var partition = policy.GetPartition(author);
        using var limiter = partition.Factory(partition.PartitionKey);
        var leases = Enumerable.Range(0, PressConfirmRateLimiterPolicy.TokenLimit).Select(_ => limiter.AttemptAcquire()).ToList();

        leases.Should().OnlyContain(lease => lease.IsAcquired, "a human confirming a few releases back to back is admitted");
        limiter.AttemptAcquire().IsAcquired.Should().BeFalse("then the bucket is empty");
        policy.OnRejected.Should().NotBeNull("a rejection is the press 429 with Retry-After");
        leases.ForEach(lease => lease.Dispose());
    }

    private static Microsoft.AspNetCore.Http.DefaultHttpContext Context(string kind, string principalId) => new()
    {
        User = SessionPrincipal.Create(new AuthenticatedSession
        {
            SessionId = Guid.NewGuid(),
            ExerciseId = Guid.NewGuid(),
            Kind = kind,
            PrincipalId = principalId,
            ActingHumanId = $"human-{Guid.NewGuid():N}",
        }),
    };

    [Fact]
    public void ProgramCs_TheJsonReleaseWrites_CarryTheReleaseBodyLimit()
    {
        using var factory = new WiringProbeFactory();

        var writes = factory.Services.GetRequiredService<EndpointDataSource>().Endpoints
            .OfType<RouteEndpoint>()
            .Where(e => e.RoutePattern.RawText is PressEndpoints.ReleasesRoute or PressEndpoints.ReleaseRoute or PressEndpoints.ReviseRoute)
            .Where(e => e.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods.Any(m => m is "POST" or "PUT") == true)
            .ToList();

        // Create, autosave and story 05's revise (which carries the composer's full fields, Gate-1 W-3).
        writes.Select(e => e.RoutePattern.RawText).Should().BeEquivalentTo(
            [PressEndpoints.ReleasesRoute, PressEndpoints.ReleaseRoute, PressEndpoints.ReviseRoute]);
        writes.Should().AllSatisfy(e => e.Metadata.GetMetadata<Microsoft.AspNetCore.Http.Metadata.IRequestSizeLimitMetadata>()!
            .MaxRequestBodySize.Should().Be(PressEndpoints.MaxReleaseRequestBodyBytes, "Kestrel answers 413 above it (NFR-009)"));
        PressEndpoints.MaxReleaseRequestBodyBytes.Should().BeGreaterThan(
            (long)ContentPublishService.MaxRawBodyLength * 3, "a legal body at the funnel's character cap always fits");
    }

    [Fact]
    public void AddPress_IsIdempotent_AndLetsALaterStoryReplaceTheGate()
    {
        var services = new ServiceCollection();
        services.AddScoped<IReleaseApprovalGate, HoldEverythingGate>();

        services.AddPress().AddPress().Should().BeSameAs(services);

        services.Where(d => d.ServiceType == typeof(IContentKindDescriptor)).Select(d => d.ImplementationType)
            .Should().Equal(typeof(ReleaseKindDescriptor));
        services.Where(d => d.ServiceType == typeof(IReleaseApprovalGate)).Select(d => d.ImplementationType)
            .Should().Equal([typeof(HoldEverythingGate)], "a gate registered first wins (TryAdd)");
        services.Count(d => d.ServiceType == typeof(IOrgNewsroomProvisioner)).Should().Be(1);

        // Press-owned registrations only: AddPress() also TryAdds shared dependencies (the clock, the write gate, the
        // rate limiter's options), which other slices own and may register with other lifetimes.
        Type[] pressOwned =
        [
            typeof(IReleaseApprovalGate), typeof(IReleaseReactionHook), typeof(IOrgNewsroomProvisioner),
            typeof(IReleaseOrgResolver), typeof(ReleaseAuthorService), typeof(IDocumentUploadAuthorizer),
            typeof(ReleasePublishService), typeof(IPressApprovalSettings), typeof(IApprovalNotifier), typeof(IPressAuditTrail),
            typeof(IReleaseAuditReader), typeof(IPressDisclosureSource), typeof(ReleaseEvaluationService),
            typeof(IReleaseApprovalStates), typeof(PressApprovalService), typeof(PressApprovalSettingsService),
            typeof(PressReleaseTrail), typeof(PressApproverDirectory), typeof(PressApprovalPublishLedger), typeof(PressApprovalClock),
        ];
        foreach (var type in pressOwned)
        {
            services.Where(d => d.ServiceType == type).Should().ContainSingle($"{type.Name} is registered once")
                .Which.Lifetime.Should().Be(ServiceLifetime.Scoped);
        }

        services.Single(d => d.ServiceType == typeof(IDocumentUploadAuthorizer)).ImplementationType
            .Should().Be<PressDocumentUploadAuthorizer>();

        // Story 12: the reaction observer joins the funnel's observers once, however often AddPress() runs.
        services.Where(d => d.ServiceType == typeof(IContentPublishedObserver) && d.ImplementationType == typeof(PressReleaseObserver))
            .Should().ContainSingle();

        // Story 06: the publish gate and the bypass observer are enumerable registrations, added once however often.
        services.Where(d => d.ServiceType == typeof(IContentPublishGate) && d.ImplementationType == typeof(ReleaseApprovalPublishGate))
            .Should().ContainSingle();
        services.Where(d => d.ServiceType == typeof(IContentPublishedObserver) && d.ImplementationType == typeof(ReleaseApprovalBypassObserver))
            .Should().ContainSingle();
    }

    [Fact]
    public void ProgramCs_TheApprovalRoutes_CarryTheirGates()
    {
        // Story 06: approve/return are confirm verbs on the participant write group; the staff routes are staff-filtered and
        // never channel-gated.
        using var factory = new WiringProbeFactory();

        var endpoints = factory.Services.GetRequiredService<EndpointDataSource>().Endpoints
            .OfType<RouteEndpoint>()
            .Where(e => e.RoutePattern.RawText?.StartsWith("/api/press", StringComparison.Ordinal) == true)
            .ToList();
        RouteEndpoint Find(string method, string route) => endpoints.Single(e => e.RoutePattern.RawText == route
            && e.Metadata.GetMetadata<IHttpMethodMetadata>()!.HttpMethods.Contains(method));
        string? Policy(RouteEndpoint e) =>
            e.Metadata.GetMetadata<Microsoft.AspNetCore.RateLimiting.EnableRateLimitingAttribute>()?.PolicyName;

        Policy(Find("POST", PressApprovalEndpoints.ApproveRoute)).Should().Be(PressConfirmRateLimiterPolicy.PolicyName);
        Policy(Find("POST", PressApprovalEndpoints.ReturnRoute)).Should().Be(PressConfirmRateLimiterPolicy.PolicyName);
        Policy(Find("PUT", PressApprovalEndpoints.SettingsRoute)).Should().BeNull("a staff route is not a participant bucket");
    }

    [Fact]
    public async System.Threading.Tasks.Task ThePassThroughGate_PassesEveryRelease()
    {
        var item = Pulse.WebApi.Tests.Data.ChannelRows.ContentItem(Guid.NewGuid(), Guid.NewGuid());

        var decision = await new PassThroughReleaseApprovalGate().EvaluateAsync(item, "human-1");

        decision.Should().BeSameAs(ReleaseApprovalDecision.Pass);
        decision.IsHeld.Should().BeFalse();
        ReleaseApprovalDecision.Hold(Guid.NewGuid()).IsHeld.Should().BeTrue();
        var act = () => ReleaseApprovalDecision.Hold(Guid.Empty);
        act.Should().Throw<ArgumentException>();
    }

    private sealed class HoldEverythingGate : IReleaseApprovalGate
    {
        public System.Threading.Tasks.Task<ReleaseApprovalDecision> EvaluateAsync(
            Pulse.WebApi.Data.Entities.ContentItem release, string humanId, System.Threading.CancellationToken cancellationToken = default) =>
            System.Threading.Tasks.Task.FromResult(ReleaseApprovalDecision.Hold(Guid.NewGuid()));
    }

    /// <summary>Boots the real <c>Program</c> host with a dummy, never-connecting connection string. Overrides nothing else.</summary>
    private sealed class WiringProbeFactory : WebApplicationFactory<Program>
    {
        private const string ConnectionStringEnvVar = "ConnectionStrings__DefaultConnection";
        private const string DummyConnectionString =
            "Server=nonexistent;Database=pulse;Trusted_Connection=False;Connect Timeout=1;";

        private readonly string? _previous;

        public WiringProbeFactory()
        {
            _previous = Environment.GetEnvironmentVariable(ConnectionStringEnvVar);
            Environment.SetEnvironmentVariable(ConnectionStringEnvVar, DummyConnectionString);
        }

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            Environment.SetEnvironmentVariable(ConnectionStringEnvVar, _previous);
        }
    }
}
