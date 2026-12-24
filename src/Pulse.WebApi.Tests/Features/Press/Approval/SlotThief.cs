namespace Pulse.WebApi.Tests.Features.Press.Approval;

using System;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// Press-room story 06 re-review S-1: a save interceptor that, ONCE, when a save is about to write a trail row of
/// <see cref="Kind"/>, runs <see cref="Steal"/> first: a competing write that takes the same <c>Sequence</c>. It fires after
/// every pre-save check (<c>SlotTakenAsync</c> included) and before the first command, so the save itself collides on the
/// unique <c>(ExerciseId, ContentItemId, Sequence)</c> index: the catch-and-rollback path, on SQL Server only.
/// </summary>
internal sealed class SlotThief : SaveChangesInterceptor
{
#pragma warning disable SA1401, CA1051 // Plain fields so the interceptor can take them atomically.
    /// <summary>The staged trail row kind to interfere with; cleared when it fires (one-shot).</summary>
    public string? Kind;

    /// <summary>The competing write: the saving context and the staged row whose slot it takes.</summary>
    public Func<DbContext, PressReleaseEvent, Task>? Steal;
#pragma warning restore SA1401, CA1051

    /// <summary>How many times it fired.</summary>
    public int Fired { get; private set; }

    /// <inheritdoc />
    public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(
        DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
    {
        var kind = Kind;
        if (kind is not null && Steal is { } steal && eventData.Context is { } context)
        {
            var staged = context.ChangeTracker.Entries<PressReleaseEvent>()
                .FirstOrDefault(e => e.State == EntityState.Added && e.Entity.Kind == kind)?.Entity;
            if (staged is not null && Interlocked.CompareExchange(ref Kind, null, kind) == kind)
            {
                Fired++;
                await steal(context, staged);
            }
        }

        return await base.SavingChangesAsync(eventData, result, cancellationToken);
    }
}
