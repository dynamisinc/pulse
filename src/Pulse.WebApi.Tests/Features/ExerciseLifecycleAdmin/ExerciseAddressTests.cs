namespace Pulse.WebApi.Tests.Features.ExerciseLifecycleAdmin;

using System;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseLifecycleAdmin;
using Pulse.WebApi.Features.ExerciseResolution;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// #679, over the REAL pipeline and real SQL: with a base domain set, an exercise has a working address of its own the moment
/// it is created. The address resolves to it, its pages may call the API, and its join links use it. No deploy, no setting.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class ExerciseAddressTests
{
    private const string Base = "pulse.example.com";
    private const string Shared = "https://shared.example.org";

    private readonly MsSqlContainerFixture _fixture;

    public ExerciseAddressTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task Create_GivesTheExerciseAnAddress_ThatWorksAtOnceEverywhere()
    {
        await using var app = await StartAsync();
        var name = Unique("Harbor Flood");
        var slug = name.ToLowerInvariant().Replace(' ', '-');

        // Fill the held list of sites first: the new exercise must not have to wait for it to age out.
        (await PreflightAsync(app.Client, $"{slug}.{Base}")).Should().BeNull("no exercise has this address yet");

        var created = await CreateAsync(app.Client, new { name });

        created.GetProperty("hostname").GetString().Should().Be(slug, "the plain name is free, so it gets no random ending");
        created.GetProperty("siteUrl").GetString().Should().Be($"https://{slug}.{Base}");
        var id = created.GetProperty("exerciseId").GetGuid();

        using var context = new HttpRequestMessage(HttpMethod.Get, "/api/exercise-context");
        context.Headers.Add(RequestedSite.HeaderName, $"{slug}.{Base}");
        using var anonymous = app.Factory.CreateClient();
        using var scope = await anonymous.SendAsync(context);
        scope.StatusCode.Should().Be(HttpStatusCode.OK);
        (await scope.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("exerciseId").GetGuid().Should().Be(id);

        (await PreflightAsync(app.Client, $"{slug}.{Base}")).Should().Be($"https://{slug}.{Base}");

        app.Factory.Services.GetRequiredService<JoinUrlBuilder>().Build(id, "tok")
            .Should().Be($"https://{slug}.{Base}/join/tok");
    }

    [RequiresDockerFact]
    public async Task ANameThatGivesTheSameAddress_GetsItsOwnOne_WithARandomEnding()
    {
        await using var app = await StartAsync();
        var name = Unique("Twin");
        var first = (await CreateAsync(app.Client, new { name })).GetProperty("hostname").GetString();
        var second = (await CreateAsync(app.Client, new { name = name + "!" })).GetProperty("hostname").GetString();

        second.Should().MatchRegex($"^{first}-[0-9a-f]{{8}}$");
    }

    [RequiresDockerFact]
    public async Task AReservedName_AnotherDomain_OrALookalikeName_IsRefused_AndAFullAddressIsStoredAsItsName()
    {
        await using var app = await StartAsync();

        foreach (var refused in new[] { "api", "SSO", "certificate-check", "asuid", $"www.{Base}", "x.evil.example", $"a.b.{Base}", Base, "xn--pulse-abc" })
        {
            using var response = await app.Client.PostAsJsonAsync(
                ExerciseLifecycleAdminEndpoints.ExercisesRoute, new { name = "Refused", hostname = refused });
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest, "'{0}' must not become an exercise address", refused);
            (await response.Content.ReadAsStringAsync()).Should().Contain("hostname ");
        }

        var label = $"typed-{Guid.NewGuid():N}"[..20];
        var created = await CreateAsync(app.Client, new { name = "Typed", hostname = $"{label}.{Base}" });
        created.GetProperty("hostname").GetString().Should().Be(label);
    }

    [RequiresDockerFact]
    public async Task ANameThatIsReserved_StillCreates_WithARandomEnding()
    {
        await using var app = await StartAsync();

        (await CreateAsync(app.Client, new { name = "Staff" })).GetProperty("hostname").GetString()
            .Should().MatchRegex("^staff-[0-9a-f]{8}$");
        (await CreateAsync(app.Client, new { name = "日本" })).GetProperty("hostname").GetString()
            .Should().MatchRegex("^exercise-[0-9a-f]{8}$");
    }

    [RequiresDockerFact]
    public async Task AddressSettings_AreForOrgAdmins_AndTheListCarriesEachSite()
    {
        await using var app = await StartAsync();
        var created = await CreateAsync(app.Client, new { name = Unique("Listed") });

        var settings = await app.Client.GetFromJsonAsync<JsonElement>(ExerciseLifecycleAdminEndpoints.ExerciseAddressesRoute);
        settings.GetProperty("baseDomain").GetString().Should().Be(Base);

        var list = await app.Client.GetFromJsonAsync<JsonElement[]>(ExerciseLifecycleAdminEndpoints.ExercisesRoute);
        list.Should().Contain(row => row.GetProperty("siteUrl").GetString() == created.GetProperty("siteUrl").GetString());
        list.Should().Contain(row => row.GetProperty("siteUrl").ValueKind == JsonValueKind.Null, "the seeded exercise has no address");

        var planner = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.Planner);
        using var plannerClient = OrgAdminTestWorld.CreateClient(app.Factory, planner.Token);
        using var refused = await plannerClient.GetAsync(ExerciseLifecycleAdminEndpoints.ExerciseAddressesRoute);
        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [RequiresDockerFact]
    public async Task WithNoBaseDomain_NothingChanges()
    {
        await using var app = await StartAsync(baseDomain: "");
        var created = await CreateAsync(app.Client, new { name = Unique("Plain") });

        created.GetProperty("hostname").GetString().Should().MatchRegex("-[0-9a-f]{8}$");
        created.GetProperty("siteUrl").ValueKind.Should().Be(JsonValueKind.Null);
        app.Factory.Services.GetRequiredService<JoinUrlBuilder>()
            .Build(created.GetProperty("exerciseId").GetGuid(), "tok").Should().Be($"{Shared}/join/tok");
    }

    [RequiresDockerFact]
    public async Task JoinLinks_FollowTheList_ThenTheAddress_ThenTheSharedSite_AndNeverGuess()
    {
        var world = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.OrgAdmin);
        var key = Guid.NewGuid().ToString("N")[..12];
        var listed = await SeedAsync(world.OwnOrganizationId, $"listed-{key}");
        var full = await SeedAsync(world.OwnOrganizationId, $"full-{key}.{Base}");
        var elsewhere = await SeedAsync(world.OwnOrganizationId, $"api-{key}.azurewebsites.example");

        await using var factory = Factory(Base, $"{listed}=https://own.example.org");
        var urls = factory.Services.GetRequiredService<JoinUrlBuilder>();

        urls.Build(listed, "t").Should().Be("https://own.example.org/join/t");
        urls.BuildGroup(full, "t").Should().Be($"https://full-{key}.{Base}/join/guest/t");
        urls.Build(elsewhere, "t").Should().Be($"{Shared}/join/t", "the API's own host name is no site");
        urls.Build(Guid.NewGuid(), "t").Should().BeNull("an exercise that is not there has no link, not the shared site's");
        urls.IsAvailableFor(Guid.NewGuid()).Should().BeFalse();
    }

    [RequiresDockerFact]
    public async Task WhenTheSharedSiteIsAnotherExercises_AnExerciseWithNoAddress_HasNoLinks_NotDeadOnes()
    {
        var world = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.OrgAdmin);
        var key = Guid.NewGuid().ToString("N")[..12];
        var owner = await SeedAsync(world.OwnOrganizationId, $"demo-{key}.example.org");
        var other = await SeedAsync(world.OwnOrganizationId, $"other-{key}");

        await using var noAddresses = Factory("", shared: $"https://demo-{key}.example.org");
        var urls = noAddresses.Services.GetRequiredService<JoinUrlBuilder>();
        urls.Build(owner, "t").Should().Be($"https://demo-{key}.example.org/join/t");
        urls.IsAvailableFor(other).Should().BeFalse();

        await using var addresses = Factory(Base, shared: $"https://demo-{key}.example.org");
        addresses.Services.GetRequiredService<JoinUrlBuilder>().Build(other, "t")
            .Should().Be($"https://other-{key}.{Base}/join/t");
    }

    [RequiresDockerFact]
    public async Task TheSharedSitesOwner_IsFoundByItsBareName_AndAgainWhenTheSharedSiteChanges()
    {
        var world = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.OrgAdmin);
        var key = Guid.NewGuid().ToString("N")[..12];
        await SeedAsync(world.OwnOrganizationId, $"demo-{key}");
        var elsewhere = await SeedAsync(world.OwnOrganizationId, $"api-{key}.azurewebsites.example");

        await using var factory = Factory(Base);
        var urls = factory.Services.GetRequiredService<JoinUrlBuilder>();
        urls.Build(elsewhere, "t").Should().Be($"{Shared}/join/t");

        factory.Services.GetRequiredService<IConfiguration>()[JoinUrlBuilder.FrontendBaseUrlKey] = $"https://demo-{key}.{Base}";
        urls.Build(elsewhere, "t").Should().BeNull("the shared site is now the exercise stored under that bare name");
    }

    [RequiresDockerFact]
    public async Task CreatingAnExerciseAtTheSharedSite_StopsLinksToItForOthersAtOnce()
    {
        var world = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.OrgAdmin);
        var shared = $"shared-{Guid.NewGuid().ToString("N")[..12]}.example.org";
        var earlier = await SeedAsync(world.OwnOrganizationId, $"earlier-{Guid.NewGuid():N}");
        await using var factory = Factory("", shared: $"https://{shared}");
        using var client = OrgAdminTestWorld.CreateClient(factory, world.Token);
        var urls = factory.Services.GetRequiredService<JoinUrlBuilder>();
        urls.Build(earlier, "t").Should().Be($"https://{shared}/join/t");

        var owner = await CreateAsync(client, new { name = "Owner", hostname = shared });

        urls.Build(earlier, "t").Should().BeNull();
        urls.Build(owner.GetProperty("exerciseId").GetGuid(), "t").Should().Be($"https://{shared}/join/t");
    }

    private static string Unique(string name) => $"{name} {Guid.NewGuid().ToString("N")[..12]}";

    private static async Task<JsonElement> CreateAsync(HttpClient client, object body)
    {
        using var response = await client.PostAsJsonAsync(ExerciseLifecycleAdminEndpoints.ExercisesRoute, body);
        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync());
        return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("exercise");
    }

    /// <summary>The origin a browser at the site would be allowed, or <c>null</c>.</summary>
    private static async Task<string?> PreflightAsync(HttpClient client, string site)
    {
        using var request = new HttpRequestMessage(HttpMethod.Options, "/api/session");
        request.Headers.Add("Origin", $"https://{site}");
        request.Headers.Add("Access-Control-Request-Method", "GET");
        request.Headers.Add("Access-Control-Request-Headers", "authorization,x-pulse-site");
        using var response = await client.SendAsync(request);
        return response.Headers.TryGetValues("Access-Control-Allow-Origin", out var origin) ? string.Join(",", origin) : null;
    }

    private async Task<Guid> SeedAsync(Guid organizationId, string hostname)
    {
        var id = Guid.NewGuid();
        await using var db = _fixture.CreateContext();
        db.Exercises.Add(new Exercise
        {
            Id = id, OrganizationId = organizationId, Name = hostname, Hostname = hostname, TimeZone = "UTC", Status = "build",
        });
        await db.SaveChangesAsync(CancellationToken.None);
        return id;
    }

    private WebApplicationFactory<Program> Factory(string baseDomain, string sites = "", string shared = Shared) =>
        new OrgAdminProbeFactory(_fixture.ConnectionString!).WithWebHostBuilder(builder =>
        {
            builder.UseSetting(ExerciseBaseDomain.Key, baseDomain);
            builder.UseSetting(ExerciseSiteCorsPolicyProvider.AppOwnedKey, "true");
            builder.UseSetting(JoinUrlBuilder.FrontendBaseUrlKey, shared);
            builder.UseSetting(JoinUrlBuilder.ExerciseSitesKey, sites);
        });

    private async Task<App> StartAsync(string baseDomain = Base)
    {
        var world = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.OrgAdmin);
        var factory = Factory(baseDomain);
        return new App(factory, OrgAdminTestWorld.CreateClient(factory, world.Token));
    }

    private sealed record App(WebApplicationFactory<Program> Factory, HttpClient Client) : IAsyncDisposable
    {
        public async ValueTask DisposeAsync()
        {
            Client.Dispose();
            await Factory.DisposeAsync();
        }
    }
}
