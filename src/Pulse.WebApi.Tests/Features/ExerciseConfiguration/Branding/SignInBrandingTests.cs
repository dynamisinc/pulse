namespace Pulse.WebApi.Tests.Features.ExerciseConfiguration.Branding;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseConfiguration;
using Pulse.WebApi.Features.ExerciseConfiguration.Branding;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Channels.Read;
using Pulse.WebApi.Tests.Features.Identity.Credentials;
using Pulse.WebApi.Tests.Features.Social;
using Xunit;

/// <summary>
/// The branding of the participant sign-in pages, over the real host: what a visitor may read before signing in, and which
/// images a planner may choose as the logo.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class SignInBrandingTests
{
    private static readonly Uri Branding = new(SignInBrandingEndpoints.Route, UriKind.Relative);
    private static readonly Uri Settings = new(ExerciseSettingsEndpoints.SettingsRoute, UriKind.Relative);

    private readonly MsSqlContainerFixture _fixture;
    private readonly ParticipantCredentialTestWorld _participants;
    private readonly CredentialTestWorld _staff;

    public SignInBrandingTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _participants = new ParticipantCredentialTestWorld(fixture);
        _staff = new CredentialTestWorld(fixture);
    }

    [RequiresDockerFact]
    public async Task AVisitor_ReadsTheBrandingOfThatAddressOnly_AndNothingElse()
    {
        var (branded, brandedHost) = await SeedExerciseAsync();
        var (_, plainHost) = await SeedExerciseAsync();
        var logo = await AddMediaAsync(branded);
        await AddMediaAsync(branded);
        await SetAsync(branded, exercise =>
        {
            exercise.Name = "Internal Scenario Title";
            exercise.BrandName = "Harbor City";
            exercise.BrandPrimary = "#123456";
            exercise.BrandAccent = "#abc";
            exercise.BrandSurface = "#ffeedd";
            exercise.BrandLogoMediaId = logo;
        });

        await using var factory = Factory();
        await using var app = WithSigner(factory, new PathMediaUrlSigner());

        // Exactly these fields: a new one is a decision about what strangers may read.
        using var client = ParticipantCredentialTestWorld.HostClient(app, brandedHost);
        using var response = await client.GetAsync(Branding);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Headers.CacheControl?.NoStore.Should().BeTrue();
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        body.EnumerateObject().Select(field => field.Name).Should().Equal("name", "logoUrl", "primary", "accent", "surface");
        body.GetProperty("name").GetString().Should().Be("Harbor City");
        body.GetProperty("logoUrl").GetString().Should().Contain(PathMediaUrlSigner.UrlFor(logo));
        body.GetProperty("primary").GetString().Should().Be("#123456");
        body.GetProperty("accent").GetString().Should().Be("#abc");
        body.GetProperty("surface").GetString().Should().Be("#ffeedd");
        body.GetRawText().Should().NotContain("Internal Scenario Title");

        using var plain = ParticipantCredentialTestWorld.HostClient(app, plainHost);
        (await plain.GetStringAsync(Branding)).Should().Be(
            """{"name":null,"logoUrl":null,"primary":null,"accent":null,"surface":null}""", "nothing is set there");

        using var unknown = ParticipantCredentialTestWorld.HostClient(app, $"unknown-{Guid.NewGuid():N}.example.com");
        using var missing = await unknown.GetAsync(Branding);
        missing.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await missing.Content.ReadAsStringAsync()).Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task ALogoIdOfAnotherExercise_IsNeverSigned_AndAStorageFaultCostsOnlyTheLogo()
    {
        var (exercise, host) = await SeedExerciseAsync();
        var (other, _) = await SeedExerciseAsync();
        var foreign = await AddMediaAsync(other);
        await SetAsync(exercise, row => (row.BrandName, row.BrandLogoMediaId) = ("Harbor City", foreign));

        await using var factory = Factory();
        await using (var app = WithSigner(factory, new PathMediaUrlSigner()))
        {
            await ExpectNoLogoAsync(app);
        }

        var own = await AddMediaAsync(exercise);
        await SetAsync(exercise, row => row.BrandLogoMediaId = own);
        await using (var app = WithSigner(factory, new ThrowingMediaUrlSigner(new MediaStoreUnavailableException("down"))))
        {
            await ExpectNoLogoAsync(app);
        }

        async Task ExpectNoLogoAsync(WebApplicationFactory<Program> app)
        {
            using var client = ParticipantCredentialTestWorld.HostClient(app, host);
            var body = await client.GetFromJsonAsync<JsonElement>(Branding);
            body.GetProperty("name").GetString().Should().Be("Harbor City");
            body.GetProperty("logoUrl").ValueKind.Should().Be(JsonValueKind.Null);
        }
    }

    [RequiresDockerFact]
    public async Task APlanner_ChoosesAnImageOfThisExercise_AndNothingElse()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (exercise, host) = await _participants.SeedExerciseAsync(org);
        var (other, _) = await _participants.SeedExerciseAsync(org);
        var logo = await AddMediaAsync(exercise);
        var video = await AddMediaAsync(exercise, MediaKinds.Video);
        var foreign = await AddMediaAsync(other);
        var (person, _) = await _staff.SeedPersonAsync(org);
        await _staff.SeedEnrollmentAsync(exercise, person, "planner");
        var (_, token, _) = await _staff.SeedStaffSessionAsync(person, exercise, "planner");

        await using var factory = Factory();
        await using var app = WithSigner(factory, new PathMediaUrlSigner());
        using var client = ParticipantCredentialTestWorld.HostClient(app, host, token);

        using (var saved = await PutAsync(logo.ToString()))
        {
            saved.StatusCode.Should().Be(HttpStatusCode.OK);
            var body = await saved.Content.ReadFromJsonAsync<JsonElement>();
            body.GetProperty("brandLogoMediaId").GetString().Should().Be(logo.ToString());
            body.GetProperty("brandLogoUrl").GetString().Should().Contain(PathMediaUrlSigner.UrlFor(logo));
        }

        foreach (var refused in new[] { foreign.ToString(), video.ToString(), Guid.NewGuid().ToString(), "not-an-id" })
        {
            using var response = await PutAsync(refused);
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
            (await response.Content.ReadAsStringAsync()).Should().Contain(ExerciseSettingsFieldRules.LogoNotUsableMessage);
            (await StoredLogoAsync()).Should().Be(logo, "a refused write changes nothing");
        }

        // The file is lost later: the rest of the settings can still be saved.
        await using (var db = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exercise }))
        {
            await db.MediaAssets.Where(asset => asset.Id == logo).ExecuteDeleteAsync();
        }

        using (var kept = await PutAsync(logo.ToString()))
        {
            kept.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using (var removed = await PutAsync(null))
        {
            removed.StatusCode.Should().Be(HttpStatusCode.OK);
            (await StoredLogoAsync()).Should().BeNull();
        }

        Task<HttpResponseMessage> PutAsync(string? id) =>
            client.PutAsJsonAsync(Settings, new { name = "Run", timeZone = "UTC", brandLogoMediaId = id });

        async Task<Guid?> StoredLogoAsync()
        {
            await using var db = _fixture.CreateContext();
            return (await db.Exercises.AsNoTracking().SingleAsync(e => e.Id == exercise)).BrandLogoMediaId;
        }
    }

    private async Task<(Guid Id, string Host)> SeedExerciseAsync()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        return await _participants.SeedExerciseAsync(org);
    }

    private CredentialProbeFactory Factory() =>
        ParticipantCredentialTestWorld.MailingFactory(_fixture.ConnectionString!, new RecordingPulseMailer());

    private static WebApplicationFactory<Program> WithSigner(CredentialProbeFactory factory, IMediaUrlSigner signer) =>
        factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services => services.AddSingleton(signer)));

    private async Task SetAsync(Guid exerciseId, Action<Exercise> change)
    {
        await using var db = _fixture.CreateContext();
        change(await db.Exercises.SingleAsync(e => e.Id == exerciseId));
        await db.SaveChangesAsync();
    }

    private async Task<Guid> AddMediaAsync(Guid exerciseId, string kind = MediaKinds.Image)
    {
        var id = Guid.NewGuid();
        await using var db = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseId });
        db.MediaAssets.Add(new MediaAsset
        {
            Id = id,
            ExerciseId = exerciseId,
            Kind = kind,
            ContentType = kind == MediaKinds.Video ? "video/mp4" : "image/png",
            BlobName = MediaBlobNames.Build(exerciseId, id, kind == MediaKinds.Video ? "mp4" : "png"),
            Bytes = 3,
            OriginalFileName = "sample.png",
            UploadedByHumanId = "staff",
            CreatedScenarioTime = DateTimeOffset.UtcNow,
            CreatedWallClock = DateTimeOffset.UtcNow,
        });
        await db.SaveChangesAsync();
        return id;
    }
}
