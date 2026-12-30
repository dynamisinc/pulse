namespace Pulse.WebApi.Features.Social;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Features.Social.Follows;
using Pulse.WebApi.Features.Social.PersonaAdmin;

/// <summary>
/// The read seam for exercise-scoped <see cref="Persona"/> instances (XC-005, COR-003) — the server-side
/// counterpart to the frontend's <c>resolvePersonas()</c>/<c>usePersonas()</c> (<c>personaService.ts</c>),
/// replacing <c>SEEDED_PERSONAS</c> as the production author source. Scope is inherited entirely from
/// <see cref="PulseDbContext"/>'s central read-side global query filter (COR-001) — this service never
/// applies or accepts its own <c>exerciseId</c> filter.
/// </summary>
/// <remarks>
/// <b>Profile images (demo-polish BP).</b> Each persona's avatar and banner (<see cref="Persona.AvatarMediaId"/>
/// / <see cref="Persona.BannerMediaId"/>) are signed into <c>avatarUrl</c> / <c>bannerUrl</c>: ONE scoped asset
/// lookup and ONE signer call per read, both skipped when no persona has an image. An image id that does not
/// resolve in scope yields no URL (DP-16: another exercise's asset is never signed). A signing FAILURE degrades
/// the read to personas without <c>avatarUrl</c>/<c>bannerUrl</c>, never a 500 (see
/// <see cref="SignProfileImagesAsync"/>).
/// </remarks>
public sealed partial class PersonaReadService
{
    private readonly PulseDbContext _dbContext;
    private readonly FollowService _followService;
    private readonly IMediaUrlSigner _mediaUrlSigner;
    private readonly ILogger<PersonaReadService> _logger;

    /// <summary>Creates the service with the injected persistence context, follow-graph read and URL signer.</summary>
    /// <param name="dbContext">The scoped EF Core context (already bound to the request's exercise scope).</param>
    /// <param name="followService">
    /// The follow graph (<c>profiles-social-graph/07</c>) the displayed counts compose from. Reading it at
    /// persona-read time is the RECORDED response seam for the composed counts: <c>GET /api/personas</c> is
    /// already the one unconditional persona read every consumer resolves against, and
    /// <c>05-audience-magnitude</c>'s formula needs both figures wherever a profile renders — so composing
    /// here avoids the second, client-sequenced round trip a dedicated follow-summary endpoint would force.
    /// </param>
    /// <param name="mediaUrlSigner">Signs the avatar/banner read URLs (BM, or the unconfigured fallback).</param>
    /// <param name="logger">Diagnostics for a signing failure the read degrades around; optional.</param>
    public PersonaReadService(
        PulseDbContext dbContext,
        FollowService followService,
        IMediaUrlSigner mediaUrlSigner,
        ILogger<PersonaReadService>? logger = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(followService);
        ArgumentNullException.ThrowIfNull(mediaUrlSigner);

        _dbContext = dbContext;
        _followService = followService;
        _mediaUrlSigner = mediaUrlSigner;
        _logger = logger ?? NullLogger<PersonaReadService>.Instance;
    }

    /// <summary>
    /// Reads every persona instance in the caller's resolved exercise scope, projected to the PARTICIPANT-safe
    /// <see cref="PersonaResponseDto"/> shape (no <c>personaType</c> — SOC-052/D1-008; see
    /// <see cref="PersonaEndpoints"/>). Relies entirely on <see cref="PulseDbContext"/>'s central query filter
    /// for isolation (COR-001) — an unresolved scope (<c>Guid.Empty</c>, per the context's fail-closed
    /// contract) yields an empty set here, but the endpoint itself refuses to even reach this call in that
    /// case.
    /// </summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Every persona instance in scope, in no particular guaranteed order.</returns>
    public async Task<IReadOnlyList<PersonaResponseDto>> GetParticipantPersonasAsync(CancellationToken cancellationToken)
    {
        var personas = await ReadScopedAsync(cancellationToken);
        var edges = await _followService.GetEdgeCountsAsync(cancellationToken);
        var urls = await SignProfileImagesAsync(personas, cancellationToken);

        return personas.ConvertAll(persona => PersonaResponseDto.FromPersona(
            persona,
            edges.InboundFor(persona.Id),
            edges.OutboundFor(persona.Id),
            UrlFor(persona.AvatarMediaId, urls),
            UrlFor(persona.BannerMediaId, urls)));
    }

