namespace Pulse.WebApi.Tests.Features.Press.Approval;

using System;
using System.Threading;
using System.Threading.Tasks;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Press.Approval;

/// <summary>
/// Story 06 cold review CR-1: the approval clock with a one-shot hook that runs a competing write at the clock read, i.e.
/// AFTER the decision's trail read and BEFORE its save, which is exactly the window the race lives in.
/// </summary>
internal sealed class InterleavingClock : PressApprovalClock
{
    private readonly InterleaveHook _hook;

    public InterleavingClock(IExerciseClock clock, ExerciseFactsReader facts, TimeProvider time, InterleaveHook hook)
        : base(clock, facts, time) => _hook = hook;

    public override async Task<ContentEventTime> NowAsync(Guid exerciseId, CancellationToken cancellationToken = default)
    {
        if (Interlocked.Exchange(ref _hook.Action, null) is { } interleave)
        {
            await interleave();
        }

        return await base.NowAsync(exerciseId, cancellationToken);
    }
}

/// <summary>The armed competing write (null once it ran).</summary>
internal sealed class InterleaveHook
{
#pragma warning disable SA1401, CA1051 // A plain field so the clock can take it atomically.
    public Func<Task>? Action;
#pragma warning restore SA1401, CA1051
}
