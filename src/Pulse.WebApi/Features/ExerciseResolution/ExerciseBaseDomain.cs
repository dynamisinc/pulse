namespace Pulse.WebApi.Features.ExerciseResolution;

using Microsoft.Extensions.Configuration;

/// <summary>
/// The environment's optional base domain for exercise addresses (#322, towards #679). A new exercise is stored with a
/// bare label (<c>ExerciseCreationService</c>); with a base domain set, <c>{label}.{base domain}</c> is that exercise's
/// address. Unset by default: only a full stored name matches, as before.
/// </summary>
/// <remarks>
/// <para>
/// <b>One rule, used twice.</b> <see cref="HostExerciseResolver"/> (which exercise) and
/// <see cref="ExerciseSiteDirectory"/> (which sites a browser may call from) both take the label from here, so an address
/// can never be allowed by one and unknown to the other.
/// </para>
/// <para>
/// <b>Fail closed.</b> Exactly one label, directly under exactly this domain. The base domain itself, deeper names and
/// look-alikes (<c>x.evil-base.com</c>, <c>x.base.com.evil.com</c>) yield no label. A setting that is not a dotted host
/// name is treated as unset.
/// </para>
/// </remarks>
public sealed class ExerciseBaseDomain
{
    /// <summary>The configuration key (<c>ExerciseAddresses__BaseDomain</c> in App Service).</summary>
    public const string Key = "ExerciseAddresses:BaseDomain";

    /// <summary>No base domain: no host has a label.</summary>
    public static readonly ExerciseBaseDomain None = new((string?)null);

    private readonly string? _suffix;

    /// <summary>Reads the base domain from configuration.</summary>
    /// <param name="configuration">The host configuration.</param>
    public ExerciseBaseDomain(IConfiguration configuration)
        : this((configuration ?? throw new ArgumentNullException(nameof(configuration)))[Key])
    {
    }

    /// <summary>Creates the rule for one base domain.</summary>
    /// <param name="baseDomain">The domain, for example <c>exercises.example.com</c>; <c>null</c> or blank for none.</param>
    public ExerciseBaseDomain(string? baseDomain)
    {
        // A single label ("com") is never a base domain: it would put every site under it in scope.
        _suffix = ExerciseHostName.TryNormalize(baseDomain, out var normalized) && normalized.Contains('.', StringComparison.Ordinal)
            ? "." + normalized
            : null;
    }

    /// <summary>The label of an address directly under the base domain.</summary>
    /// <param name="normalizedHost">A host name already normalized by <see cref="ExerciseHostName.TryNormalize"/>.</param>
    /// <returns>The single label, or <c>null</c> when the host is not exactly one label under the base domain.</returns>
    public string? LabelOf(string normalizedHost)
    {
        ArgumentNullException.ThrowIfNull(normalizedHost);

        if (_suffix is null || !normalizedHost.EndsWith(_suffix, StringComparison.Ordinal))
        {
            return null;
        }

        var label = normalizedHost[..^_suffix.Length];
        return label.Length > 0 && !label.Contains('.', StringComparison.Ordinal) ? label : null;
    }

    /// <summary>The full address of an exercise stored under a bare label; the inverse of <see cref="LabelOf"/>.</summary>
    /// <param name="hostname">A normalized stored host name.</param>
    /// <returns>The full address, or <c>null</c> when there is no base domain or the name is not a bare label.</returns>
    public string? AddressOf(string hostname)
    {
        ArgumentNullException.ThrowIfNull(hostname);
        return _suffix is null || hostname.Contains('.', StringComparison.Ordinal) ? null : hostname + _suffix;
    }
}
