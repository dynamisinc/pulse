namespace Pulse.WebApi.Features.Press.Evaluation;

using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Features.Press.Contracts;

/// <summary>
/// The <see cref="IReleaseReactionHook"/> registrations, in registration order (press-room story 12, #748, cold review S-a).
/// Singleton, registered by <see cref="PressEvaluationEndpoints.AddPressEvaluation"/> over the host's service collection
/// and read on first use (after the container is built, so hooks added after <c>AddPressEvaluation</c> are counted too).
/// </summary>
/// <remarks>
/// <para>
/// <b>Why it exists.</b> The container can only hand out every hook at once (<c>GetServices</c>), so one hook whose
/// constructor throws would take every hook down with it, and the observer would have to build a scope just to count them.
/// With the registrations known up front, the observer counts without a scope, and when the container cannot build the set
/// it builds just the one hook it needs (<see cref="Create"/>), so a throwing constructor skips only its own hook.
/// </para>
/// <para>
/// <b>The fallback build.</b> Only on that path: an instance registration is used as is; a factory or type registration is
/// built in the hook's own pinned scope. A singleton type or factory registration is then built afresh for that publish, so
/// a hook that keeps state (a queue) should keep it in a separate service it depends on, as <see cref="IReleaseReactionHook"/>
/// asks.
/// </para>
/// <para>
/// <b>What the observer disposes.</b> Only a hook built from a TYPE registration (<c>ActivatorUtilities</c>): that object is
/// new and nobody else holds it. An instance registration's object belongs to the container, and a factory may return a
/// shared object (a forwarding <c>sp =&gt; sp.GetRequiredService&lt;ConcreteHook&gt;()</c> hands back a container-owned
/// singleton), so neither is ever disposed by the observer (fold W-1).
/// </para>
/// </remarks>
public sealed class ReleaseReactionHookRegistrations
{
    private readonly Lazy<IReadOnlyList<ServiceDescriptor>> _hooks;

    /// <summary>Creates the view over <paramref name="services"/> (not read until first use).</summary>
    /// <param name="services">The host's service collection.</param>
    public ReleaseReactionHookRegistrations(IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        _hooks = new Lazy<IReadOnlyList<ServiceDescriptor>>(
            () => services
                .Where(descriptor => descriptor.ServiceType == typeof(IReleaseReactionHook) && !descriptor.IsKeyedService)
                .ToList(),
            LazyThreadSafetyMode.ExecutionAndPublication);
    }

    /// <summary>How many hooks are registered.</summary>
    public int Count => _hooks.Value.Count;

    /// <summary>A name for the <paramref name="index"/>-th hook in the logs (its type name; never content).</summary>
    /// <param name="index">The hook's position in registration order.</param>
    /// <returns>The name.</returns>
    public string NameOf(int index)
    {
        var descriptor = _hooks.Value[index];
        return descriptor.ImplementationType?.Name
            ?? descriptor.ImplementationInstance?.GetType().Name
            ?? $"hook #{index}";
    }

    /// <summary>
    /// Builds the <paramref name="index"/>-th hook alone from its registration, in <paramref name="services"/> (the hook's own
    /// pinned scope). Used only when the container cannot build the whole set.
    /// </summary>
    /// <param name="index">The hook's position in registration order.</param>
    /// <param name="services">The hook's own scope.</param>
    /// <returns>
    /// The hook, and whether the caller owns it (and so must dispose it): true only for a type registration built here; false
    /// for an instance or a factory's result, which may be shared.
    /// </returns>
    public (IReleaseReactionHook Hook, bool Built) Create(int index, IServiceProvider services)
    {
        ArgumentNullException.ThrowIfNull(services);
        var descriptor = _hooks.Value[index];
        if (descriptor.ImplementationInstance is IReleaseReactionHook instance)
        {
            return (instance, false);
        }

        if (descriptor.ImplementationFactory is { } factory)
        {
            // The factory's result may be shared (a forwarding factory returns a container-owned singleton): never owned here.
            return (AsHook(factory(services), index), false);
        }

        var type = descriptor.ImplementationType
            ?? throw new InvalidOperationException($"Reaction hook registration #{index} has no implementation.");
        return (AsHook(ActivatorUtilities.CreateInstance(services, type), index), true);
    }

    private static IReleaseReactionHook AsHook(object built, int index) =>
        built as IReleaseReactionHook
            ?? throw new InvalidOperationException($"Reaction hook registration #{index} did not build an IReleaseReactionHook.");
}
