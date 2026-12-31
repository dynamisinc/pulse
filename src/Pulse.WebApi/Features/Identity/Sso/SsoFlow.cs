using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Protocols;
using Microsoft.IdentityModel.Protocols.OpenIdConnect;
using Microsoft.IdentityModel.Tokens;

namespace Pulse.WebApi.Features.Identity.Sso;

/// <summary>A person, as a trusted identity provider vouched for them.</summary>
/// <param name="Issuer">The provider, and in Entra the customer's tenant.</param>
/// <param name="Subject">The person's id there. Never changes and is never given to anyone else.</param>
/// <param name="Email">
/// Their email address in lower case. Its domain is one the settings list for this issuer. It can be changed or given to a new
/// person, so it may only be used to find an account the first time.
/// </param>
/// <param name="DisplayName">Their name.</param>
public sealed record SsoIdentity(string Issuer, string Subject, string Email, string DisplayName);

/// <summary>A way to sign in, for the button.</summary>
public sealed record SsoMethod(string Key, string DisplayName);

/// <summary>Where the callback sends the browser.</summary>
/// <param name="Site">The site the person started from, or null when the request does not say.</param>
/// <param name="Ticket">Proof of who they are, for the page that started. Null when sign-in failed.</param>
/// <param name="Error">One of <see cref="SsoErrors"/> when there is no ticket.</param>
public sealed record SsoCallback(string? Site, string? Ticket, string? Error);

/// <summary>Why a work account could not be used.</summary>
public static class SsoErrors
{
    /// <summary>The person cancelled, or their organization did not let them through.</summary>
    public const string Declined = "declined";

    /// <summary>The account's organization, or its email domain, is not one of ours.</summary>
    public const string NotTrusted = "not-trusted";

    /// <summary>The person did not get past the approval that their organization asks for.</summary>
    public const string NeedsApproval = "needs-approval";

    /// <summary>It took too long or something did not add up. Starting again is the way out.</summary>
    public const string Failed = "failed";
}

/// <summary>
/// Signs people in with OpenID Connect: authorization code flow with PKCE, a nonce, and a confidential client.
/// </summary>
/// <remarks>
/// <para>
/// No cookie and no database row. The page keeps a random verifier and sends only its hash (the challenge). That hash travels
/// through the encrypted <c>state</c> into the encrypted ticket, and the ticket is worthless without the verifier. So only the
/// browser that started can finish: nobody can sign someone else in to their own account, or use a ticket they got hold of.
/// </para>
/// <para>
/// The provider's own tokens are read once and dropped. They are never stored, logged or sent to the browser.
/// </para>
/// <para>Cadence has its own copy of this file. A fix here belongs there too.</para>
/// </remarks>
public sealed partial class SsoFlow
{
    /// <summary>The name of the HTTP client.</summary>
    public const string HttpClientName = "sso";

    /// <summary>How long the provider's sign-in pages may take.</summary>
    public static readonly TimeSpan StateLifetime = TimeSpan.FromMinutes(15);

    /// <summary>How long a ticket works.</summary>
    public static readonly TimeSpan TicketLifetime = TimeSpan.FromMinutes(10);

    private const int MaxInputLength = 8192;

    private readonly SsoOptions _options;
    private readonly IHttpClientFactory _httpClients;
    private readonly ITimeLimitedDataProtector _states;
    private readonly ITimeLimitedDataProtector _tickets;
    private readonly ILogger<SsoFlow> _logger;
    private readonly Lazy<Dictionary<string, Provider>> _providers;

    /// <summary>Creates the flow. One instance serves the app, because it caches each provider's keys.</summary>
    public SsoFlow(
        IOptions<SsoOptions> options, IHttpClientFactory httpClients, IDataProtectionProvider protection, ILogger<SsoFlow> logger)
    {
        _httpClients = httpClients;
        _states = protection.CreateProtector("Sso.State.v1").ToTimeLimitedDataProtector();
        _tickets = protection.CreateProtector("Sso.Ticket.v1").ToTimeLimitedDataProtector();
        _logger = logger;
        _providers = new(CreateProviders);

        // A mistake in these settings turns off this way of signing in. It must not stop the app in the middle of an exercise.
        try
        {
            _options = options.Value;
        }
        catch (OptionsValidationException exception)
        {
            _options = new SsoOptions();
            LogBadSettings(exception.Message);
        }
    }

