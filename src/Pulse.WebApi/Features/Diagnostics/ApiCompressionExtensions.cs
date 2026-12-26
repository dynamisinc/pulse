namespace Pulse.WebApi.Features.Diagnostics;

using System.IO.Compression;
using Microsoft.AspNetCore.ResponseCompression;

/// <summary>Compresses API answers, which are JSON lists that shrink to about a tenth (persona cast, feed).</summary>
public static class ApiCompressionExtensions
{
    /// <summary>Registers compression at the fastest level: the processor is what a burst runs short of.</summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection, for chaining.</returns>
    public static IServiceCollection AddApiCompression(this IServiceCollection services)
    {
        services.AddResponseCompression(options =>
        {
            options.EnableForHttps = true;
            options.Providers.Add<BrotliCompressionProvider>();
            options.Providers.Add<GzipCompressionProvider>();
        });
        services.Configure<BrotliCompressionProviderOptions>(options => options.Level = CompressionLevel.Fastest);
        services.Configure<GzipCompressionProviderOptions>(options => options.Level = CompressionLevel.Fastest);
        return services;
    }

    /// <summary>
    /// Compresses <c>/api</c> except <c>/api/auth</c>. Those answers carry session tokens, and compressing a secret over
    /// HTTPS can leak it through the length of the answer (BREACH). They are tiny anyway.
    /// </summary>
    /// <param name="app">The application pipeline.</param>
    /// <returns>The same pipeline, for chaining.</returns>
    public static IApplicationBuilder UseApiCompression(this IApplicationBuilder app)
        => app.UseWhen(
            context => context.Request.Path.StartsWithSegments("/api")
                && !context.Request.Path.StartsWithSegments("/api/auth"),
            branch => branch.UseResponseCompression());
}
