namespace Pulse.WebApi.Features.ExerciseConfiguration.Readiness;

using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.ExerciseConfiguration.Chrome;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Features.Press.Contracts;

/// <summary>The status literals a readiness item carries on the wire.</summary>
public static class ReadinessItemStatuses
{
    /// <summary>The item is satisfied.</summary>
    public const string Ok = "ok";

    /// <summary>The item is not satisfied. On a blocking item this makes the exercise not ready.</summary>
    public const string Open = "open";

    /// <summary>The item cannot be evaluated yet (its backing feature has not landed). Never blocks.</summary>
    public const string NotChecked = "notChecked";
}

/// <summary>One readiness checklist item (ADMIN-IDENTITY-MODEL §5.3).</summary>
/// <param name="Id">The stable kebab-case key the console keys on.</param>
/// <param name="Label">The short staff-facing noun.</param>
/// <param name="Status">One of <see cref="ReadinessItemStatuses"/>.</param>
/// <param name="Detail">A short sentence explaining an open or not-checked item; <c>null</c> when ok.</param>
public sealed record ReadinessItem(string Id, string Label, string Status, string? Detail);

/// <summary>The resolved exercise's readiness checklist.</summary>
/// <param name="ExerciseId">The SERVER-resolved exercise (COR-001), never a client value.</param>
/// <param name="LifecycleState">The canonical COR-032 state (the raw stored value when it does not parse).</param>
/// <param name="Blocking">The eight blocking items, in their fixed order.</param>
/// <param name="Warnings">
/// The seven warnings, in their fixed order, then the two Press warnings when the Press channel is on.
/// </param>
public sealed record ExerciseReadinessReport(
    Guid ExerciseId,
    string LifecycleState,
    IReadOnlyList<ReadinessItem> Blocking,
    IReadOnlyList<ReadinessItem> Warnings)
{
    /// <summary>Whether no blocking item is <see cref="ReadinessItemStatuses.Open"/> (stage may proceed).</summary>
    public bool Ready => Blocking.All(item => item.Status != ReadinessItemStatuses.Open);

    /// <summary>The blocking items that are open — the list a refused stage returns (story 04).</summary>
    public IReadOnlyList<ReadinessItem> OpenBlocking =>
        Blocking.Where(item => item.Status == ReadinessItemStatuses.Open).ToList();
}

/// <summary>The outcome kind of an <see cref="ExerciseReadinessService"/> read.</summary>
public enum ExerciseReadinessOutcome
{
    /// <summary>The checklist was read: 200.</summary>
    Ok,

    /// <summary>No exercise scope was resolved: 401 (fail closed).</summary>
    ScopeUnresolved,

    /// <summary>The resolved scope has no <c>Exercise</c> row: 404.</summary>
    NotFound,
}

/// <summary>The result of an <see cref="ExerciseReadinessService"/> read.</summary>
public sealed class ExerciseReadinessResult
{
    private ExerciseReadinessResult(ExerciseReadinessOutcome outcome, ExerciseReadinessReport? report)
    {
        Outcome = outcome;
        Report = report;
    }

    /// <summary>Which outcome occurred.</summary>
    public ExerciseReadinessOutcome Outcome { get; }

    /// <summary>The checklist, non-null only for <see cref="ExerciseReadinessOutcome.Ok"/>.</summary>
    public ExerciseReadinessReport? Report { get; }

    /// <summary>A successful read.</summary>
    /// <param name="report">The checklist.</param>
    /// <returns>An OK result.</returns>
    public static ExerciseReadinessResult Ok(ExerciseReadinessReport report)
    {
        ArgumentNullException.ThrowIfNull(report);
        return new ExerciseReadinessResult(ExerciseReadinessOutcome.Ok, report);
    }

    /// <summary>The fail-closed result for an unresolved exercise scope.</summary>
    /// <returns>A scope-unresolved result.</returns>
    public static ExerciseReadinessResult ScopeUnresolved() => new(ExerciseReadinessOutcome.ScopeUnresolved, null);

    /// <summary>The result for a resolved scope with no backing exercise row.</summary>
    /// <returns>A not-found result.</returns>
    public static ExerciseReadinessResult NotFound() => new(ExerciseReadinessOutcome.NotFound, null);
}

