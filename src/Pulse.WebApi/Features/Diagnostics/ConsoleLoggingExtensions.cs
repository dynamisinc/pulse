namespace Pulse.WebApi.Features.Diagnostics;

using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Console;

/// <summary>Keeps console logging from ever holding up the app (#1013).</summary>
public static class ConsoleLoggingExtensions
{
    /// <summary>
    /// Drops console lines when the console cannot keep up, instead of waiting for it. The default waits: once 2,500
    /// messages are queued, EVERY thread that logs blocks until the reader catches up. In a local 100-user run with a
    /// console reader paused for 45 seconds, requests hung for up to 22 seconds. The console logger reports how many
    /// messages it dropped, and Application Insights has its own queue, so nothing is lost there.
    /// </summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection, for chaining.</returns>
    public static IServiceCollection AddNonBlockingConsoleLogging(this IServiceCollection services)
        => services.Configure<ConsoleLoggerOptions>(options => options.QueueFullMode = ConsoleLoggerQueueFullMode.DropWrite);
}
