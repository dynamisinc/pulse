namespace Pulse.WebApi.Data;

using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;

/// <summary>
/// Recognizes SQL Server's deadlock-victim error (1205) however EF surfaces it: raw from an <c>ExecuteUpdate</c>, or
/// wrapped by <c>SaveChanges</c> / a transaction call. SQL Server rolls the victim's whole transaction back, so a caller
/// that catches it has changed nothing and may retry from the top.
/// </summary>
public static class SqlDeadlock
{
    /// <summary>SQL Server's "transaction was deadlocked … chosen as the deadlock victim" error number.</summary>
    public const int DeadlockVictimErrorNumber = 1205;

    /// <summary>Whether <paramref name="exception"/> (or any exception it wraps) is the deadlock-victim error.</summary>
    /// <param name="exception">The caught exception.</param>
    /// <returns><c>true</c> for a deadlock victim.</returns>
    public static bool IsDeadlock(Exception? exception)
    {
        for (var current = exception; current is not null; current = current.InnerException)
        {
            if (current is SqlException { Number: DeadlockVictimErrorNumber })
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>
    /// Runs a READ-ONLY query, retrying it ONCE if it is chosen as a deadlock victim — but only outside a transaction,
    /// where the victim lost nothing but that one statement. Under locking READ COMMITTED (not production's RCSI) a read
    /// by a secondary index (e.g. a sign-in's person-by-email) holds a shared lock on the index key while it waits for a
    /// row another transaction has locked; if that transaction then needs the same key (an email change, a delete that
    /// clears the email), SQL Server ends the read. The retry waits on the changed key and reads the committed state.
    /// Inside a transaction the whole transaction was rolled back, so the error is rethrown for the caller's own retry.
    /// </summary>
    /// <typeparam name="T">The read's result.</typeparam>
    /// <param name="dbContext">The context the read runs on (checked for an open transaction).</param>
    /// <param name="read">The read; called again on a retry, so it must build its query afresh and write nothing.</param>
    /// <returns>The read's result.</returns>
    public static async Task<T> RetryReadOnceAsync<T>(DbContext dbContext, Func<Task<T>> read)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(read);
        try
        {
            return await read();
        }
        catch (Exception exception) when (IsDeadlock(exception) && dbContext.Database.CurrentTransaction is null)
        {
            return await read();
        }
    }
}
