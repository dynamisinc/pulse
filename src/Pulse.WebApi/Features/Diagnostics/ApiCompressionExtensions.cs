namespace Pulse.WebApi.Features.Diagnostics;

using System.IO.Compression;
using Microsoft.AspNetCore.ResponseCompression;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using Microsoft.Net.Http.Headers;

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
        services.Replace(ServiceDescriptor.Singleton<IResponseCompressionProvider, SkipNoStoreCompressionProvider>());
        services.Configure<BrotliCompressionProviderOptions>(options => options.Level = CompressionLevel.Fastest);
        services.Configure<GzipCompressionProviderOptions>(options => options.Level = CompressionLevel.Fastest);
        return services;
    }

    /// <summary>
    /// Compresses <c>/api</c> except answers that can carry a secret: <c>/api/auth</c> (session tokens) and every answer
    /// marked <c>no-store</c> (join links, day words, temporary passwords). Compressing a secret over HTTPS can leak it
    /// through the length of the answer (BREACH).
    /// </summary>
    /// <param name="app">The application pipeline.</param>
    /// <returns>The same pipeline, for chaining.</returns>
    public static IApplicationBuilder UseApiCompression(this IApplicationBuilder app)
        => app.UseWhen(
            context => context.Request.Path.StartsWithSegments("/api")
                && !context.Request.Path.StartsWithSegments("/api/auth"),
            branch => branch.UseResponseCompression());

    /// <summary>
    /// The framework's provider, except that a <c>no-store</c> answer is sent plain. Every route that answers with a
    /// credential already marks it so (<c>NoStoreEndpointFilter</c>), which a list of paths here could fall behind.
    /// </summary>
    private sealed class SkipNoStoreCompressionProvider(IServiceProvider services, IOptions<ResponseCompressionOptions> options)
        : ResponseCompressionProvider(services, options)
    {
        /// <inheritdoc />
        public override bool ShouldCompressResponse(HttpContext context)
            => !(CacheControlHeaderValue.TryParse(context.Response.Headers.CacheControl.ToString(), out var cache) && cache.NoStore)
                && base.ShouldCompressResponse(context);
    }
}
