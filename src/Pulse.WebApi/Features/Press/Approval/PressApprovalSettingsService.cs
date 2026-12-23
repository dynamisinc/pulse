namespace Pulse.WebApi.Features.Press.Approval;

using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;

/// <summary>
/// The per-exercise approval routing (press-room story 06, #742; PRS-021, D4-007 sign-off #1): the exercise switch, a default
/// approver, per-org overrides and sole-approver self-approval. Off by default (PRS-016): no row means approval is off for every
/// org. Implements story 05's <see cref="IPressApprovalSettings"/>; the staff GET/PUT live here too. Scoped.
/// </summary>
/// <remarks>
/// Staff-world: the routes are controller-only (<see cref="PressStaffFilter"/>). The participant-visible consequences are the
/// boolean <c>ReleaseOrgDto.approvalRequired</c> and, when a save stops requiring approval for an org, the lapse of that org's
/// open requests: the save writes one <c>closed</c> row per open request (Gate-1 W-1), in the same unit of work. A save bumps
/// <see cref="PressApprovalSettings.Version"/> (the concurrency token; stale = 409) and emits one <c>steering_action</c>
/// (<c>action: press_approval_settings</c>, with <c>closedApprovals</c>) in the same unit of work.
/// </remarks>
public sealed class PressApprovalSettingsService : IPressApprovalSettings
{
    /// <summary>The 400 when the body is missing.</summary>
    public const string BodyRequiredMessage = "A request body is required.";

    /// <summary>The 400 when <c>enabled</c> is missing.</summary>
    public const string EnabledRequiredMessage = "enabled is required.";

    /// <summary>The 400 when <c>version</c> is missing.</summary>
    public const string VersionRequiredMessage = "version is required: send the version of the settings you edited (0 for the first save).";

    /// <summary>The 409 when the version is stale.</summary>
    public const string StaleVersionMessage = "The approval settings were changed by someone else. Reload them and try again.";

    /// <summary>
    /// The 409 when the save's closing pass collided with an approval decision on one of the releases it closed (re-review
    /// S-2): the settings are fine, a decision simply landed first.
    /// </summary>
    public const string DecisionCollisionMessage = "An approval decision landed while you were saving. Try again.";

    /// <summary>The 400 for a malformed route.</summary>
    public const string RouteMessage =
        "An approver names exactly one of role (participant or pio) or personaId (a persona in this exercise).";

    /// <summary>The 400 for an override that names no persona of this exercise.</summary>
    public const string OrgMessage = "Each org override needs the orgPersonaId of a persona in this exercise, at most once.";

    /// <summary>The 400 for too many overrides.</summary>
    public static readonly string TooManyOrgsMessage = $"At most {PressApprovalVocabulary.MaxOrgOverrides} org overrides.";

    /// <summary>The 400 when the exercise switch is on without a default approver (Gate-1 W-1).</summary>
    public const string DefaultApproverRequiredMessage =
        "Turning approval on needs a default approver, so every release that waits has someone who can approve it.";

    /// <summary>The 400 when an approval-required org has no approver.</summary>
    public const string ApproverRequiredMessage =
        "Every org that requires approval needs an approver: set a default approver or the org's own.";

    private const string SettingsEntityType = "press_approval_settings";
    private const string SettingsAction = "press_approval_settings";

    private readonly PulseDbContext _db;
    private readonly IExerciseContext _exerciseContext;
    private readonly PressApprovalClock _clock;

