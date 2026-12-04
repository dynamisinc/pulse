namespace Pulse.WebApi.Tests.Data;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Testcontainers.MsSql;

/// <summary>
/// Shared, once-per-collection real SQL Server target for the persistence tests (AC4: "applies cleanly
/// against an Azure-SQL-compatible target"). Real SQL Server — not the provider-agnostic EF in-memory/
/// SQLite stand-ins — is the point: only it proves the migration and the collation/column types actually
/// apply.
/// </summary>
/// <remarks>
/// <para>
/// <b>Two ways to get that real SQL Server, chosen at <see cref="InitializeAsync"/>:</b>
/// </para>
/// <list type="number">
/// <item>
/// <b>Local SQL Server (Docker-free)</b> — when <see cref="LocalSqlConnectionEnvVar"/>
/// (<c>PULSE_TEST_SQL_CONNECTION</c>) is set (e.g. to a LocalDB instance:
/// <c>Server=(localdb)\MSSQLLocalDB;Integrated Security=true;TrustServerCertificate=true</c>), the fixture
/// creates a fresh, uniquely-named ephemeral database on THAT server, migrates it, and drops it on dispose —
/// so a developer with SQL Server / LocalDB but no Docker can run the full suite locally. The env var must be
/// set before <c>dotnet test</c> (it is read at test discovery by <see cref="RequiresDockerFactAttribute"/>
/// as well, so the tests <i>run</i> rather than skip).
/// </item>
/// <item>
/// <b>Testcontainers (default, CI)</b> — when the env var is unset, the fixture starts an ephemeral
/// <c>mcr.microsoft.com/mssql/server:2022-latest</c> container. Ubuntu-hosted CI has no SQL Server LocalDB,
/// so a container is the only Linux-compatible way to reach a real SQL Server. Unchanged from before.
/// </item>
/// </list>
/// <para>
/// Either way the database is applied ONCE (<see cref="InitializeAsync"/>); every test builds its own
/// short-lived <see cref="PulseDbContext"/> against the same connection string via <see cref="CreateContext"/>
/// so tests don't share a tracked-entity change tracker. Tests use fresh <see cref="Guid.NewGuid"/> ids per
/// test rather than truncating tables between tests, so they remain independent without a per-test reset.
/// </para>
/// <para>
/// Gate-1 W-001: this fixture does NOT catch/swallow a container start or migration failure. Tests that need
/// it are gated by <see cref="RequiresDockerFactAttribute"/>, which skips them (a real <c>Skipped</c> xUnit
/// outcome, decided at discovery time) only when NEITHER a local SQL connection string NOR a reachable Docker
/// daemon is present. So by the time <see cref="InitializeAsync"/> runs, a real SQL target was already
/// observed; a container/DB start or migration failure here is a genuine infrastructure or product
/// regression and must FAIL the collection's tests loudly, not get masked as a quiet skip or pass.
/// </para>
/// </remarks>
public sealed class MsSqlContainerFixture : IAsyncLifetime
{
    /// <summary>
    /// Env var holding a SQL Server connection string for the Docker-free local path. When set, the fixture
    /// targets that server (creating an ephemeral per-run database) instead of starting a container; when
    /// unset, the fixture falls back to Testcontainers (CI's path). Also consulted by
    /// <see cref="RequiresDockerFactAttribute"/> so the gated tests run rather than skip.
    /// </summary>
    public const string LocalSqlConnectionEnvVar = "PULSE_TEST_SQL_CONNECTION";

    static MsSqlContainerFixture()
    {
        // Ryuk (Testcontainers' resource-reaper sidecar) is a container LIFECYCLE convenience — it garbage
        // collects orphaned containers if a test run crashes uncleanly — not part of what these tests
        // exercise. Some sandboxed/offline-registry environments can reach the MSSQL image (already local)
        // but not `testcontainers/ryuk` on Docker Hub; disabling it is Testcontainers' own documented
        // escape hatch (equivalent to the `TESTCONTAINERS_RYUK_DISABLED` env var) for exactly that case,
        // not a weakening of any test assertion. `DisposeAsync` below still explicitly disposes the
        // container per run either way. (Harmless no-op on the local-SQL path, which starts no container.)
        DotNet.Testcontainers.Configurations.TestcontainersSettings.ResourceReaperEnabled = false;
    }

