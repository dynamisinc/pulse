namespace Pulse.WebApi.Tests.Features.Social.AvatarLibrary;

using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Features.Social.AvatarLibrary;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Social;
using Pulse.WebApi.Tests.Features.Social.PersonaLibrary;
using Pulse.WebApi.Tests.Helpers;

/// <summary>
/// The REAL <c>Program</c> host for the avatar-library suites (persona-management 05, #57): real identity, gates, scoping
/// and database, with the storage edge replaced. The media store is an in-memory <see cref="InMemoryMediaStore"/> (it also
/// reads blobs back), the exercise signer is the shared <see cref="FakeMediaUrlSigner"/> (throws on a scope mismatch), the
/// organization signer is <see cref="FakeOrganizationMediaUrlSigner"/> (runs the real org guard), and the library is a
/// catalog over a temp folder seeded with three images.
/// </summary>
public sealed class AvatarLibraryWebApplicationFactory : WebApplicationFactory<Program>
{
    private const string ConnectionStringEnvVar = "ConnectionStrings__DefaultConnection";

    /// <summary>The library's citizen portrait (PNG).</summary>
    public const string CitizenId = "citizen/test-portrait";

    /// <summary>The library's agency mark (JPEG).</summary>
    public const string AgencyId = "agency/test-mark";

    /// <summary>Points the host at the shared database and builds the temp library.</summary>
    /// <param name="connectionString">The fixture's migrated database.</param>
    public AvatarLibraryWebApplicationFactory(string connectionString)
    {
        Environment.SetEnvironmentVariable(ConnectionStringEnvVar, connectionString);

        LibraryRoot = Path.Combine(Path.GetTempPath(), "pulse-avatar-host-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path.Combine(LibraryRoot, "citizen"));
        Directory.CreateDirectory(Path.Combine(LibraryRoot, "agency"));
        File.WriteAllBytes(Path.Combine(LibraryRoot, "citizen", "test-portrait.png"), PortraitBytes);
        File.WriteAllBytes(Path.Combine(LibraryRoot, "agency", "test-mark.jpg"), MarkBytes);
    }

    /// <summary>The portrait's bytes.</summary>
    public static byte[] PortraitBytes { get; } = AvatarImageBytes.Png(300);

    /// <summary>The mark's bytes.</summary>
    public static byte[] MarkBytes { get; } = AvatarImageBytes.Jpeg(200);

    /// <summary>The temp library folder.</summary>
    public string LibraryRoot { get; }

    /// <summary>The in-memory media store (blobs by name).</summary>
    public InMemoryMediaStore Store { get; } = new();

    /// <summary>The exercise signer's call log.</summary>
    public SignerProbe Signer { get; } = new();

    /// <summary>Set <see cref="SignerFault.Fault"/> to make the organization signer throw (a SAS outage).</summary>
    public SignerFault OrganizationSignerFault { get; } = new();

    /// <summary>Every log entry the host has written.</summary>
    public CapturingLoggerProvider Logs { get; } = new();

    /// <summary>A client on <paramref name="host"/> presenting <paramref name="token"/> (or none).</summary>
    /// <param name="host">The request host (drives exercise resolution).</param>
    /// <param name="token">The raw bearer token, or <c>null</c>.</param>
    /// <returns>The client.</returns>
    public HttpClient ClientFor(string host, string? token)
    {
        var client = CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri($"http://{host}/") });
        if (token is not null)
        {
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        }

        return client;
    }

    /// <inheritdoc />
    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        ArgumentNullException.ThrowIfNull(builder);

        builder.ConfigureLogging(logging => logging.AddProvider(Logs));
        builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<AvatarLibraryCatalog>();
            services.AddSingleton(AvatarLibraryCatalog.Load(
                LibraryRoot, MediaUploadOptions.DefaultImageMaxBytes, NullLogger<AvatarLibraryCatalog>.Instance));

            services.RemoveAll<IMediaStore>();
            services.AddSingleton<IMediaStore>(Store);
            services.RemoveAll<IMediaBlobReader>();
            services.AddSingleton<IMediaBlobReader>(Store);

            services.RemoveAll<IMediaUrlSigner>();
            services.AddScoped<IMediaUrlSigner>(sp => new FakeMediaUrlSigner(sp.GetRequiredService<IExerciseContext>(), Signer));
            services.RemoveAll<IOrganizationMediaUrlSigner>();
            services.AddScoped<IOrganizationMediaUrlSigner>(sp =>
                new FakeOrganizationMediaUrlSigner(sp.GetRequiredService<IOrganizationContext>(), OrganizationSignerFault));
        });
    }

    /// <inheritdoc />
    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        Environment.SetEnvironmentVariable(ConnectionStringEnvVar, null);
        if (Directory.Exists(LibraryRoot))
        {
            Directory.Delete(LibraryRoot, recursive: true);
        }
    }
}