    /// <summary>Creates the service.</summary>
    /// <param name="db">The exercise-scoped unit of work.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope.</param>
    /// <param name="clock">The one clock read.</param>
    public PressApprovalSettingsService(PulseDbContext db, IExerciseContext exerciseContext, PressApprovalClock clock)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(clock);
        _db = db;
        _exerciseContext = exerciseContext;
        _clock = clock;
    }

    /// <inheritdoc />
    public async Task<bool> IsApprovalRequiredAsync(Guid orgPersonaId, CancellationToken cancellationToken = default) =>
        (await EffectiveAsync(orgPersonaId, cancellationToken)).Required;

    /// <summary>Whether <paramref name="orgPersonaId"/> needs approval, and the route that approves it.</summary>
    /// <param name="orgPersonaId">The organization persona.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The effective setting (off, no route, when there is no settings row or no scope).</returns>
    internal async Task<(bool Required, PressApprovalRouting? Routing)> EffectiveAsync(
        Guid orgPersonaId, CancellationToken cancellationToken = default)
    {
        var row = await LiveRowAsync(tracked: false, cancellationToken);
        return row is null ? (false, null) : Effective(row, Overrides(row), orgPersonaId);
    }

    /// <summary>The effective setting of each of <paramref name="orgPersonaIds"/> (one read for a list).</summary>
    /// <param name="orgPersonaIds">The organization personas.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Org to effective setting (off, no route, for every org when there is no settings row).</returns>
    internal async Task<IReadOnlyDictionary<Guid, (bool Required, PressApprovalRouting? Routing)>> EffectiveManyAsync(
        IEnumerable<Guid> orgPersonaIds, CancellationToken cancellationToken = default)
    {
        var row = await LiveRowAsync(tracked: false, cancellationToken);
        var overrides = row is null ? [] : Overrides(row);
        return orgPersonaIds.Distinct().ToDictionary(
            org => org,
            org => row is null ? (false, (PressApprovalRouting?)null) : Effective(row, overrides, org));
    }

    /// <summary>Which of <paramref name="orgPersonaIds"/> need approval (one read for a list).</summary>
    /// <param name="orgPersonaIds">The organization personas.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The orgs that need approval.</returns>
    public async Task<IReadOnlySet<Guid>> RequiredOrgsAsync(IEnumerable<Guid> orgPersonaIds, CancellationToken cancellationToken = default)
    {
        var row = await LiveRowAsync(tracked: false, cancellationToken);
        if (row is null)
        {
            return new HashSet<Guid>();
        }

        var overrides = Overrides(row);
        return orgPersonaIds.Where(org => Effective(row, overrides, org).Required).ToHashSet();
    }

    /// <summary>
    /// The approver routes some org actually uses (the inbox's <c>isApprover</c>; re-review S-4): an override's own route when
    /// that override requires approval (its <c>required</c>, or the exercise switch when it follows it); the default route when
    /// at least one org inherits it: a requiring override that names no approver of its own, or, while the switch is on, an
    /// org that can publish (a persona a live <c>pio</c> enrollment plays, or one paired with a press newsroom) with no
    /// override. Empty when nothing requires approval.
    /// </summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The routes.</returns>
    internal async Task<IReadOnlyList<PressApprovalRouting>> RoutesInEffectAsync(CancellationToken cancellationToken = default)
    {
        var row = await LiveRowAsync(tracked: false, cancellationToken);
        if (row is null)
        {
            return [];
        }

        var overrides = Overrides(row);
        var routes = new List<PressApprovalRouting>();
        var defaultInherited = false;
        foreach (var over in overrides.Where(o => o.Required ?? row.Enabled))
        {
            if (over.ApproverRole is not null || over.ApproverPersonaId is not null)
            {
                routes.Add(new PressApprovalRouting(over.ApproverRole, over.ApproverPersonaId, row.AllowSelfApproval));
            }
            else
            {
                defaultInherited = true;
            }
        }

        // With the switch on, every org that can publish without an override inherits the default.
        if (!defaultInherited && row.Enabled)
        {
            defaultInherited = (await CandidateOrgsAsync(cancellationToken)).Any(org => overrides.All(o => o.OrgPersonaId != org));
        }

        if (defaultInherited && (row.DefaultApproverRole is not null || row.DefaultApproverPersonaId is not null))
        {
            routes.Add(new PressApprovalRouting(row.DefaultApproverRole, row.DefaultApproverPersonaId, row.AllowSelfApproval));
        }

        return routes;
    }

    /// <summary>
    /// The staff user whose settings change made an open request lapse (the last editor of the settings in force), or null
    /// when there is no settings row or it records no editor. A lapse found later is closed in their name (re-review S-3).
    /// </summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The staff user id, or null.</returns>
    internal async Task<Guid?> LastEditorAsync(CancellationToken cancellationToken = default) =>
        (await LiveRowAsync(tracked: false, cancellationToken))?.UpdatedByStaffUserId;

    /// <summary><c>GET /api/press/settings</c>.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The settings (defaults, version 0, before the first save), or null when no scope is resolved.</returns>
    public async Task<PressApprovalSettingsDto?> GetAsync(CancellationToken cancellationToken = default)
    {
        if (Scope() is null)
        {
            return null;
        }

        return await ToDtoAsync(await LiveRowAsync(tracked: false, cancellationToken), cancellationToken);
    }

    /// <summary><c>PUT /api/press/settings</c>: a full replace, versioned.</summary>
    /// <param name="staffUserId">The staff user making the change (from the session).</param>
    /// <param name="request">The untrusted write.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The saved settings, or the refusal.</returns>
    public async Task<PressSettingsResult> UpdateAsync(
        Guid staffUserId, PressApprovalSettingsWriteRequest? request, CancellationToken cancellationToken = default)
    {
        if (Scope() is not { } exerciseId)
        {
            return PressSettingsResult.Refused(PressSettingsOutcome.Unauthorized);
        }

        if (request is null)
        {
            return PressSettingsResult.Refused(PressSettingsOutcome.Invalid, BodyRequiredMessage);
        }

        if (request.Enabled is not { } enabled)
        {
            return PressSettingsResult.Refused(PressSettingsOutcome.Invalid, EnabledRequiredMessage);
        }

        if (request.Version is not { } version)
        {
            return PressSettingsResult.Refused(PressSettingsOutcome.Invalid, VersionRequiredMessage);
        }

        var validated = await ValidateAsync(request, cancellationToken);
        if (validated.Error is { } error)
        {
            return PressSettingsResult.Refused(PressSettingsOutcome.Invalid, error);
        }

        var row = await LiveRowAsync(tracked: true, cancellationToken);
        if ((row?.Version ?? 0) != version)
        {
            return PressSettingsResult.Conflict(await ToDtoAsync(row, cancellationToken), StaleVersionMessage);
        }

        var time = await _clock.NowAsync(exerciseId, cancellationToken);

        // Re-review S-3: what was in force BEFORE this save (null on the first), so requests that had already lapsed close too.
        var previous = row is null ? null : Snapshot(row);
        var previousOverrides = row is null ? [] : Overrides(row);
        var firstSave = row is null;
        if (row is null)
        {
            row = new PressApprovalSettings { Id = Guid.NewGuid(), ExerciseId = exerciseId, CreatedWallClock = time.WallClock };
            _db.PressApprovalSettings.Add(row);
        }

        row.Enabled = enabled;
        row.DefaultApproverRole = validated.Default?.Role;
        row.DefaultApproverPersonaId = validated.Default?.PersonaId;
        row.AllowSelfApproval = request.AllowSelfApproval ?? false;
        row.OrgOverridesJson = PressApprovalJson.Write(validated.Overrides);
        row.Version = version + 1;
        row.UpdatedWallClock = time.WallClock;
        row.UpdatedByStaffUserId = staffUserId;
        var closed = await CloseLapsedRequestsAsync(
            row, validated.Overrides, previous, previousOverrides, staffUserId, time, cancellationToken);
        _db.TelemetryEvents.Add(SettingsEvent(row, staffUserId, time, closed));

        try
        {
            await _db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException ex) when (ex is DbUpdateConcurrencyException || PressApprovalJson.IsUniqueViolation(ex))
        {
            // Another save won (the version token, or the one-live-row index on a racing first save): stale. A unique collision
            // on an UPDATE can only be a closing row losing its trail slot to a decision (re-review S-2): a distinct message.
            var message = ex is not DbUpdateConcurrencyException && !firstSave && closed > 0 ? DecisionCollisionMessage : StaleVersionMessage;
            _db.ChangeTracker.Clear();
            return PressSettingsResult.Conflict(
                await ToDtoAsync(await LiveRowAsync(tracked: false, cancellationToken), cancellationToken), message);
        }

        return PressSettingsResult.Ok(await ToDtoAsync(row, cancellationToken));
    }

    /// <summary>The effective setting of one org under <paramref name="row"/>.</summary>
    internal static (bool Required, PressApprovalRouting? Routing) Effective(
        PressApprovalSettings row, IReadOnlyList<StoredOrgOverride> overrides, Guid orgPersonaId)
    {
        var over = overrides.FirstOrDefault(o => o.OrgPersonaId == orgPersonaId);
        var required = over?.Required ?? row.Enabled;
        var routing = over is not null && (over.ApproverRole is not null || over.ApproverPersonaId is not null)
            ? new PressApprovalRouting(over.ApproverRole, over.ApproverPersonaId, row.AllowSelfApproval)
            : row.DefaultApproverRole is not null || row.DefaultApproverPersonaId is not null
                ? new PressApprovalRouting(row.DefaultApproverRole, row.DefaultApproverPersonaId, row.AllowSelfApproval)
                : null;
        return (required, routing);
    }

    /// <summary>A detached copy of the routing fields of <paramref name="row"/> (what was in force before a save).</summary>
    private static PressApprovalSettings Snapshot(PressApprovalSettings row) => new()
    {
        Id = row.Id,
        ExerciseId = row.ExerciseId,
        Enabled = row.Enabled,
        DefaultApproverRole = row.DefaultApproverRole,
        DefaultApproverPersonaId = row.DefaultApproverPersonaId,
        AllowSelfApproval = row.AllowSelfApproval,
        OrgOverridesJson = row.OrgOverridesJson,
    };

    private static List<StoredOrgOverride> Overrides(PressApprovalSettings row) =>
        PressApprovalJson.Read<List<StoredOrgOverride>>(row.OrgOverridesJson) ?? [];

    private static TelemetryEvent SettingsEvent(PressApprovalSettings row, Guid staffUserId, ContentEventTime time, int closedApprovals) => new()
    {
        EventId = Guid.NewGuid().ToString(),
        SchemaVersion = "v0",
        ExerciseId = row.ExerciseId,
        EventType = "steering_action",
        Channel = "system",
        Actor = new TelemetryActor { Kind = "system", ActingHumanId = staffUserId.ToString() },
        Origin = ContentTelemetry.TelemetryOriginOf(ChannelVocabulary.OriginController),
        WallClockTime = time.WallClock,
        ScenarioTime = time.ScenarioTime,
        TimeZone = time.TimeZone,
        Target = new TelemetryTarget { EntityType = SettingsEntityType, EntityId = row.Id.ToString() },
        Payload = new JsonObject
        {
            ["action"] = SettingsAction,
            ["version"] = row.Version,
            ["enabled"] = row.Enabled,
            ["closedApprovals"] = closedApprovals,
        }.ToJsonString(),
        EmittedAt = time.WallClock,
    };

    private Guid? Scope() => _exerciseContext.CurrentExerciseId is { } scope && scope != Guid.Empty ? scope : null;

    /// <summary>
    /// Stages one <c>closed</c> row (staff actor) for every OPEN request whose org the new settings no longer require approval
    /// for (Gate-1 W-1), so no release stays behind a hold nobody needs. Also (re-review S-3) for every open request whose org
    /// did NOT require approval under the settings in force before this save: that request had already lapsed (the trail
    /// reader's backstop read it as no approval), so turning approval back on must not revive it. Each slot comes from the
    /// same read that found the request open; a racing decision collides on the unique sequence and the whole save is a 409.
    /// </summary>
    /// <returns>How many requests it closed.</returns>
    private async Task<int> CloseLapsedRequestsAsync(
        PressApprovalSettings row,
        IReadOnlyList<StoredOrgOverride> overrides,
        PressApprovalSettings? previous,
        IReadOnlyList<StoredOrgOverride> previousOverrides,
        Guid staffUserId,
        ContentEventTime time,
        CancellationToken cancellationToken)
    {
        var rows = await _db.IncludingSoftDeleted<PressReleaseEvent>()
            .AsNoTracking()
            .Where(e => _db.PressReleaseEvents.Any(open => open.ContentItemId == e.ContentItemId
                && open.Kind == PressApprovalVocabulary.KindApprovalRequested))
            .Select(e => new { e.Id, e.ContentItemId, e.Sequence, e.Kind, e.DeletedAt, e.OrgPersonaId, e.RequestedScenarioTime, e.RequestedWallClock, e.RequestedByHumanId, e.ReleaseVersion })
            .ToListAsync(cancellationToken);
        var closed = 0;
        foreach (var trail in rows.GroupBy(r => r.ContentItemId))
        {
            var latest = trail.Where(r => r.DeletedAt is null).MaxBy(r => r.Sequence);
            if (latest is null || latest.Kind != PressApprovalVocabulary.KindApprovalRequested
                || (Effective(row, overrides, latest.OrgPersonaId).Required
                    && previous is not null && Effective(previous, previousOverrides, latest.OrgPersonaId).Required))
            {
                continue;
            }

            _db.PressReleaseEvents.Add(new PressReleaseEvent
            {
                Id = Guid.NewGuid(),
                ExerciseId = row.ExerciseId,
                ContentItemId = latest.ContentItemId,
                ApprovalId = latest.Id,
                Sequence = trail.Max(r => r.Sequence) + 1,
                Kind = PressApprovalVocabulary.KindClosed,
                OrgPersonaId = latest.OrgPersonaId,
                ActingHumanId = staffUserId.ToString(),
                ActorKind = PressApprovalVocabulary.ActorStaff,
                ScenarioTime = time.ScenarioTime,
                WallClock = time.WallClock,
                RequestedScenarioTime = latest.RequestedScenarioTime,
                RequestedWallClock = latest.RequestedWallClock,
                RequestedByHumanId = latest.RequestedByHumanId,
                ReleaseVersion = latest.ReleaseVersion,
            });
            closed++;
        }

        return closed;
    }

    private Task<PressApprovalSettings?> LiveRowAsync(bool tracked, CancellationToken cancellationToken)
    {
        if (Scope() is null)
        {
            return Task.FromResult<PressApprovalSettings?>(null);
        }

        var query = tracked ? _db.PressApprovalSettings : _db.PressApprovalSettings.AsNoTracking();
        return query.OrderByDescending(s => s.Version).FirstOrDefaultAsync(cancellationToken);
    }

    /// <summary>A route from the wire: exactly one of a participant role or a persona of this exercise.</summary>
    private async Task<(bool Ok, string? Role, Guid? PersonaId)> RouteAsync(PressApproverRouteDto route, CancellationToken cancellationToken)
    {
        var hasRole = !string.IsNullOrWhiteSpace(route.Role);
        var hasPersona = !string.IsNullOrWhiteSpace(route.PersonaId);
        if (hasRole == hasPersona)
        {
            return (false, null, null);
        }

        if (hasRole)
        {
            return PressApprovalVocabulary.ApproverRoles.Contains(route.Role!, StringComparer.Ordinal)
                ? (true, route.Role, null)
                : (false, null, null);
        }

        return Guid.TryParse(route.PersonaId, out var personaId) && personaId != Guid.Empty
            && await _db.Personas.AsNoTracking().AnyAsync(p => p.Id == personaId, cancellationToken)
                ? (true, null, personaId)
                : (false, null, null);
    }

    private async Task<(string? Error, (string? Role, Guid? PersonaId)? Default, List<StoredOrgOverride> Overrides)> ValidateAsync(
        PressApprovalSettingsWriteRequest request, CancellationToken cancellationToken)
    {
        (string? Role, Guid? PersonaId)? defaultRoute = null;
        if (request.DefaultApprover is { } route)
        {
            var (ok, role, personaId) = await RouteAsync(route, cancellationToken);
            if (!ok)
            {
                return (RouteMessage, null, []);
            }

            defaultRoute = (role, personaId);
        }

        var writes = request.Orgs ?? [];
        if (writes.Count > PressApprovalVocabulary.MaxOrgOverrides)
        {
            return (TooManyOrgsMessage, null, []);
        }

        var overrides = new List<StoredOrgOverride>(writes.Count);
        foreach (var write in writes)
        {
            if (write is null || !Guid.TryParse(write.OrgPersonaId, out var orgId) || orgId == Guid.Empty
                || overrides.Any(o => o.OrgPersonaId == orgId))
            {
                return (OrgMessage, null, []);
            }

            string? role = null;
            Guid? personaId = null;
            if (write.Approver is { } orgRoute)
            {
                var resolved = await RouteAsync(orgRoute, cancellationToken);
                if (!resolved.Ok)
                {
                    return (RouteMessage, null, []);
                }

                (role, personaId) = (resolved.Role, resolved.PersonaId);
            }

            overrides.Add(new StoredOrgOverride(orgId, write.Required, role, personaId));
        }

        var orgIds = overrides.Select(o => o.OrgPersonaId).ToList();
        var known = await _db.Personas.AsNoTracking().Where(p => orgIds.Contains(p.Id)).Select(p => p.Id).ToListAsync(cancellationToken);
        if (orgIds.Except(known).Any())
        {
            return (OrgMessage, null, []);
        }

        var enabled = request.Enabled == true;
        var hasDefault = defaultRoute is not null;
        if (enabled && !hasDefault)
        {
            return (DefaultApproverRequiredMessage, null, []);
        }

        if (overrides.Any(o => (o.Required ?? enabled) && o.ApproverRole is null && o.ApproverPersonaId is null && !hasDefault))
        {
            return (ApproverRequiredMessage, null, []);
        }

        return (null, defaultRoute, overrides);
    }

    /// <summary>The publishing orgs: the personas paired with a press newsroom under The Wire Room, by newsroom name.</summary>
    private async Task<Dictionary<Guid, string>> PublishingOrgsAsync(CancellationToken cancellationToken)
    {
        var rows = await _db.Outlets
            .AsNoTracking()
            .Where(o => o.ChannelId == ChannelVocabulary.Press
                && o.PairedPersonaId != null
                && _db.Outlets.Any(w => w.Id == o.ParentOutletId && w.ChannelId == ChannelVocabulary.Press && w.Slug == PressVocabulary.WireRoomSlug))
            .OrderBy(o => o.SortOrder)
            .ThenBy(o => o.Id)
            .Select(o => new { PersonaId = o.PairedPersonaId!.Value, o.Name })
            .ToListAsync(cancellationToken);
        return rows.DistinctBy(r => r.PersonaId).ToDictionary(r => r.PersonaId, r => r.Name);
    }

    /// <summary>
    /// The orgs that can publish a release (re-review S-4): every persona a live <c>pio</c> enrollment plays (a newsroom is
    /// provisioned on its first release) and every persona already paired with a press newsroom.
    /// </summary>
    private async Task<HashSet<Guid>> CandidateOrgsAsync(CancellationToken cancellationToken)
    {
        var played = await _db.Enrollments
            .AsNoTracking()
            .Active()
            .Where(e => e.Role == EnrollmentRoles.Pio && e.PersonaId != null)
            .Select(e => e.PersonaId!.Value)
            .Distinct()
            .ToListAsync(cancellationToken);
        var orgs = played.ToHashSet();
        orgs.UnionWith((await PublishingOrgsAsync(cancellationToken)).Keys);
        return orgs;
    }

    /// <summary>
    /// Per org (story 14, exercise-scoped by the central filter): open requests, and participant-scheduled releases with no
    /// standing approval row (the latest trail row is not <c>approved</c>). Two queries plus one trail read.
    /// </summary>
    private async Task<(Dictionary<Guid, int> Pending, Dictionary<Guid, int> Scheduled)> CountsAsync(CancellationToken cancellationToken)
    {
        var pending = await _db.PressReleaseEvents
            .AsNoTracking()
            .Where(e => e.Kind == PressApprovalVocabulary.KindApprovalRequested
                && e.Sequence == _db.PressReleaseEvents.Where(x => x.ContentItemId == e.ContentItemId).Max(x => x.Sequence))
            .GroupBy(e => e.OrgPersonaId)
            .Select(g => new { Org = g.Key, Count = g.Count() })
            .ToDictionaryAsync(g => g.Org, g => g.Count, cancellationToken);

        var scheduled = await _db.ContentItems
            .AsNoTracking()
            .Where(i => i.Kind == ChannelVocabulary.KindRelease
                && i.Status == ChannelVocabulary.StatusScheduled
                && i.Origin == ChannelVocabulary.OriginParticipant
                && !_db.PressReleaseEvents.Any(e => e.ContentItemId == i.Id
                    && e.Kind == PressApprovalVocabulary.KindApproved
                    && e.Sequence == _db.PressReleaseEvents.Where(x => x.ContentItemId == i.Id).Max(x => x.Sequence)))
            .Select(i => i.PayloadJson)
            .ToListAsync(cancellationToken);
        var scheduledCounts = new Dictionary<Guid, int>();
        foreach (var json in scheduled)
        {
            if (Kind.ReleasePayloadReader.TryParseObject(json) is { } payload
                && Kind.ReleasePayloadReader.Read(payload, fromStore: true, []) is { } release)
            {
                scheduledCounts[release.OrgPersonaId] = scheduledCounts.GetValueOrDefault(release.OrgPersonaId) + 1;
            }
        }

        return (pending, scheduledCounts);
    }

    private async Task<PressApprovalSettingsDto> ToDtoAsync(PressApprovalSettings? row, CancellationToken cancellationToken)
    {
        var overrides = row is null ? [] : Overrides(row);
        var names = await PublishingOrgsAsync(cancellationToken);
        var extra = overrides.Select(o => o.OrgPersonaId).Where(id => !names.ContainsKey(id)).ToList();
        if (extra.Count > 0)
        {
            var personas = await _db.Personas.AsNoTracking()
                .Where(p => extra.Contains(p.Id))
                .Select(p => new { p.Id, p.DisplayName })
                .ToListAsync(cancellationToken);
            foreach (var persona in personas)
            {
                names[persona.Id] = persona.DisplayName;
            }
        }

        var (pendingCounts, scheduledCounts) = await CountsAsync(cancellationToken);
        var orgs = names
            .OrderBy(pair => pair.Value, StringComparer.OrdinalIgnoreCase)
            .ThenBy(pair => pair.Key)
            .Select(pair =>
            {
                var over = overrides.FirstOrDefault(o => o.OrgPersonaId == pair.Key);
                var effective = row is null ? (false, (PressApprovalRouting?)null) : Effective(row, overrides, pair.Key);
                return new PressApprovalOrgSettingDto
                {
                    OrgPersonaId = pair.Key.ToString(),
                    Name = pair.Value,
                    Required = over?.Required,
                    Approver = over is null || (over.ApproverRole is null && over.ApproverPersonaId is null)
                        ? null
                        : new PressApproverRouteDto { Role = over.ApproverRole, PersonaId = over.ApproverPersonaId?.ToString() },
                    EffectiveRequired = effective.Item1,
                    EffectiveApprover = effective.Item2?.ToDto(),
                    PendingCount = pendingCounts.GetValueOrDefault(pair.Key),
                    ScheduledCount = scheduledCounts.GetValueOrDefault(pair.Key),
                };
            })
            .ToList();

        return new PressApprovalSettingsDto
        {
            Enabled = row?.Enabled ?? false,
            DefaultApprover = row is null || (row.DefaultApproverRole is null && row.DefaultApproverPersonaId is null)
                ? null
                : new PressApproverRouteDto { Role = row.DefaultApproverRole, PersonaId = row.DefaultApproverPersonaId?.ToString() },
            AllowSelfApproval = row?.AllowSelfApproval ?? false,
            Orgs = orgs,
            Version = row?.Version ?? 0,
            UpdatedAt = row is null ? null : PressApprovalJson.Iso(row.UpdatedWallClock),
        };
    }
}

