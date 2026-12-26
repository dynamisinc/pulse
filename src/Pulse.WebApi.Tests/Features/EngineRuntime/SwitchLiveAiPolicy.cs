namespace Pulse.WebApi.Tests.Features.EngineRuntime;

using Pulse.Core.Features.Generation.Services;

/// <summary>A live-AI policy that answers yes for the first <see cref="AllowedReads"/> reads and no after them.</summary>
internal sealed class SwitchLiveAiPolicy : ILiveAiPolicy
{
    private int _reads;

    public int AllowedReads { get; set; } = int.MaxValue;

    public Task<bool> IsGenerationAllowedAsync(Guid exerciseId, CancellationToken cancellationToken = default) =>
        Task.FromResult(Interlocked.Increment(ref _reads) <= AllowedReads);
}
