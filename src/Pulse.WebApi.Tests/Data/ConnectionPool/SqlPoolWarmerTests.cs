namespace Pulse.WebApi.Tests.Data.ConnectionPool;

using System;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Time.Testing;
using Moq;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.ConnectionPool;
using Pulse.WebApi.Data.Extensions;
using Pulse.WebApi.Features.Realtime;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// #1013: SqlClient opens connections one at a time, so a pool that has to grow under load makes requests queue for
/// seconds. These run against a real SQL Server because the behaviour under test is SqlClient's.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class SqlPoolWarmerTests(MsSqlContainerFixture sql)
{
    private const int Size = 12;

    [RequiresDockerFact]
    public async Task WhileBusy_ABurstOpensNoNewConnections_AndWhenIdleThePoolIsClosed()
    {
        var (warmer, pools, registry, time, app) = Create(sql.ConnectionString);

        ConnectPeople(registry, SqlPoolWarmer.LiveConnectionThreshold - 1);
        await warmer.CheckAsync(CancellationToken.None);
        pools.IsWarm.Should().BeFalse("a few people, or a forgotten tab, must not hold the database awake");
        (await SessionsAsync(app)).Should().Be(0, "the warmer itself must never touch the database while it is quiet");

        var last = ConnectPeople(registry, 1);
        await warmer.CheckAsync(CancellationToken.None);
        pools.IsWarm.Should().BeTrue();
        var warmed = await SettledSessionIdsAsync(app);
        warmed.Length.Should().BeGreaterThanOrEqualTo(Size, "the whole pool is open before any request is pointed at it");

        // As many simultaneous users of the database as the pool holds: without the warm pool this opens Size - 1 more.
        await Task.WhenAll(Enumerable.Range(0, Size).Select(async _ =>
        {
            await using var db = Context(pools);
            await db.Database.ExecuteSqlRawAsync("WAITFOR DELAY '00:00:00.200'");
        }));
        (await SessionIdsAsync(app)).Except(warmed).Should().BeEmpty("the burst reuses the open connections");

        registry.Unregister(last, last.ToString());
        time.Advance(SqlPoolWarmer.CoolAfter - TimeSpan.FromSeconds(1));
        await warmer.CheckAsync(CancellationToken.None);
        pools.IsWarm.Should().BeTrue("a brief dip, such as everyone reconnecting, keeps the pool");

        time.Advance(TimeSpan.FromSeconds(1));
        await warmer.CheckAsync(CancellationToken.None);
        pools.IsWarm.Should().BeFalse();
        await EventuallyClosedAsync(app, "an open session stops the serverless database auto-pausing");
    }

    [RequiresDockerFact]
    public async Task AContextCreatedBeforeCooling_CannotKeepThePoolOpen()
    {
        var (warmer, pools, registry, time, app) = Create(sql.ConnectionString);
        var people = Enumerable.Range(0, SqlPoolWarmer.LiveConnectionThreshold).Select(_ => ConnectPeople(registry, 1)).ToList();
        await warmer.CheckAsync(CancellationToken.None);
        var stragglers = Enumerable.Range(0, Size).Select(_ => Context(pools)).ToList();

        people.ForEach(id => registry.Unregister(id, id.ToString()));
        time.Advance(SqlPoolWarmer.CoolAfter);
        await warmer.CheckAsync(CancellationToken.None);
        // Together they reopen the whole warm pool: each holds its connection long enough for all the
        // logins. One alone may or may not: SqlClient's own refill can stop early.
        await Task.WhenAll(stragglers.Select(async db =>
        {
            await using (db)
            {
                await db.Database.ExecuteSqlRawAsync("WAITFOR DELAY '00:00:02'");
            }
        }));
        (await SettledSessionIdsAsync(app)).Length.Should().BeGreaterThanOrEqualTo(Size);

        time.Advance(SqlPoolWarmer.CoolAfter);
        await warmer.CheckAsync(CancellationToken.None);
        await EventuallyClosedAsync(app, "the second cool closes whatever a straggler reopened");
    }

    [Fact]
    public async Task WhenTheDatabaseCannotBeReached_TheDefaultPoolStaysInUse_AndItRetriesLater()
    {
        const string unreachable = "Server=tcp:127.0.0.1,1;Database=x;User ID=x;Password=x;Connect Timeout=1;ConnectRetryCount=0";
        var logger = new Mock<ILogger<SqlPoolWarmer>>();
        logger.Setup(l => l.IsEnabled(It.IsAny<LogLevel>())).Returns(true);
        int Failures() => logger.Invocations.Count(i => i.Method.Name == nameof(ILogger.Log));
        var (_, pools, registry, time, _) = Create(unreachable);
        using var warmer = new SqlPoolWarmer(pools, registry, time, logger.Object);
        ConnectPeople(registry, SqlPoolWarmer.LiveConnectionThreshold);

        await warmer.CheckAsync(CancellationToken.None);

        pools.IsWarm.Should().BeFalse();
        new SqlConnectionStringBuilder(pools.Current).MinPoolSize.Should().Be(0);
        Failures().Should().Be(1);

        time.Advance(SqlPoolWarmer.RetryAfter - TimeSpan.FromSeconds(1));
        await warmer.CheckAsync(CancellationToken.None);
        Failures().Should().Be(1, "it waits before trying again");

        time.Advance(TimeSpan.FromSeconds(1));
        await warmer.CheckAsync(CancellationToken.None);
        Failures().Should().Be(2, "it tries again");
    }

    [Theory]
    [InlineData("Server=x;Max Pool Size=20", 50, 20)]
    [InlineData("Server=x", 50, 50)]
    [InlineData("Server=x", 0, 0)]
    [InlineData("Server=x;Min Pool Size=5", 50, 0)]
    [InlineData("Server=x;Pooling=false", 50, 0)]
    [InlineData(null, 50, 0)]
    public void TheWarmPool_FitsTheConfiguredConnectionString(string? connectionString, int size, int expected) =>
        new SqlConnectionPools(connectionString, size).Size.Should().Be(expected);

    [Fact]
    public void AddPulsePersistence_PointsContextsAtThePoolInUse()
    {
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(
            [new("ConnectionStrings:DefaultConnection", "Server=x;Database=y")]).Build();
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddScoped<IExerciseContext, ExerciseContext>();
        services.AddPulsePersistence(configuration);
        using var provider = services.BuildServiceProvider();
        using var scope = provider.CreateScope();

        var pools = provider.GetRequiredService<SqlConnectionPools>();
        pools.Size.Should().Be(SqlConnectionPools.DefaultSize);
        new SqlConnectionStringBuilder(scope.ServiceProvider.GetRequiredService<PulseDbContext>().Database.GetConnectionString())
            .DataSource.Should().Be("x");
        provider.GetServices<IHostedService>().Should().ContainSingle(service => service is SqlPoolWarmer);
    }

    private static (SqlPoolWarmer Warmer, SqlConnectionPools Pools, SessionConnectionRegistry Registry, FakeTimeProvider Time, string App)
        Create(string connectionString)
    {
        // A unique workstation id gives each test its own pools and lets it count only its own sessions.
        // (Not the application name: EF adds one when it is missing, and that rewrite must stay under test.)
        var app = "warm-" + Guid.NewGuid().ToString("N");
        var pools = new SqlConnectionPools(
            new SqlConnectionStringBuilder(connectionString) { WorkstationID = app }.ConnectionString, Size);
        var registry = new SessionConnectionRegistry();
        var time = new FakeTimeProvider(DateTimeOffset.UtcNow);
        return (new SqlPoolWarmer(pools, registry, time, NullLogger<SqlPoolWarmer>.Instance), pools, registry, time, app);
    }

    private static Guid ConnectPeople(SessionConnectionRegistry registry, int count)
    {
        var id = Guid.Empty;
        for (var i = 0; i < count; i++)
        {
            id = Guid.NewGuid();
            registry.Register(id, Guid.NewGuid(), Mock.Of<HubCallerContext>(c => c.ConnectionId == id.ToString()));
        }

        return id;
    }

    private static PulseDbContext Context(SqlConnectionPools pools) =>
        new(new DbContextOptionsBuilder<PulseDbContext>().UseSqlServer(pools.Current).Options, new ExerciseContext());

    private async Task<int> SessionsAsync(string app) => (await SessionIdsAsync(app)).Length;

    private async Task<Guid[]> SessionIdsAsync(string app)
    {
        await using var db = new PulseDbContext(
            new DbContextOptionsBuilder<PulseDbContext>().UseSqlServer(sql.ConnectionString).Options, new ExerciseContext());
        return await db.Database.SqlQuery<Guid>(
            $"SELECT c.connection_id AS Value FROM sys.dm_exec_sessions s JOIN sys.dm_exec_connections c ON c.session_id = s.session_id WHERE s.host_name = {app}")
            .ToArrayAsync();
    }

    // SqlClient also fills a pool that has a minimum size in the background, so wait until it has stopped.
    private async Task<Guid[]> SettledSessionIdsAsync(string app)
    {
        var ids = await SessionIdsAsync(app);
        var quiet = 0;
        for (var i = 0; i < 300 && quiet < 10; i++)
        {
            await Task.Delay(100);
            var next = await SessionIdsAsync(app);
            quiet = next.Length == ids.Length && next.Length >= Size ? quiet + 1 : 0;
            ids = next;
        }

        quiet.Should().Be(10, "the pool should fill and settle within about 30 seconds");
        return ids;
    }

    private async Task EventuallyClosedAsync(string app, string because)
    {
        // Each cool can miss one connection SqlClient is opening at that instant; it closes that itself minutes later.
        const int stillOpening = 2;
        for (var i = 0; i < 50 && await SessionsAsync(app) > stillOpening; i++)
        {
            await Task.Delay(100); // the server notices a closed connection a moment later
        }

        (await SessionsAsync(app)).Should().BeLessThanOrEqualTo(stillOpening, because);
    }
}
