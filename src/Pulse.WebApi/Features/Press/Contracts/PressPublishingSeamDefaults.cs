namespace Pulse.WebApi.Features.Press.Contracts;

/// <summary>The default <see cref="IPressApprovalSettings"/>: approval is off for every org (PRS-016). Story 06 replaces it.</summary>
public sealed class ApprovalOffPressApprovalSettings : IPressApprovalSettings
{
    /// <inheritdoc />
    public Task<bool> IsApprovalRequiredAsync(Guid orgPersonaId, CancellationToken cancellationToken = default) =>
        Task.FromResult(false);
}

/// <summary>The default <see cref="IApprovalNotifier"/>: notifies no one. Story 06 replaces it.</summary>
public sealed class NoOpApprovalNotifier : IApprovalNotifier
{
    /// <inheritdoc />
    public Task<int> NotifyEmbargoCancelledAsync(EmbargoCancelled cancelled, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(cancelled);
        return Task.FromResult(0);
    }
}

/// <summary>The default <see cref="IPressAuditTrail"/>: records nothing until story 06 lands <c>PressReleaseEvent</c>.</summary>
public sealed class NoOpPressAuditTrail : IPressAuditTrail
{
    /// <inheritdoc />
    public Task RecordEmbargoCancelledAsync(EmbargoCancelled cancelled, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(cancelled);
        return Task.CompletedTask;
    }
}
