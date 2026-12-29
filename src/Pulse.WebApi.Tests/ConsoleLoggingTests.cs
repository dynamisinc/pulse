namespace Pulse.WebApi.Tests;

using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Console;
using Microsoft.Extensions.Options;

/// <summary>
/// #1013: what the REAL host writes to its console. A console that is not being read must never block requests, and a
/// deployed app must not write every SQL command there (140,000 lines in four minutes with 100 users).
/// </summary>
public class ConsoleLoggingTests
{
    private const string SqlCommands = "Microsoft.EntityFrameworkCore.Database.Command";

    [Fact]
    public void AFullConsoleQueue_DropsLines_AndNeverBlocks()
    {
        using var factory = new WebApplicationFactory<Program>();

        factory.Services.GetRequiredService<IOptions<ConsoleLoggerOptions>>().Value.QueueFullMode
            .Should().Be(ConsoleLoggerQueueFullMode.DropWrite);
    }

    [Theory]
    [InlineData("Production", false)]
    [InlineData("Development", true)]
    public void SqlCommands_AreLoggedOnlyInDevelopment_ButFailuresAlways(string environment, bool logged)
    {
        using var factory = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder.UseEnvironment(environment));
        var logger = factory.Services.GetRequiredService<ILoggerFactory>().CreateLogger(SqlCommands);

        logger.IsEnabled(LogLevel.Information).Should().Be(logged);
        logger.IsEnabled(LogLevel.Error).Should().BeTrue();
    }
}
