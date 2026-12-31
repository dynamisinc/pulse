namespace Pulse.WebApi.Features.ExerciseResolution;

/// <summary>
/// The environment's optional base domain for exercise addresses (#322, towards #679). A new exercise is stored with a
/// bare label (<c>ExerciseCreationService</c>); with a base domain set, <c>{label}.{base domain}</c> is that exercise's
/// address. Unset by default: only a full stored name matches, as before.
/// </summary>
/// <remarks>
/// <para>
/// <b>One rule, used twice.</b> <see cref="HostExerciseResolver"/> (which exercise) and
/// <see cref="ExerciseSiteDirectory"/> (which sites a browser may call from) both take the label from here, so an address
/// that finds an exercise is always one CORS allows. (CORS may also allow an address that finds none, such as one two
/// exercises claim; the call then gets no exercise.)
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
    public static readonly ExerciseBaseDomain None = new(null);

    /// <summary>
    /// Labels no exercise may take under the base domain: names people expect to belong to the platform, and names a later
    /// platform host may need. A name in use by one is a full DNS record, which wins over the wildcard, so an exercise that
    /// took it would never be reachable.
    /// </summary>
    public static readonly IReadOnlySet<string> ReservedLabels = new HashSet<string>(StringComparer.Ordinal)
    {
        "www", "api", "app", "apps", "auth", "login", "signin", "sso", "oauth", "account", "accounts", "admin", "console",
        "staff", "org", "ops", "cadence", "pulse", "cobra", "dynamis", "cdn", "static", "assets", "media", "files", "mail",
        "email", "smtp", "ftp", "ns", "ns1", "ns2", "dns", "autodiscover", "status", "health", "help", "support", "docs",
        "security", "billing", "uat", "test", "dev", "staging", "prod", "production", "localhost",
        "asuid", // the record that proves the domain to Azure; it hides the wildcard for its own name
        "certificate-check", // what scripts/exercise-sites opens to check the hosting
    };

    private readonly string? _suffix;

    /// <summary>Creates the rule for one base domain.</summary>
    /// <param name="baseDomain">The domain, for example <c>exercises.example.com</c>; <c>null</c> or blank for none.</param>
    public ExerciseBaseDomain(string? baseDomain)
    {
        // A single label ("com") is never a base domain: it would put every site under it in scope.
        _suffix = ExerciseHostName.TryNormalize(baseDomain, out var normalized) && normalized.Contains('.', StringComparison.Ordinal)
            ? "." + normalized
            : null;
    }

    /// <summary>Whether a usable base domain is configured.</summary>
    public bool IsSet => _suffix is not null;

    /// <summary>The configured base domain, for example <c>exercises.example.com</c>; <c>null</c> when none is set.</summary>
    public string? Domain => _suffix?[1..];

    /// <summary>
    /// Whether an exercise may take <paramref name="label"/>: not reserved, and not an internationalized (<c>xn--</c>) name,
    /// which a browser can show as a look-alike of another exercise's address.
    /// </summary>
    /// <param name="label">A single normalized label.</param>
    /// <returns><c>true</c> when the label can be given to an exercise.</returns>
    public static bool IsAssignable(string label)
    {
        ArgumentNullException.ThrowIfNull(label);
        return !ReservedLabels.Contains(label) && !label.StartsWith("xn--", StringComparison.Ordinal);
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

    /// <summary>
    /// The site participants of an exercise open, <c>https://{address}</c>, when its stored name is a label under the base
    /// domain, a full name directly under it, or the base domain itself.
    /// </summary>
    /// <param name="hostname">The stored host name; <c>null</c> when the exercise has none.</param>
    /// <returns>
    /// The site, or <c>null</c> when there is no base domain or the name lies elsewhere (UAT's first exercise is stored under
    /// the API's own host name, which is no site).
    /// </returns>
    public string? SiteOf(string? hostname)
    {
        if (_suffix is null || !ExerciseHostName.TryNormalize(hostname, out var host))
        {
            return null;
        }

        var address = AddressOf(host) ?? (LabelOf(host) is not null || host == Domain ? host : null);
        return address is null ? null : "https://" + address;
    }
}
