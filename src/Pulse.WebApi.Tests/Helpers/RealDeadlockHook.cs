namespace Pulse.WebApi.Tests.Helpers;

using System;
using System.Collections.Generic;
using System.Data.Common;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore.Diagnostics;

/// <summary>
/// #858 review L5 — forces a REAL SQL Server deadlock (error 1205) on the hooked context, rather than faking the
/// exception. Before each of the first N commands that match, a competitor transaction at <c>DEADLOCK_PRIORITY HIGH</c>
/// (so the hooked context is always the victim) runs <c>holdSql</c> — locking a row the hooked command is about to need —
/// and then <c>wantSql</c>, which waits for a row the hooked transaction already holds. The hooked command then waits for
/// the competitor: a cycle SQL Server breaks by rolling the hooked transaction back. The competitor then rolls itself
/// back, so a retry finds everything released.
/// </summary>
public sealed class RealDeadlockHook : DbCommandInterceptor
{
    private readonly string _connectionString;
    private readonly Func<string, bool> _before;
    private readonly (string Sql, Guid Id) _hold;
    private readonly (string Sql, Guid Id) _want;
    private readonly int _deadlocks;
    private readonly List<Task> _competitors = [];

    /// <summary>Creates the hook.</summary>
    /// <param name="connectionString">The database both sides run on.</param>
    /// <param name="before">Selects (by SQL text) the hooked command each deadlock is staged before.</param>
    /// <param name="hold">The competitor's first statement (one <c>@id</c> parameter): the row the hooked command needs.</param>
    /// <param name="want">The competitor's second statement (one <c>@id</c> parameter): a row the hooked side holds.</param>
    /// <param name="deadlocks">How many deadlocks to stage (one per matching command, in order).</param>
    public RealDeadlockHook(string connectionString, Func<string, bool> before, (string Sql, Guid Id) hold, (string Sql, Guid Id) want, int deadlocks)
    {
        _connectionString = connectionString;
        _before = before;
        _hold = hold;
        _want = want;
        _deadlocks = deadlocks;
    }

    /// <summary>How many deadlocks were staged.</summary>
    public int Fired { get; private set; }

    /// <summary>Completes once every competitor has rolled back and closed.</summary>
    /// <returns>A task.</returns>
    public Task CompetitorsFinishedAsync() => Task.WhenAll(_competitors);

    /// <inheritdoc />
    public override async ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
        DbCommand command,
        CommandEventData eventData,
        InterceptionResult<int> result,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(command);
        if (Fired < _deadlocks && _before(command.CommandText))
        {
            Fired++;
            await Task.WhenAll(_competitors); // the previous competitor has released everything
            _competitors.Add(await StartCompetitorAsync());
        }

        return result;
    }

    private async Task<Task> StartCompetitorAsync()
    {
        var connection = new SqlConnection(_connectionString);
        await connection.OpenAsync();
        var transaction = (SqlTransaction)await connection.BeginTransactionAsync();
        await ExecuteAsync(connection, transaction, "SET DEADLOCK_PRIORITY HIGH;", id: null);
        await ExecuteAsync(connection, transaction, _hold.Sql, _hold.Id);

        // Blocks on the row the hooked transaction holds; the hooked command then blocks on ours: a cycle.
        var wants = ExecuteAsync(connection, transaction, _want.Sql, _want.Id);

        return Task.Run(async () =>
        {
            try
            {
                await wants;
                await transaction.RollbackAsync();
            }
            finally
            {
                await transaction.DisposeAsync();
                await connection.DisposeAsync();
            }
        });
    }

    private static async Task ExecuteAsync(SqlConnection connection, SqlTransaction transaction, string sql, Guid? id)
    {
        await using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = sql;
        if (id is { } value)
        {
            command.Parameters.AddWithValue("@id", value);
        }

        await command.ExecuteNonQueryAsync();
    }
}