/// <summary>What a settings write came to.</summary>
public enum PressSettingsOutcome
{
    /// <summary>200.</summary>
    Ok,

    /// <summary>401: no resolved scope.</summary>
    Unauthorized,

    /// <summary>400 with the reason.</summary>
    Invalid,

    /// <summary>409: a stale version; carries the settings as they are now.</summary>
    Conflict,
}

/// <summary>The result of <see cref="PressApprovalSettingsService.UpdateAsync"/>.</summary>
/// <param name="Outcome">The outcome.</param>
/// <param name="Value">The settings on 200, or the current ones on 409.</param>
/// <param name="Errors">The reasons (400 / 409).</param>
public sealed record PressSettingsResult(PressSettingsOutcome Outcome, PressApprovalSettingsDto? Value, IReadOnlyList<string> Errors)
{
    /// <summary>A 200.</summary>
    /// <param name="value">The saved settings.</param>
    /// <returns>The result.</returns>
    public static PressSettingsResult Ok(PressApprovalSettingsDto value) => new(PressSettingsOutcome.Ok, value, []);

    /// <summary>A refusal.</summary>
    /// <param name="outcome">The outcome.</param>
    /// <param name="errors">The reasons.</param>
    /// <returns>The result.</returns>
    public static PressSettingsResult Refused(PressSettingsOutcome outcome, params string[] errors) => new(outcome, null, errors);

    /// <summary>A 409 with the current settings.</summary>
    /// <param name="current">The settings as they are now.</param>
    /// <param name="error">The reason.</param>
    /// <returns>The result.</returns>
    public static PressSettingsResult Conflict(PressApprovalSettingsDto current, string error) =>
        new(PressSettingsOutcome.Conflict, current, [error]);
}