    private readonly bool _readCommittedSnapshot;
    private readonly bool _ownsLifecycle = true;
    private readonly List<string> _extraDatabases = [];

    // Set on the shared-container path once this fixture holds a reference to the shared SQL Server container.
    private bool _holdsSharedContainer;

    // A master-scoped connection string to the server this fixture runs on, used to CREATE/DROP databases.
    private string? _masterConnectionString;

    // Set only when this fixture created its own named database (the local-SQL path, or the RCSI fixture).
    private string? _ownDatabaseName;

    /// <summary>The default fixture: the database's default (locking) READ COMMITTED isolation.</summary>
    public MsSqlContainerFixture()
        : this(readCommittedSnapshot: false)
    {
    }

    /// <summary>
    /// A fixture whose database runs with <c>READ_COMMITTED_SNAPSHOT ON</c> — the isolation Azure SQL Database uses — when
    /// <paramref name="readCommittedSnapshot"/> is set (see <see cref="MsSqlRcsiFixture"/>). Internal so xUnit still sees
    /// exactly one public constructor on the collection fixture.
    /// </summary>
    /// <param name="readCommittedSnapshot">Whether to turn read-committed snapshot on for the test database.</param>
    internal MsSqlContainerFixture(bool readCommittedSnapshot) => _readCommittedSnapshot = readCommittedSnapshot;

    /// <summary>A non-owning view over an already-migrated database (see <see cref="CreateIsolatedDatabaseAsync"/>).</summary>
    private MsSqlContainerFixture(string connectionString)
    {
        ConnectionString = connectionString;
        _ownsLifecycle = false;
    }

    /// <summary>
    /// The migrated database's connection string. Exposed (widened from private) so a
    /// <c>WebApplicationFactory</c>-based integration test can point the booted host's
    /// <see cref="PulseDbContext"/> at the same database this fixture migrated — see
    /// <c>Telemetry/TelemetryIngestTests</c>. Null until <see cref="InitializeAsync"/> has run.
    /// </summary>
    public string? ConnectionString { get; private set; }

    /// <inheritdoc />
    public async Task InitializeAsync()
    {
        if (!_ownsLifecycle)
        {
            return;
        }

        var localConnection = Environment.GetEnvironmentVariable(LocalSqlConnectionEnvVar);
        string serverConnection;
        if (!string.IsNullOrWhiteSpace(localConnection))
        {
            // Docker-free path: the provided SQL Server. Every fixture creates its own ephemeral, uniquely-named database
            // on it, so each run is isolated and self-cleaning, exactly like a fresh container would be.
            serverConnection = localConnection;
        }
        else
        {
            // #858 review S-1: ONE SQL Server container per test process, shared (ref-counted) by every fixture — the
            // default and the RCSI one — instead of a container each.
            serverConnection = await SharedSqlContainer.AcquireAsync();
            _holdsSharedContainer = true;
        }

        _masterConnectionString = new SqlConnectionStringBuilder(serverConnection) { InitialCatalog = "master" }.ConnectionString;

        if (_holdsSharedContainer && !_readCommittedSnapshot)
        {
            // The default fixture on the container keeps its long-standing target: the container's default database.
            ConnectionString = serverConnection;
        }
        else
        {
            // The local path, and the RCSI fixture (master cannot take READ_COMMITTED_SNAPSHOT): a named database. The name
            // is a GUID-derived identifier (no injection surface); it is bracket-quoted regardless.
            _ownDatabaseName = $"PulseTest_{Guid.NewGuid():N}";
            ConnectionString = await CreateDatabaseAsync(_ownDatabaseName, _readCommittedSnapshot);
        }

        await using var migrationContext = CreateContext();
        await migrationContext.Database.MigrateAsync();
    }

    /// <inheritdoc />
    public async Task DisposeAsync()
    {
        if (!_ownsLifecycle)
        {
            return;
        }

        if (_holdsSharedContainer)
        {
            // The container (and every database on it) goes away with the last fixture's release.
            await SharedSqlContainer.ReleaseAsync();
            return;
        }

        foreach (var database in _extraDatabases.Append(_ownDatabaseName).OfType<string>())
        {
            await DropDatabaseAsync(database);
        }
    }

