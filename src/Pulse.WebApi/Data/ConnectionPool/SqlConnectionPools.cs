namespace Pulse.WebApi.Data.ConnectionPool;

using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;

/// <summary>
/// Which SqlClient connection pool new <see cref="PulseDbContext"/>s use (#1013). SqlClient keeps one pool per distinct
/// connection string, so the same database is reached through two: the <b>default</b> pool, which grows on demand and
/// drains when idle, and a <b>warm</b> pool with a <c>Min Pool Size</c>, used only while people are connected.
/// </summary>
/// <remarks>
/// <para>
/// <b>Why.</b> SqlClient opens new physical connections ONE AT A TIME. When more requests need a connection than the pool
/// holds, the rest queue behind each login in turn. In the 23 Dec 2026 load test the pool held about 10 connections, and
/// requests waited many seconds while it grew.
/// </para>
/// <para>
/// <b>Why not simply set <c>Min Pool Size</c> on the one connection string.</b> Those connections would stay open for the
/// life of the process, and the serverless database only auto-pauses once it has no sessions. It would also make things
/// worse under load: the pool starts filling on its first use, one login at a time, competing with the requests.
/// </para>
/// <para>
/// <b>Everything here opens connections through EF, never a bare <see cref="SqlConnection"/>.</b> EF rewrites the
/// connection string (it adds its own <c>Application Name</c>), and SqlClient pools by the exact string, so a bare
/// connection would fill a pool no context ever uses.
/// </para>
/// </remarks>
public sealed class SqlConnectionPools
{
    /// <summary>Configuration key: how many connections the warm pool holds open. Zero or less turns it off.</summary>
    public const string SizeConfigurationKey = "Database:WarmPool:Size";

    /// <summary>The default warm pool size: the 100-user load test settled at 41 open connections.</summary>
    public const int DefaultSize = 50;

    private readonly string? _defaultConnectionString;
    private volatile bool _warm;

    /// <summary>Creates the pool selector.</summary>
    /// <param name="connectionString">The configured connection string (may be missing on a host with no database).</param>
    /// <param name="size">The warm pool size; clamped to the string's own <c>Max Pool Size</c>.</param>
    public SqlConnectionPools(string? connectionString, int size = DefaultSize)
    {
        _defaultConnectionString = connectionString;
        if (string.IsNullOrWhiteSpace(connectionString) || size <= 0)
        {
            return;
        }

        var builder = new SqlConnectionStringBuilder(connectionString);
        if (!builder.Pooling || builder.MinPoolSize > 0)
        {
            return; // Pooling is off, or the operator already pinned a minimum: leave their choice alone.
        }

        Size = Math.Min(size, builder.MaxPoolSize);
        builder.MinPoolSize = Size;
        WarmConnectionString = builder.ConnectionString;
    }

    /// <summary>The warm pool's size; 0 when it is turned off.</summary>
    public int Size { get; }

    /// <summary>The connection string new contexts should use now.</summary>
    public string? Current => _warm ? WarmConnectionString : _defaultConnectionString;

    /// <summary>Whether new contexts use the warm pool.</summary>
    public bool IsWarm => _warm;

    /// <summary>The warm pool's connection string; <c>null</c> when it is turned off.</summary>
    internal string? WarmConnectionString { get; }

    /// <summary>
    /// Opens the whole warm pool, THEN points new contexts at it, so no request ever waits for the fill: until this
    /// returns they keep using the default pool. Throws, leaving the default pool in use, if a connection cannot open; what
    /// did open stays for the next attempt.
    /// </summary>
    /// <param name="cancellationToken">Cancels the fill.</param>
    /// <returns>A task that completes once the warm pool is in use.</returns>
    public async Task WarmAsync(CancellationToken cancellationToken)
    {
        if (WarmConnectionString is null || _warm)
        {
            return;
        }

        var held = new List<DbContext>(Size);
        try
        {
            // Held until all are open: releasing one early would hand the same connection straight back.
            while (held.Count < Size)
            {
                var context = CreateWarmContext();
                held.Add(context);
                await context.Database.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
            }

            _warm = true;
        }
        finally
        {
            foreach (var context in held)
            {
                await context.DisposeAsync().ConfigureAwait(false);
            }
        }
    }

    /// <summary>
    /// Returns new contexts to the default pool and closes every idle connection, so the database can auto-pause. It
    /// clears the default pool too, which only costs the next caller a login; call it when few people are connected.
    /// SqlClient closes a connection it was opening at that instant by itself, within a few minutes.
    /// </summary>
    public void Cool()
    {
        _warm = false;
        SqlConnection.ClearAllPools();
    }

    // A bare DbContext: only its connection is used, so it needs no model and reads no table.
    private DbContext CreateWarmContext() =>
        new(new DbContextOptionsBuilder().UseSqlServer(WarmConnectionString).Options);
}
