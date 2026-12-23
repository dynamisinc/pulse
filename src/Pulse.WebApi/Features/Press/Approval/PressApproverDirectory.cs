namespace Pulse.WebApi.Features.Press.Approval;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// Who may approve (press-room story 06, C-1): the approver is PARTICIPANT paper. A human qualifies for a route when one of
/// their active, enabled participant accounts sits on an active participant-world enrollment holding the routed role, or
/// playing the routed persona. A controller acts the same way, through a participant session; the row records them as
/// <c>controller</c> when that session's person also holds a controller enrollment in the exercise. Every read is behind the
/// central exercise filter. Scoped.
/// </summary>
public sealed class PressApproverDirectory
{
    private readonly PulseDbContext _db;

    /// <summary>Creates the directory.</summary>
    /// <param name="db">The exercise-scoped unit of work.</param>
    public PressApproverDirectory(PulseDbContext db)
    {
        ArgumentNullException.ThrowIfNull(db);
        _db = db;
    }

    /// <summary>What <paramref name="humanId"/> holds in the resolved exercise (empty when nothing).</summary>
    /// <param name="humanId">The session's acting human.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The human's participant roles, played personas and whether they are a controller.</returns>
    public async Task<PressApproverIdentity> DescribeAsync(string humanId, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(humanId))
        {
            return PressApproverIdentity.Nobody;
        }

        var accountId = Guid.TryParse(humanId, out var parsed) ? parsed : Guid.Empty;
        var enrollmentIds = await _db.Accounts
            .AsNoTracking()
            .Where(a => a.DisabledAt == null
                && (a.ActingHumanId == humanId
                    || ((a.ActingHumanId == null || a.ActingHumanId == string.Empty) && a.Id == accountId)))
            .Select(a => a.EnrollmentId)
            .ToListAsync(cancellationToken);
        if (enrollmentIds.Count == 0)
        {
            return PressApproverIdentity.Nobody;
        }

        var enrollments = await _db.Enrollments
            .AsNoTracking()
            .Active()
            .Where(e => enrollmentIds.Contains(e.Id))
            .Select(e => new { e.Role, e.PersonaId, e.PersonId })
            .ToListAsync(cancellationToken);
        var participant = enrollments.Where(e => EnrollmentRoles.IsParticipantRole(e.Role)).ToList();

        var personIds = enrollments.Select(e => e.PersonId).OfType<Guid>().Distinct().ToList();
        var isController = personIds.Count > 0 && await _db.Enrollments
            .AsNoTracking()
            .Active()
            .AnyAsync(e => e.PersonId != null && personIds.Contains(e.PersonId.Value) && e.Role == EnrollmentRoles.Controller, cancellationToken);

        return new PressApproverIdentity(
            humanId,
            participant.Select(e => e.Role).ToHashSet(StringComparer.Ordinal),
            participant.Select(e => e.PersonaId).OfType<Guid>().ToHashSet(),
            isController)
        {
            PersonIds = personIds.ToHashSet(),
        };
    }

    /// <summary>The humans who qualify for <paramref name="routing"/> in the resolved exercise.</summary>
    /// <param name="routing">The route.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Their human ids (the session rule: <c>ActingHumanId</c>, else the account id), distinct.</returns>
    internal async Task<IReadOnlyList<string>> ApproversAsync(PressApprovalRouting? routing, CancellationToken cancellationToken = default)
    {
        if (routing is null || (routing.Role is null && routing.PersonaId is null))
        {
            return [];
        }

        var role = routing.Role;
        var personaId = routing.PersonaId;
        var enrollmentIds = await _db.Enrollments
            .AsNoTracking()
            .Active()
            .Where(e => (role != null && e.Role == role) || (personaId != null && e.PersonaId == personaId))
            .Select(e => new { e.Id, e.Role })
            .ToListAsync(cancellationToken);
        var participantIds = enrollmentIds.Where(e => EnrollmentRoles.IsParticipantRole(e.Role)).Select(e => e.Id).ToList();
        if (participantIds.Count == 0)
        {
            return [];
        }

        var accounts = await _db.Accounts
            .AsNoTracking()
            .Where(a => a.DisabledAt == null && participantIds.Contains(a.EnrollmentId))
            .Select(a => new { a.Id, a.ActingHumanId })
            .ToListAsync(cancellationToken);
        return accounts
            .Select(a => string.IsNullOrEmpty(a.ActingHumanId) ? a.Id.ToString() : a.ActingHumanId)
            .Distinct(StringComparer.Ordinal)
            .ToList();
    }
}

/// <summary>What a human holds, for the approver checks.</summary>
/// <param name="HumanId">The human.</param>
/// <param name="Roles">Their active participant-world enrollment roles.</param>
/// <param name="PersonaIds">The personas their active participant-world enrollments play.</param>
/// <param name="IsController">Whether their person also holds an active controller enrollment (C-1's <c>controller</c>).</param>
public sealed record PressApproverIdentity(string HumanId, IReadOnlySet<string> Roles, IReadOnlySet<Guid> PersonaIds, bool IsController)
{
    /// <summary>A human with nothing in the exercise.</summary>
    public static PressApproverIdentity Nobody { get; } = new(string.Empty, new HashSet<string>(), new HashSet<Guid>(), false);

    /// <summary>
    /// The person(s) behind this human's participant enrollments (the mapping the controller detection uses). A person with a
    /// staff facet shares its id with the <c>StaffUser</c>, and the staff console writes that id as a revision's acting human,
    /// so these ids name this human's staff-console edits too (re-review SG-5). Empty for a person-less participant.
    /// </summary>
    public IReadOnlySet<Guid> PersonIds { get; init; } = new HashSet<Guid>();

    /// <summary>
    /// Every acting-human id that is this human: the session's <see cref="HumanId"/> and each of <see cref="PersonIds"/> as a
    /// staff user id (the "own" rule's authorship match).
    /// </summary>
    internal IReadOnlySet<string> AuthorIds =>
        PersonIds.Select(id => id.ToString()).Append(HumanId).ToHashSet(StringComparer.Ordinal);

    /// <summary>The actor kind a row records for this human acting through a participant route.</summary>
    public string ActorKind => IsController ? PressApprovalVocabulary.ActorController : PressApprovalVocabulary.ActorParticipant;

    /// <summary>Whether this human qualifies for <paramref name="routing"/>.</summary>
    /// <param name="routing">The route.</param>
    /// <returns>True for a role or persona match.</returns>
    internal bool Qualifies(PressApprovalRouting? routing) =>
        routing is not null
        && ((routing.Role is { } role && Roles.Contains(role)) || (routing.PersonaId is { } persona && PersonaIds.Contains(persona)));
}
