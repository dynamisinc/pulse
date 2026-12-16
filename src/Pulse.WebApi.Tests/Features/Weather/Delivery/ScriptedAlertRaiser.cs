namespace Pulse.WebApi.Tests.Features.Weather.Delivery;

using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.Channels.Alerts;
using Pulse.WebApi.Features.Channels.Contracts;

/// <summary>Builds a delivery harness whose alert source is the real one, failing or interleaving raises as scripted.</summary>
internal static class ScriptedAlerts
{
    public static WeatherDeliveryHarness Create(AlertScript script) =>
        WeatherDeliveryHarness.Create(configure: services =>
        {
            services.RemoveAll<IAlertRaiser>();
            services.AddScoped<IAlertRaiser>(provider => new ScriptedAlertRaiser(provider.GetRequiredService<AlertService>(), script));
        });
}

/// <summary>What the scripted alert source does; shared by every scope (the funnel's and the observer's).</summary>
internal sealed class AlertScript
{
    public HashSet<Guid> FailRaisesFor { get; } = [];

    public bool FailAllRaises { get; set; }

    public int FailNextRaises { get; set; }

    /// <summary>The next N raises COMMIT and then throw (a store that wrote the row but lost the reply).</summary>
    public int ThrowAfterNextRaises { get; set; }

    public Func<AlertRaise, Task>? BeforeRaise { get; set; }
}

/// <summary>The real alert source, failing or interleaving raises as scripted.</summary>
internal sealed class ScriptedAlertRaiser(IAlertRaiser inner, AlertScript script) : IAlertRaiser
{
    public async Task<AlertDto> RaiseAsync(AlertRaise raise, ContentCaller caller, CancellationToken cancellationToken = default)
    {
        if (script.BeforeRaise is { } before)
        {
            await before(raise);
        }

        if (script.FailAllRaises || (raise.SourceContentId is { } source && script.FailRaisesFor.Contains(source)))
        {
            throw new InvalidOperationException("alert store down");
        }

        if (script.FailNextRaises > 0)
        {
            script.FailNextRaises--;
            throw new InvalidOperationException("alert store blip");
        }

        var raised = await inner.RaiseAsync(raise, caller, cancellationToken);
        if (script.ThrowAfterNextRaises > 0)
        {
            script.ThrowAfterNextRaises--;
            throw new InvalidOperationException("alert store reply lost");
        }

        return raised;
    }

    public Task<bool> ClearAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
        inner.ClearAsync(id, caller, cancellationToken);
}
