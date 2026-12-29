namespace Pulse.WebApi.Features.EngineRuntime.Persistence;

using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;

/// <summary>Opens a <see cref="PulseDbContext"/> confined to one exercise in a scope that has no request (COR-001).</summary>
internal static class ExerciseScopedContext
{
    /// <summary>Sets the scope's exercise BEFORE the context is resolved, so its filters and write guard capture it.</summary>
    /// <param name="provider">A fresh scope's provider.</param>
    /// <param name="exerciseId">The server-resolved exercise.</param>
    /// <returns>The confined context.</returns>
    public static PulseDbContext For(IServiceProvider provider, Guid exerciseId)
    {
        if (provider.GetRequiredService<IExerciseContext>() is not ExerciseContext exerciseContext)
        {
            throw new InvalidOperationException(
                "The registered IExerciseContext is not settable; background engine work cannot establish its scope (COR-001).");
        }

        exerciseContext.CurrentExerciseId = exerciseId;
        return provider.GetRequiredService<PulseDbContext>();
    }
}