    /// <summary>
    /// A fresh, fully-migrated database on the SAME server as this fixture, owned by the caller's test alone — for a test
    /// that must commit to tables the rest of the suite shares (#858: <c>OrgAdminSeedIdentityTests</c> writes the
    /// well-known DEFAULT organization's org admin). Returned as a non-owning fixture view, so the existing test kits take
    /// it unchanged. Dropped with this fixture (local path) or with the shared container.
    /// </summary>
    /// <param name="readCommittedSnapshot">Whether the new database runs with READ_COMMITTED_SNAPSHOT ON.</param>
    /// <returns>A fixture view over the new database.</returns>
    public async Task<MsSqlContainerFixture> CreateIsolatedDatabaseAsync(bool readCommittedSnapshot = false)
    {
        if (_masterConnectionString is null)
        {
            throw new InvalidOperationException("CreateIsolatedDatabaseAsync() called before the fixture was initialized.");
        }

        var name = $"PulseTest_{Guid.NewGuid():N}";
        lock (_extraDatabases)
        {
            _extraDatabases.Add(name);
        }

        var view = new MsSqlContainerFixture(await CreateDatabaseAsync(name, readCommittedSnapshot));
        await using var migrationContext = view.CreateContext();
        await migrationContext.Database.MigrateAsync();
        return view;
    }

    /// <summary>Creates <paramref name="name"/> on this fixture's server and returns its connection string.</summary>
    private async Task<string> CreateDatabaseAsync(string name, bool readCommittedSnapshot)
    {
        await ExecuteNonQueryAsync(_masterConnectionString!, $"CREATE DATABASE [{name}];");
        if (readCommittedSnapshot)
        {
            await ExecuteNonQueryAsync(
                _masterConnectionString!,
                $"ALTER DATABASE [{name}] SET READ_COMMITTED_SNAPSHOT ON WITH ROLLBACK IMMEDIATE;");
        }

        return new SqlConnectionStringBuilder(_masterConnectionString!) { InitialCatalog = name }.ConnectionString;
    }

    /// <summary>
    /// Force-drops <paramref name="name"/> (local path). Best-effort: a uniquely-named leftover is preferable to failing
    /// the run on teardown.
    /// </summary>
    private async Task DropDatabaseAsync(string name)
    {
        try
        {
            // Release pooled connections, then SINGLE_USER WITH ROLLBACK IMMEDIATE evicts any lingering session.
            SqlConnection.ClearAllPools();
            await ExecuteNonQueryAsync(
                _masterConnectionString!,
                $"IF DB_ID('{name}') IS NOT NULL " +
                $"BEGIN ALTER DATABASE [{name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; " +
                $"DROP DATABASE [{name}]; END");
        }
        catch (SqlException)
        {
            // Leaving an orphaned, uniquely-named PulseTest_* database behind is preferable to failing the run.
        }
    }

    /// <summary>
    /// Builds a fresh, independently-tracked <see cref="PulseDbContext"/> against the shared database with
    /// NO exercise scope resolved — the fail-closed default. Used by the persistence/write-guard tests,
    /// which read back through <c>IgnoreQueryFilters()</c> to assert physical persistence independently of
    /// the read-side filter.
    /// </summary>
    public PulseDbContext CreateContext() => CreateContext(exerciseContext: null);

    /// <summary>
    /// Builds a fresh, independently-tracked <see cref="PulseDbContext"/> against the shared database whose
    /// read-side global query filter is bound to <paramref name="exerciseContext"/>. Pass <c>null</c> for
    /// the fail-closed "no scope resolved" case.
    /// </summary>
    public PulseDbContext CreateContext(IExerciseContext? exerciseContext) =>
        CreateContext(exerciseContext, organizationContext: null);

    /// <summary>
    /// Builds a fresh, independently-tracked <see cref="PulseDbContext"/> bound to BOTH scoping axes —
    /// the exercise scope and the exercise-isolation/11 CUSTOMER tenant scope. Pass <c>null</c> for either
    /// to exercise that axis's fail-closed "no scope resolved" case.
    /// </summary>
    /// <param name="exerciseContext">The exercise scope, or <c>null</c> for the fail-closed default.</param>
    /// <param name="organizationContext">The customer tenant, or <c>null</c> for the fail-closed default.</param>
    /// <returns>A context whose global query filters are bound to the supplied scopes.</returns>
    public PulseDbContext CreateContext(IExerciseContext? exerciseContext, IOrganizationContext? organizationContext)
    {
        if (ConnectionString is null)
        {
            throw new InvalidOperationException(
                "MsSqlContainerFixture.CreateContext() called before the database was provisioned successfully.");
        }

        var options = new DbContextOptionsBuilder<PulseDbContext>()
            .UseSqlServer(ConnectionString)
            .Options;

        return new PulseDbContext(options, exerciseContext, organizationContext);
    }