    /// <summary>The ways to sign in. Empty when this is off.</summary>
    public IReadOnlyList<SsoMethod> Methods =>
        [.. _providers.Value.Select(provider => new SsoMethod(provider.Key, provider.Value.Options.DisplayName))];

    /// <summary>Begins a sign-in.</summary>
    /// <param name="providerKey">One of <see cref="Methods"/>.</param>
    /// <param name="challenge">The hash of the page's verifier (<see cref="ChallengeFor"/>).</param>
    /// <param name="site">Where to come back to. The caller has checked that it is ours.</param>
    /// <param name="cancellationToken">Cancels the call.</param>
    /// <returns>The provider's address to open, or null when the request makes no sense.</returns>
    /// <exception cref="SsoUnavailableException">The provider cannot be reached.</exception>
    public async Task<string?> StartAsync(
        string? providerKey, string? challenge, string site, CancellationToken cancellationToken = default)
    {
        if (providerKey is null
            || !_providers.Value.TryGetValue(providerKey, out var provider)
            || challenge is not { Length: 43 })
        {
            return null;
        }

        var configuration = await provider.GetConfigurationAsync(cancellationToken);
        var state = new State(providerKey, site, challenge, RandomValue(), RandomValue());
        var query = new Dictionary<string, string>
        {
            ["client_id"] = provider.Options.ClientId,
            ["response_type"] = "code",
            // Posted back rather than put in an address, so the code stays out of logs and history.
            ["response_mode"] = "form_post",
            ["redirect_uri"] = _options.CallbackUrl,
            ["scope"] = "openid profile email",
            ["state"] = _states.Protect(JsonSerializer.Serialize(state), StateLifetime),
            ["nonce"] = state.Nonce,
            ["code_challenge"] = ChallengeFor(state.CodeVerifier),
            ["code_challenge_method"] = "S256",
        };
        if (provider.Options.Entra)
        {
            // People often have several Microsoft accounts, and staff share computers.
            query["prompt"] = "select_account";
        }

        var separator = configuration.AuthorizationEndpoint.Contains('?') ? '&' : '?';
        return configuration.AuthorizationEndpoint + separator
            + string.Join('&', query.Select(pair => $"{pair.Key}={Uri.EscapeDataString(pair.Value)}"));
    }

    /// <summary>Handles what the provider posts back.</summary>
    public async Task<SsoCallback> CompleteAsync(
        string? protectedState, string? code, string? error, CancellationToken cancellationToken = default)
    {
        if (Unprotect<State>(_states, protectedState) is not { } state)
        {
            LogRefused("unknown", "state");
            return new SsoCallback(null, null, SsoErrors.Failed);
        }

        if (!_providers.Value.TryGetValue(state.Provider, out var provider))
        {
            return Refuse(SsoErrors.Failed, "provider");
        }

        if (!string.IsNullOrEmpty(error))
        {
            return Refuse(SsoErrors.Declined, "provider-error");
        }

        if (string.IsNullOrEmpty(code) || code.Length > MaxInputLength)
        {
            return Refuse(SsoErrors.Failed, "no-code");
        }

        JsonWebToken token;
        try
        {
            var configuration = await provider.GetConfigurationAsync(cancellationToken);
            var idToken = await ExchangeAsync(provider, configuration, code, state.CodeVerifier, cancellationToken);
            token = await provider.ValidateAsync(idToken, state.Nonce, cancellationToken);
        }
        catch (Exception exception) when (exception is SsoUnavailableException or SecurityTokenException
            or SecurityTokenArgumentException or HttpRequestException or JsonException
            || (exception is TaskCanceledException && !cancellationToken.IsCancellationRequested))
        {
            LogFailed(state.Provider, exception);
            return new SsoCallback(state.Site, null, SsoErrors.Failed);
        }

        if (provider.ReadIdentity(token, out var reason) is not { } identity)
        {
            return Refuse(SsoErrors.NotTrusted, reason);
        }

        var ticket = _tickets.Protect(JsonSerializer.Serialize(new Ticket(identity, state.Challenge)), TicketLifetime);
        return new SsoCallback(state.Site, ticket, null);

        SsoCallback Refuse(string shown, string logged)
        {
            LogRefused(state.Provider, logged);
            return new SsoCallback(state.Site, null, shown);
        }
    }

