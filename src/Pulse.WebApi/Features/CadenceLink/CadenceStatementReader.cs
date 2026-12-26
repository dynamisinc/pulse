namespace Pulse.WebApi.Features.CadenceLink;

using System.Security.Cryptography;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using Pulse.WebApi.Features.Identity.Providers;
using Pulse.WebApi.Features.Identity.Sessions;

/// <summary>Who Cadence says is signing in.</summary>
/// <param name="StatementId">The statement's own id. A statement is accepted once.</param>
/// <param name="CadenceUserId">The user's id in Cadence.</param>
/// <param name="Email">Their email, which Cadence has verified. Normalized.</param>
public sealed record CadenceStatement(Guid StatementId, string CadenceUserId, string Email);

/// <summary>
/// Checks the signed statement (a JWT, ES256) in which Cadence names a user. The signature is what proves that Cadence is
/// speaking: the exercise's key does not, because controllers see it when they make it.
/// </summary>
public sealed partial class CadenceStatementReader
{
    /// <summary>The issuer Cadence writes.</summary>
    public const string Issuer = "cadence";

    /// <summary>The audience Cadence writes.</summary>
    public const string Audience = "pulse-sign-on";

    /// <summary>The claim that ties a statement to one exercise: the SHA-256 (hex) of the Cadence key sent with it.</summary>
    public const string KeyHashClaim = "key_hash";

    /// <summary>The longest a statement may say it is valid for.</summary>
    public static readonly TimeSpan MaxLifetime = TimeSpan.FromMinutes(2);

    private const int MaxStatementLength = 4096;

    private static readonly TimeSpan ClockSkew = TimeSpan.FromSeconds(30);

    private readonly IOptionsMonitor<CadenceSignOnOptions> _options;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<CadenceStatementReader> _logger;

    /// <summary>Creates the reader.</summary>
    /// <param name="options">The settings that hold the public keys.</param>
    /// <param name="timeProvider">The clock.</param>
    /// <param name="logger">Logs why a statement was refused, never the statement.</param>
    public CadenceStatementReader(
        IOptionsMonitor<CadenceSignOnOptions> options, TimeProvider timeProvider, ILogger<CadenceStatementReader> logger)
    {
        _options = options;
        _timeProvider = timeProvider;
        _logger = logger;
    }

    /// <summary>Reads a statement.</summary>
    /// <param name="statement">The statement as sent.</param>
    /// <param name="linkKey">The Cadence key that came with it.</param>
    /// <returns>What it says, or <c>null</c> when any part of it is not right.</returns>
    public async Task<CadenceStatement?> ReadAsync(string? statement, string linkKey)
    {
        if (string.IsNullOrEmpty(statement) || statement.Length > MaxStatementLength)
        {
            return null;
        }

        var keys = new List<ECDsa>();
        try
        {
            foreach (var publicKey in _options.CurrentValue.PublicKeys.Where(key => !string.IsNullOrWhiteSpace(key)))
            {
                if (Import(publicKey) is { } key)
                {
                    keys.Add(key);
                }
                else
                {
                    LogUnusableKey();
                }
            }

            var result = await new JsonWebTokenHandler().ValidateTokenAsync(statement, new TokenValidationParameters
            {
                ValidIssuer = Issuer,
                ValidAudience = Audience,
                ValidAlgorithms = [SecurityAlgorithms.EcdsaSha256],
                // No provider cache: these key objects live for this one call.
                IssuerSigningKeys = keys.Select(key => new ECDsaSecurityKey(key)
                {
                    CryptoProviderFactory = new CryptoProviderFactory { CacheSignatureProviders = false },
                }).ToList(),
                TryAllIssuerSigningKeys = true,
                RequireSignedTokens = true,
                RequireExpirationTime = true,
                LifetimeValidator = (notBefore, expires, token, _) => IsCurrent(notBefore, expires, token),
            });

            if (!result.IsValid || result.SecurityToken is not JsonWebToken token)
            {
                // The type only: the message of some of these exceptions quotes the token.
                LogRefused(result.Exception?.GetType().Name ?? "unreadable");
                return null;
            }

            var email = PulsePasswordIdentityProvider.NormalizeEmail(Claim(token, JwtRegisteredClaimNames.Email));
            if (!Guid.TryParse(token.Id, out var id) || id == Guid.Empty
                || string.IsNullOrEmpty(token.Subject) || token.Subject.Length > Data.Entities.CadenceSignOnCode.MaxCadenceUserIdLength
                || email is null
                || !string.Equals(Claim(token, KeyHashClaim), SessionTokens.Hash(linkKey), StringComparison.OrdinalIgnoreCase))
            {
                LogRefused("claims");
                return null;
            }

            return new CadenceStatement(id, token.Subject, email);
        }
        finally
        {
            keys.ForEach(key => key.Dispose());
        }
    }

    private static string? Claim(JsonWebToken token, string name) =>
        token.TryGetPayloadValue<string>(name, out var value) ? value : null;

    private static ECDsa? Import(string publicKey)
    {
        var key = ECDsa.Create();
        try
        {
            if (publicKey.Contains("-----", StringComparison.Ordinal))
            {
                // A PEM pasted into a one-line app setting often carries \n as two characters.
                key.ImportFromPem(publicKey.Replace("\\n", "\n", StringComparison.Ordinal));
            }
            else
            {
                key.ImportSubjectPublicKeyInfo(Convert.FromBase64String(publicKey), out _);
            }

            if (key.KeySize == 256)
            {
                return key;
            }
        }
        catch (Exception exception) when (exception is CryptographicException or FormatException or ArgumentException)
        {
            // Not a key: reported by the caller.
        }

        key.Dispose();
        return null;
    }

    // The whole lifetime is bounded, not just what is left of it. A token without an issue time reads as issued at
    // DateTime.MinValue, so it is refused too.
    private bool IsCurrent(DateTime? notBefore, DateTime? expires, SecurityToken token)
    {
        var now = _timeProvider.GetUtcNow().UtcDateTime;
        return token is JsonWebToken { IssuedAt: var issued }
            && expires is { } end
            && end > now - ClockSkew
            && issued <= now + ClockSkew
            && end - issued <= MaxLifetime
            && (notBefore is not { } start || start <= now + ClockSkew);
    }

    [LoggerMessage(EventId = 1, Level = LogLevel.Warning, Message = "Refused a Cadence sign-on statement: {Reason}.")]
    private partial void LogRefused(string reason);

    [LoggerMessage(EventId = 2, Level = LogLevel.Error, Message = "A CadenceSignOn:PublicKeys entry is not a P-256 public key and is ignored.")]
    private partial void LogUnusableKey();
}