    /// <summary>
    /// Builds a fresh context scoped to a CUSTOMER tenant only (no exercise scope) — the shape an
    /// org-owned shared-library (<see cref="Pulse.WebApi.Data.IOrganizationScoped"/>) read takes.
    /// </summary>
    /// <param name="organizationId">The tenant to bind the org-axis filter to.</param>
    /// <returns>A context whose organization filter is bound to <paramref name="organizationId"/>.</returns>
    public PulseDbContext CreateContextForOrganization(Guid organizationId) =>
        CreateContext(exerciseContext: null, new OrganizationContext { CurrentOrganizationId = organizationId });

    /// <summary>Opens a connection and runs a single non-query statement (DDL for the ephemeral test DB).</summary>
    private static async Task ExecuteNonQueryAsync(string connectionString, string sql)
    {
        await using var connection = new SqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = sql;
        await command.ExecuteNonQueryAsync();
    }
}

/// <summary>
/// #858 review S-1: the ONE SQL Server container a test process starts, shared by every
/// <see cref="MsSqlContainerFixture"/> (the default collection's and the RCSI one's) and reference-counted, so it starts
/// with the first fixture and is disposed with the last. Each fixture then works in its own database on it.
/// </summary>
internal static class SharedSqlContainer
{
    private static readonly SemaphoreSlim Gate = new(1, 1);
    private static MsSqlContainer? _container;
    private static int _references;

    /// <summary>Starts the container if needed, takes a reference, and returns its connection string.</summary>
    /// <returns>The container's connection string (its default database).</returns>
    public static async Task<string> AcquireAsync()
    {
        await Gate.WaitAsync();
        try
        {
            if (_container is null)
            {
                var container = new MsSqlBuilder("mcr.microsoft.com/mssql/server:2022-latest").Build();
                await container.StartAsync();
                _container = container;
            }

            _references++;
            return _container.GetConnectionString();
        }
        finally
        {
            Gate.Release();
        }
    }

    /// <summary>Drops a reference; the last one disposes the container.</summary>
    /// <returns>A task.</returns>
    public static async Task ReleaseAsync()
    {
        await Gate.WaitAsync();
        try
        {
            _references--;
            if (_references == 0 && _container is not null)
            {
                await _container.DisposeAsync();
                _container = null;
            }
        }
        finally
        {
            Gate.Release();
        }
    }
}

/// <summary>xUnit collection so every test class below shares one database/migration instead of one each.</summary>
[CollectionDefinition(Name)]
public sealed class MsSqlCollection : ICollectionFixture<MsSqlContainerFixture>
{
    public const string Name = "MsSql collection";
}

/// <summary>
/// #858 review: a second real SQL Server target whose database runs with <c>READ_COMMITTED_SNAPSHOT ON</c>, the
/// isolation Azure SQL Database uses in production. Under the default locking READ COMMITTED a reader blocks on a
/// writer's row lock, so a race test can block at its first READ and pass for the wrong reason; under RCSI reads see the
/// last committed version and only the LOCKS a test means to exercise can make it wait. The identity race suites run
/// here. A separate fixture (its own database) rather than flipping the shared one, so no other suite's isolation changes.
/// </summary>
public sealed class MsSqlRcsiFixture : IAsyncLifetime
{
    /// <summary>The RCSI database, exposed as the ordinary fixture type the test kits take.</summary>
    public MsSqlContainerFixture Sql { get; } = new(readCommittedSnapshot: true);

    /// <inheritdoc />
    public Task InitializeAsync() => Sql.InitializeAsync();

    /// <inheritdoc />
    public Task DisposeAsync() => Sql.DisposeAsync();
}

/// <summary>The collection of suites that run against <see cref="MsSqlRcsiFixture"/>.</summary>
[CollectionDefinition(Name)]
public sealed class MsSqlRcsiCollection : ICollectionFixture<MsSqlRcsiFixture>
{
    public const string Name = "MsSql RCSI collection";
}
