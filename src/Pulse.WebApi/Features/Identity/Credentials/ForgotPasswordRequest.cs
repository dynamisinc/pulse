namespace Pulse.WebApi.Features.Identity.Credentials;

using System.Text.Json;
using Microsoft.AspNetCore.Http;

/// <summary>
/// The body of the two forgot-password routes (<c>{email, orgSlug?}</c> staff, <c>{email}</c> participant), read
/// leniently: ANY well-formed JSON body is accepted (a missing, non-string or oversized member just means "nothing to
/// send"), so the route's answer can never depend on what the caller typed. Only a missing or non-JSON body is refused.
/// <see cref="ToString"/> withholds the email.
/// </summary>
public sealed class ForgotPasswordRequest
{
    private ForgotPasswordRequest(string? email, string? orgSlug)
    {
        Email = email;
        OrgSlug = orgSlug;
    }

    /// <summary>The <c>email</c> member when it is a JSON string; otherwise <c>null</c>. Never log it.</summary>
    public string? Email { get; }

    /// <summary>The <c>orgSlug</c> member when it is a JSON string; otherwise <c>null</c> (staff route only).</summary>
    public string? OrgSlug { get; }

    /// <summary>
    /// Reads the request body as JSON. Returns <c>null</c> (the route answers 400) when the body is empty or is not
    /// well-formed JSON. The route's login body limit bounds how much is read.
    /// </summary>
    /// <param name="request">The HTTP request.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The lenient request, or <c>null</c>.</returns>
    public static async Task<ForgotPasswordRequest?> ReadAsync(HttpRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        JsonDocument document;
        try
        {
            document = await JsonDocument.ParseAsync(request.Body, default, cancellationToken);
        }
        catch (JsonException)
        {
            return null;
        }

        using (document)
        {
            var root = document.RootElement;
            return root.ValueKind == JsonValueKind.Object
                ? new ForgotPasswordRequest(StringMember(root, "email"), StringMember(root, "orgSlug"))
                : new ForgotPasswordRequest(null, null);
        }
    }

    /// <inheritdoc />
    public override string ToString() => "ForgotPasswordRequest (contents withheld: an email address)";

    private static string? StringMember(JsonElement root, string name) =>
        root.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
}
