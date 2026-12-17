namespace Pulse.WebApi.Features.Social.AvatarLibrary;

using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Features.Ops.EngineContentSeed;
using Pulse.WebApi.Features.Social.PersonaAdmin;

/// <summary>The avatar library settings, bound from <see cref="SectionName"/> (persona-management 05, #57).</summary>
public sealed class AvatarLibraryOptions
{
    /// <summary>The configuration section the options bind from.</summary>
    public const string SectionName = "AvatarLibrary";

    /// <summary>The default folder, relative to the content root (the build copies it to the output).</summary>
    public const string DefaultPath = "AvatarLibrary";

    /// <summary>The library folder; a relative path resolves against the content root.</summary>
    public string Path { get; set; } = DefaultPath;
}

/// <summary>One image in the bundled avatar library.</summary>
/// <param name="Id">The item id: <c>{personaType}/{slug}</c>.</param>
/// <param name="PersonaType">The persona type folder it came from.</param>
/// <param name="Slug">The file name without its extension (<c>[a-z0-9-]</c>, at most 64).</param>
/// <param name="Kind"><see cref="AvatarLibraryCatalog.MarkKind"/> (an organization mark, in an org type folder) or <see cref="AvatarLibraryCatalog.PortraitKind"/> (a head-and-shoulders portrait).</param>
/// <param name="Label">The display label (from <c>library.json</c>, else from the slug).</param>
/// <param name="ContentType">The SNIFFED content type (png / jpeg / webp).</param>
/// <param name="FilePath">The absolute path of the file on disk (never serialized).</param>
public sealed record AvatarLibraryItem(
    string Id, string PersonaType, string Slug, string Kind, string Label, string ContentType, string FilePath);

/// <summary>
/// The bundled, rights-cleared avatar library (persona-management 05, #57; COR-024): the images under
/// <c>AvatarLibrary/{personaType}/</c>, scanned ONCE when the catalog is built (a singleton, built at startup by
/// <see cref="AvatarLibraryWarmup"/>). Drop-in: any <c>.png</c>, <c>.jpg</c>/<c>.jpeg</c> or <c>.webp</c> file in a type
/// folder is in the library after the next deploy, with no code change.
/// </summary>
/// <remarks>
/// <para>
/// <b>What is admitted.</b> A file in a KNOWN persona type folder (<see cref="PersonaTypeDefaults.PersonaTypes"/>), whose
/// name without the extension is a slug (lower-case <c>[a-z0-9-]</c>, at most 64), whose bytes SNIFF as png, jpeg or
/// webp (<see cref="MediaSniffer"/>; the extension is not trusted), and whose size is at most the image ceiling. Anything
/// else (an unknown folder, a bad slug, other bytes, an oversize file, a duplicate slug, a symbolic link or junction) is
/// skipped with a warning and is never served. A missing folder is an empty library plus a warning.
/// </para>
/// <para>
/// <b>Labels.</b> An optional <c>library.json</c> in a type folder (<c>[{ "file": "x.png", "label": "…" }]</c>) sets
/// labels; a label is sanitized (NFR-004) and bounded. Without one, the label comes from the slug ("citizen-01" →
/// "Citizen 01"). A malformed <c>library.json</c> is ignored with a warning.
/// </para>
/// <para>
/// <b>Not exercise data.</b> The library is bundled content, identical for every organization and exercise, so it carries
/// no scope. A pick is COPIED into the exercise's media before any persona uses it.
/// </para>
/// </remarks>
public sealed partial class AvatarLibraryCatalog
{
    /// <summary>The kind of an item in an org type folder (agency, news-outlet, weather-scientific, business).</summary>
    public const string MarkKind = "mark";

    /// <summary>The kind of an item in a human type folder (citizen, influencer, bad-actor).</summary>
    public const string PortraitKind = "portrait";

    /// <summary>The label file a type folder may carry.</summary>
    public const string LabelFileName = "library.json";

    /// <summary>The longest slug.</summary>
    public const int MaxSlugLength = 64;