/// <summary>
/// The go-live readiness checklist (exercise-build-golive/03, COR-042, ADMIN-IDENTITY-MODEL §5.3): eight blocking
/// items and seven warnings (nine when the Press channel is on), evaluated live against the resolved exercise.
/// Read-only, so it emits no telemetry. Scoped, matching the request-scoped <see cref="PulseDbContext"/> unit of work.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (always-Critical, COR-001/XC-001).</b> The exercise comes ONLY from <see cref="IExerciseContext"/>; no
/// method takes an exercise id. Every count runs through <see cref="PulseDbContext"/>'s central exercise filter AND an
/// explicit <c>ExerciseId</c> predicate, never <c>IgnoreQueryFilters</c>, so another exercise's rows can never be
/// counted. An unresolved scope fails closed before any query runs.
/// </para>
/// <para>
/// <b>Reuse.</b> Story 04 (PR-3) calls <see cref="GetAsync"/> from the stage transition and refuses with
/// <see cref="ExerciseReadinessReport.OpenBlocking"/> while <see cref="ExerciseReadinessReport.Ready"/> is false. The
/// time-zone rule is <see cref="ExerciseSettingsFieldRules.TryNormalizeTimeZone"/> and the chrome rule is
/// <see cref="ComplianceChromeGuard.TryValidate"/>, exactly as the settings and chrome write paths apply them.
/// </para>
/// <para>
/// <b>Accounts.</b> A participant account is an <see cref="Account"/> whose enrollment is a participant-world role and
/// which is not disabled; a disabled account cannot sign in, so it neither grants access nor needs a persona. It is
/// bound only when its enrollment's persona id names a persona that exists in this exercise (the id carries no FK).
/// </para>
/// <para>
/// <b>Press (warnings only, never blocking).</b> Only when the exercise has the Press channel on (the effective
/// <c>EnabledChannels</c> set, as <see cref="ChannelCatalog.ResolveEnabled"/> reads it) are two more warnings appended:
/// <c>press-wire-room</c> (the channel's standard outlet exists) and <c>press-publisher</c> (some participant can publish
/// a release). The second mirrors what the release org resolver offers a PIO: an enabled account whose live <c>pio</c>
/// enrollment names a persona in this exercise that has an enabled newsroom under the live Wire Room, or, while The Wire
/// Room exists, no press outlet at all (live or deleted), which the resolver then provisions. With no Wire Room both items
/// are open. With Press off neither item is listed, so the warning list is unchanged.
/// </para>
/// </remarks>
public sealed class ExerciseReadinessService
{
    /// <summary>
    /// The run-sheet status the §5.4a repair flow will introduce. Read as a literal on purpose: widening the frozen
    /// inject vocabulary is story 07's change, so until it lands no item carries it and the check is always ok.
    /// </summary>
    private const string NeedsRepairStatus = "needs-repair";

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;

