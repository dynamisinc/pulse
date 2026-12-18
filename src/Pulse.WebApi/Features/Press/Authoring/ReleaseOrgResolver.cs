namespace Pulse.WebApi.Features.Press.Authoring;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.Press.Contracts;

/// <summary>
/// December's <see cref="IReleaseOrgResolver"/> (press-room story 04; PRS-001, Q-18 single org per person): a human may
/// release as the persona bound to their live <c>pio</c> enrollment. The human is matched to their participant
/// <see cref="Account"/> exactly as the session issuer derived the session's acting human (the account's
/// <c>ActingHumanId</c>, or its id when that is unset); a disabled account grants nothing. Swapped for the COR-018
/// multi-org grant model (<c>identity-auth-roles/09</c>) with no caller change.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (XC-001).</b> Every read goes through the central exercise filter, so an account, enrollment, persona or
/// newsroom of another exercise is simply not found. No <c>Exercises</c> row is read.
/// </para>
/// <para>
/// <b>Newsrooms.</b> <see cref="ListOrgsAsync"/> returns only orgs with a live newsroom (an ENABLED press outlet paired with
/// the persona, a child of The Wire Room: the same rule the release descriptor files the org under). A granted persona with
/// no press outlet at all is provisioned first through <see cref="IOrgNewsroomProvisioner.EnsureForPersonaAsync"/>, before
/// anything else is staged in the scope (the provisioner's contract); one whose newsroom staff disabled or deleted is not
/// recreated and is not offered. <see cref="CanReleaseAsync"/> and <see cref="GrantedPersonaIdsAsync"/> check the grant
/// only and never write.
/// </para>
/// <para>
/// <b>A read that may write.</b> Provisioning is the one write a list call can make, so it is skipped while participant
/// writes are refused (a paused or frozen world, #379): the org is then simply not offered until the world resumes.
/// </para>
/// </remarks>
public sealed class ReleaseOrgResolver : IReleaseOrgResolver
{
    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly IOrgNewsroomProvisioner _provisioner;
    private readonly ParticipantWriteGate _writeGate;

    /// <summary>Creates the resolver.</summary>
    /// <param name="dbContext">The exercise-scoped persistence context.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope.</param>
    /// <param name="provisioner">Creates a missing org newsroom (story 01).</param>
    /// <param name="writeGate">Whether participant writes are refused right now (no provisioning then).</param>
    public ReleaseOrgResolver(
        PulseDbContext dbContext, IExerciseContext exerciseContext, IOrgNewsroomProvisioner provisioner, ParticipantWriteGate writeGate)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(provisioner);
        ArgumentNullException.ThrowIfNull(writeGate);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _provisioner = provisioner;
        _writeGate = writeGate;
    }

    /// <inheritdoc />
    public async Task<IReadOnlyList<ReleaseOrg>> ListOrgsAsync(string humanId, CancellationToken cancellationToken = default)
    {
        var granted = await GrantedPersonaIdsAsync(humanId, cancellationToken);
        if (granted.Count == 0)
        {
            return [];
        }

        // A granted org with no press outlet at all gets its newsroom now (the grant path of story 01's provisioner). This
        // is the one write a GET can make, so it is skipped while participant writes are refused (paused / frozen world).
        var paired = await _dbContext.IncludingSoftDeleted<Outlet>()
            .AsNoTracking()
            .Where(o => o.ChannelId == ChannelVocabulary.Press && o.PairedPersonaId != null && granted.Contains(o.PairedPersonaId.Value))
            .Select(o => o.PairedPersonaId!.Value)
            .Distinct()
            .ToListAsync(cancellationToken);
        var missing = granted.Where(id => !paired.Contains(id)).ToList();
        if (missing.Count > 0
            && _exerciseContext.CurrentExerciseId is { } exerciseId
            && !await _writeGate.IsRefusedAsync(exerciseId, cancellationToken))
        {
            foreach (var personaId in missing)
            {
                await _provisioner.EnsureForPersonaAsync(personaId, cancellationToken);
            }
        }

        var newsrooms = await _dbContext.Outlets
            .AsNoTracking()
            .Where(o => o.ChannelId == ChannelVocabulary.Press
                && o.Enabled
                && o.PairedPersonaId != null
                && granted.Contains(o.PairedPersonaId.Value)
                && _dbContext.Outlets.Any(w => w.Id == o.ParentOutletId
                    && w.ChannelId == ChannelVocabulary.Press
                    && w.Slug == PressVocabulary.WireRoomSlug))
            .OrderBy(o => o.SortOrder)
            .ThenBy(o => o.Id)
            .Select(o => new { PersonaId = o.PairedPersonaId!.Value, o.Id, o.Name })
            .ToListAsync(cancellationToken);

        var handles = await _dbContext.Personas
            .AsNoTracking()
            .Where(p => granted.Contains(p.Id))
            .Select(p => new { p.Id, p.Handle })
            .ToDictionaryAsync(p => p.Id, p => p.Handle, cancellationToken);

        // One newsroom per org (the first by sort order, as the descriptor picks it).
        return newsrooms
            .Where(n => handles.ContainsKey(n.PersonaId))
            .DistinctBy(n => n.PersonaId)
            .Select(n => new ReleaseOrg(n.PersonaId, n.Id, n.Name, (handles[n.PersonaId] ?? string.Empty).Trim().TrimStart('@')))
            .ToList();
    }

    /// <inheritdoc />
    public async Task<bool> CanReleaseAsync(string humanId, Guid personaId, CancellationToken cancellationToken = default) =>
        personaId != Guid.Empty && (await GrantedPersonaIdsAsync(humanId, cancellationToken)).Contains(personaId);

    /// <summary>
    /// The org personas <paramref name="humanId"/> holds a release grant for in the resolved exercise (no newsroom
    /// required, nothing written): the org-mate visibility rule of story 04.
    /// </summary>
    /// <param name="humanId">The acting human (server-derived from the session).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The granted persona ids; empty for no scope, an unknown human or a disabled account.</returns>
    public async Task<IReadOnlyList<Guid>> GrantedPersonaIdsAsync(string humanId, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(humanId) || _exerciseContext.CurrentExerciseId is not { } scope || scope == Guid.Empty)
        {
            return [];
        }

        // The session issuer's rule (COR-018): ActingHumanId, or the account id when the account carries none.
        var accountId = Guid.TryParse(humanId, out var parsed) ? parsed : Guid.Empty;
        var enrollmentIds = await _dbContext.Accounts
            .AsNoTracking()
            .Where(a => a.DisabledAt == null
                && (a.ActingHumanId == humanId
                    || ((a.ActingHumanId == null || a.ActingHumanId == string.Empty) && a.Id == accountId)))
            .Select(a => a.EnrollmentId)
            .ToListAsync(cancellationToken);
        if (enrollmentIds.Count == 0)
        {
            return [];
        }

        return await _dbContext.Enrollments
            .AsNoTracking()
            .Active()
            .Where(e => enrollmentIds.Contains(e.Id) && e.Role == EnrollmentRoles.Pio && e.PersonaId != null)
            .Select(e => e.PersonaId!.Value)
            .Distinct()
            .ToListAsync(cancellationToken);
    }
}