    /// <summary>
    /// The site a state belongs to, for the answers that Microsoft puts in the address instead of posting them: about approving
    /// the app, by an administrator or by someone who asked for it. They never sign anyone in.
    /// </summary>
    public string? SiteOf(string? protectedState) => Unprotect<State>(_states, protectedState)?.Site;

    /// <summary>Reads a ticket for the browser that holds the verifier.</summary>
    /// <returns>The person, or null when the ticket is false, too old or somebody else's.</returns>
    public SsoIdentity? Redeem(string? ticket, string? verifier)
    {
        if (!_options.Enabled
            || verifier is not { Length: >= 43 and <= 128 }
            || Unprotect<Ticket>(_tickets, ticket) is not { } content
            || !CryptographicOperations.FixedTimeEquals(
                Encoding.ASCII.GetBytes(content.Challenge), Encoding.ASCII.GetBytes(ChallengeFor(verifier))))
        {
            return null;
        }

        return content.Identity;
    }

    /// <summary>The SHA-256 of a verifier, as base64url.</summary>
    public static string ChallengeFor(string verifier) =>
        Base64UrlEncoder.Encode(SHA256.HashData(Encoding.UTF8.GetBytes(verifier)));

    private static string RandomValue() => Base64UrlEncoder.Encode(RandomNumberGenerator.GetBytes(32));

    private static T? Unprotect<T>(ITimeLimitedDataProtector protector, string? value)
        where T : class
    {
        if (string.IsNullOrEmpty(value) || value.Length > MaxInputLength)
        {
            return null;
        }

        try
        {
            return JsonSerializer.Deserialize<T>(protector.Unprotect(value));
        }
        catch (Exception exception) when (exception is CryptographicException or JsonException)
        {
            return null;
        }
    }

    private Dictionary<string, Provider> CreateProviders() =>
        _options.Enabled
            ? _options.Configured.ToDictionary(
                pair => pair.Key, pair => new Provider(pair.Value, _httpClients), StringComparer.OrdinalIgnoreCase)
            : [];