/// <summary>An in-memory <see cref="IMediaStore"/> that also reads blobs back and enforces the ceiling while streaming.</summary>
public sealed class InMemoryMediaStore : IMediaStore, IMediaBlobReader, IExerciseMediaEraser
{
    /// <summary>The stored blobs.</summary>
    public ConcurrentDictionary<string, (string ContentType, byte[] Bytes)> Blobs { get; } = new(StringComparer.Ordinal);

    /// <summary>When set, every read throws it (a Blob outage).</summary>
    public Exception? ReadFault { get; set; }

    /// <summary>When set, every save throws it (a Blob outage).</summary>
    public Exception? SaveFault { get; set; }

    /// <inheritdoc />
    public bool IsConfigured => true;

    /// <inheritdoc />
    public async Task<long> SaveAsync(string blobName, string contentType, Stream content, long maxBytes, CancellationToken cancellationToken)
    {
        if (SaveFault is not null)
        {
            throw SaveFault;
        }

        if (!MediaBlobNames.IsStorable(blobName))
        {
            throw new ArgumentException("Not a media blob name.", nameof(blobName));
        }

        using var buffer = new MemoryStream();
        var chunk = new byte[8192];
        int read;
        while ((read = await content.ReadAsync(chunk, cancellationToken)) > 0)
        {
            if (buffer.Length + read > maxBytes)
            {
                throw new MediaTooLargeException(maxBytes);
            }

            buffer.Write(chunk, 0, read);
        }

        Blobs[blobName] = (contentType, buffer.ToArray());
        return buffer.Length;
    }

    /// <inheritdoc />
    public Task DeleteAsync(string blobName, CancellationToken cancellationToken)
    {
        Blobs.TryRemove(blobName, out _);
        return Task.CompletedTask;
    }

    /// <summary>When set, every erase throws it (a Blob outage).</summary>
    public Exception? EraseFault { get; set; }

    /// <inheritdoc />
    public Task EraseExerciseAsync(Guid exerciseId, CancellationToken cancellationToken)
    {
        if (EraseFault is not null)
        {
            return Task.FromException(EraseFault);
        }

        foreach (var name in Blobs.Keys.Where(name => MediaBlobNames.IsUnderExercisePrefix(exerciseId, name)))
        {
            Blobs.TryRemove(name, out _);
        }

        return Task.CompletedTask;
    }

    /// <inheritdoc />
    public Task<Stream?> OpenReadAsync(string blobName, CancellationToken cancellationToken) =>
        ReadFault is not null
            ? Task.FromException<Stream?>(ReadFault)
            : Task.FromResult<Stream?>(Blobs.TryGetValue(blobName, out var blob) ? new MemoryStream(blob.Bytes, writable: false) : null);
}

/// <summary>A switch a test flips to make a fake signer throw.</summary>
public sealed class SignerFault
{
    /// <summary>The exception to throw, or <c>null</c> to sign normally.</summary>
    public Exception? Fault { get; set; }
}

/// <summary>A deterministic organization signer that runs the REAL guard first (throws outside the caller's organization).</summary>
public sealed class FakeOrganizationMediaUrlSigner : IOrganizationMediaUrlSigner
{
    private readonly IOrganizationContext _organizationContext;
    private readonly SignerFault? _fault;

    /// <summary>Creates the signer.</summary>
    /// <param name="organizationContext">The request's organization.</param>
    /// <param name="fault">An optional switch that makes every call throw (after the guard).</param>
    public FakeOrganizationMediaUrlSigner(IOrganizationContext organizationContext, SignerFault? fault = null)
    {
        _organizationContext = organizationContext;
        _fault = fault;
    }

