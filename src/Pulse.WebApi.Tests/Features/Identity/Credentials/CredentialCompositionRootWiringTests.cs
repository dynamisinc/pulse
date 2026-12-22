namespace Pulse.WebApi.Tests.Features.Identity.Credentials;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Features.Identity;
using Pulse.WebApi.Features.Identity.Credentials;
using Pulse.WebApi.Features.Identity.Sessions;
using Xunit;

/// <summary>
/// identity-auth-roles/21 — composition-root guard (plain <see cref="FactAttribute"/>, no Docker): the REAL
/// <c>Program</c> maps both credential routes exactly once, the pre-auth route is allow-listed (and the admin route is
/// not), and every handler dependency resolves — with the no-op <see cref="NullPulseMailer"/> as the default mailer
/// (email is off; ACS is not deployed).
/// </summary>
public sealed class CredentialCompositionRootWiringTests
{
    [Fact]
    public void ProgramCs_MapsBothCredentialRoutes_ExactlyOnce_WithOnlyTheResetPreAuth()
    {
        using var factory = new WiringProbeFactory();
        var endpoints = factory.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>().ToList();

        RouteEndpoint Single(string route) => endpoints
            .Where(e => string.Equals(e.RoutePattern.RawText, route, StringComparison.OrdinalIgnoreCase)
                && (e.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods.Contains("POST") ?? false))
            .Should().ContainSingle("POST {0} must be wired into Program.cs exactly once via MapCredentialEndpoints()", route)
            .Which;

        PreAuthAllowlist.Contains(Single(CredentialEndpoints.ResetRoute)).Should().BeTrue(
            "the reset link is redeemed with no session");
        Single(CredentialEndpoints.ResetRoute).Metadata.GetMetadata<Microsoft.AspNetCore.RateLimiting.EnableRateLimitingAttribute>()
            ?.PolicyName.Should().Be(CredentialEndpoints.PasswordResetRateLimitPolicy, "the reset route has its own per-IP partition (S4)");
        PreAuthAllowlist.Contains(Single(CredentialEndpoints.AdminResetRoute)).Should().BeFalse(
            "the admin reset requires a live org-admin session");
    }

    [Fact]
    public void ProgramCs_CallsAddCredentials_SoEveryHandlerDependencyResolves_AndMailIsOffByDefault()
    {
        using var factory = new WiringProbeFactory();
        using var scope = factory.Services.CreateScope();
        var provider = scope.ServiceProvider;

        provider.GetService<CredentialTokenService>().Should().NotBeNull();
        provider.GetService<PasswordResetService>().Should().NotBeNull();
        provider.GetService<AdminPasswordResetService>().Should().NotBeNull();
        provider.GetRequiredService<IPulseMailer>().Should().BeOfType<NullPulseMailer>(
            "email is OFF until ACS is deployed: the default mailer sends nothing")
            .Which.IsConfigured.Should().BeFalse();
    }

    [Theory]
    [InlineData(CredentialEndpoints.ForgotRoute, CredentialEndpoints.ForgotPasswordRateLimitPolicy)]
    [InlineData(CredentialEndpoints.ParticipantForgotRoute, CredentialEndpoints.ParticipantForgotPasswordRateLimitPolicy)]
    public void ProgramCs_MapsEachForgotRoute_Once_PreAuth_BodyLimited_WithItsOwnRateLimiter(string route, string policy)
    {
        using var factory = new WiringProbeFactory();
        var endpoint = SinglePost(factory, route);

        PreAuthAllowlist.Contains(endpoint).Should().BeTrue("{0}: whoever forgot their password has no session", route);
        endpoint.Metadata.GetMetadata<IAllowAnonymous>().Should().NotBeNull();
        endpoint.Metadata.GetMetadata<Microsoft.AspNetCore.RateLimiting.EnableRateLimitingAttribute>()?.PolicyName
            .Should().Be(policy, "{0} has its own per-IP partition", route);
        endpoint.Metadata.GetMetadata<IRequestSizeLimitMetadata>()?.MaxRequestBodySize
            .Should().Be(LoginRequestLimits.MaxLoginRequestBodyBytes, "{0} carries the 16 KiB login body limit", route);
    }

    [Theory]
    [InlineData("/api/staff/roster/{id:guid}/password-reset")]
    [InlineData("/api/staff/roster/{id:guid}/temporary-password")]
    public void ProgramCs_MapsEachParticipantCredentialRoute_Once_AndNeverPreAuth(string route)
    {
        using var factory = new WiringProbeFactory();
        var endpoint = SinglePost(factory, route);

        PreAuthAllowlist.Contains(endpoint).Should().BeFalse("{0} is a planner's or controller's", route);
        endpoint.Metadata.GetMetadata<IAllowAnonymous>().Should().BeNull();
    }

    [Fact]
    public void ProgramCs_RegistersEveryNewCredentialService()
    {
        using var factory = new WiringProbeFactory();
        using var scope = factory.Services.CreateScope();
        var provider = scope.ServiceProvider;

        provider.GetService<StaffForgotPasswordService>().Should().NotBeNull();
        provider.GetService<ParticipantForgotPasswordService>().Should().NotBeNull();
        provider.GetService<ParticipantCredentialAdminService>().Should().NotBeNull();
        provider.GetRequiredService<ForgotPasswordEmailLimiter>().Should().BeSameAs(
            factory.Services.GetRequiredService<ForgotPasswordEmailLimiter>(), "the per-email budget is process-wide");
        provider.GetRequiredService<ForgotPasswordTiming>().Floor.Should().Be(TimeSpan.Zero, "test hosts run with the floor off");
    }