    private async Task<string> ExchangeAsync(
        Provider provider, OpenIdConnectConfiguration configuration, string code, string codeVerifier, CancellationToken cancellationToken)
    {
        using var client = _httpClients.CreateClient(HttpClientName);
        using var content = new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["grant_type"] = "authorization_code",
            ["code"] = code,
            ["redirect_uri"] = _options.CallbackUrl,
            ["client_id"] = provider.Options.ClientId,
            ["client_secret"] = provider.Options.ClientSecret,
            ["code_verifier"] = codeVerifier,
        });
        using var response = await client.PostAsync(configuration.TokenEndpoint, content, cancellationToken);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>(cancellationToken);
        if (body.ValueKind == JsonValueKind.Object
            && response.IsSuccessStatusCode
            && body.TryGetProperty("id_token", out var idToken)
            && idToken.GetString() is { Length: > 0 } value)
        {
            return value;
        }

        // The provider's error code says what to fix (an expired secret, say) and holds nothing private.
        var error = body.ValueKind == JsonValueKind.Object && body.TryGetProperty("error", out var code2) ? code2.ToString() : "none";
        throw new SsoUnavailableException($"The token endpoint answered {(int)response.StatusCode}, error {error}.");
    }

    [LoggerMessage(EventId = 1, Level = LogLevel.Warning, Message = "Work account sign-in refused. Provider {Provider}, reason {Reason}.")]
    private partial void LogRefused(string provider, string reason);

    [LoggerMessage(EventId = 2, Level = LogLevel.Error, Message = "Work account sign-in failed. Provider {Provider}.")]
    private partial void LogFailed(string provider, Exception exception);

    [LoggerMessage(EventId = 3, Level = LogLevel.Error, Message = "Work account sign-in is OFF, because its settings are wrong: {Problems}")]
    private partial void LogBadSettings(string problems);

    private sealed record State(string Provider, string Site, string Challenge, string Nonce, string CodeVerifier);

    private sealed record Ticket(SsoIdentity Identity, string Challenge);

    /// <summary>One provider, with its published keys kept up to date.</summary>
    private sealed class Provider
    {
        private const string TenantPlaceholder = "{tenantid}";

        private readonly ConfigurationManager<OpenIdConnectConfiguration> _configuration;
        private readonly IReadOnlyDictionary<string, IReadOnlySet<string>> _trusted;

        public Provider(SsoProviderOptions options, IHttpClientFactory httpClients)
        {
            Options = options;
            _trusted = options.ReadTrusted();
            var metadata = $"{options.Authority.TrimEnd('/')}/.well-known/openid-configuration";
            _configuration = new ConfigurationManager<OpenIdConnectConfiguration>(
                metadata,
                new OpenIdConnectConfigurationRetriever(),
                new HttpDocumentRetriever(httpClients.CreateClient(HttpClientName))
                {
                    RequireHttps = !new Uri(options.Authority).IsLoopback,
                });
        }

        public SsoProviderOptions Options { get; }

        public async Task<OpenIdConnectConfiguration> GetConfigurationAsync(CancellationToken cancellationToken)
        {
            try
            {
                return await _configuration.GetConfigurationAsync(cancellationToken);
            }
            catch (InvalidOperationException exception)
            {
                throw new SsoUnavailableException("The provider's published settings could not be read.", exception);
            }
        }

        /// <summary>Checks the signature, issuer, audience, times and nonce.</summary>
        public async Task<JsonWebToken> ValidateAsync(string idToken, string nonce, CancellationToken cancellationToken)
        {
            var configuration = await GetConfigurationAsync(cancellationToken);
            var result = await ValidateWithAsync(configuration, idToken);
            if (result.Exception is SecurityTokenSignatureKeyNotFoundException)
            {
                // The provider has a new key. Refreshes are rate limited by the configuration manager.
                _configuration.RequestRefresh();
                configuration = await GetConfigurationAsync(cancellationToken);
                result = await ValidateWithAsync(configuration, idToken);
            }

            if (!result.IsValid)
            {
                throw result.Exception ?? new SecurityTokenValidationException("The token is not valid.");
            }

            var token = (JsonWebToken)result.SecurityToken;
            if (!CryptographicOperations.FixedTimeEquals(
                Encoding.UTF8.GetBytes(Claim(token, "nonce") ?? string.Empty), Encoding.UTF8.GetBytes(nonce)))
            {
                throw new SecurityTokenValidationException("The token was made for another sign-in.");
            }

            CheckKeyIssuer(configuration, token);
            return token;
        }

        /// <summary>Decides whether the settings trust this person, and under which address.</summary>
        public SsoIdentity? ReadIdentity(JsonWebToken token, out string reason)
        {
            var tenant = Options.Entra ? Claim(token, "tid") ?? string.Empty : string.Empty;
            if (!_trusted.TryGetValue(tenant, out var domains))
            {
                reason = $"tenant-not-listed {(Guid.TryParse(tenant, out var id) ? id : Guid.Empty)}";
                return null;
            }

            // In Entra the object id is the same in every app, so replacing the registration does not cut anyone off.
            var subject = Claim(token, Options.Entra ? "oid" : "sub");
            if (string.IsNullOrEmpty(subject) || subject.Length > 255 || !Ascii.IsValid(subject))
            {
                reason = "no-subject";
                return null;
            }

            if (Options.Entra && Claim(token, "acct") is null)
            {
                reason = "no-acct"; // the registration does not ask for the claim
                return null;
            }

            if (Options.Entra && IsGuest(token))
            {
                reason = "guest";
                return null;
            }

            var email = (Options.Entra ? EntraEmail(token) : VerifiedEmail(token, "email_verified"))?.Trim().Normalize().ToLowerInvariant();
            if (email is null || email.Length > 254 || email.Count(character => character == '@') != 1 || email.StartsWith('@'))
            {
                reason = "no-verified-email";
                return null;
            }

            if (!domains.Contains(email[(email.IndexOf('@') + 1)..]))
            {
                reason = "email-domain-not-listed";
                return null;
            }

            reason = string.Empty;
            var name = Claim(token, "name");
            return new SsoIdentity(token.Issuer, subject, email, string.IsNullOrWhiteSpace(name) ? email : name.Trim());
        }

        private async Task<TokenValidationResult> ValidateWithAsync(OpenIdConnectConfiguration configuration, string idToken) =>
            await new JsonWebTokenHandler { MapInboundClaims = false }.ValidateTokenAsync(idToken, new TokenValidationParameters
            {
                IssuerValidator = (issuer, securityToken, _) =>
                {
                    // Entra publishes one issuer for all tenants, with a placeholder. The token must carry its own tenant there.
                    var expected = Options.Entra
                        ? configuration.Issuer.Replace(TenantPlaceholder, Claim((JsonWebToken)securityToken, "tid"), StringComparison.Ordinal)
                        : configuration.Issuer;
                    return !string.IsNullOrEmpty(issuer) && issuer == expected
                        ? issuer
                        : throw new SecurityTokenInvalidIssuerException("The issuer is not this provider.");
                },
                ValidAudience = Options.ClientId,
                IssuerSigningKeys = configuration.SigningKeys,
                ValidAlgorithms = [SecurityAlgorithms.RsaSha256, SecurityAlgorithms.EcdsaSha256],
                RequireSignedTokens = true,
                RequireExpirationTime = true,
                ClockSkew = TimeSpan.FromMinutes(2),
            });

        /// <summary>Entra marks some keys as valid for one tenant only.</summary>
        private void CheckKeyIssuer(OpenIdConnectConfiguration configuration, JsonWebToken token)
        {
            if (!Options.Entra)
            {
                return;
            }

            var key = configuration.JsonWebKeySet?.Keys.FirstOrDefault(candidate => candidate.Kid == token.Kid);
            if (key?.AdditionalData.TryGetValue("issuer", out var value) == true
                && value?.ToString() is { Length: > 0 } keyIssuer
                && keyIssuer.Replace(TenantPlaceholder, Claim(token, "tid"), StringComparison.Ordinal) != token.Issuer)
            {
                throw new SecurityTokenInvalidIssuerException("The signing key belongs to another tenant.");
            }
        }

        // The tenant we trust does not vouch for a guest, who may sign in somewhere else.
        private static bool IsGuest(JsonWebToken token) =>
            Claim(token, "acct") != "0"
            || (Claim(token, "idp") is { Length: > 0 } home && !home.Contains(Claim(token, "tid")!, StringComparison.OrdinalIgnoreCase))
            || Claim(token, "preferred_username")?.Contains("#EXT#", StringComparison.OrdinalIgnoreCase) == true;

        /// <summary>
        /// The address Entra says the tenant owns, or the sign-in name. The email claim alone is whatever somebody typed into
        /// the directory. A sign-in name can only use a domain that the tenant has proved it owns.
        /// </summary>
        private static string? EntraEmail(JsonWebToken token) =>
            VerifiedEmail(token, "xms_edov") ?? Claim(token, "preferred_username");

        private static string? VerifiedEmail(JsonWebToken token, string proof) =>
            Claim(token, proof) is { } value && (value == "1" || value.Equals("true", StringComparison.OrdinalIgnoreCase))
                ? Claim(token, "email")
                : null;

        private static string? Claim(JsonWebToken token, string type) =>
            token.TryGetClaim(type, out var claim) ? claim.Value : null;
    }
}

/// <summary>The identity provider did not answer as it should.</summary>
public sealed class SsoUnavailableException : Exception
{
    /// <summary>Creates the exception.</summary>
    public SsoUnavailableException(string message, Exception? innerException = null)
        : base(message, innerException)
    {
    }
}