    /// <summary>The URL minted for a blob.</summary>
    /// <param name="blobName">The blob name.</param>
    /// <returns>The URL.</returns>
    public static string UrlFor(string blobName) => "https://org-media.test/" + blobName;

    /// <inheritdoc />
    public Task<IReadOnlyDictionary<Guid, string>> GetReadUrlsAsync(
        IReadOnlyCollection<OrganizationMediaAsset> assets, CancellationToken cancellationToken)
    {
        OrganizationMediaScopeGuard.EnsureInScope(_organizationContext, assets);
        if (_fault?.Fault is { } fault)
        {
            throw fault;
        }

        return Task.FromResult<IReadOnlyDictionary<Guid, string>>(assets.ToDictionary(asset => asset.Id, asset => UrlFor(asset.BlobName)));
    }
}

/// <summary>Seeding and HTTP helpers for the avatar suites, over a <see cref="PersonaLibraryWorld"/>.</summary>
public static class AvatarLibraryTestSupport
{
    /// <summary>A multipart body with one <c>file</c> part.</summary>
    /// <param name="bytes">The file bytes.</param>
    /// <param name="fileName">The file name.</param>
    /// <returns>The content.</returns>
    public static MultipartFormDataContent FileForm(byte[] bytes, string fileName = "avatar.png")
    {
        var form = new MultipartFormDataContent();
        var file = new ByteArrayContent(bytes);
        file.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
        form.Add(file, "file", fileName);
        return form;
    }

    /// <summary>Sends a JSON body.</summary>
    /// <param name="client">The client.</param>
    /// <param name="method">The method.</param>
    /// <param name="path">The path.</param>
    /// <param name="body">The body (serialized).</param>
    /// <returns>The response.</returns>
    public static Task<HttpResponseMessage> SendJsonAsync(HttpClient client, HttpMethod method, string path, object body)
    {
        var request = new HttpRequestMessage(method, new Uri(path, UriKind.Relative))
        {
            Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json"),
        };
        return client.SendAsync(request);
    }

    /// <summary>Reads a JSON object body.</summary>
    /// <param name="response">The response.</param>
    /// <returns>The root element.</returns>
    public static async Task<JsonElement> ReadJsonAsync(HttpResponseMessage response)
    {
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return document.RootElement.Clone();
    }

    /// <summary>Reads a plain JSON string body (a 400 message).</summary>
    /// <param name="response">The response.</param>
    /// <returns>The message.</returns>
    public static async Task<string> ReadMessageAsync(HttpResponseMessage response) =>
        JsonSerializer.Deserialize<string>(await response.Content.ReadAsStringAsync())
            ?? throw new InvalidOperationException("Expected a JSON string body.");

    /// <summary>A live PARTICIPANT session bound to <paramref name="exerciseId"/>.</summary>
    /// <param name="fixture">The database fixture.</param>
    /// <param name="exerciseId">The exercise.</param>
    /// <returns>The raw token.</returns>
    public static async Task<string> ParticipantTokenAsync(MsSqlContainerFixture fixture, Guid exerciseId)
    {
        var token = $"avatar-participant-{Guid.NewGuid():N}";
        await using var seed = fixture.CreateContext();
        seed.Sessions.Add(TestSessions.NewSession(token, exerciseId));
        await seed.SaveChangesAsync();
        return token;
    }

    /// <summary>A live READ-ONLY staff session (a controller of <paramref name="exerciseId"/> whose session is read-only).</summary>
    /// <param name="fixture">The database fixture.</param>
    /// <param name="world">The world.</param>
    /// <returns>The raw token.</returns>
    public static async Task<string> ReadOnlyControllerTokenAsync(MsSqlContainerFixture fixture, PersonaLibraryWorld world)
    {
        var personId = await world.SeedStaffAsync(null, (world.ExerciseId, EnrollmentRoles.Controller));
        var token = $"avatar-readonly-{Guid.NewGuid():N}";
        await using var seed = fixture.CreateContext();
        seed.Sessions.Add(new Session
        {
            Id = Guid.NewGuid(),
            TokenHash = SessionTokens.Hash(token),
            RefreshTokenHash = SessionTokens.Hash(token + "-refresh"),
            Kind = "staff",
            ExerciseId = world.ExerciseId,
            PrincipalId = personId.ToString(),
            StaffUserId = personId,
            PersonId = personId,
            Role = EnrollmentRoles.Controller,
            ActingHumanId = personId.ToString(),
            IsReadOnly = true,
            IssuedAt = DateTimeOffset.UtcNow.AddMinutes(-5),
            ExpiresAt = DateTimeOffset.UtcNow.AddHours(1),
            RefreshExpiresAt = DateTimeOffset.UtcNow.AddHours(8),
        });
        await seed.SaveChangesAsync();
        return token;
    }