    /// <summary>The longest label kept (longer labels are cut).</summary>
    public const int MaxLabelLength = 80;

    private static readonly HashSet<string> AllowedExtensions = new(StringComparer.OrdinalIgnoreCase) { ".png", ".jpg", ".jpeg", ".webp" };

    private static readonly HashSet<string> AllowedContentTypes = new(StringComparer.Ordinal) { "image/png", "image/jpeg", "image/webp" };

    private readonly Dictionary<string, AvatarLibraryItem> _byId;

    private AvatarLibraryCatalog(IReadOnlyList<AvatarLibraryItem> items)
    {
        Items = items;
        _byId = items.ToDictionary(item => item.Id, StringComparer.Ordinal);
    }

    /// <summary>Every admitted item, ordered by persona type, then label, then id.</summary>
    public IReadOnlyList<AvatarLibraryItem> Items { get; }

    /// <summary>Scans <paramref name="rootPath"/> once and builds the catalog.</summary>
    /// <param name="rootPath">The absolute library folder.</param>
    /// <param name="maxImageBytes">The image ceiling (files above it are skipped).</param>
    /// <param name="logger">Receives a warning for every skipped file or folder.</param>
    /// <returns>The catalog (empty when the folder is missing).</returns>
    public static AvatarLibraryCatalog Load(string rootPath, long maxImageBytes, ILogger logger)
    {
        ArgumentException.ThrowIfNullOrEmpty(rootPath);
        ArgumentNullException.ThrowIfNull(logger);

        if (!Directory.Exists(rootPath))
        {
            LogFolderMissing(logger, rootPath);
            return new AvatarLibraryCatalog([]);
        }

        var items = new List<AvatarLibraryItem>();
        foreach (var directory in Directory.EnumerateDirectories(rootPath).Order(StringComparer.Ordinal))
        {
            var personaType = System.IO.Path.GetFileName(directory);
            if (IsReparsePoint(directory))
            {
                LogSkipped(logger, "(root)", personaType, "symbolic links and junctions are not followed");
                continue;
            }

            if (!PersonaCastSeeder.IsKnownPersonaType(personaType) || !PersonaTypeDefaults.TryGet(personaType, out var defaults))
            {
                LogUnknownTypeFolder(logger, personaType);
                continue;
            }

            var labels = ReadLabels(directory, personaType, logger);
            var slugs = new HashSet<string>(StringComparer.Ordinal);
            foreach (var file in Directory.EnumerateFiles(directory).Order(StringComparer.Ordinal))
            {
                var fileName = System.IO.Path.GetFileName(file);
                // library.json is read above; dotfiles (the generator's .generated.json) are bookkeeping, not images.
                if (string.Equals(fileName, LabelFileName, StringComparison.OrdinalIgnoreCase) || fileName.StartsWith('.'))
                {
                    continue;
                }

                if (IsReparsePoint(file))
                {
                    LogSkipped(logger, personaType, fileName, "symbolic links and junctions are not followed");
                    continue;
                }

                var kind = string.Equals(defaults.Kind, Identity.Roster.CitizenPersonaFactory.OrgKind, StringComparison.Ordinal)
                    ? MarkKind
                    : PortraitKind;
                var item = TryAdmit(file, fileName, personaType, kind, labels, maxImageBytes, logger);
                if (item is null)
                {
                    continue;
                }

                if (!slugs.Add(item.Slug))
                {
                    LogSkipped(logger, personaType, fileName, "another file in the folder already has this name");
                    continue;
                }

                items.Add(item);
            }
        }

        foreach (var file in Directory.EnumerateFiles(rootPath))
        {
            LogSkipped(logger, "(root)", System.IO.Path.GetFileName(file), "files must sit in a persona type folder");
        }

        var ordered = items
            .OrderBy(item => item.PersonaType, StringComparer.Ordinal)
            .ThenBy(item => item.Label, StringComparer.OrdinalIgnoreCase)
            .ThenBy(item => item.Id, StringComparer.Ordinal)
            .ToList();
        LogLoaded(logger, ordered.Count, rootPath);
        return new AvatarLibraryCatalog(ordered);
    }

