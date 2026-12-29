namespace Pulse.WebApi.Features.CadenceLink;

using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Identity.Sessions;

/// <summary>
/// Signs in a request that Cadence makes with an exercise's key (#529). It handles the integration routes only. A missing,
/// unknown or revoked key, or one whose maker has been disabled, leaves nobody signed in, so the request is a 401.
/// </summary>
/// <remarks>
/// Runs after session authentication, so the key decides the exercise whatever host or session the request also carries,
/// and before anything builds the request's <see cref="PulseDbContext"/>, which reads the scope once in its constructor.
/// That is why the key is looked up in a scope of its own.
/// </remarks>
public sealed class CadenceLinkMiddleware
{
    /// <summary>The header that carries the key.</summary>
    public const string KeyHeaderName = "X-Pulse-Link-Key";

    /// <summary>The routes a key opens.</summary>
    public static readonly PathString RoutePrefix = new("/api/integrations/cadence");

    private const int MaxKeyLength = 256;

    private static readonly TimeSpan LastUsedPrecision = TimeSpan.FromMinutes(1);

    private readonly RequestDelegate _next;
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly TimeProvider _timeProvider;

    /// <summary>Creates the middleware.</summary>
    /// <param name="next">The next middleware.</param>
    /// <param name="scopeFactory">Makes the lookup's own scope.</param>
    /// <param name="timeProvider">The clock.</param>
    public CadenceLinkMiddleware(RequestDelegate next, IServiceScopeFactory scopeFactory, TimeProvider timeProvider)
    {
        ArgumentNullException.ThrowIfNull(next);
        ArgumentNullException.ThrowIfNull(scopeFactory);
        ArgumentNullException.ThrowIfNull(timeProvider);

        _next = next;
        _scopeFactory = scopeFactory;
        _timeProvider = timeProvider;
    }

    /// <summary>Signs the request in, refuses it, or passes a request for any other route straight on.</summary>
    /// <param name="context">The request.</param>
    /// <param name="exerciseContext">The request's exercise scope.</param>
    /// <param name="options">The switch.</param>
    /// <returns>A task.</returns>
    public async Task InvokeAsync(HttpContext context, IExerciseContext exerciseContext, IOptionsSnapshot<CadenceLinkOptions> options)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(options);

        if (!context.Request.Path.StartsWithSegments(RoutePrefix))
        {
            await _next(context);
            return;
        }

        var key = context.Request.Headers[KeyHeaderName].ToString().Trim();
        if (!options.Value.Enabled
            || key.Length is 0 or > MaxKeyLength
            || exerciseContext is not ExerciseContext settableContext
            || await FindAsync(key, context.RequestAborted) is not { } link)
        {
            // Nobody is signed in, whatever session came along, so the default-deny gate refuses it as it does any other.
            context.User = new ClaimsPrincipal(new ClaimsIdentity());
            await _next(context);
            return;
        }

        settableContext.CurrentExerciseId = link.ExerciseId;
        context.SetCadenceLinkCaller(link.Id, link.StaffUserId);
        context.User = SessionPrincipal.Create(new AuthenticatedSession
        {
            SessionId = link.Id,
            ExerciseId = link.ExerciseId,
            Kind = "staff",
            StaffUserId = link.StaffUserId,
            PrincipalId = link.StaffUserId.ToString(),
            ActingHumanId = link.StaffUserId.ToString(),
        });

        await _next(context);
    }

    private async Task<LinkFacts?> FindAsync(string key, CancellationToken cancellationToken)
    {
        await using var scope = _scopeFactory.CreateAsyncScope();
        var dbContext = scope.ServiceProvider.GetRequiredService<PulseDbContext>();
        var keyHash = SessionTokens.Hash(key);

        // The scope filter is bypassed because this read is what discovers the exercise. The key's hash is unique, so it
        // can reach only the one row whose secret the caller already holds.
        var link = await dbContext.CadenceLinkKeys
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(row => row.KeyHash == keyHash)
            // org-scope-exempt(OwnIdentity): the person is the one named by that row, never a request value.
            .Where(row => dbContext.People.Any(person => person.Id == row.CreatedByStaffUserId && person.DisabledAt == null))
            .Select(row => new LinkFacts(row.Id, row.ExerciseId, row.CreatedByStaffUserId, row.LastUsedAt))
            .SingleOrDefaultAsync(cancellationToken);
        if (link is null)
        {
            return null;
        }

        var now = _timeProvider.GetUtcNow();
        if (link.LastUsedAt is not { } lastUsed || now - lastUsed >= LastUsedPrecision)
        {
            await dbContext.CadenceLinkKeys
                .IgnoreQueryFilters()
                .Where(row => row.Id == link.Id && row.KeyHash == keyHash)
                .ExecuteUpdateAsync(update => update.SetProperty(row => row.LastUsedAt, now), cancellationToken);
        }

        return link;
    }

    private sealed record LinkFacts(Guid Id, Guid ExerciseId, Guid StaffUserId, DateTimeOffset? LastUsedAt);
}
