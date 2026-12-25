namespace Pulse.WebApi.Tests.Features.Press.Conformance;

using System;
using System.Collections.Generic;
using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Pulse.WebApi.Data;

/// <summary>
/// Press-room story 15 (#751): the REAL <c>Program</c> pipeline — host → exercise resolution, session authentication,
/// default-deny authorization, the lifecycle gate, the rate limiter, the press session filter, the channel gate and the
/// handlers — over the EF in-memory provider, so the standing press conformance suites run on a Docker-less machine as
/// plain <c>[Fact]</c>s. Only three edges differ from production: the database provider (in-memory, one database per
/// host), no hosted background services (the schedulers and loops are other suites' business and would poll the
/// database), and the Development <c>Local</c> media store under a per-host temp directory (so the attachment download
/// route is served from the API's own origin and its headers can be asserted).
/// </summary>
/// <remarks>
/// <para>
/// <b>What this host cannot prove.</b> The in-memory provider has no SQL collation, no unique indexes and no
/// <c>ExecuteUpdate</c>; anything that depends on those stays in the press <c>*SqlTests</c> (Docker, CI). The isolation
/// half that matters here — the global query filter and the write guard — is model-level and runs identically.
/// </para>
/// <para>
/// <b>Lift to F20.</b> Nothing here is press-specific; F20's <c>channelConformance()</c> kit can take it as its host
/// unchanged (see <see cref="PressRouteRegistry"/>).
/// </para>
/// </remarks>
internal sealed class PressConformanceHost : WebApplicationFactory<Program>
{
    private const string ConnectionStringEnvVar = "ConnectionStrings__DefaultConnection";

    // A connection string that can never connect: if anything in the pipeline still reached SQL Server it would fail
    // fast rather than silently use a developer database.
    private const string NeverConnecting = "Server=nonexistent;Database=pulse;Trusted_Connection=False;Connect Timeout=1;";

    private readonly InMemoryDatabaseRoot _databaseRoot = new();
    private readonly string _databaseName = $"press-conformance-{Guid.NewGuid():N}";
    private readonly string? _sqlConnectionString;
    private readonly IReadOnlyDictionary<string, string?>? _extraSettings;
    private readonly Action<IServiceCollection>? _configureServices;
    private readonly IReadOnlyDictionary<string, string?> _settings;

    /// <summary>Creates the host.</summary>
    /// <param name="sqlConnectionString">
    /// A migrated SQL Server database (the <c>MsSqlContainerFixture</c>'s) to run the REAL provider instead of in-memory, or
    /// null for in-memory. The SQL mode sets the process-wide connection-string variable like every other SQL host, so its
    /// tests belong in the <c>MsSqlCollection</c>; the in-memory mode never touches it (it runs in parallel with them).
    /// </param>
    /// <param name="settings">Extra configuration (e.g. a smaller upload cap).</param>
    /// <param name="configureServices">Test-service overrides applied last (e.g. a grant-everything org resolver).</param>
    public PressConformanceHost(
        string? sqlConnectionString = null,
        IReadOnlyDictionary<string, string?>? settings = null,
        Action<IServiceCollection>? configureServices = null)
    {
        _sqlConnectionString = sqlConnectionString;
        _extraSettings = settings;
        _configureServices = configureServices;
        if (sqlConnectionString is not null)
        {
            Environment.SetEnvironmentVariable(ConnectionStringEnvVar, sqlConnectionString);
        }

        LocalMediaRoot = Path.Combine(Path.GetTempPath(), $"pulse-press-conformance-{Guid.NewGuid():N}");

        var merged = new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase)
        {
            ["Azure:BlobStorage:LocalRootPath"] = LocalMediaRoot,
        };
        if (sqlConnectionString is null)
        {
            merged["ConnectionStrings:DefaultConnection"] = NeverConnecting;
        }

        foreach (var (key, value) in settings ?? new Dictionary<string, string?>())
        {
            merged[key] = value;
        }

        _settings = merged;
    }

    /// <summary>
    /// A second host on the SAME provider (the same SQL database, or a fresh in-memory one) with
    /// <paramref name="configureServices"/> applied — e.g. to take a seam out of the way of the check under test.
    /// </summary>
    /// <param name="configureServices">The overrides.</param>
    /// <returns>The new host; the caller disposes it.</returns>
    public PressConformanceHost Sibling(Action<IServiceCollection> configureServices) =>
        new(_sqlConnectionString, _extraSettings, configureServices);

    /// <summary>Whether this host runs the real SQL Server provider (else in-memory).</summary>
    public bool IsSql => _sqlConnectionString is not null;

    /// <summary>The temp directory the Development media store writes to.</summary>
    public string LocalMediaRoot { get; }

    /// <summary>Every mapped route endpoint of the live host.</summary>
    /// <returns>The endpoints.</returns>
    public IReadOnlyList<RouteEndpoint> RouteEndpoints() =>
        [.. Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>()];

    /// <summary>A context over the host's database with <paramref name="exerciseId"/> as its scope (null = unscoped).</summary>
    /// <param name="exerciseId">The scope, or null (reads then need <c>IgnoreQueryFilters()</c>).</param>
    /// <returns>A new context; the caller disposes it.</returns>
    public PulseDbContext Db(Guid? exerciseId = null) =>
        new(Options(), new ExerciseContext { CurrentExerciseId = exerciseId });

    /// <summary>A client on <paramref name="host"/> presenting <paramref name="token"/> (none when null).</summary>
    /// <param name="host">The request host (drives exercise resolution).</param>
    /// <param name="token">The raw bearer token, or null.</param>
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

        builder.UseEnvironment("Development");
        foreach (var (key, value) in _settings)
        {
            builder.UseSetting(key, value);
        }

        builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<IHostedService>();
            _configureServices?.Invoke(services);
            if (IsSql)
            {
                return;
            }

            // The provider swap: AddDbContext registers its options through IDbContextOptionsConfiguration<T> (EF 9+), so
            // both the configuration and the built options are removed before the in-memory registration.
            services.RemoveAll<IDbContextOptionsConfiguration<PulseDbContext>>();
            services.RemoveAll<DbContextOptions<PulseDbContext>>();
            services.RemoveAll<DbContextOptions>();
            services.AddDbContext<PulseDbContext>(options => Configure(options));
        });
    }

    /// <inheritdoc />
    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (IsSql)
        {
            Environment.SetEnvironmentVariable(ConnectionStringEnvVar, null);
        }

        if (Directory.Exists(LocalMediaRoot))
        {
            Directory.Delete(LocalMediaRoot, recursive: true);
        }
    }

    private DbContextOptions<PulseDbContext> Options() => (DbContextOptions<PulseDbContext>)Configure(new DbContextOptionsBuilder<PulseDbContext>()).Options;

    private DbContextOptionsBuilder Configure(DbContextOptionsBuilder options) => IsSql
        ? options.UseSqlServer(_sqlConnectionString)
        : options
        .UseInMemoryDatabase(_databaseName, _databaseRoot)
        .ConfigureWarnings(warnings => warnings.Ignore(InMemoryEventId.TransactionIgnoredWarning));
}

/// <summary>
/// One <see cref="PressConformanceHost"/> shared by a test class (xUnit class fixture) whose tests each seed their own
/// <see cref="PressConformanceWorld"/> (fresh exercise, fresh GUIDs), so they never see each other's rows.
/// </summary>
public sealed class PressConformanceHostFixture : IDisposable
{
    /// <summary>The shared host.</summary>
    internal PressConformanceHost Host { get; } = new();

    /// <inheritdoc />
    public void Dispose() => Host.Dispose();
}
