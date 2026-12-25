namespace Pulse.WebApi.Tests.Features.Press.Evaluation;

using System;
using FluentAssertions;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Press.Evaluation;
using Xunit;

/// <summary>
/// Press-room story 12 (#748), Gate 1 S-4: <see cref="PressEvaluatorRoleFilter"/> answers <c>403</c> only to an
/// authenticated session that is not staff. A staff principal whose staff session does not resolve gets <c>401</c>, so its
/// client re-authenticates instead of reading "not your role". The full HTTP matrix runs in
/// <c>PressEvaluationEndpointsSqlTests</c> (Docker).
/// </summary>
public sealed class PressEvaluatorRoleFilterTests
{
    [Theory]
    [InlineData("participant")]
    [InlineData("readonly")]
    public void AParticipantOrReadOnlySession_IsTheForbiddenKind(string kind)
    {
        PressEvaluatorRoleFilter.IsNonStaffIdentity(Identity(kind, staffUserId: null)).Should().BeTrue(
            "an authenticated session that is not staff is forbidden (403), not unauthenticated");
    }

    [Fact]
    public void AStaffPrincipal_IsNeverTheForbiddenKind_SoAnUnresolvedStaffSessionFallsThroughTo401()
    {
        PressEvaluatorRoleFilter.IsNonStaffIdentity(Identity("staff", Guid.NewGuid())).Should().BeFalse();
        PressEvaluatorRoleFilter.IsNonStaffIdentity(Identity("staff", staffUserId: null)).Should().BeFalse(
            "the staff session kind alone marks a staff principal");
        PressEvaluatorRoleFilter.IsNonStaffIdentity(Identity("participant", Guid.NewGuid())).Should().BeFalse(
            "a staff user id alone marks a staff principal");
    }

    [Fact]
    public void NoIdentity_IsNotTheForbiddenKind()
    {
        PressEvaluatorRoleFilter.IsNonStaffIdentity(null).Should().BeFalse("no session is a 401");
    }

    private static SessionIdentity Identity(string kind, Guid? staffUserId) => new()
    {
        SessionId = Guid.NewGuid(),
        ExerciseId = Guid.NewGuid(),
        Kind = kind,
        PrincipalId = "principal",
        ActingHumanId = "human",
        StaffUserId = staffUserId,
    };
}
