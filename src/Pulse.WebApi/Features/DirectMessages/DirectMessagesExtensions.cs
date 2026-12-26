namespace Pulse.WebApi.Features.DirectMessages;

using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using Pulse.WebApi.Features.DirectMessages.Staff;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.Social.Follows;

/// <summary>
/// The direct-messages slice's composition (feature direct-messages, F2.7): <see cref="AddDirectMessages"/> and
/// <see cref="MapDirectMessages"/>, the only two lines <c>Program.cs</c> carries for the whole feature. Stories 02 and 03
/// fill the staff stubs this maps (<see cref="StaffDmSendEndpoints"/>, <see cref="StaffDmReadEndpoints"/>) without editing
/// <c>Program.cs</c> or this file.
/// </summary>
/// <remarks>
/// <b>Dark by default.</b> <c>DirectMessages:Enabled</c> (default <c>false</c>, OD-6) answers every DM route 404 while off,
/// after the caller's eligibility is checked (<see cref="DmEndpoints"/> remarks). No middleware, so no pipeline-ordering
/// constraint: the routes ride the existing session authentication, default-deny authorization, lifecycle gate and
/// <c>UseRateLimiter()</c>.
/// </remarks>
public static class DirectMessagesExtensions
{
    /// <summary>
    /// Registers the slice: the switch, the identity resolver, the access check, the single writer, the read service, the
    /// <c>dm-send</c> and <c>dm-read</c> rate-limit policies and the dependencies the routes' gates resolve. Idempotent.
    /// </summary>
    /// <param name="services">The service collection.</param>
    /// <returns><paramref name="services"/>, for chaining.</returns>
    public static IServiceCollection AddDirectMessages(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        // BindConfiguration and AddPolicy are not TryAdd-based (AddPolicy throws on a duplicate name), so register once.
        if (services.Any(descriptor => descriptor.ServiceType == typeof(DmMessageWriter)))
        {
            return services;
        }

        services.AddOptions<DirectMessagesOptions>().BindConfiguration(DirectMessagesOptions.SectionName);

        // The session-persona read the identity resolver builds on (TryAdd: the follow slice registers the same one).
        services.AddHttpContextAccessor();
        services.TryAddScoped<ICurrentSessionPersonaAccessor, CurrentSessionPersonaAccessor>();

        // The paused-world write gate and the exercise facts read (TryAdd-based), and the one clock singleton.
        services.TryAddParticipantWriteGate();
        services.AddExerciseClock();

        services.TryAddScoped<IDmIdentityResolver, DmIdentityResolver>();
        services.TryAddScoped<DmAccess>();
        services.AddScoped<DmMessageWriter>();
        services.TryAddScoped<DmReadService>();

        services.AddRateLimiter(options =>
        {
            options.AddPolicy(DmRateLimiterPolicy.PolicyName, new DmRateLimiterPolicy(DmRateLimiterPolicy.PolicyName));
            options.AddPolicy(
                DmRateLimiterPolicy.MarkReadPolicyName, new DmRateLimiterPolicy(DmRateLimiterPolicy.MarkReadPolicyName));
        });

        // Stories 02 and 03 register their services inside these (empty in story 01).
        services.AddStaffDmSend();
        services.AddStaffDmRead();

        return services;
    }

    /// <summary>
    /// Maps every DM route: the participant routes under <c>/api/dms</c> (story 01) and the staff routes under
    /// <c>/api/staff/dms</c> (stories 02 and 03, mapped through the stubs).
    /// </summary>
    /// <param name="endpoints">The endpoint route builder.</param>
    /// <returns><paramref name="endpoints"/>, for chaining.</returns>
    public static IEndpointRouteBuilder MapDirectMessages(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        endpoints.MapParticipantDmEndpoints();

        // The staff group carries no filter: each staff route applies its own staff/role filter FIRST, then
        // RequireDirectMessagesEnabled(), so an ineligible caller is refused (401/403) before the switch's 404.
        var staff = endpoints.MapGroup(StaffDmRoutes.RoutePrefix);
        staff.MapStaffDmSendEndpoints();
        staff.MapStaffDmReadEndpoints();

        return endpoints;
    }

    /// <summary>
    /// Answers 404 while <c>DirectMessages:Enabled</c> is off. Apply it AFTER the route's own eligibility filter (staff
    /// routes: after the staff/role filter), so a caller that may not use the surface is refused rather than told it is off.
    /// </summary>
    /// <typeparam name="TBuilder">The endpoint convention builder type (route handler or route group).</typeparam>
    /// <param name="builder">The endpoint / group builder to gate.</param>
    /// <returns>The same builder, for chaining.</returns>
    public static TBuilder RequireDirectMessagesEnabled<TBuilder>(this TBuilder builder)
        where TBuilder : IEndpointConventionBuilder
    {
        ArgumentNullException.ThrowIfNull(builder);
        return builder.AddEndpointFilter<TBuilder, DirectMessagesEnabledFilter>();
    }
}

/// <summary>The <c>DirectMessages</c> configuration section (OD-6).</summary>
public sealed class DirectMessagesOptions
{
    /// <summary>The configuration section name.</summary>
    public const string SectionName = "DirectMessages";

    /// <summary>Whether the DM routes are served. Default <c>false</c>: every DM route answers 404.</summary>
    public bool Enabled { get; set; }
}

/// <summary>Answers a bare 404 while <see cref="DirectMessagesOptions.Enabled"/> is off (read per request).</summary>
public sealed class DirectMessagesEnabledFilter : IEndpointFilter
{
    private readonly IOptionsMonitor<DirectMessagesOptions> _options;

    /// <summary>Creates the filter.</summary>
    /// <param name="options">The switch.</param>
    public DirectMessagesEnabledFilter(IOptionsMonitor<DirectMessagesOptions> options)
    {
        ArgumentNullException.ThrowIfNull(options);
        _options = options;
    }

    /// <inheritdoc />
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(next);

        return _options.CurrentValue.Enabled ? await next(context) : Results.NotFound();
    }
}