    /// <summary>The staff list without archived personas (#53); see <see cref="GetStaffPersonasAsync(bool, CancellationToken)"/>.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Every active persona instance in scope.</returns>
    public Task<IReadOnlyList<StaffPersonaResponseDto>> GetStaffPersonasAsync(CancellationToken cancellationToken) =>
        GetStaffPersonasAsync(includeArchived: false, cancellationToken);

    /// <summary>
    /// The same exercise-scoped read projected to the STAFF <see cref="StaffPersonaResponseDto"/> shape, which
    /// additionally carries the COR-020 archetype. The endpoint calls this ONLY for a caller with a live
    /// staff-kind session; isolation is identical (the central filter, COR-001) — the staff widening is about
    /// WHICH FIELDS are projected, never which exercise's rows are visible.
    /// </summary>
    /// <param name="includeArchived">
    /// Whether archived personas are included (persona-management 01, #53). <c>false</c> (the default list) leaves them out.
    /// </param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Every (active, unless <paramref name="includeArchived"/>) persona instance in scope, in no particular order.</returns>
    public async Task<IReadOnlyList<StaffPersonaResponseDto>> GetStaffPersonasAsync(
        bool includeArchived, CancellationToken cancellationToken)
    {
        var personas = await ReadScopedAsync(cancellationToken);
        if (!includeArchived)
        {
            personas = personas.FindAll(persona => persona.ArchivedAt is null);
        }

        var edges = await _followService.GetEdgeCountsAsync(cancellationToken);
        var urls = await SignProfileImagesAsync(personas, cancellationToken);
        var held = await ReadHeldPersonaIdsAsync(cancellationToken);

        return personas.ConvertAll(persona => ToStaffDto(persona, edges, urls, held));
    }

    /// <summary>
    /// Reads ONE persona in the caller's resolved exercise scope, projected to the STAFF shape (with signed
    /// avatar/banner URLs) — the read-back the persona edit endpoint answers with. The lookup runs through the
    /// central query filter, so another exercise's persona is indistinguishable from an unknown id.
    /// </summary>
    /// <param name="personaId">The persona instance id.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The staff projection, or <c>null</c> when no such persona is in scope.</returns>
    public async Task<StaffPersonaResponseDto?> GetStaffPersonaAsync(Guid personaId, CancellationToken cancellationToken)
    {
        var persona = await _dbContext.Personas
            .AsNoTracking()
            .FirstOrDefaultAsync(candidate => candidate.Id == personaId, cancellationToken);

        if (persona is null)
        {
            return null;
        }

        var edges = await _followService.GetEdgeCountsAsync(cancellationToken);
        var urls = await SignProfileImagesAsync([persona], cancellationToken);
        var held = await ReadHeldPersonaIdsAsync(cancellationToken);

        return ToStaffDto(persona, edges, urls, held);
    }

    private static StaffPersonaResponseDto ToStaffDto(
        Persona persona, FollowEdgeCounts edges, IReadOnlyDictionary<Guid, string> urls, HashSet<Guid> held) =>
        StaffPersonaResponseDto.FromPersona(
            persona,
            edges.InboundFor(persona.Id),
            edges.OutboundFor(persona.Id),
            UrlFor(persona.AvatarMediaId, urls),
            UrlFor(persona.BannerMediaId, urls),
            held.Contains(persona.Id));

    private static string? UrlFor(Guid? mediaId, IReadOnlyDictionary<Guid, string> urls) =>
        mediaId is { } id ? urls.GetValueOrDefault(id) : null;

