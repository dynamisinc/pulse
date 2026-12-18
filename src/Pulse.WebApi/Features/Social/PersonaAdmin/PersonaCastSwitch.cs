namespace Pulse.WebApi.Features.Social.PersonaAdmin;

using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Ops.EngineContentSeed;

/// <summary>
/// The one place <see cref="Persona.Castable"/> changes after a persona row exists (engine cast toggle,
/// persona-management 07, #971): the staff "Include in AI cast" switch and the three participant-binding paths (roster,
/// <c>bind-participant-persona</c>, <c>bootstrap-exercise</c>). It stages the change and its audit record in the
/// caller's unit of work, and after the caller's commit puts the change into the exercise's running reaction loop.
/// Scoped, matching the <see cref="PulseDbContext"/> unit of work.
/// </summary>
/// <remarks>
/// <para>
/// <b>Audit.</b> One <see cref="OrgAuditEvent"/> per change, kind <see cref="AuditKind"/>, payload
/// <c>{ personaId, old, new, reason, scenarioTime }</c> (reason <see cref="ReasonToggle"/>,
/// <see cref="ReasonBinding"/> or <see cref="ReasonSeed"/>), staged beside the row change so both commit in one save. No server
/// <see cref="TelemetryEvent"/>: the console emits the <c>steering_action</c> for a toggle.
/// </para>
/// <para>
/// <b>Live cast.</b> <see cref="ApplyLive"/> runs only after the caller's commit: off excludes the persona from the
/// running loop; on admits it with a dossier built from its row (<see cref="PersonaRowDossier"/>), or re-includes it
/// when its archetype has no engine type (the seed would not cast it either). <b>Single instance:</b> the change reaches
/// the loop on the instance that served the request, like archive (see
/// <see cref="ReactionLoopRegistration.ExcludePersona"/>).
/// </para>
/// </remarks>
public sealed class PersonaCastSwitch
{
    /// <summary>The org-audit kind of a castable change.</summary>
    public const string AuditKind = "org.persona.castable-changed";

    /// <summary>The audit reason when a staff user flipped the switch.</summary>
    public const string ReasonToggle = "toggle";

    /// <summary>The audit reason when binding a participant took the persona out of the cast.</summary>
    public const string ReasonBinding = "binding";

    /// <summary>
    /// The audit reason when a cast seed (persona-management 02, #54) put a persona it just created into the AI cast
    /// ("Include these personas in the AI cast").
    /// </summary>
    public const string ReasonSeed = "seed";

    private const string SuccessOutcome = "success";

    private readonly PulseDbContext _dbContext;
    private readonly TimeProvider _timeProvider;
    private readonly IReactionLoopRegistry? _loops;
    private readonly IExerciseClock? _clock;

    /// <summary>Creates the switch.</summary>
    /// <param name="dbContext">The caller's persistence context (the change and its audit stage here).</param>
    /// <param name="timeProvider">The server clock (the audit instant).</param>
    /// <param name="loops">The running reaction loops, when the engine runtime is registered (optional).</param>
    /// <param name="clock">The live exercise clock for the audit's scenario time, when the host has one (optional).</param>
    public PersonaCastSwitch(
        PulseDbContext dbContext,
        TimeProvider timeProvider,
        IReactionLoopRegistry? loops = null,
        IExerciseClock? clock = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(timeProvider);

        _dbContext = dbContext;
        _timeProvider = timeProvider;
        _loops = loops;
        _clock = clock;
    }

    /// <summary>
    /// Sets a TRACKED persona's <see cref="Persona.Castable"/> to <paramref name="castable"/> and stages the audit
    /// record. Does nothing (and stages nothing) when the value is already <paramref name="castable"/>. The caller
    /// saves, then calls <see cref="ApplyLive"/>.
    /// </summary>
    /// <param name="persona">The tracked persona row.</param>
    /// <param name="castable">The new value.</param>
    /// <param name="reason"><see cref="ReasonToggle"/>, <see cref="ReasonBinding"/> or <see cref="ReasonSeed"/>.</param>
    /// <param name="exercise">The exercise's organization and stored scenario instant (server-resolved).</param>
    /// <param name="actorPersonId">The acting staff person, or <c>null</c> for an ops (secret-gated) caller.</param>
    /// <returns><c>true</c> when the value changed.</returns>
    public bool Stage(Persona persona, bool castable, string reason, PersonaCastExercise exercise, Guid? actorPersonId)
    {
        ArgumentNullException.ThrowIfNull(persona);
        ArgumentException.ThrowIfNullOrEmpty(reason);
        ArgumentNullException.ThrowIfNull(exercise);

        if (persona.Castable == castable)
        {
            return false;
        }

        var old = persona.Castable;
        persona.Castable = castable;

        var now = _timeProvider.GetUtcNow();
        var scenarioTime = _clock?.CurrentScenarioTime(persona.ExerciseId) ?? exercise.StoredScenarioTime ?? now;
        var payload = string.Create(
            CultureInfo.InvariantCulture,
            $"{{\"personaId\":\"{persona.Id}\",\"old\":{Bool(old)},\"new\":{Bool(castable)}," +
            $"\"reason\":{JsonSerializer.Serialize(reason)},\"scenarioTime\":{JsonSerializer.Serialize(scenarioTime)}}}");

        _dbContext.OrgAuditEvents.Add(new OrgAuditEvent
        {
            Id = Guid.NewGuid(),
            OrganizationId = exercise.OrganizationId,
            Kind = AuditKind,
            Outcome = SuccessOutcome,
            ActorPersonId = actorPersonId,
            SubjectPersonId = null,
            ExerciseId = persona.ExerciseId,
            Payload = payload,
            OccurredAt = now,
        });

        return true;
    }

