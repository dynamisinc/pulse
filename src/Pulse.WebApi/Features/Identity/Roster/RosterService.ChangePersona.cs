namespace Pulse.WebApi.Features.Identity.Roster;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Ops.Bootstrap;
using Pulse.WebApi.Features.Social.PersonaAdmin;

/// <content>
/// Changing the persona one participant already on the roster posts as (#1099). Same rules as a CSV row that names a
/// persona handle: the target is an organization persona of this exercise that is not archived, several participants may
/// share it, and it leaves the AI cast. The other choice is the participant's own citizen persona, the way back.
/// </content>
public sealed partial class RosterService
{
    /// <summary>The body names neither target, or both.</summary>
    public const string PersonaTargetMessage =
        "Choose one: an organization persona (personaHandle) or the participant's own citizen persona (ownCitizen).";

    /// <summary>Moves one participant to another persona and carries their open sessions over.</summary>
    /// <remarks>
    /// The new persona, its leaving the AI cast and the open sessions are one transaction under the enrollment's row lock, so
    /// a failure leaves all of them as they were. A second pass after the commit catches a session that a sign-in committed
    /// meanwhile (<see cref="ParticipantSessionBinding"/>). Asking again for the persona already held repairs the cast and
    /// the sessions, and records no persona change.
    /// </remarks>
    /// <param name="accountId">The participant's account id. Another exercise's id is not found, like an unknown one.</param>
    /// <param name="request">The target persona.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome, with the persona now held.</returns>
    public async Task<RosterPersonaChangeResult> ChangePersonaAsync(
        Guid accountId, RosterPersonaChangeBody request, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        var (caller, refusal) = await ResolveCallerAsync(cancellationToken);
        if (caller is null)
        {
            return RosterPersonaChangeResult.Failed(refusal);
        }

        if (!OpsPersonaResolver.TryNormalizeHandle(request.PersonaHandle, out var handle, out var handleError))
        {
            return RosterPersonaChangeResult.Failed(RosterOutcome.Invalid, handleError);
        }

        if (request.OwnCitizen != string.IsNullOrEmpty(handle))
        {
            return RosterPersonaChangeResult.Failed(RosterOutcome.Invalid, PersonaTargetMessage);
        }

        await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);
        await ParticipantSessionBinding.LockEnrollmentAsync(_dbContext, caller.ExerciseId, accountId, cancellationToken);

        // The central filter confines this to the resolved exercise; a staff account is not a roster entry.
        var account = await _dbContext.Accounts
            .Include(a => a.Enrollment)
            .FirstOrDefaultAsync(a => a.Id == accountId, cancellationToken);
        if (account is null || !RosterRoles.IsRosterRole(account.Enrollment.Role))
        {
            return RosterPersonaChangeResult.Failed(RosterOutcome.NotFound);
        }

        var (persona, error) = request.OwnCitizen
            ? (await OwnCitizenPersonaAsync(caller.ExerciseId, account, cancellationToken), null)
            : await OrgPersonaAsync(handle!, cancellationToken);
        if (persona is null)
        {
            return RosterPersonaChangeResult.Failed(RosterOutcome.Invalid, error);
        }

        var enrollment = account.Enrollment;
        var previousPersonaId = enrollment.PersonaId;
        var role = request.OwnCitizen ? RosterRoles.Participant : RosterRoles.Pio;
        var now = _timeProvider.GetUtcNow();

        if (previousPersonaId != persona.Id
            || account.PersonaAutoCreated != request.OwnCitizen
            || !string.Equals(enrollment.Role, role, StringComparison.OrdinalIgnoreCase))
        {
            enrollment.PersonaId = persona.Id;
            enrollment.Role = role;
            account.PersonaAutoCreated = request.OwnCitizen;

            _dbContext.TelemetryEvents.Add(EasyLoginTelemetry.ParticipantPersonaChanged(
                caller.ExerciseId,
                caller.Staff,
                account.Id,
                persona.Id,
                previousPersonaId,
                EasyLoginEventTime.For(caller.ExerciseId, caller.Facts, _exerciseClock, now)));
        }

        // Also when nothing else changed: a persona bound before #971 may still be in the cast.
        var castWarning = await _castSwitch.SwitchOffForBindingAsync(
            caller.ExerciseId,
            persona.Id,
            new PersonaCastExercise(caller.Facts.OrganizationId, caller.Facts.StoredScenarioTime),
            caller.Staff.StaffUserId,
            cancellationToken);

        try
        {
            await _dbContext.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException exception) when (IsUniqueViolation(exception))
        {
            // Another change took the handle the new citizen persona was given. Nothing was written.
            return RosterPersonaChangeResult.Failed(RosterOutcome.Conflict, ConcurrentChangeMessage);
        }

