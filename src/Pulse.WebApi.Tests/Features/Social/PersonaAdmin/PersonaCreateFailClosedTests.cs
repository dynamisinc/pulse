namespace Pulse.WebApi.Tests.Features.Social.PersonaAdmin;

using System;
using System.IO;
using System.Security.Claims;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.HttpResults;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Social.PersonaAdmin;
using Xunit;

/// <summary>
/// persona-management 03 review fold: <c>POST /api/staff/personas</c> fails closed (401) when the session that passed
/// the gates carries no staff user id, before the body is read and before the service is touched, and the service
/// refuses an empty creator. Pure: the handler is invoked directly, no host and no database.
/// </summary>
public sealed class PersonaCreateFailClosedTests
{
    private const string ValidBody = """{ "displayName": "Kestrel", "handle": "Kestrel", "personaType": "agency" }""";

    public static TheoryData<string, ClaimsPrincipal> PrincipalsWithoutAStaffUser => new()
    {
        { "anonymous", new ClaimsPrincipal(new ClaimsIdentity()) },
        { "staff-kind session without a staff user id", SessionPrincipal.Create(Session("staff", staffUserId: null)) },
        { "participant session", SessionPrincipal.Create(Session("participant", staffUserId: null)) },
    };

    [Theory]
    [MemberData(nameof(PrincipalsWithoutAStaffUser))]
    public async Task NoStaffUserIdOnTheSession_Returns401_BeforeTheBodyOrTheService(string caller, ClaimsPrincipal user)
    {
        var context = new DefaultHttpContext();
        context.Request.ContentType = "application/json";
        context.Request.Body = new MemoryStream(Encoding.UTF8.GetBytes(ValidBody));

        // The service is never reached: passing null proves the handler returns before touching it.
        var result = await PersonaAdminEndpoints.CreatePersonaAsync(context.Request, user, service: null!, CancellationToken.None);

        result.Should().BeOfType<UnauthorizedHttpResult>($"a {caller} has no creator to record, so nothing is written");
        context.Request.Body.Position.Should().Be(0, "the body is not read for a refused caller");
    }

    [Fact]
    public async Task Service_RefusesAnEmptyCreator()
    {
        var service = (PersonaCreateService)System.Runtime.CompilerServices.RuntimeHelpers
            .GetUninitializedObject(typeof(PersonaCreateService));
        var request = new PersonaCreateRequest { DisplayName = "X", Handle = "x", PersonaType = "agency" };

        var act = () => service.CreateAsync(request, Guid.Empty);

        await act.Should().ThrowAsync<ArgumentException>().WithParameterName("staffUserId");
    }

    private static AuthenticatedSession Session(string kind, Guid? staffUserId) => new()
    {
        SessionId = Guid.NewGuid(),
        ExerciseId = Guid.NewGuid(),
        Kind = kind,
        StaffUserId = staffUserId,
        PrincipalId = "principal",
        ActingHumanId = "human",
    };
}
