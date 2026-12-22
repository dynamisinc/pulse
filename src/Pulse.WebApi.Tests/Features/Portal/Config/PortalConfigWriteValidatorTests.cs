namespace Pulse.WebApi.Tests.Features.Portal.Config;

using System.Text.Json;
using FluentAssertions;
using Pulse.WebApi.Features.Channels.Outlets;
using Pulse.WebApi.Features.Portal.Config;
using Pulse.WebApi.Features.Portal.Contracts;
using Xunit;

/// <summary>
/// The database-free half of <c>PUT /api/portal/config</c> validation (exercise-portal story 03): skin overrides that
/// F03's validator or serializer cannot handle are a readable 400 error, never an exception (so never a 500).
/// </summary>
public sealed class PortalConfigWriteValidatorTests
{
    private const string Modules = "\"modules\":[{\"id\":\"weather\",\"enabled\":true}]";

    /// <summary>Wire bodies whose <c>skinOverrides</c> cannot be validated or re-serialized.</summary>
    /// <returns>The raw JSON bodies.</returns>
    public static TheoryData<string> UnreadableOverrides() => new()
    {
        // A duplicate nested key.
        "{\"layoutKey\":\"anchor\"," + Modules + ",\"version\":0,\"skinOverrides\":{\"palette\":{\"accent\":\"a\",\"accent\":\"b\"}}}",

        // A duplicate top-level key.
        "{\"layoutKey\":\"anchor\"," + Modules + ",\"version\":0,\"skinOverrides\":{\"palette\":{},\"palette\":{}}}",

        // A lone surrogate.
        "{\"layoutKey\":\"anchor\"," + Modules + ",\"version\":0,\"skinOverrides\":{\"palette\":{\"accent\":\"\\ud800\"}}}",
    };

    [Theory]
    [MemberData(nameof(UnreadableOverrides))]
    public void UnreadableSkinOverrides_AreA400Error_NotAnException(string json)
    {
        var request = JsonSerializer.Deserialize<PortalConfigWriteRequest>(json, JsonSerializerOptions.Web);

        var parse = PortalConfigWriteValidator.Parse(request, new SkinOverridesValidator());

        parse.Draft.Should().BeNull();
        parse.Errors.Should().Contain(PortalConfigWriteValidator.SkinOverridesNotValidJsonMessage);
    }
}
