namespace Pulse.WebApi.Features.DeviceCheck;

using System.Threading;
using Microsoft.AspNetCore.SignalR;

/// <summary>
/// The live-updates part of the device check (exercise-isolation story 09): the same transport as the exercise hub, for a
/// visitor with no session. It joins no group, reads no data, and answers one question: did a message make it both ways.
/// </summary>
/// <remarks>
/// Anyone can connect, so a connection is cut after <see cref="MaxLifetime"/> and only <see cref="MaxConnections"/> may be open
/// at once. Beyond that a new one is refused, and the page says the check could not be made.
/// </remarks>
public sealed class DeviceCheckHub : Hub
{
    /// <summary>Open checks allowed at once: several meetings' worth of people opening the link together.</summary>
    internal const int MaxConnections = 200;

    /// <summary>How long a check may stay connected.</summary>
    internal static readonly TimeSpan MaxLifetime = TimeSpan.FromSeconds(30);

    private static readonly object CountedKey = new();
    private static int _open;

    /// <summary>Answers the page's test message.</summary>
    /// <returns>Always <c>true</c>.</returns>
    public bool Ping() => true;

    /// <inheritdoc />
    public override Task OnConnectedAsync()
    {
        if (Interlocked.Increment(ref _open) > MaxConnections)
        {
            Interlocked.Decrement(ref _open);
            Context.Abort();
            return Task.CompletedTask;
        }

        Context.Items[CountedKey] = true;
        _ = CutLaterAsync(Context);
        return base.OnConnectedAsync();
    }

    /// <inheritdoc />
    public override Task OnDisconnectedAsync(Exception? exception)
    {
        if (Context.Items.Remove(CountedKey))
        {
            Interlocked.Decrement(ref _open);
        }

        return base.OnDisconnectedAsync(exception);
    }

    private static async Task CutLaterAsync(HubCallerContext connection)
    {
        await Task.Delay(MaxLifetime, connection.ConnectionAborted).ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
        connection.Abort();
    }
}