    /// <summary>
    /// The binding half (#971): when <paramref name="personaId"/> in <paramref name="exerciseId"/> is castable, stages
    /// <c>Castable = false</c> with a <see cref="ReasonBinding"/> audit record and answers the warning for the caller's
    /// response (<see cref="PersonaAdminMessages.CastRemovedByBinding"/>); otherwise answers <c>null</c>. The read
    /// bypasses the central filter and restates the exercise (the ops paths run with no resolved scope, COR-001), and
    /// tracks the row so the caller's save writes it. The caller saves, then calls <see cref="ExcludeLive"/>.
    /// </summary>
    /// <param name="exerciseId">The server-resolved exercise.</param>
    /// <param name="personaId">The persona just bound.</param>
    /// <param name="exercise">The exercise's organization and stored scenario instant.</param>
    /// <param name="actorPersonId">The acting staff person, or <c>null</c> for an ops caller.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The warning, or <c>null</c> when the persona was not in the cast.</returns>
    public async Task<string?> SwitchOffForBindingAsync(
        Guid exerciseId,
        Guid personaId,
        PersonaCastExercise exercise,
        Guid? actorPersonId,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(exercise);

        // COR-001: IgnoreQueryFilters() + an EXPLICIT ExerciseId predicate — the ops callers have no resolved scope.
        var persona = await _dbContext.Personas
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(row => row.ExerciseId == exerciseId && row.Id == personaId, cancellationToken);

        return persona is not null && Stage(persona, castable: false, ReasonBinding, exercise, actorPersonId)
            ? PersonaAdminMessages.CastRemovedByBinding(persona.Handle)
            : null;
    }

    /// <summary>
    /// Puts a committed castable value into the exercise's running loop, if one is running: on admits
    /// <paramref name="persona"/> (dossier from its row) or re-includes it; off excludes it. Call only after the commit.
    /// </summary>
    /// <param name="persona">The persona as committed.</param>
    public void ApplyLive(Persona persona)
    {
        ArgumentNullException.ThrowIfNull(persona);

        if (LiveLoop(persona.ExerciseId) is not { } loop)
        {
            return;
        }

        if (!persona.Castable || persona.ArchivedAt is not null)
        {
            loop.ExcludePersona(persona.Id);
            return;
        }

        if (PersonaRowDossier.TryBuild(persona) is { } dossier)
        {
            loop.AdmitPersona(new EnginePersona(persona.Id, dossier));
        }
        else
        {
            loop.IncludePersona(persona.Id);
        }
    }

    /// <summary>Withdraws a persona from the exercise's running loop, if one is running (after a commit).</summary>
    /// <param name="exerciseId">The exercise.</param>
    /// <param name="personaId">The persona.</param>
    public void ExcludeLive(Guid exerciseId, Guid personaId) => LiveLoop(exerciseId)?.ExcludePersona(personaId);

    private ReactionLoopRegistration? LiveLoop(Guid exerciseId) =>
        _loops?.Active.FirstOrDefault(loop => loop.ExerciseId == exerciseId);

    private static string Bool(bool value) => value ? "true" : "false";
}

/// <summary>
/// The exercise facts a castable audit record needs: its organization (the audit's tenant) and its stored scenario
/// instant (the scenario-time fallback after the live clock, COR-053). Server-side only (XC-002).
/// </summary>
/// <param name="OrganizationId">The exercise's organization.</param>
/// <param name="StoredScenarioTime">The exercise's persisted scenario instant, or <c>null</c>.</param>
public sealed record PersonaCastExercise(Guid OrganizationId, DateTimeOffset? StoredScenarioTime);
