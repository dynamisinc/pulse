namespace Pulse.WebApi.Features.DeviceCheck;

using System.IO;
using Azure;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Media;

/// <summary>
/// A tiny test picture in the same storage as exercise pictures, which browsers load from a different host than the API. A web
/// filter that blocks only that host leaves every post without its picture, and nothing else would show it.
/// </summary>
public sealed partial class DeviceCheckImage
{
    // Belongs to no exercise. The signer only signs inside the scope's exercise, so the scope is set to this id.
    private static readonly Guid ProbeScope = Guid.Parse("00000000-0000-0000-0000-00000000c4ec");

    // A 1x1 PNG.
    private static readonly byte[] Png = Convert.FromBase64String(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==");

    private readonly IServiceScopeFactory _scopeFactory;
    private readonly ILogger<DeviceCheckImage> _logger;

    // Well under the page's 12-second limit: slow storage must never read as "this network blocks Pulse".
    private static readonly TimeSpan StorageLimit = TimeSpan.FromSeconds(5);

    private volatile bool _stored;

    /// <summary>Creates the picture source.</summary>
    /// <param name="scopeFactory">Opens a scope of its own, so the request's exercise is never touched.</param>
    /// <param name="logger">Logs storage failures.</param>
    public DeviceCheckImage(IServiceScopeFactory scopeFactory, ILogger<DeviceCheckImage> logger)
    {
        ArgumentNullException.ThrowIfNull(scopeFactory);
        ArgumentNullException.ThrowIfNull(logger);
        _scopeFactory = scopeFactory;
        _logger = logger;
    }

    /// <summary>A short-lived address of the test picture.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The address, or null when this server has no picture storage or it is failing: then nothing can be said.</returns>
    public async Task<string?> GetUrlAsync(CancellationToken cancellationToken)
    {
        await using var scope = _scopeFactory.CreateAsyncScope();
        var store = scope.ServiceProvider.GetService<IMediaStore>();
        if (store is not { IsConfigured: true }
            || scope.ServiceProvider.GetRequiredService<IExerciseContext>() is not ExerciseContext exerciseContext)
        {
            return null;
        }

        exerciseContext.CurrentExerciseId = ProbeScope;
        var asset = new MediaAsset
        {
            Id = ProbeScope,
            ExerciseId = ProbeScope,
            Kind = MediaKinds.Image,
            ContentType = "image/png",
            BlobName = MediaBlobNames.Build(ProbeScope, ProbeScope, "png"),
            OriginalFileName = "device-check.png",
            UploadedByHumanId = "system",
        };

        using var limit = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        limit.CancelAfter(StorageLimit);
        try
        {
            await StoreOnceAsync(store, asset, limit.Token).ConfigureAwait(false);
            return await scope.ServiceProvider.GetRequiredService<IMediaUrlSigner>()
                .GetReadUrlAsync(asset, limit.Token).ConfigureAwait(false);
        }
#pragma warning disable CA1031 // A storage fault must not read as "your network blocks pictures": the page says it was not checked.
        catch (Exception ex) when (!cancellationToken.IsCancellationRequested)
#pragma warning restore CA1031
        {
            LogFailed(ex);
            return null;
        }
    }

    private async Task StoreOnceAsync(IMediaStore store, MediaAsset asset, CancellationToken cancellationToken)
    {
        if (_stored)
        {
            return;
        }

        try
        {
            using var content = new MemoryStream(Png, writable: false);
            await store.SaveAsync(asset.BlobName, asset.ContentType, content, Png.Length, cancellationToken).ConfigureAwait(false);
        }
        catch (RequestFailedException ex) when (ex.Status is 409 or 412)
        {
            // Another check, or an earlier process, already stored it.
        }
        catch (IOException) when (store is LocalFileMediaStore)
        {
            // The Development store refuses an existing file the same way.
        }

        _stored = true;
    }

    [LoggerMessage(
        Level = LogLevel.Warning,
        Message = "The device check could not prepare its test picture; visitors are told pictures were not checked.")]
    private partial void LogFailed(Exception exception);
}
