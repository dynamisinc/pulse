namespace Pulse.WebApi.Features.ExerciseLifecycleAdmin;

using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// Every table that belongs to one exercise, and the order its rows can be deleted in (exercise-build-golive/08, #581).
/// Read from the EF model, so a new <see cref="IExerciseScoped"/> entity is included without anyone listing it here.
/// </summary>
/// <remarks>
/// <para>
/// A type is in the set when it is <see cref="IExerciseScoped"/>, or carries an <c>ExerciseId</c> and is named in
/// <see cref="UnmarkedOwned"/>. <see cref="Kept"/> names the ones that refer to an exercise but outlive it. A test fails
/// when a type is in neither, so a new table has to be decided on, never silently left behind.
/// </para>
/// <para>
/// Dependents go before what they point at. A row that points at its own table (a reply, a poster frame) needs no
/// ordering: one statement deletes them all, and SQL Server checks the key when the statement ends.
/// </para>
/// </remarks>
internal static class ExerciseRowSet
{
    internal const string ExerciseIdProperty = "ExerciseId";

    /// <summary>Owned by an exercise although not marked <see cref="IExerciseScoped"/> (each is read before the scope is known).</summary>
    internal static readonly IReadOnlySet<Type> UnmarkedOwned =
        new HashSet<Type> { typeof(Session), typeof(CadenceSignOnCode) };

    /// <summary>Refers to an exercise but outlives it: the organization's audit trail.</summary>
    internal static readonly IReadOnlySet<Type> Kept = new HashSet<Type> { typeof(OrgAuditEvent) };

    private static readonly MethodInfo DeleteMethod =
        typeof(ExerciseRowSet).GetMethod(nameof(DeleteRowsAsync), BindingFlags.NonPublic | BindingFlags.Static)!;

    /// <summary>
    /// Rows per delete statement. SQL Server trades about 5,000 row locks in one statement for a lock on the whole table,
    /// which would stop every other exercise from posting until the caller's transaction ends.
    /// </summary>
    internal const int BatchSize = 2000;

    /// <summary>The exercise's own entity types, dependents first.</summary>
    /// <param name="model">The EF model.</param>
    /// <returns>The types in an order in which their rows can be deleted.</returns>
    /// <exception cref="InvalidOperationException">Two of the tables point at each other, so no order exists.</exception>
    internal static IReadOnlyList<IEntityType> InDeleteOrder(IModel model)
    {
        var remaining = model.GetEntityTypes()
            .Where(type => typeof(IExerciseScoped).IsAssignableFrom(type.ClrType) || UnmarkedOwned.Contains(type.ClrType))
            .OrderBy(type => type.Name, StringComparer.Ordinal)
            .ToList();

        var ordered = new List<IEntityType>(remaining.Count);
        while (remaining.Count > 0)
        {
            var free = remaining
                .Where(type => !remaining.Any(other => other != type
                    && other.GetForeignKeys().Any(key => key.PrincipalEntityType == type)))
                .ToList();

            if (free.Count == 0)
            {
                throw new InvalidOperationException(
                    $"These exercise tables refer to each other in a circle: {string.Join(", ", remaining.Select(type => type.ShortName()))}.");
            }

            ordered.AddRange(free);
            remaining.RemoveAll(free.Contains);
        }

        return ordered;
    }

    /// <summary>Deletes every row the exercise owns, except the exercise itself. Runs in the caller's transaction.</summary>
    /// <param name="dbContext">The context, inside a transaction.</param>
    /// <param name="exerciseId">The tenant-checked exercise id.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A task.</returns>
    internal static async Task DeleteAllAsync(PulseDbContext dbContext, Guid exerciseId, CancellationToken cancellationToken)
    {
        // Points at the exercise's accounts but has no exercise id of its own.
        // org-scope-exempt(TenantChecked): reached only through accounts of the exercise the caller was authorized for.
        await dbContext.CredentialTokens
            .IgnoreQueryFilters()
            .Where(token => dbContext.Accounts
                .IgnoreQueryFilters()
                .Any(account => account.Id == token.AccountId && account.ExerciseId == exerciseId))
            .ExecuteDeleteAsync(cancellationToken);

        await DeleteAsync(dbContext, exerciseId, only: null, cancellationToken);
    }

    /// <summary>Deletes every row the exercise has in some of its tables. Runs in the caller's transaction.</summary>
    /// <param name="dbContext">The context, inside a transaction.</param>
    /// <param name="exerciseId">The tenant-checked exercise id.</param>
    /// <param name="only">The tables; <c>null</c> for all of them.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A task.</returns>
    internal static async Task DeleteAsync(
        PulseDbContext dbContext, Guid exerciseId, IReadOnlySet<Type>? only, CancellationToken cancellationToken)
    {
        foreach (var type in InDeleteOrder(dbContext.Model).Where(type => only?.Contains(type.ClrType) ?? true))
        {
            await (Task)DeleteMethod.MakeGenericMethod(type.ClrType).Invoke(null, [dbContext, exerciseId, cancellationToken])!;
        }
    }

    /// <summary>Deletes the rows a few at a time (<see cref="BatchSize"/>). Not for a table that points at itself.</summary>
    /// <typeparam name="TEntity">The entity.</typeparam>
    /// <param name="rows">The rows to delete.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A task.</returns>
    internal static async Task DeleteInBatchesAsync<TEntity>(IQueryable<TEntity> rows, CancellationToken cancellationToken)
        where TEntity : class
    {
        while (await rows.Take(BatchSize).ExecuteDeleteAsync(cancellationToken) > 0)
        {
        }
    }

    // org-scope-exempt(TenantChecked): the central filter is ignored because the org tier has no resolved exercise; the one
    // exercise id every statement names was loaded inside the caller's own organization.
    private static Task DeleteRowsAsync<TEntity>(PulseDbContext dbContext, Guid exerciseId, CancellationToken cancellationToken)
        where TEntity : class
    {
        var rows = dbContext.Set<TEntity>()
            .IgnoreQueryFilters()
            .Where(row => EF.Property<Guid?>(row, ExerciseIdProperty) == exerciseId);
        var type = dbContext.Model.FindEntityType(typeof(TEntity))!;
        return type.GetForeignKeys().Any(key => key.PrincipalEntityType == type)
            ? rows.ExecuteDeleteAsync(cancellationToken)
            : DeleteInBatchesAsync(rows, cancellationToken);
    }
}
