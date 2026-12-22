namespace Pulse.WebApi.Tests.Features.Press.Authoring;

using System;
using FluentAssertions;
using Microsoft.AspNetCore.Http;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Press.Authoring;
using Xunit;

/// <summary>
/// Press-room story 04: the participant-session gate in front of every <c>/api/press</c> route (no session or scope → 401;
/// anything but a participant session bound to the resolved exercise → 403), and the Word-paste renamer (NFR-004).
/// </summary>
public sealed class PressParticipantSessionTests
{
    private static readonly Guid Exercise = Guid.Parse("bbbbbbbb-0000-4000-8000-00000000000b");

    [Fact]
    public void AParticipantSessionOnTheResolvedExercise_IsTheAuthor()
    {
        var resolution = PressParticipantSession.Resolve(Context(Session()), Scope(Exercise));

        resolution.Status.Should().Be(StatusCodes.Status200OK);
        resolution.HumanId.Should().Be("human-1");
    }

    [Fact]
    public void NoSession_OrNoScope_Is401()
    {
        PressParticipantSession.Resolve(new DefaultHttpContext(), Scope(Exercise)).Status.Should().Be(StatusCodes.Status401Unauthorized);
        PressParticipantSession.Resolve(Context(Session()), Scope(null)).Status.Should().Be(StatusCodes.Status401Unauthorized);
        PressParticipantSession.Resolve(Context(Session()), Scope(Guid.Empty)).Status.Should().Be(StatusCodes.Status401Unauthorized);
    }

    [Theory]
    [InlineData("staff", false, false)]
    [InlineData("readonly", false, false)]
    [InlineData("participant", true, false)]
    [InlineData("participant", false, true)]
    public void AnyOtherSession_Is403(string kind, bool staffUser, bool otherExercise)
    {
        var session = Session(kind, staffUser ? Guid.NewGuid() : null, otherExercise ? Guid.NewGuid() : Exercise);

        PressParticipantSession.Resolve(Context(session), Scope(Exercise)).Status.Should().Be(StatusCodes.Status403Forbidden);
    }

    [Fact]
    public void TheResolvedHuman_IsRememberedOnTheRequest()
    {
        var context = new DefaultHttpContext();

        PressParticipantSession.HumanOf(context).Should().BeNull();
        PressParticipantSession.Remember(context, "human-1");
        PressParticipantSession.HumanOf(context).Should().Be("human-1");
    }

    [Theory]
    [InlineData("<b>Bold</b>", "<strong>Bold</strong>")]
    [InlineData("<B class=\"x\">Bold</B >", "<strong class=\"x\">Bold</strong >")]
    [InlineData("<i>It</i>", "<em>It</em>")]
    [InlineData("<h1 style=\"a\">Title</h1>", "<h2 style=\"a\">Title</h2>")]
    [InlineData("<br><blockquote>q</blockquote><img src=x><hr>", "<br><blockquote>q</blockquote><img src=x><hr>")]
    [InlineData("<h10>x</h10><bdi>y</bdi>", "<h10>x</h10><bdi>y</bdi>")]
    [InlineData("x < b and y", "x < b and y")]
    [InlineData("a < i, b </ b> <\th1>", "a < i, b </ b> <\th1>")]
    [InlineData("<p>x < b and <b>y</b></p>", "<p>x < b and <strong>y</strong></p>")]
    public void TheWordRenamer_RenamesOnlyBIAndH1_KeepingTheText(string input, string expected) =>
        WordHtmlNormalizer.Normalize(input).Should().Be(expected);

    [Fact]
    public void TheWordRenamer_OfNothing_IsEmpty() => WordHtmlNormalizer.Normalize(null).Should().BeEmpty();

    private static AuthenticatedSession Session(string kind = "participant", Guid? staffUserId = null, Guid? exerciseId = null) => new()
    {
        SessionId = Guid.NewGuid(),
        ExerciseId = exerciseId ?? Exercise,
        Kind = kind,
        PrincipalId = "account-1",
        ActingHumanId = "human-1",
        StaffUserId = staffUserId,
    };

    private static DefaultHttpContext Context(AuthenticatedSession session) => new() { User = SessionPrincipal.Create(session) };

    private static ExerciseContext Scope(Guid? exerciseId) => new() { CurrentExerciseId = exerciseId };
}