    /// <summary>Creates the service over persistence and the resolved scope.</summary>
    /// <param name="dbContext">The persistence context every count runs through.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope, the ONLY source of "which exercise".</param>
    public ExerciseReadinessService(PulseDbContext dbContext, IExerciseContext exerciseContext)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
    }

    /// <summary>Evaluates the resolved exercise's readiness checklist. Fails closed on an unresolved scope.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A result the endpoint maps to a status.</returns>
    public async Task<ExerciseReadinessResult> GetAsync(CancellationToken cancellationToken = default)
    {
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return ExerciseReadinessResult.ScopeUnresolved();
        }

        // org-scope-exempt(ResolvedScope): the SERVER-resolved exercise id, never a client value.
        var exercise = await _dbContext.Exercises
            .AsNoTracking()
            .Where(e => e.Id == exerciseId)
            .Select(e => new
            {
                e.Status,
                e.ScheduledStartAt,
                e.CurrentScenarioTime,
                e.TimeZone,
                e.ComplianceChromeEnabled,
                e.WatermarkEnabled,
                e.ParticipantName,
                e.EnabledChannels,
            })
            .FirstOrDefaultAsync(cancellationToken);
        if (exercise is null)
        {
            return ExerciseReadinessResult.NotFound();
        }

        var staff = await _dbContext.Enrollments
            .AsNoTracking()
            .Active() // #576: a revoked (soft-deleted) staff grant does not count toward readiness.
            .Where(e => e.ExerciseId == exerciseId)
            .GroupBy(_ => 1)
            .Select(g => new
            {
                Controllers = g.Count(e => e.Role == EnrollmentRoles.Controller),
                Evaluators = g.Count(e => e.Role == EnrollmentRoles.Evaluator),

                // The lead rule is the role matrix's (SG-002): a lead flag on a controller enrollment.
                Leads = g.Count(e => e.IsLead && e.Role == EnrollmentRoles.Controller),
            })
            .FirstOrDefaultAsync(cancellationToken);

        var participantAccounts = _dbContext.Accounts
            .AsNoTracking()
            .Where(a => a.ExerciseId == exerciseId
                && a.DisabledAt == null
                && (a.Enrollment.Role == EnrollmentRoles.Participant || a.Enrollment.Role == EnrollmentRoles.Pio));

        // "Bound" means the enrollment names a persona that actually exists in THIS exercise: PersonaId carries no FK, so a
        // dangling id (a deleted persona, or another exercise's) counts as unbound. One query: a correlated Any against
        // the exercise-filtered Personas set with an explicit ExerciseId predicate.
        var accounts = await participantAccounts
            .Select(a => new
            {
                Unbound = a.Enrollment.PersonaId == null
                    || !_dbContext.Personas.Any(p => p.ExerciseId == exerciseId && p.Id == a.Enrollment.PersonaId),
            })
            .GroupBy(_ => 1)
            .Select(g => new { Total = g.Count(), Unbound = g.Count(a => a.Unbound) })
            .FirstOrDefaultAsync(cancellationToken);

        var withoutSignIn = await participantAccounts
            .CountAsync(
                a => a.CredentialHash == null
                    && !_dbContext.ParticipantLinks.Any(
                        l => l.ExerciseId == exerciseId && l.AccountId == a.Id && l.RevokedAt == null),
                cancellationToken);

        var viewOnlyCodeOn = await _dbContext.SharedCredentials
            .AsNoTracking()
            // "Usable" exactly as SharedCredentialLifecycleService reads it: enabled, not revoked, and holding a hash
            // (an enabled row with no hash admits nobody).
            .AnyAsync(
                c => c.ExerciseId == exerciseId && c.IsEnabled && c.RevokedAt == null && c.CurrentHash != null,
                cancellationToken);

        var injects = await _dbContext.InjectItems
            .AsNoTracking()
            .Where(i => i.ExerciseId == exerciseId && i.DeletedAt == null)
            .GroupBy(_ => 1)
            .Select(g => new { Total = g.Count(), NeedsRepair = g.Count(i => i.Status == NeedsRepairStatus) })
            .FirstOrDefaultAsync(cancellationToken);

        var hasFeed = await _dbContext.Posts
            .AsNoTracking()
            // "Visible at scenario start": a live top-level post dated at or before Exercise.CurrentScenarioTime when
            // one is stored. ScheduledStartAt is a real-world planning value and is never compared against
            // scenario-time posts. KNOWN LIMIT: CurrentScenarioTime is a placeholder column that production does not
            // write today (the engine starts its clock from its own registration), so in practice this falls back to
            // "any live top-level post". Tighten it when a stored scenario start exists (engine-runtime dependency,
            // see story 04's Currency check). Warning-tier only; it never blocks staging.
            .AnyAsync(
                p => p.ExerciseId == exerciseId
                    && p.DeletedAt == null
                    && p.ParentPostId == null
                    && (exercise.CurrentScenarioTime == null || p.CreatedScenarioTime <= exercise.CurrentScenarioTime),
                cancellationToken);

        var hasNoise = await _dbContext.NoisePosts
            .AsNoTracking()
            .AnyAsync(n => n.ExerciseId == exerciseId, cancellationToken);

        var personasWithoutAvatar = await _dbContext.Personas
            .AsNoTracking()
            .CountAsync(p => p.ExerciseId == exerciseId && p.AvatarMediaId == null, cancellationToken);

        var pressOn = ChannelCatalog.ResolveEnabled(ChannelCatalog.ParseStored(exercise.EnabledChannels))
            .Contains(ChannelVocabulary.Press);
        var press = pressOn ? await ReadPressAsync(exerciseId, cancellationToken) : null;

        var controllers = staff?.Controllers ?? 0;
        var evaluators = staff?.Evaluators ?? 0;
        var leads = staff?.Leads ?? 0;
        var accountCount = accounts?.Total ?? 0;
        var unbound = accounts?.Unbound ?? 0;
        var injectCount = injects?.Total ?? 0;
        var needsRepair = injects?.NeedsRepair ?? 0;

        var state = ExerciseLifecycleStates.TryParse(exercise.Status, out var canonical) ? canonical : exercise.Status;

        var blocking = new List<ReadinessItem>
        {
            Check("controller-enrolled", "Controller enrolled", controllers > 0, "No controller is enrolled."),
            Check(
                "participant-name",
                "Participant-facing name",
                !string.IsNullOrWhiteSpace(exercise.ParticipantName),
                "No participant-facing name is set. Participants would see only the brand header."),
            Check(
                "participant-access",
                "Participant access",
                accountCount > 0 || viewOnlyCodeOn,
                "There are no participant accounts and the view-only code is off."),
            Check(
                "personas-bound",
                "Participants bound to personas",
                unbound == 0,
                Counted(unbound, "participant account has no persona.", "participant accounts have no persona.")),
            NotChecked(
                "sign-in-methods",
                "Participant sign-in methods",
                "Pulse does not check this for you. Try one participant link before you start."),
            ScheduleItem(exercise.ScheduledStartAt, exercise.TimeZone, HasStarted(state)),
            Check(
                "chrome-valid",
                "Compliance chrome and watermark",
                ComplianceChromeGuard.TryValidate(exercise.ComplianceChromeEnabled, exercise.WatermarkEnabled, out _),
                "Compliance chrome and the EXERCISE watermark are both off. Turn one of them on."),
            Check(
                "run-sheet-repair",
                "Run sheet repairs",
                needsRepair == 0,
                Counted(needsRepair, "run sheet item needs repair.", "run sheet items need repair.")),
        };

        var warnings = new List<ReadinessItem>
        {
            Check("run-sheet-items", "Run sheet items", injectCount > 0, "The run sheet has no items."),
            Check("opening-feed", "Opening feed", hasFeed, "No top-level post is visible at the scenario start time."),
            Check("noise-pool", "Noise pool", hasNoise, "The noise pool is empty."),
            Check(
                "persona-avatars",
                "Persona avatars",
                personasWithoutAvatar == 0,
                Counted(personasWithoutAvatar, "persona has no avatar.", "personas have no avatar.")),
            Check(
                "sign-in-issued",
                "Participant sign-in issued",
                withoutSignIn == 0,
                Counted(
                    withoutSignIn,
                    "participant account has no sign-in link or password yet.",
                    "participant accounts have no sign-in link or password yet.")),
            Check("evaluator-enrolled", "Evaluator enrolled", evaluators > 0, "No evaluator is enrolled."),
            Check(
                "lead-controller",
                "Lead controller",
                leads > 0,
                "No lead controller is set. Only a lead can let AI drafts post without review. Set one under Staff."),
        };

        if (press is { } pressFacts)
        {
            warnings.Add(Check(
                "press-wire-room",
                "Press: The Wire Room",
                pressFacts.HasWireRoom,
                pressFacts.WireRoomDeleted
                    ? "Press is on but The Wire Room was deleted, so no organization can publish a release. Channel "
                        + "content cannot add it again; contact support to restore it."
                    : "Press is on but The Wire Room is missing, so no organization can publish a release. In Channel "
                        + "content, a controller starts a new press release and adds it there."));
            warnings.Add(Check(
                "press-publisher",
                "Press: an organization can publish",
                pressFacts.Publisher == PressPublisher.Ok,
                PublisherDetail(pressFacts.Publisher)));
        }

        return ExerciseReadinessResult.Ok(new ExerciseReadinessReport(exerciseId, state, blocking, warnings));
    }

    /// <summary>
    /// The Press warnings' facts, read only when the Press channel is on. Every statement is bounded and awaited on its own:
    /// the filtered ones go through the central exercise filter (which also hides soft-deleted rows) AND an explicit
    /// <c>ExerciseId</c> predicate, and the two that must see deleted outlets use
    /// <see cref="PulseDbContext.IncludingSoftDeleted{TEntity}"/> over the outlet table ALONE, never composed with another
    /// table (<c>IgnoreQueryFilters</c> would switch off every table's filter in a composed statement).
    /// </summary>
    private async Task<PressFacts> ReadPressAsync(Guid exerciseId, CancellationToken cancellationToken)
    {
        // The Wire Room exactly as the newsroom provisioner finds it: the live top-level press outlet with the standard slug.
        var hasWireRoom = await _dbContext.Outlets
            .AsNoTracking()
            .AnyAsync(
                o => o.ExerciseId == exerciseId
                    && o.ChannelId == ChannelVocabulary.Press
                    && o.Slug == PressVocabulary.WireRoomSlug
                    && o.ParentOutletId == null,
                cancellationToken);

        // A deleted one keeps its slug, so "add the standard outlets" skips it: the detail must say so. Outlets alone.
        var wireRoomDeleted = !hasWireRoom
            && await _dbContext.IncludingSoftDeleted<Outlet>()
                .AsNoTracking()
                .AnyAsync(
                    o => o.ExerciseId == exerciseId
                        && o.ChannelId == ChannelVocabulary.Press
                        && o.Slug == PressVocabulary.WireRoomSlug
                        && o.ParentOutletId == null
                        && o.DeletedAt != null,
                    cancellationToken);

        return new PressFacts(hasWireRoom, wireRoomDeleted, await ReadPublisherAsync(exerciseId, hasWireRoom, cancellationToken));
    }

    /// <summary>
    /// Whether some PIO could publish a release, as the release org resolver decides it: an org it would OFFER. That is an
    /// enabled account with a live <c>pio</c> enrollment naming a persona that exists here, and either an enabled newsroom
    /// (a live press child of the live Wire Room paired with the persona), or no press outlet paired with it at all, live or
    /// deleted, while The Wire Room exists (the resolver then provisions one; with no Wire Room the provisioner creates
    /// nothing, so that org is not offered).
    /// </summary>
    /// <returns><see cref="PressPublisher.Ok"/>, or why not, read from the same rows (no extra query).</returns>
    private async Task<PressPublisher> ReadPublisherAsync(
        Guid exerciseId, bool hasWireRoom, CancellationToken cancellationToken)
    {
        var pioPersonaIds = await _dbContext.Accounts
            .AsNoTracking()
            .Where(a => a.ExerciseId == exerciseId
                && a.DisabledAt == null
                && a.Enrollment.DeletedAt == null
                && a.Enrollment.Role == EnrollmentRoles.Pio
                && a.Enrollment.PersonaId != null
                && _dbContext.Personas.Any(p => p.ExerciseId == exerciseId && p.Id == a.Enrollment.PersonaId))
            .Select(a => a.Enrollment.PersonaId!.Value)
            .Distinct()
            .ToListAsync(cancellationToken);
        if (pioPersonaIds.Count == 0)
        {
            return PressPublisher.NoPio;
        }

        // Without a live Wire Room no newsroom can be filed under and none is provisioned: the other item says what to do.
        if (!hasWireRoom)
        {
            return PressPublisher.NoWireRoom;
        }

        // Outlets alone, deleted rows included: a persona whose newsroom staff deleted is not provisioned again. Bounded by
        // the PIO personas; the same rows say WHY nobody can publish when that is the answer.
        var paired = await _dbContext.IncludingSoftDeleted<Outlet>()
            .AsNoTracking()
            .Where(o => o.ExerciseId == exerciseId
                && o.ChannelId == ChannelVocabulary.Press
                && o.PairedPersonaId != null
                && pioPersonaIds.Contains(o.PairedPersonaId.Value))
            .Select(o => new { PersonaId = o.PairedPersonaId!.Value, Deleted = o.DeletedAt != null, o.Enabled })
            .ToListAsync(cancellationToken);
        if (pioPersonaIds.Except(paired.Select(o => o.PersonaId)).Any())
        {
            return PressPublisher.Ok;
        }

        // Filtered on both sides, so a deleted newsroom or a newsroom under a deleted Wire Room does not count.
        var hasNewsroom = await _dbContext.Outlets
            .AsNoTracking()
            .AnyAsync(
                o => o.ExerciseId == exerciseId
                    && o.ChannelId == ChannelVocabulary.Press
                    && o.Enabled
                    && o.PairedPersonaId != null
                    && pioPersonaIds.Contains(o.PairedPersonaId.Value)
                    && _dbContext.Outlets.Any(w => w.ExerciseId == exerciseId
                        && w.Id == o.ParentOutletId
                        && w.ChannelId == ChannelVocabulary.Press
                        && w.Slug == PressVocabulary.WireRoomSlug
                        && w.ParentOutletId == null),
                cancellationToken);
        if (hasNewsroom)
        {
            return PressPublisher.Ok;
        }

        if (paired.Any(o => !o.Deleted && !o.Enabled))
        {
            return PressPublisher.NewsroomSwitchedOff;
        }

        return paired.All(o => o.Deleted) ? PressPublisher.NewsroomDeleted : PressPublisher.NewsroomUnusable;
    }

    /// <summary>The <c>press-publisher</c> detail for an open item: the remedy for its cause.</summary>
    /// <remarks>
    /// The planner's readiness panel offers its roster link only when the detail contains "On the participant roster"
    /// (the no-PIO cause), and its channel-content link for <c>press-wire-room</c> only when that detail contains "a
    /// controller starts a new press release" (the never-created case). Keep those phrases, or change both sides
    /// together (<c>ReadinessPanel.tsx</c> <c>FIX_LINKS</c>; both test suites pin the strings).
    /// </remarks>
    private static string PublisherDetail(PressPublisher publisher) => publisher switch
    {
        PressPublisher.NoWireRoom => "No organization can publish until The Wire Room exists (see above).",
        PressPublisher.NewsroomSwitchedOff =>
            "Press is on but a PIO's organization newsroom is switched off, and Pulse will not create another. "
                + "Contact support to switch it back on.",
        PressPublisher.NewsroomDeleted =>
            "Press is on but every PIO's organization newsroom was deleted, and Pulse will not create another. "
                + "Contact support to restore it.",
        PressPublisher.NewsroomUnusable =>
            "Press is on but no PIO's organization has a newsroom under The Wire Room. Contact support.",
        _ => "Press is on but no participant can publish a release. On the participant roster, give a participant an "
            + "organization persona to operate (create the persona first if needed).",
    };

    private static bool HasStarted(string? state) =>
        state is ExerciseLifecycleStates.Live or ExerciseLifecycleStates.Paused
            or ExerciseLifecycleStates.Completed or ExerciseLifecycleStates.Archived;

    /// <summary>
    /// Item 6: a scenario start time is set and the time zone is a valid IANA id (UTC counts). The start time is a plan
    /// for the start, so once the exercise <paramref name="hasStarted"/> a missing one is nothing to fix.
    /// </summary>
    private static ReadinessItem ScheduleItem(DateTimeOffset? scheduledStartAt, string? timeZone, bool hasStarted)
    {
        var zoneValid = ExerciseSettingsFieldRules.TryNormalizeTimeZone(timeZone, out _, out _);
        string? detail = (scheduledStartAt is null && !hasStarted, zoneValid) switch
        {
            (true, false) => "No scenario start time is set, and the time zone is not a valid IANA zone.",
            (true, true) => "No scenario start time is set.",
            (false, false) => "The time zone is not a valid IANA zone.",
            _ => null,
        };

        return detail is null
            ? new ReadinessItem("schedule-set", "Time zone and start time", ReadinessItemStatuses.Ok, null)
            : new ReadinessItem("schedule-set", "Time zone and start time", ReadinessItemStatuses.Open, detail);
    }

    private static ReadinessItem Check(string id, string label, bool satisfied, string openDetail) =>
        satisfied
            ? new ReadinessItem(id, label, ReadinessItemStatuses.Ok, null)
            : new ReadinessItem(id, label, ReadinessItemStatuses.Open, openDetail);

    private static ReadinessItem NotChecked(string id, string label, string detail) =>
        new(id, label, ReadinessItemStatuses.NotChecked, detail);

    private static string Counted(int count, string singular, string plural) =>
        string.Create(CultureInfo.InvariantCulture, $"{count} {(count == 1 ? singular : plural)}");

    /// <summary>What the Press warnings read.</summary>
    /// <param name="HasWireRoom">The press channel's standard outlet exists.</param>
    /// <param name="WireRoomDeleted">There is none because staff deleted it (it cannot be re-added as a default).</param>
    /// <param name="Publisher">Whether a participant can publish a release as an organization, or why not.</param>
    private sealed record PressFacts(bool HasWireRoom, bool WireRoomDeleted, PressPublisher Publisher);

    /// <summary>Whether some PIO can publish a release, or the first reason none can.</summary>
    private enum PressPublisher
    {
        /// <summary>At least one PIO's organization would be offered by the release org resolver.</summary>
        Ok,

        /// <summary>No enabled account holds a live <c>pio</c> enrollment bound to an existing persona.</summary>
        NoPio,

        /// <summary>PIOs exist, but there is no live Wire Room to file under or provision beneath.</summary>
        NoWireRoom,

        /// <summary>Every PIO org already has a press outlet, and at least one is a newsroom staff switched off.</summary>
        NewsroomSwitchedOff,

        /// <summary>Every PIO org's press outlets were deleted (never provisioned again).</summary>
        NewsroomDeleted,

        /// <summary>Every PIO org has a live, enabled press outlet, but none is a child of The Wire Room.</summary>
        NewsroomUnusable,
    }
}
