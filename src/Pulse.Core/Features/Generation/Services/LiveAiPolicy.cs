namespace Pulse.Core.Features.Generation.Services;

using Microsoft.Extensions.Options;
using Pulse.Core.Features.Generation.Models;

/// <summary>
/// Whether an exercise may use the deployment's live AI provider (autonomy-safety story 08): the organization's switch
/// AND the exercise's switch. It can only ever REDUCE egress. A deployment that is configured for the offline
/// <see cref="FakeGenerationProvider"/> stays offline whatever the switches say, because which providers exist is
/// decided once, at startup, by <see cref="GenerationGovernance.Validate"/> (NFR-005 / ADP-025).
/// </summary>
/// <remarks>
/// Distinct from <see cref="IGenerationProviderCutRegistry"/>: the cut is a controller's lever during conduct and
/// swaps in canned text. This is a standing administrative choice, and when it is off the engine drafts nothing.
/// </remarks>
public interface ILiveAiPolicy
{
    /// <summary>
    /// Whether AI generation is allowed for <paramref name="exerciseId"/> right now. Always <c>true</c> on a deployment
    /// configured for the offline provider, which has no live AI to switch off.
    /// </summary>
    /// <param name="exerciseId">The exercise (COR-001).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns><c>false</c> when the organization or the exercise has live AI off, or the exercise is unknown.</returns>
    Task<bool> IsGenerationAllowedAsync(Guid exerciseId, CancellationToken cancellationToken = default);
}

/// <summary>
/// The fail-closed default <c>AddEngineGeneration</c> registers: allows the offline provider and refuses every exercise a
/// live one, so a host that configures a live provider but forgets to wire the real switches never reaches the endpoint.
/// </summary>
public sealed class OfflineOnlyLiveAiPolicy : ILiveAiPolicy
{
    private readonly bool _providerIsLive;

    /// <summary>Creates the default policy.</summary>
    /// <param name="options">The startup generation configuration.</param>
    public OfflineOnlyLiveAiPolicy(IOptions<GenerationOptions> options)
    {
        ArgumentNullException.ThrowIfNull(options);
        _providerIsLive = IsLiveProvider(options.Value);
    }

    /// <summary>Whether the deployment is configured for a live (egressing) provider rather than the offline one.</summary>
    /// <param name="options">The generation configuration.</param>
    /// <returns><c>true</c> for any provider other than blank / <c>Fake</c>, read as <c>AddEngineGeneration</c> reads it.</returns>
    public static bool IsLiveProvider(GenerationOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        return options.Provider.Trim() is not ("" or FakeGenerationProvider.ProviderName);
    }

    /// <inheritdoc />
    public Task<bool> IsGenerationAllowedAsync(Guid exerciseId, CancellationToken cancellationToken = default) =>
        Task.FromResult(!_providerIsLive);
}

/// <summary>
/// Thrown instead of calling the live provider when live AI is off for the exercise. Callers check
/// <see cref="ILiveAiPolicy"/> first; this is the backstop at the egress boundary.
/// </summary>
public sealed class LiveAiOffException : InvalidOperationException
{
    /// <summary>Creates the exception with the standard message.</summary>
    public LiveAiOffException()
        : base("Live AI is off for this exercise or its organization.")
    {
    }

    /// <summary>Creates the exception with a message.</summary>
    /// <param name="message">The message.</param>
    public LiveAiOffException(string message)
        : base(message)
    {
    }

    /// <summary>Creates the exception with a message and cause.</summary>
    /// <param name="message">The message.</param>
    /// <param name="innerException">The cause.</param>
    public LiveAiOffException(string message, Exception innerException)
        : base(message, innerException)
    {
    }
}
