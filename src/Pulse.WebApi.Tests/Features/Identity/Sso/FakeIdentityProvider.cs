using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using Pulse.WebApi.Features.Identity.Sso;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace Pulse.WebApi.Tests.Features.Identity.Sso;

/// <summary>
/// An identity provider that answers inside the test, shaped like Microsoft Entra: one issuer template for every tenant, real
/// signatures, and codes that work once, for one client, one callback and one PKCE verifier.
/// </summary>
public sealed class FakeIdentityProvider : HttpMessageHandler
{
    public const string Host = "https://login.example.test";
    public const string Authority = Host + "/organizations/v2.0";
    public const string ClientId = "11111111-1111-1111-1111-111111111111";
    public const string ClientSecret = "test-secret";
    public const string CallbackUrl = "https://api.example.test/api/auth/sso/callback";
    public const string Tenant = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

    private readonly Dictionary<string, (Dictionary<string, string> Request, string Token)> _codes = [];

    public RsaSecurityKey Key { get; } = NewKey("key-1");

    /// <summary>The "issuer" that the published key carries, when it is limited to a tenant.</summary>
    public string? KeyIssuer { get; set; }

    public bool IsDown { get; set; }

    public static RsaSecurityKey NewKey(string id) => new(RSA.Create(2048)) { KeyId = id };

    public static string IssuerOf(string tenant) => $"{Host}/{tenant}/v2.0";

    /// <summary>What a member of the trusted tenant carries. A null value leaves a claim out.</summary>
    public static Dictionary<string, object?> Member(string email, string objectId = "person-1") => new()
    {
        ["tid"] = Tenant,
        ["oid"] = objectId,
        ["sub"] = "sub-" + objectId,
        ["name"] = "Work Person",
        ["email"] = email,
        ["xms_edov"] = true,
        ["preferred_username"] = email,
        ["acct"] = 0,
    };

    /// <summary>The person signs in at the address the app gave. Returns what the browser posts to the callback.</summary>
    public Dictionary<string, string> SignIn(string authorizeUrl, Dictionary<string, object?> claims, Action<SecurityTokenDescriptor>? change = null)
    {
        var request = new Uri(authorizeUrl).Query.TrimStart('?').Split('&')
            .Select(pair => pair.Split('=', 2)).ToDictionary(pair => pair[0], pair => Uri.UnescapeDataString(pair[1]));
        claims = new Dictionary<string, object?>(claims);
        claims.TryAdd("nonce", request["nonce"]);

        var tenant = claims.GetValueOrDefault("tid") as string ?? Tenant;
        var descriptor = new SecurityTokenDescriptor
        {
            Issuer = IssuerOf(tenant),
            Audience = ClientId,
            Expires = DateTime.UtcNow.AddHours(1),
            Claims = claims.Where(claim => claim.Value is not null).ToDictionary(claim => claim.Key, claim => claim.Value!),
            SigningCredentials = new SigningCredentials(Key, SecurityAlgorithms.RsaSha256),
        };
        change?.Invoke(descriptor);

        var code = Guid.NewGuid().ToString("N");
        _codes[code] = (request, new JsonWebTokenHandler().CreateToken(descriptor));
        return new() { ["state"] = request["state"], ["code"] = code };
    }

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        if (IsDown)
        {
            throw new HttpRequestException("down");
        }

        return request.RequestUri!.AbsolutePath switch
        {
            "/organizations/v2.0/.well-known/openid-configuration" => Json(new
            {
                issuer = Host + "/{tenantid}/v2.0",
                authorization_endpoint = Host + "/authorize",
                token_endpoint = Host + "/token",
                jwks_uri = Host + "/keys",
            }),
            "/keys" => Json(new { keys = new[] { PublicKey() } }),
            "/token" => Exchange(await request.Content!.ReadAsStringAsync(cancellationToken)),
            _ => new HttpResponseMessage(HttpStatusCode.NotFound),
        };
    }

    private Dictionary<string, string> PublicKey()
    {
        var parameters = Key.Rsa.ExportParameters(false);
        var key = new Dictionary<string, string>
        {
            ["kty"] = "RSA",
            ["use"] = "sig",
            ["kid"] = Key.KeyId,
            ["n"] = Base64UrlEncoder.Encode(parameters.Modulus),
            ["e"] = Base64UrlEncoder.Encode(parameters.Exponent),
        };
        if (KeyIssuer is not null)
        {
            key["issuer"] = KeyIssuer;
        }

        return key;
    }

    private HttpResponseMessage Exchange(string body)
    {
        var form = body.Split('&').Select(pair => pair.Split('=', 2))
            .ToDictionary(pair => pair[0], pair => Uri.UnescapeDataString(pair[1].Replace('+', ' ')));
        return _codes.Remove(form["code"], out var issued)
            && form["client_id"] == ClientId
            && form["client_secret"] == ClientSecret
            && form["redirect_uri"] == issued.Request["redirect_uri"]
            && SsoFlow.ChallengeFor(form["code_verifier"]) == issued.Request["code_challenge"]
                ? Json(new { id_token = issued.Token, token_type = "Bearer" })
                : Json(new { error = "invalid_grant" }, HttpStatusCode.BadRequest);
    }

    private static HttpResponseMessage Json(object body, HttpStatusCode status = HttpStatusCode.OK) =>
        new(status) { Content = JsonContent.Create(body, options: JsonSerializerOptions.Default) };
}