    [Theory]
    [InlineData(CredentialEndpoints.ForgotRoute, "{\"email\":\"someone@example.com\",\"orgSlug\":\"no-such-org\"}")]
    [InlineData(CredentialEndpoints.ForgotRoute, "{\"email\":12}")]
    [InlineData(CredentialEndpoints.ForgotRoute, "[]")]
    [InlineData(CredentialEndpoints.ParticipantForgotRoute, "{\"email\":\"someone@example.com\"}")]
    public async Task AForgotRoute_AnswersAnyJsonBody_202_Empty_NoStore_OnTheRealHost(string route, string json)
    {
        // Email is off on the real host (NullPulseMailer), so nothing is looked up or issued: the uniform answer only.
        using var factory = new WiringProbeFactory();
        using var client = factory.CreateClient();

        using var response = await client.PostAsync(
            new Uri(route, UriKind.Relative), new StringContent(json, Encoding.UTF8, "application/json"));

        response.StatusCode.Should().Be(HttpStatusCode.Accepted, "{0} always answers 202", route);
        (await response.Content.ReadAsByteArrayAsync()).Should().BeEmpty("the 202 has no body to differ by");
        response.Headers.CacheControl?.NoStore.Should().BeTrue();
        response.Headers.WwwAuthenticate.Should().BeEmpty("the pre-auth gate did not answer");
    }

    [Theory]
    [InlineData(CredentialEndpoints.ForgotRoute, "")]
    [InlineData(CredentialEndpoints.ForgotRoute, "email=someone@example.com")]
    [InlineData(CredentialEndpoints.ParticipantForgotRoute, "")]
    public async Task AForgotRoute_RefusesOnlyAMissingOrNonJsonBody_400(string route, string body)
    {
        using var factory = new WiringProbeFactory();
        using var client = factory.CreateClient();

        using var response = await client.PostAsync(
            new Uri(route, UriKind.Relative), new StringContent(body, Encoding.UTF8, "application/json"));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        response.Headers.CacheControl?.NoStore.Should().BeTrue("no-store is on every answer");
    }

    [Theory]
    [InlineData("password-reset")]
    [InlineData("temporary-password")]
    public async Task AnAnonymousParticipantCredentialCall_IsTheGates401(string action)
    {
        using var factory = new WiringProbeFactory();
        using var client = factory.CreateClient();

        using var response = await client.PostAsync(new Uri($"/api/staff/roster/{Guid.NewGuid()}/{action}", UriKind.Relative), content: null);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        response.Headers.WwwAuthenticate.Should().NotBeEmpty("the default-deny gate answers before any handler");
    }

    private static RouteEndpoint SinglePost(WiringProbeFactory factory, string route) =>
        factory.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>()
            .Where(e => string.Equals(e.RoutePattern.RawText, route, StringComparison.OrdinalIgnoreCase)
                && (e.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods.Contains("POST") ?? false))
            .Should().ContainSingle("POST {0} must be wired into Program.cs exactly once", route)
            .Which;

    /// <summary>The real host with a dummy, never-connecting connection string, so it merely BUILDS.</summary>
    private sealed class WiringProbeFactory : WebApplicationFactory<Program>
    {
        private const string ConnectionStringEnvVar = "ConnectionStrings__DefaultConnection";
        private const string DummyConnectionString = "Server=nonexistent;Database=pulse;Trusted_Connection=False;Connect Timeout=1;";

        public WiringProbeFactory() => Environment.SetEnvironmentVariable(ConnectionStringEnvVar, DummyConnectionString);

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            Environment.SetEnvironmentVariable(ConnectionStringEnvVar, null);
        }
    }

    [Fact]
    public void IsStaleFor_RefusesOnlyATokenCreatedStrictlyBeforeThePasswordChange()
    {
        var at = new DateTimeOffset(2026, 10, 19, 12, 0, 0, TimeSpan.Zero);
        var token = new Pulse.WebApi.Data.Entities.CredentialToken { TokenHash = "h", Purpose = "reset", CreatedAt = at };

        CredentialTokenService.IsStaleFor(token, at.AddTicks(-1)).Should().BeFalse("a token issued after the change is fresh");
        CredentialTokenService.IsStaleFor(token, at.AddTicks(1)).Should().BeTrue("a token issued before the change is stale");
        CredentialTokenService.IsStaleFor(token, null).Should().BeFalse("no password change yet");
    }

    [Fact]
    public void IsStaleFor_TheTie_IsFresh_SoATokenIssuedInTheSameUnitOfWorkAsAPasswordChangeSurvivesIt()
    {
        // #575b: one operation takes ONE wall-clock read, so an invite staged in the same unit of work as a password change
        // carries exactly PasswordChangedAt. Counting that tie as stale would kill the invite the moment it was issued.
        var now = new DateTimeOffset(2026, 11, 6, 12, 0, 0, TimeSpan.Zero);
        var invite = new Pulse.WebApi.Data.Entities.CredentialToken
        {
            TokenHash = "h",
            Purpose = Pulse.WebApi.Data.Entities.CredentialTokenPurposes.Invite,
            CreatedAt = now,
        };

        CredentialTokenService.IsStaleFor(invite, passwordChangedAt: now).Should().BeFalse(
            "CreatedAt == PasswordChangedAt is the same instant, not an older credential");
    }
}
