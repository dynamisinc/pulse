namespace Pulse.WebApi.Tests.Features.Portal.Config;

using System;
using System.IO;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Http;
using Pulse.WebApi.Features.Channels.Outlets;
using Pulse.WebApi.Features.Portal.Config;
using Pulse.WebApi.Features.Portal.Contracts;
using Xunit;

/// <summary>
/// The database-free half of <c>PUT /api/portal/config</c> validation (exercise-portal story 03): skin overrides that
/// F03's validator or serializer cannot handle are a readable 400 error, never an exception (so never a 500); and a
/// body under an unknown charset reads as no body (a 400), through the narrowed catch in <c>ReadBodyAsync</c>.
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

    [Fact]
    public async Task ReadBody_UnderAnUnknownCharset_IsNull_SoTheHandlerAnswers400()
    {
        var context = new DefaultHttpContext();
        context.Request.ContentType = "application/json; charset=not-a-charset";
        context.Request.Body = new MemoryStream("{\"layoutKey\":\"anchor\",\"version\":0}"u8.ToArray());

        // Precondition: the shape the narrowed catch matches (an InvalidOperationException wrapping ArgumentException).
        var direct = async () => await context.Request.ReadFromJsonAsync<PortalConfigWriteRequest>();
        (await direct.Should().ThrowAsync<InvalidOperationException>()).WithInnerException<ArgumentException>();

        context.Request.Body.Position = 0;
        (await PortalConfigEndpoints.ReadBodyAsync(context, CancellationToken.None)).Should().BeNull();
    }
}
