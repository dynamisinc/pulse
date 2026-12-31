namespace Pulse.WebApi.Features.ExerciseConfiguration.Branding;

using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Media;

/// <summary>
/// Reads the branding of the resolved exercise's participant sign-in pages, and signs its logo for the settings editor too.
/// </summary>
/// <remarks>
/// <b>Isolation (COR-001).</b> The exercise is only ever the server-resolved <see cref="IExerciseContext"/>. The logo row is
/// read through the central query filter, so an id naming another exercise's file finds nothing.
/// </remarks>
public sealed partial class SignInBrandingService
{
    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly ILogger<SignInBrandingService> _logger;
    private readonly IMediaUrlSigner? _mediaUrlSigner;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The database.</param>
    /// <param name="exerciseContext">The server-resolved exercise.</param>
    /// <param name="logger">The logger.</param>
    /// <param name="mediaUrlSigner">Signs the logo; without one there is no logo.</param>
    public SignInBrandingService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        ILogger<SignInBrandingService> logger,
        IMediaUrlSigner? mediaUrlSigner = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(logger);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _logger = logger;
        _mediaUrlSigner = mediaUrlSigner;
    }

    /// <summary>The resolved exercise's branding, or <c>null</c> when there is no such exercise.</summary>
    /// <param name="cancellationToken">Cancels the read.</param>
    /// <returns>The branding, with <c>null</c> for everything not set.</returns>
    public async Task<SignInBrandingDto?> ReadAsync(CancellationToken cancellationToken = default)
    {
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return null;
        }

        // org-scope-exempt(ResolvedScope): exerciseId is the server-resolved scope, never a request field, so the row read
        // is the exercise at this address.
        var brand = await _dbContext.Exercises
            .AsNoTracking()
            .Where(e => e.Id == exerciseId)
            .Select(e => new { e.BrandName, e.BrandPrimary, e.BrandAccent, e.BrandSurface, e.BrandLogoMediaId })
            .FirstOrDefaultAsync(cancellationToken);

        return brand is null
            ? null
            : new SignInBrandingDto
            {
                Name = brand.BrandName,
                LogoUrl = await SignLogoAsync(brand.BrandLogoMediaId, cancellationToken),
                Primary = brand.BrandPrimary,
                Accent = brand.BrandAccent,
                Surface = brand.BrandSurface,
            };
    }

    /// <summary>Whether <paramref name="mediaId"/> is an image of the resolved exercise.</summary>
    /// <param name="mediaId">The candidate logo.</param>
    /// <param name="cancellationToken">Cancels the read.</param>
    /// <returns><c>true</c> when it can be used as the logo.</returns>
    public Task<bool> IsUsableLogoAsync(Guid mediaId, CancellationToken cancellationToken = default) =>
        _dbContext.MediaAssets.AsNoTracking()
            .AnyAsync(asset => asset.Id == mediaId && asset.Kind == MediaKinds.Image, cancellationToken);

    /// <summary>
    /// A read URL for that one image, or <c>null</c> when there is none. Storage trouble costs the logo, never the page.
    /// </summary>
    /// <param name="mediaId">The stored logo id.</param>
    /// <param name="cancellationToken">Cancels the read.</param>
    /// <returns>The URL.</returns>
    public async Task<string?> SignLogoAsync(Guid? mediaId, CancellationToken cancellationToken = default)
    {
        if (mediaId is not { } id || _mediaUrlSigner is null)
        {
            return null;
        }

        var asset = await _dbContext.MediaAssets
            .AsNoTracking()
            .FirstOrDefaultAsync(row => row.Id == id && row.Kind == MediaKinds.Image, cancellationToken);
        if (asset is null)
        {
            return null;
        }

        try
        {
            return await _mediaUrlSigner.GetReadUrlAsync(asset, cancellationToken);
        }
#pragma warning disable CA1031 // A storage fault must degrade to a page without a logo, never fail it.
        catch (Exception ex) when (ex is not OperationCanceledException and not ExerciseScopeViolationException)
        {
            LogLogoSigningFailed(ex);
            return null;
        }
#pragma warning restore CA1031
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Warning,
        Message = "Signing the exercise logo failed; the page is served without it.")]
    private partial void LogLogoSigningFailed(Exception exception);
}
