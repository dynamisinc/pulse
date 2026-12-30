namespace Pulse.WebApi.Telemetry;

using System.Text.RegularExpressions;
using Microsoft.ApplicationInsights.Channel;
using Microsoft.ApplicationInsights.DataContracts;
using Microsoft.ApplicationInsights.Extensibility;

/// <summary>
/// Keeps session tokens out of Application Insights. SignalR's browser client sends the token as the
/// <c>access_token</c> query parameter, and the SDK records the full request address. This replaces the value before
/// anything is sent; the rest of the address is kept.
/// </summary>
public sealed partial class SessionTokenTelemetryInitializer : ITelemetryInitializer
{
    private const string Replacement = "$1REDACTED";

    /// <inheritdoc />
    public void Initialize(ITelemetry telemetry)
    {
        if (telemetry is RequestTelemetry { Url: { } url } request
            && url.OriginalString.Contains("access_token", StringComparison.OrdinalIgnoreCase))
        {
            request.Url = new Uri(
                AccessTokenParameter().Replace(url.OriginalString, Replacement),
                url.IsAbsoluteUri ? UriKind.Absolute : UriKind.Relative);
        }
    }

    [GeneratedRegex("([?&]access_token=)[^&#]*", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex AccessTokenParameter();
}
