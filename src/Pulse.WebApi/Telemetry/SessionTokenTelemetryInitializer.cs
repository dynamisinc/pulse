namespace Pulse.WebApi.Telemetry;

using System.Net;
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
    /// <inheritdoc />
    public void Initialize(ITelemetry telemetry)
    {
        if (telemetry is RequestTelemetry { Url: { } url } request)
        {
            var redacted = QueryParameter().Replace(url.OriginalString, RedactToken);
            if (!string.Equals(redacted, url.OriginalString, StringComparison.Ordinal))
            {
                request.Url = new Uri(redacted, url.IsAbsoluteUri ? UriKind.Absolute : UriKind.Relative);
            }
        }
    }

    // The name is compared decoded, as the server reads it: "access%5Ftoken" is the same parameter.
    private static string RedactToken(Match parameter) =>
        string.Equals(WebUtility.UrlDecode(parameter.Groups["name"].Value), "access_token", StringComparison.OrdinalIgnoreCase)
            ? $"{parameter.Groups["start"].Value}{parameter.Groups["name"].Value}=REDACTED"
            : parameter.Value;

    [GeneratedRegex("(?<start>[?&])(?<name>[^=&#]+)=[^&#]*", RegexOptions.CultureInvariant)]
    private static partial Regex QueryParameter();
}