    /// <summary>Seeds an organization image row (any organization) and its blob in the store.</summary>
    /// <param name="fixture">The database fixture.</param>
    /// <param name="store">The in-memory store.</param>
    /// <param name="organizationId">The owning organization.</param>
    /// <param name="bytes">The image bytes.</param>
    /// <returns>The row.</returns>
    public static async Task<OrganizationMediaAsset> SeedOrganizationImageAsync(
        MsSqlContainerFixture fixture, InMemoryMediaStore store, Guid organizationId, byte[] bytes)
    {
        var id = Guid.NewGuid();
        var asset = new OrganizationMediaAsset
        {
            Id = id,
            OrganizationId = organizationId,
            Kind = MediaKinds.Image,
            ContentType = "image/png",
            BlobName = MediaBlobNames.BuildOrganization(organizationId, id, "png"),
            Bytes = bytes.Length,
            OriginalFileName = "seeded.png",
            UploadedByStaffUserId = Guid.NewGuid(),
            CreatedAt = DateTimeOffset.UtcNow,
        };
        store.Blobs[asset.BlobName] = (asset.ContentType, bytes);

        await using var seed = fixture.CreateContext();
        seed.OrganizationMediaAssets.Add(asset);
        await seed.SaveChangesAsync();
        return asset;
    }

    /// <summary>Seeds an exercise image row and its blob.</summary>
    /// <param name="fixture">The database fixture.</param>
    /// <param name="store">The in-memory store.</param>
    /// <param name="exerciseId">The exercise.</param>
    /// <param name="bytes">The image bytes.</param>
    /// <returns>The asset id.</returns>
    public static async Task<Guid> SeedExerciseImageAsync(
        MsSqlContainerFixture fixture, InMemoryMediaStore store, Guid exerciseId, byte[] bytes)
    {
        var id = Guid.NewGuid();
        var blobName = MediaBlobNames.Build(exerciseId, id, "png");
        store.Blobs[blobName] = ("image/png", bytes);

        await using var seed = fixture.CreateContext();
        seed.MediaAssets.Add(new MediaAsset
        {
            Id = id,
            ExerciseId = exerciseId,
            Kind = MediaKinds.Image,
            ContentType = "image/png",
            BlobName = blobName,
            Bytes = bytes.Length,
            OriginalFileName = "persona-avatar.png",
            UploadedByHumanId = "avatar-test",
            CreatedScenarioTime = DateTimeOffset.UtcNow,
            CreatedWallClock = DateTimeOffset.UtcNow,
        });
        await seed.SaveChangesAsync();
        return id;
    }

    /// <summary>Reads every exercise media row of <paramref name="exerciseId"/>, ignoring filters.</summary>
    /// <param name="fixture">The database fixture.</param>
    /// <param name="exerciseId">The exercise.</param>
    /// <returns>The rows.</returns>
    public static async Task<List<MediaAsset>> ExerciseMediaAsync(MsSqlContainerFixture fixture, Guid exerciseId)
    {
        await using var read = fixture.CreateContext();
        return await read.MediaAssets.IgnoreQueryFilters().AsNoTracking().Where(asset => asset.ExerciseId == exerciseId).ToListAsync();
    }

    /// <summary>Reads every organization media row of <paramref name="organizationId"/>, ignoring filters.</summary>
    /// <param name="fixture">The database fixture.</param>
    /// <param name="organizationId">The organization.</param>
    /// <returns>The rows.</returns>
    public static async Task<List<OrganizationMediaAsset>> OrganizationMediaAsync(MsSqlContainerFixture fixture, Guid organizationId)
    {
        await using var read = fixture.CreateContext();
        return await read.OrganizationMediaAssets.IgnoreQueryFilters().AsNoTracking()
            .Where(asset => asset.OrganizationId == organizationId).ToListAsync();
    }
}
