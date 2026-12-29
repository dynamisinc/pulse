namespace Pulse.Core.Tests.Features.Generation;

using Pulse.Core.Features.Generation.Services;

/// <summary>Both live-AI switches on, for tests about something else.</summary>
internal sealed class AllowLiveAiPolicy : ILiveAiPolicy
{
    public static readonly AllowLiveAiPolicy Instance = new();

    public Task<bool> IsGenerationAllowedAsync(Guid exerciseId, CancellationToken cancellationToken = default) =>
        Task.FromResult(true);
}
