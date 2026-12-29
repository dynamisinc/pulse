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

    /// <summary>
    /// <c>PULSE_LIVE_FOUNDRY_AMBIENT_ONLY=1</c>: the account has no <c>standard</c> deployment (production), so only
    /// <c>ambient</c>, the one the engine uses, is tested.
    /// </summary>
    public static bool AmbientOnly => Environment.GetEnvironmentVariable("PULSE_LIVE_FOUNDRY_AMBIENT_ONLY") == "1";
}
