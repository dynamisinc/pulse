using Microsoft.Extensions.Options;

namespace Pulse.WebApi.Features.Identity.Sso;

/// <summary>
/// Settings for signing in with a work account (OpenID Connect). Off unless an environment turns it on. Whoever can change
/// them can sign in as anyone in the listed email domains, so they live in the deployment settings and not in the app.
/// </summary>
public sealed class SsoOptions
{
    /// <summary>The configuration section, for example <c>Sso__Enabled</c> as an app setting.</summary>
    public const string SectionName = "Sso";

    /// <summary>Whether people can sign in with a work account.</summary>
    public bool Enabled { get; set; }

    /// <summary>
    /// This API's callback address, exactly as registered with every provider. A setting, so that it never depends on the
    /// Host header.
    /// </summary>
    public string CallbackUrl { get; set; } = string.Empty;

    /// <summary>The identity providers, by a short key that is part of no address and shown to nobody.</summary>
    public Dictionary<string, SsoProviderOptions> Providers { get; init; } = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>The providers with a client id. One without is left out, so that a deployment can keep an empty entry.</summary>
    public IEnumerable<KeyValuePair<string, SsoProviderOptions>> Configured =>
        Providers.Where(provider => !string.IsNullOrWhiteSpace(provider.Value.ClientId));
}

/// <summary>One identity provider.</summary>
public sealed class SsoProviderOptions
{
    /// <summary>What the button calls it, after "Sign in with".</summary>
    public string DisplayName { get; set; } = "Microsoft";

    /// <summary>
    /// Whether this is Microsoft Entra, where one registration serves many customers and the token says which one the person
    /// belongs to. Any other provider serves one customer.
    /// </summary>
    public bool Entra { get; set; } = true;

    /// <summary>
    /// The address in front of <c>/.well-known/openid-configuration</c>. A US government cloud has its own, such as
    /// <c>https://login.microsoftonline.us/organizations/v2.0</c>.
    /// </summary>
    public string Authority { get; set; } = "https://login.microsoftonline.com/organizations/v2.0";

    /// <summary>This app's id at the provider.</summary>
    public string ClientId { get; set; } = string.Empty;

    /// <summary>This app's secret at the provider.</summary>
    public string ClientSecret { get; set; } = string.Empty;

    /// <summary>
    /// Who is trusted, and for which email domains. Entra: <c>tenant-id=agency.gov,sub.agency.gov; other-tenant-id=city.org</c>.
    /// Any other provider: <c>agency.gov,sub.agency.gov</c>. List a domain only after confirming that the customer owns it.
    /// Subdomains are not included by themselves.
    /// </summary>
    public string Trusted { get; set; } = string.Empty;

    /// <summary>Reads <see cref="Trusted"/>: the email domains by tenant id. The tenant is empty when there are no tenants.</summary>
    /// <exception cref="FormatException">The setting is not in the described form.</exception>
    public IReadOnlyDictionary<string, IReadOnlySet<string>> ReadTrusted()
    {
        var trusted = new Dictionary<string, IReadOnlySet<string>>(StringComparer.OrdinalIgnoreCase);
        foreach (var entry in Trusted.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            var tenant = string.Empty;
            var list = entry;
            if (Entra)
            {
                var parts = entry.Split('=', StringSplitOptions.TrimEntries);
                if (parts.Length != 2 || !Guid.TryParseExact(parts[0], "D", out var tenantId))
                {
                    throw new FormatException($"'{entry}' is not in the form tenant-id=domain,domain.");
                }

                tenant = tenantId.ToString("D");
                list = parts[1];
            }

            var domains = list.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Select(domain => domain.ToLowerInvariant())
                .ToHashSet(StringComparer.Ordinal);
            if (domains.Count == 0 || domains.Any(domain => Uri.CheckHostName(domain) != UriHostNameType.Dns || !domain.Contains('.')))
            {
                throw new FormatException($"'{entry}' must list email domains such as agency.gov, without @ or *.");
            }

            if (!trusted.TryAdd(tenant, domains))
            {
                throw new FormatException($"'{entry}' repeats a tenant.");
            }
        }

        return trusted;
    }
}

/// <summary>Finds settings that would be unsafe or could never work. With any, single sign-on stays off (see <see cref="SsoFlow"/>).</summary>
public sealed class SsoOptionsValidator : IValidateOptions<SsoOptions>
{
    // Any member of the public can have an address there, or a Microsoft account.
    private static readonly HashSet<string> PublicDomains = new(StringComparer.Ordinal)
    {
        "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "icloud.com", "me.com",
        "aol.com", "proton.me", "protonmail.com", "gmx.com", "mail.com",
    };

    private const string PersonalAccountsTenant = "9188040d-6c67-4c5b-b112-36a304b66dad";

    /// <inheritdoc />
    public ValidateOptionsResult Validate(string? name, SsoOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        if (!options.Enabled)
        {
            return ValidateOptionsResult.Skip;
        }

        var problems = new List<string>();
        if (!IsSafeUrl(options.CallbackUrl))
        {
            problems.Add("Sso:CallbackUrl must be the full https address of the callback.");
        }

        if (!options.Configured.Any())
        {
            problems.Add("Sso:Providers has no provider with a ClientId.");
        }

        var owners = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var (key, provider) in options.Configured)
        {
            if (!IsSafeUrl(provider.Authority))
            {
                problems.Add($"Sso:Providers:{key}:Authority must be an https address.");
            }

            if (string.IsNullOrWhiteSpace(provider.ClientSecret))
            {
                problems.Add($"Sso:Providers:{key}:ClientSecret is missing.");
            }

            try
            {
                var trusted = provider.ReadTrusted();
                if (trusted.Count == 0)
                {
                    problems.Add($"Sso:Providers:{key}:Trusted is missing, so nobody could sign in.");
                }

                foreach (var (tenant, domains) in trusted)
                {
                    if (tenant == PersonalAccountsTenant)
                    {
                        problems.Add($"Sso:Providers:{key}:Trusted lists the tenant of personal Microsoft accounts.");
                    }

                    foreach (var domain in domains)
                    {
                        // Two owners of one domain could each sign in as the other's people.
                        if (PublicDomains.Contains(domain))
                        {
                            problems.Add($"Sso:Providers:{key}:Trusted lists the public email domain {domain}.");
                        }
                        else if (!owners.TryAdd(domain, tenant))
                        {
                            problems.Add($"{domain} is listed for more than one owner.");
                        }
                    }
                }
            }
            catch (FormatException exception)
            {
                problems.Add($"Sso:Providers:{key}:Trusted: {exception.Message}");
            }
        }

        return problems.Count == 0 ? ValidateOptionsResult.Success : ValidateOptionsResult.Fail(problems);
    }

    // Plain http only for a provider on this computer, which is how the tests run one.
    private static bool IsSafeUrl(string url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri)
        && (uri.Scheme == Uri.UriSchemeHttps || (uri.Scheme == Uri.UriSchemeHttp && uri.IsLoopback));
}