    /// <summary>
    /// Signs every avatar and banner on the page: one scoped asset query and one signer call, both skipped when
    /// no persona has an image (so a host with no media storage never reaches the signer).
    /// </summary>
    /// <remarks>
    /// <b>A signing failure degrades the read, never fails it</b> — the same rule as
    /// <c>ParticipantPostProjector.SignAsync</c>. A storage hiccup (a delegation-key fetch that fails or times out,
    /// RBAC not yet propagated, an unconfigured provider while persona images exist) must not 500
    /// <c>GET /api/personas</c>, which every participant author/handle lookup resolves against. The failure is
    /// logged ONCE (the exception and the asset count; never a URL or blob name) and answered with an empty URL
    /// map, so <c>avatarUrl</c>/<c>bannerUrl</c> are omitted while the personas are still served. Two exceptions
    /// are NOT absorbed: cancellation, and <see cref="ExerciseScopeViolationException"/> — a scope mismatch is an
    /// isolation signal and must fail closed. All three reads (participant, staff list, staff single) come here.
    /// </remarks>
    private async Task<IReadOnlyDictionary<Guid, string>> SignProfileImagesAsync(
        IReadOnlyCollection<Persona> personas, CancellationToken cancellationToken)
    {
        var mediaIds = personas
            .SelectMany(persona => new[] { persona.AvatarMediaId, persona.BannerMediaId })
            .OfType<Guid>()
            .Distinct()
            .ToArray();

        if (mediaIds.Length == 0)
        {
            return new Dictionary<Guid, string>();
        }

        var assets = await _dbContext.MediaAssets
            .AsNoTracking()
            .Where(asset => mediaIds.Contains(asset.Id))
            .ToListAsync(cancellationToken);

        if (assets.Count == 0)
        {
            return new Dictionary<Guid, string>();
        }

        try
        {
            return await _mediaUrlSigner.GetReadUrlsAsync(assets, cancellationToken);
        }
#pragma warning disable CA1031 // A storage fault must degrade the read to image-less personas, never fail it.
        catch (Exception ex) when (ex is not OperationCanceledException and not ExerciseScopeViolationException)
        {
            LogProfileImageSigningFailed(ex, assets.Count);
            return new Dictionary<Guid, string>();
        }
#pragma warning restore CA1031
    }

    /// <summary>
    /// The personas a participant plays in the resolved exercise (#1102), by the rule the cast switch and archive already
    /// refuse on (<see cref="PersonaAdminQueries.IsParticipantBoundAsync"/>): an active participant or PIO enrollment,
    /// or the citizen account made for a participant who now posts as an organization (#1099).
    /// </summary>
    private async Task<HashSet<Guid>> ReadHeldPersonaIdsAsync(CancellationToken cancellationToken)
    {
        var ids = await _dbContext.Enrollments.Active()
            .Where(row => row.PersonaId != null
                && (row.Role == EnrollmentRoles.Participant || row.Role == EnrollmentRoles.Pio))
            .Select(row => row.PersonaId!.Value)
            .ToListAsync(cancellationToken);
        var own = await _dbContext.Accounts
            .Where(row => row.CitizenPersonaId != null)
            .Select(row => row.CitizenPersonaId!.Value)
            .ToListAsync(cancellationToken);
        return [.. ids, .. own];
    }

    /// <summary>The one scoped entity read both projections share (central query filter only, COR-001).</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The in-scope persona entities.</returns>
    private Task<List<Persona>> ReadScopedAsync(CancellationToken cancellationToken) =>
        _dbContext.Personas
            .AsNoTracking()
            .ToListAsync(cancellationToken);

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Warning,
        Message = "Signing {AssetCount} profile image asset(s) failed; the personas are served without avatarUrl/bannerUrl.")]
    private partial void LogProfileImageSigningFailed(Exception exception, int assetCount);
}
