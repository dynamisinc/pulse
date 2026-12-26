namespace Pulse.Core.Tests.Features.Generation;

/// <summary>
/// The endpoint the opt-in live tests call. Defaults to UAT's; set <c>PULSE_LIVE_FOUNDRY_ENDPOINT</c> to run the same pass
/// against another environment's account, so its sign-off rests on its own evidence (PROVIDER-GOVERNANCE.md §8).
/// </summary>
internal static class LiveFoundryEndpoint
{
    private const string UatEndpoint = "https://aif-pulse-uat.cognitiveservices.azure.com/";

    public static string Value =>
        Environment.GetEnvironmentVariable("PULSE_LIVE_FOUNDRY_ENDPOINT") is { Length: > 0 } endpoint
            ? endpoint
            : UatEndpoint;
}
