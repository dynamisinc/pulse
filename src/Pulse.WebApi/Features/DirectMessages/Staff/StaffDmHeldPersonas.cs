namespace Pulse.WebApi.Features.DirectMessages.Staff;

using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// THE one definition of "a participant holds this persona" for the staff DM routes (stories 02 and 03): the staff send's
/// OD-2 refusal and the staff list's <c>participantHeld</c> flags and <c>needsReply</c> all read it, so they cannot drift.
/// </summary>
/// <remarks>
/// <para>
/// A persona is held when EITHER a live (not revoked) enrollment of this exercise names it (the roster binding), OR a live
/// <c>participant</c>-kind session of this exercise still carries it. The second arm matters because story 01's DM
/// identity is the session's persona (<see cref="DmIdentityResolver"/>), and a mid-exercise rebind (roster, persona
/// binding, bootstrap) moves the enrollment without revoking the sessions already issued: until such a session is revoked
/// or can no longer be renewed, its human can still send as the old persona, so it is still a trainee's voice.
/// </para>
/// <para>
/// "Live session" here means a session that can still be USED or RENEWED: not revoked, and either its access window
/// (<c>ExpiresAt</c>) or its refresh window (<c>RefreshExpiresAt</c>) is still open. An idle trainee whose 60-minute access
/// lapsed is renewed by <c>SessionService.RefreshAsync</c> with the same persona, so their persona stays held until the
/// refresh window closes too. This is the predicate <c>ParticipantAccessService</c> uses to find the sessions it must end;
/// it is deliberately wider than <c>SessionValidityExtensions.IsLive</c> (which judges one presented token). The session kind
/// is the resolver's own
/// <see cref="DmIdentityResolver.ParticipantSessionKind"/>. <see cref="Session"/> is not exercise-scoped, so the exercise
/// predicate is explicit on both arms (COR-001).
/// </para>
/// </remarks>
internal sealed class StaffDmHeldPersonas
{
    private StaffDmHeldPersonas(IQueryable<Enrollment> liveEnrollments, IQueryable<Session> liveSessions)
    {
        LiveEnrollments = liveEnrollments;
        LiveSessions = liveSessions;
    }

    /// <summary>Live enrollments of the exercise that name a persona.</summary>
    /// <remarks>
    /// Named so the ActiveEnrollmentSweep sees the one real read (below, through <c>.Active()</c>), not this alias.
    /// </remarks>
    public IQueryable<Enrollment> LiveEnrollments { get; }

    /// <summary>Participant-kind sessions of the exercise that carry a persona and can still be used or renewed.</summary>
    public IQueryable<Session> LiveSessions { get; }

    /// <summary>Builds the two (unexecuted) queries for <paramref name="exerciseId"/> as of <paramref name="now"/>.</summary>
    /// <param name="dbContext">The request's persistence context.</param>
    /// <param name="exerciseId">The server-resolved exercise.</param>
    /// <param name="now">The server wall clock the session's access and refresh windows are judged against.</param>
    /// <returns>The queries.</returns>
    public static StaffDmHeldPersonas For(PulseDbContext dbContext, Guid exerciseId, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(dbContext);

        var enrollments = dbContext.Enrollments.Active()
            .Where(enrollment => enrollment.ExerciseId == exerciseId && enrollment.PersonaId != null);
        var liveSessions = dbContext.Sessions
            .Where(session => session.ExerciseId == exerciseId
                && session.Kind == DmIdentityResolver.ParticipantSessionKind
                && session.PersonaId != null
                && session.RevokedAt == null
                && (session.ExpiresAt > now || session.RefreshExpiresAt > now));
        return new StaffDmHeldPersonas(enrollments, liveSessions);
    }
}
