namespace Pulse.WebApi.Features.ExerciseResolution;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;

/// <summary>
/// Refuses a new exercise an address that another exercise already answers to (#322). An address that matches two
/// exercises resolves to NEITHER, so without this check anyone who can create an exercise, for any customer, could take
/// another exercise's site offline by typing its address.
/// </summary>
/// <remarks>
/// The database's unique indexes cover <c>Hostname</c> and <c>BrandedDomain</c> each on its own. They cannot see one
/// column's value in the other, nor that a bare label and a full name are the same address under the base domain. Two
/// creations at the same instant can still slip past this read; that address then resolves to nothing (fail closed).
/// </remarks>
public static class ExerciseAddressConflicts
{
    /// <summary>Whether an exercise stored under <paramref name="hostname"/> would share an address with an existing one.</summary>
    /// <param name="dbContext">The persistence context.</param>
    /// <param name="baseDomain">The environment's base domain rule.</param>
    /// <param name="hostname">The proposed host name, normalized by <see cref="ExerciseHostName.TryNormalize"/>.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns><c>true</c> when the address is taken.</returns>
    public static Task<bool> IsAddressTakenAsync(
        this PulseDbContext dbContext,
        ExerciseBaseDomain baseDomain,
        string hostname,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(baseDomain);
        ArgumentNullException.ThrowIfNull(hostname);

        // Every address the new exercise would answer to, then every stored value that already answers to one of them.
        string[] addresses = baseDomain.AddressOf(hostname) is { } full ? [hostname, full] : [hostname];
        string[] hostnames = [.. addresses, .. addresses.Select(baseDomain.LabelOf).OfType<string>()];

        // org-scope-exempt(ResolutionRoot): addresses are unique across ALL customers, because resolution runs before any
        // customer is known. The caller learns one yes or no, as the unique index already tells it.
        return dbContext.Exercises.AnyAsync(
            exercise => (exercise.Hostname != null && hostnames.Contains(exercise.Hostname))
                || (exercise.BrandedDomain != null && addresses.Contains(exercise.BrandedDomain)),
            cancellationToken);
    }
}