        var sessionsMoved = await ParticipantSessionBinding.MoveSessionsAsync(
            _dbContext, caller.ExerciseId, account.Id, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        // After the commit: a running loop stops voicing the persona on its next tick.
        _castSwitch.ExcludeLive(caller.ExerciseId, persona.Id);

        // The change is made, so a caller who has gone away does not stop this pass.
        await transaction.DisposeAsync();
        sessionsMoved += await ParticipantSessionBinding.FollowEnrollmentAsync(
            _dbContext, caller.ExerciseId, account.Id, now, CancellationToken.None);

        return RosterPersonaChangeResult.Changed(new RosterPersonaChangeDto
        {
            ParticipantId = account.Id.ToString(),
            Persona = new RosterPersonaDto
            {
                Id = persona.Id.ToString(),
                Handle = persona.Handle,
                DisplayName = persona.DisplayName,
                Kind = persona.Kind,
                AutoCreated = account.PersonaAutoCreated,
            },
            SessionsMoved = sessionsMoved,
            Warnings = castWarning is null ? null : [castWarning],
        });
    }

    /// <summary>An organization persona of this exercise by handle; the same two refusals a CSV row gets.</summary>
    private async Task<(Persona? Persona, string? Error)> OrgPersonaAsync(string handle, CancellationToken cancellationToken)
    {
        // Handles compare as the roster compares them: without the '@' and without case. The set is one exercise's cast.
        var candidates = await _dbContext.Personas
            .AsNoTracking()
            .Where(p => p.Kind == CitizenPersonaFactory.OrgKind)
            .ToListAsync(cancellationToken);
        var persona = candidates
            .OrderBy(p => p.Handle.StartsWith('@') ? 1 : 0)
            .FirstOrDefault(p => string.Equals(p.Handle.TrimStart('@'), handle.TrimStart('@'), StringComparison.OrdinalIgnoreCase));

        if (persona is null)
        {
            return (null, RosterWorkspace.UnknownPersonaMessage);
        }

        return persona.ArchivedAt is null
            ? (persona, null)
            : (null, PersonaAdminMessages.PersonaArchived(persona.Handle));
    }

    /// <summary>
    /// The citizen persona the roster made for this participant, or a new one (staged, not saved) when they never had one
    /// or it is gone or archived. A new handle steps around every handle and every sign-in name, as on the roster.
    /// </summary>
    private async Task<Persona> OwnCitizenPersonaAsync(Guid exerciseId, Account account, CancellationToken cancellationToken)
    {
        if (account.CitizenPersonaId is { } ownId
            && await _dbContext.Personas.AsNoTracking()
                .FirstOrDefaultAsync(p => p.Id == ownId && p.ArchivedAt == null, cancellationToken) is { } own)
        {
            return own;
        }

        var taken = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        taken.UnionWith((await _dbContext.Personas.Select(p => p.Handle).ToListAsync(cancellationToken)).Select(h => h.TrimStart('@')));
        taken.UnionWith(await _dbContext.Accounts.Select(a => a.Username).ToListAsync(cancellationToken));

        var created = CitizenPersonaFactory.Create(
            Guid.NewGuid(), exerciseId, account.DisplayName, PersonaHandleDeriver.Derive(account.DisplayName, taken.Contains));
        _dbContext.Personas.Add(created);
        account.CitizenPersonaId = created.Id;
        return created;
    }
}

/// <summary>The result of <see cref="RosterService.ChangePersonaAsync"/>.</summary>
public sealed class RosterPersonaChangeResult
{
    private RosterPersonaChangeResult(RosterOutcome outcome, RosterPersonaChangeDto? body, string? error)
    {
        Outcome = outcome;
        Body = body;
        Error = error;
    }

    /// <summary>What happened.</summary>
    public RosterOutcome Outcome { get; }

    /// <summary>The persona now held; present only on <see cref="RosterOutcome.Ok"/>.</summary>
    public RosterPersonaChangeDto? Body { get; }

    /// <summary>The readable reason of a refusal, when there is one to give.</summary>
    public string? Error { get; }

    /// <summary>The participant holds the persona in <paramref name="body"/>.</summary>
    /// <param name="body">The response body.</param>
    /// <returns>The result.</returns>
    public static RosterPersonaChangeResult Changed(RosterPersonaChangeDto body) => new(RosterOutcome.Ok, body, null);

    /// <summary>Nothing was changed.</summary>
    /// <param name="outcome">Why.</param>
    /// <param name="error">The readable reason, when there is one to give.</param>
    /// <returns>The result.</returns>
    public static RosterPersonaChangeResult Failed(RosterOutcome outcome, string? error = null) => new(outcome, null, error);
}
