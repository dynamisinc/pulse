namespace Pulse.SiteHost;

using System.Collections.Frozen;
using System.IO.Compression;
using System.Security.Cryptography;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Net.Http.Headers;

/// <summary>
/// The built site, held in memory (about 5 MB) and answered by the rules in its own <c>staticwebapp.config.json</c>. It is the
/// same for every address: the page tells the API which address it was opened at, and the API decides which exercise that is
/// (#322). So nothing here reads the host name, and an address with no exercise shows the site's own "not found" notice.
/// </summary>
public sealed class StaticSite
{
    private const string RulesFile = "/staticwebapp.config.json";
    private const string HtmlType = "text/html";

    /// <summary>What a Static Web App adds to every answer beside the configured headers (read from the live site, 30 Dec 2026).</summary>
    private static readonly (string Name, string Value)[] PlatformHeaders =
    [
        (HeaderNames.StrictTransportSecurity, "max-age=10886400"),
        ("Referrer-Policy", "same-origin"),
        (HeaderNames.XContentTypeOptions, "nosniff"),
    ];

    private readonly SiteRules _rules;
    private readonly FrozenDictionary<string, SiteFile> _files;

    private StaticSite(SiteRules rules, FrozenDictionary<string, SiteFile> files)
    {
        _rules = rules;
        _files = files;
    }

    /// <summary>Reads the site from a folder.</summary>
    /// <param name="folder">The output of the frontend build.</param>
    /// <returns>The site.</returns>
    /// <exception cref="InvalidOperationException">The folder holds no site.</exception>
    public static StaticSite Load(string folder)
    {
        var types = new FileExtensionContentTypeProvider();
        var files = (Directory.Exists(folder) ? Directory.GetFiles(folder, "*", SearchOption.AllDirectories) : [])
            .AsParallel()
            .Select(file => (Path: "/" + Path.GetRelativePath(folder, file).Replace('\\', '/'), Content: File.ReadAllBytes(file)))
            .ToDictionary(
                file => file.Path,
                file => SiteFile.Create(file.Content, types.TryGetContentType(file.Path, out var type) ? type : "application/octet-stream"),
                StringComparer.Ordinal);

        if (!files.ContainsKey("/index.html") || !files.Remove(RulesFile, out var rules))
        {
            throw new InvalidOperationException($"There is no built site in '{folder}': index.html and staticwebapp.config.json are both needed.");
        }

        return new StaticSite(SiteRules.Parse(System.Text.Encoding.UTF8.GetString(rules.Content)), files.ToFrozenDictionary(StringComparer.Ordinal));
    }

    /// <summary>Answers one request.</summary>
    /// <param name="context">The request.</param>
    /// <returns>A task that ends when the answer is written.</returns>
    public Task ServeAsync(HttpContext context)
    {
        var response = context.Response;
        foreach (var (name, value) in PlatformHeaders)
        {
            response.Headers[name] = value;
        }

        foreach (var (name, value) in _rules.GlobalHeaders)
        {
            response.Headers[name] = value;
        }

        if (!HttpMethods.IsGet(context.Request.Method) && !HttpMethods.IsHead(context.Request.Method))
        {
            response.Headers.Allow = "GET, HEAD";
            response.StatusCode = StatusCodes.Status405MethodNotAllowed;
            return Task.CompletedTask;
        }

        var path = context.Request.Path.Value is { Length: > 1 } requested ? requested : "/index.html";
        var route = _rules.RouteFor(path);
        if (!_files.TryGetValue(route?.Rewrite ?? path, out var file)
            && !(_rules.FallbackFor(path) is { } page && _files.TryGetValue(page, out file)))
        {
            // Never the route's own cache rule: a script missed during a deployment would stay missing for a year.
            response.Headers.CacheControl = "no-store";
            response.StatusCode = StatusCodes.Status404NotFound;
            return Task.CompletedTask;
        }

        response.Headers.CacheControl = "public, must-revalidate, max-age=30";
        foreach (var (name, value) in route?.Headers ?? [])
        {
            response.Headers[name] = value;
        }

        return file.WriteAsync(context);
    }

    /// <summary>One file, with its compressed form when that is smaller.</summary>
    private sealed record SiteFile(byte[] Content, byte[]? Brotli, string ContentType, string Tag)
    {
        public static SiteFile Create(byte[] content, string contentType)
        {
            var isText = contentType.StartsWith("text/", StringComparison.Ordinal)
                || contentType is "application/json" or "application/manifest+json" or "image/svg+xml";
            return new SiteFile(
                content,
                isText ? Compress(content) : null,
                contentType == HtmlType ? "text/html; charset=utf-8" : contentType,
                Convert.ToHexStringLower(SHA256.HashData(content))[..32]);
        }

        public Task WriteAsync(HttpContext context)
        {
            if (Brotli is not null)
            {
                context.Response.Headers.Vary = HeaderNames.AcceptEncoding;
                if (AcceptsBrotli(context.Request))
                {
                    context.Response.Headers.ContentEncoding = "br";
                    return Results.Bytes(Brotli, ContentType, entityTag: new EntityTagHeaderValue($"\"{Tag}-br\"")).ExecuteAsync(context);
                }
            }

            return Results
                .Bytes(Content, ContentType, enableRangeProcessing: true, entityTag: new EntityTagHeaderValue($"\"{Tag}\""))
                .ExecuteAsync(context);
        }

        private static bool AcceptsBrotli(HttpRequest request) =>
            request.GetTypedHeaders().AcceptEncoding.Any(encoding => encoding.Value == "br" && encoding.Quality is not 0);

        private static byte[]? Compress(byte[] content)
        {
            using var buffer = new MemoryStream();
            using (var brotli = new BrotliStream(buffer, CompressionLevel.Optimal, leaveOpen: true))
            {
                brotli.Write(content);
            }

            return buffer.Length < content.Length ? buffer.ToArray() : null;
        }
    }
}