    /// <summary>Looks up an item by its id (<c>{personaType}/{slug}</c>, exact and case-sensitive).</summary>
    /// <param name="id">The id.</param>
    /// <param name="item">The item, when found.</param>
    /// <returns><c>true</c> when the library holds the id.</returns>
    public bool TryGet(string? id, [System.Diagnostics.CodeAnalysis.NotNullWhen(true)] out AvatarLibraryItem? item)
    {
        item = null;
        return id is not null && _byId.TryGetValue(id, out item);
    }

    /// <summary>Opens an item's file for reading, or <c>null</c> when the file has gone since startup.</summary>
    /// <param name="item">The item.</param>
    /// <returns>The stream (the caller disposes it), or <c>null</c>.</returns>
    public static Stream? OpenRead(AvatarLibraryItem item)
    {
        ArgumentNullException.ThrowIfNull(item);

        try
        {
            return new FileStream(item.FilePath, FileMode.Open, FileAccess.Read, FileShare.Read, bufferSize: 4096, FileOptions.Asynchronous);
        }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    /// <summary>The label a slug gets without a <c>library.json</c> entry: words split on '-', each capitalized.</summary>
    /// <param name="slug">The slug.</param>
    /// <returns>The label.</returns>
    public static string LabelFromSlug(string slug)
    {
        ArgumentNullException.ThrowIfNull(slug);

        var words = slug.Split('-', StringSplitOptions.RemoveEmptyEntries)
            .Select(word => char.ToUpper(word[0], CultureInfo.InvariantCulture) + word[1..]);
        var label = string.Join(' ', words);
        return label.Length == 0 ? slug : label;
    }

    /// <summary>Whether <paramref name="slug"/> follows the slug rule.</summary>
    /// <param name="slug">The candidate.</param>
    /// <returns><c>true</c> when it is 1–64 characters of <c>[a-z0-9-]</c>.</returns>
    public static bool IsSlug(string? slug) => slug is not null && SlugRegex().IsMatch(slug);

    /// <summary>
    /// Whether <paramref name="path"/> is a symbolic link or junction. The library serves only files that physically sit in
    /// the folder, so a link cannot pull in a file from elsewhere on the host. An unreadable entry counts as a link (skip).
    /// </summary>
    private static bool IsReparsePoint(string path)
    {
        try
        {
            return File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return true;
        }
    }

    private static AvatarLibraryItem? TryAdmit(
        string file,
        string fileName,
        string personaType,
        string kind,
        Dictionary<string, string> labels,
        long maxImageBytes,
        ILogger logger)
    {
        var extension = System.IO.Path.GetExtension(fileName);
        if (!AllowedExtensions.Contains(extension))
        {
            LogSkipped(logger, personaType, fileName, "only .png, .jpg, .jpeg and .webp files are read");
            return null;
        }

        var slug = System.IO.Path.GetFileNameWithoutExtension(fileName);
        if (!IsSlug(slug))
        {
            LogSkipped(logger, personaType, fileName, "the name must be lower-case letters, digits and hyphens, at most 64");
            return null;
        }

        long length;
        byte[] head;
        int headLength;
        try
        {
            length = new FileInfo(file).Length;
            using var stream = File.OpenRead(file);
            head = new byte[MediaSniffer.ReadHeadLength];
            headLength = stream.ReadAtLeast(head, head.Length, throwOnEndOfStream: false);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            LogSkipped(logger, personaType, fileName, "the file could not be read");
            return null;
        }

        if (length > maxImageBytes)
        {
            LogSkipped(logger, personaType, fileName, "the file is larger than the image limit");
            return null;
        }

        var sniffed = headLength == 0 ? null : MediaSniffer.Sniff(head.AsSpan(0, headLength));
        if (sniffed is null || sniffed.Kind != MediaKinds.Image || !AllowedContentTypes.Contains(sniffed.ContentType))
        {
            LogSkipped(logger, personaType, fileName, "the contents are not a PNG, JPEG or WebP image");
            return null;
        }

        var label = labels.TryGetValue(fileName, out var authored) ? authored : LabelFromSlug(slug);
        return new AvatarLibraryItem($"{personaType}/{slug}", personaType, slug, kind, label, sniffed.ContentType, file);
    }

    /// <summary>Reads a type folder's optional <c>library.json</c> into file name → sanitized label.</summary>
    private static Dictionary<string, string> ReadLabels(string directory, string personaType, ILogger logger)
    {
        var labels = new Dictionary<string, string>(StringComparer.Ordinal);
        var path = System.IO.Path.Combine(directory, LabelFileName);
        if (!File.Exists(path))
        {
            return labels;
        }

        try
        {
            using var document = JsonDocument.Parse(File.ReadAllBytes(path));
            if (document.RootElement.ValueKind != JsonValueKind.Array)
            {
                LogLabelsIgnored(logger, personaType);
                return labels;
            }

            foreach (var entry in document.RootElement.EnumerateArray())
            {
                if (entry.ValueKind == JsonValueKind.Object
                    && entry.TryGetProperty("file", out var file) && file.ValueKind == JsonValueKind.String
                    && entry.TryGetProperty("label", out var label) && label.ValueKind == JsonValueKind.String)
                {
                    var clean = PostSanitizer.Sanitize(label.GetString()!).Trim();
                    if (clean.Length > MaxLabelLength)
                    {
                        clean = clean[..MaxLabelLength].TrimEnd();
                    }

                    if (clean.Length > 0)
                    {
                        labels[file.GetString()!] = clean;
                    }
                }
            }
        }
        catch (Exception ex) when (ex is JsonException or IOException or UnauthorizedAccessException or InvalidOperationException)
        {
            LogLabelsIgnored(logger, personaType);
            labels.Clear();
        }

        return labels;
    }

    [GeneratedRegex("^[a-z0-9-]{1,64}$", RegexOptions.CultureInvariant)]
    private static partial Regex SlugRegex();

    [LoggerMessage(EventId = 1, Level = LogLevel.Warning, Message = "Avatar library folder {Path} does not exist; the library is empty.")]
    private static partial void LogFolderMissing(ILogger logger, string path);

    [LoggerMessage(EventId = 2, Level = LogLevel.Warning, Message = "Avatar library folder '{Folder}' is not a persona type; skipped.")]
    private static partial void LogUnknownTypeFolder(ILogger logger, string folder);

    [LoggerMessage(EventId = 3, Level = LogLevel.Warning, Message = "Avatar library file {Folder}/{File} skipped: {Reason}.")]
    private static partial void LogSkipped(ILogger logger, string folder, string file, string reason);

    [LoggerMessage(EventId = 4, Level = LogLevel.Warning, Message = "Avatar library labels in {Folder}/library.json could not be read; labels come from the file names.")]
    private static partial void LogLabelsIgnored(ILogger logger, string folder);

    [LoggerMessage(EventId = 5, Level = LogLevel.Information, Message = "Avatar library loaded: {Count} images from {Path}.")]
    private static partial void LogLoaded(ILogger logger, int count, string path);
}

/// <summary>
/// Builds the <see cref="AvatarLibraryCatalog"/> singleton when the host starts, so the scan (and its warnings) happen at
/// startup rather than on the first request.
/// </summary>
public sealed class AvatarLibraryWarmup : IHostedService
{
    private readonly IServiceProvider _services;

    /// <summary>Creates the warmup.</summary>
    /// <param name="services">The root provider.</param>
    public AvatarLibraryWarmup(IServiceProvider services)
    {
        ArgumentNullException.ThrowIfNull(services);
        _services = services;
    }

    /// <inheritdoc />
    public Task StartAsync(CancellationToken cancellationToken)
    {
        _ = _services.GetRequiredService<AvatarLibraryCatalog>();
        return Task.CompletedTask;
    }

    /// <inheritdoc />
    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;
}
