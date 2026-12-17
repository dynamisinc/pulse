namespace Pulse.WebApi.Features.Social.PersonaCasts;

using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Social.PersonaAdmin;
using Pulse.WebApi.Features.Social.PersonaLibrary;

/// <summary>
/// The organization's casts (persona-management 02, #54; COR-021): list, read, create, edit, archive and restore
/// <see cref="PersonaCast"/> rows and their ordered <see cref="PersonaCastMember"/> templates. Scoped, matching the
/// <see cref="PulseDbContext"/> unit of work. The endpoints call it after the persona-library gates.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (COR-010).</b> The organization is ALWAYS the caller's own (<see cref="PersonaLibraryCaller"/>,
/// server-resolved). Every cast read runs through the central organization filter AND restates <c>OrganizationId</c>, so
/// another organization's cast id is indistinguishable from an unknown one (bare 404). Every member id must name a
/// template of the same organization (filter + restated organization); another organization's template and an unknown
/// id read the same 400. Member reads join templates with the organization restated too.
/// </para>
/// <para>
/// <b>Names.</b> Unique per organization, case-insensitively, archived casts included. The pre-write check answers the
/// common 409; a race is settled by <see cref="NameIndexName"/>, whose violation maps to the same 409, never a 500.
/// </para>
/// <para>
/// <b>Concurrent edits.</b> Two edits of one cast racing on its membership (both adding a template: the
/// <see cref="MemberKeyName"/> primary key; one removing a member row the other already removed: a concurrency failure),
/// or an archive / restore whose row vanished under the save (casts carry no row version, so this is near-unreachable),
/// answer 409
/// <see cref="PersonaCastMessages.CastChangedConcurrently"/>, never a 500. Nothing of the losing edit is written.
/// </para>
/// <para>
/// <b>No XC-004 event.</b> A cast lives outside every exercise (like a template); each write leaves an operational log
/// line with ids only.
/// </para>
/// </remarks>
public sealed partial class PersonaCastService
{
    /// <summary>The per-organization unique name index (migration <c>PersonaCasts</c>).</summary>
    public const string NameIndexName = "IX_PersonaCasts_OrganizationId_Name";

    /// <summary>The member table's primary key, <c>(CastId, PersonaTemplateId)</c> (migration <c>PersonaCasts</c>).</summary>
    public const string MemberKeyName = "PK_PersonaCastMembers";

    private readonly PulseDbContext _dbContext;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<PersonaCastService> _logger;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The persistence context (its central organization filter bounds every cast read).</param>
    /// <param name="timeProvider">The server clock (the <c>CreatedAt</c> / <c>UpdatedAt</c> stamps).</param>
    /// <param name="logger">Operational log. Never telemetry.</param>
    public PersonaCastService(PulseDbContext dbContext, TimeProvider timeProvider, ILogger<PersonaCastService> logger)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(logger);

        _dbContext = dbContext;
        _timeProvider = timeProvider;
        _logger = logger;
    }

    /// <summary>Lists the caller's organization's casts, archived ones last, each group by name.</summary>
    /// <param name="caller">The server-resolved caller.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The casts.</returns>
    public async Task<IReadOnlyList<PersonaCastSummaryDto>> ListAsync(
        PersonaLibraryCaller caller, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(caller);

        var rows = await _dbContext.PersonaCasts
            .AsNoTracking()
            .Where(cast => cast.OrganizationId == caller.OrganizationId)
            .OrderBy(cast => cast.ArchivedAt == null ? 0 : 1)
            .ThenBy(cast => cast.Name)
            .Select(cast => new
            {
                cast.Id,
                cast.Name,
                cast.Description,
                cast.ArchivedAt,
                cast.UpdatedAt,
                MemberCount = cast.Members.Count,
            })
            .ToListAsync(cancellationToken);

        return rows.ConvertAll(row => new PersonaCastSummaryDto
        {
            Id = row.Id.ToString(),
            Name = row.Name,
            Description = row.Description ?? string.Empty,
            MemberCount = row.MemberCount,
            Archived = row.ArchivedAt is not null,
            UpdatedAt = row.UpdatedAt.ToString("O", CultureInfo.InvariantCulture),
        });
    }

    /// <summary>Reads one cast of the caller's organization with its ordered members.</summary>
    /// <param name="caller">The server-resolved caller.</param>
    /// <param name="castId">The cast (route).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Updated (the read) or NotFound.</returns>
    public async Task<PersonaCastResult> GetAsync(
        PersonaLibraryCaller caller, Guid castId, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(caller);

        var cast = await FindAsync(caller.OrganizationId, castId, tracked: false, cancellationToken);
        return cast is null
            ? PersonaCastResult.NotFound()
            : PersonaCastResult.Updated(await ToDtoAsync(caller.OrganizationId, cast, cancellationToken));
    }

    /// <summary>Creates a cast in the caller's organization.</summary>
    /// <param name="caller">The server-resolved caller (organization and creator).</param>
    /// <param name="input">The validated input.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Created, Invalid or Conflict.</returns>
    public async Task<PersonaCastResult> CreateAsync(
        PersonaLibraryCaller caller, PersonaCastInput input, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(caller);
        ArgumentNullException.ThrowIfNull(input);

        var refusal = await CheckTemplatesAsync(caller.OrganizationId, input.TemplateIds, cancellationToken);
        if (refusal is not null)
        {
            return refusal;
        }

        if (await IsNameTakenAsync(caller.OrganizationId, input.Name, exceptCastId: null, cancellationToken))
        {
            return PersonaCastResult.Conflict(PersonaCastMessages.NameTaken(input.Name));
        }

        var now = _timeProvider.GetUtcNow();
        var cast = new PersonaCast
        {
            Id = Guid.NewGuid(),
            OrganizationId = caller.OrganizationId,
            Name = input.Name,
            Description = input.Description,
            ArchivedAt = null,
            CreatedAt = now,
            UpdatedAt = now,
            CreatedByStaffUserId = caller.StaffUserId,
        };
        cast.Members.AddRange(input.TemplateIds.Select((templateId, order) =>
            new PersonaCastMember { CastId = cast.Id, PersonaTemplateId = templateId, Order = order }));

        _dbContext.PersonaCasts.Add(cast);
        if (await TrySaveAsync(cancellationToken) is not SaveFailure.None)
        {
            // A new cast's members cannot collide with another edit, so the only conflict here is the name race.
            return PersonaCastResult.Conflict(PersonaCastMessages.NameTaken(input.Name));
        }

        LogCastWritten("created", cast.Id, caller.OrganizationId, caller.StaffUserId);
        return PersonaCastResult.Created(await ToDtoAsync(caller.OrganizationId, cast, cancellationToken));
    }

    /// <summary>
    /// Applies a merge-patch to one of the caller's organization's casts (archived ones included). <c>templateIds</c>
    /// replaces the membership in the given order.
    /// </summary>
    /// <param name="caller">The server-resolved caller.</param>
    /// <param name="castId">The cast (route).</param>
    /// <param name="patch">The validated patch.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Updated, Invalid, NotFound or Conflict.</returns>
    public async Task<PersonaCastResult> UpdateAsync(
        PersonaLibraryCaller caller, Guid castId, PersonaCastPatch patch, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(caller);
        ArgumentNullException.ThrowIfNull(patch);

        var cast = await FindAsync(caller.OrganizationId, castId, tracked: true, cancellationToken);
        if (cast is null)
        {
            return PersonaCastResult.NotFound();
        }

        if (patch.TemplateIds.IsPresent)
        {
            var refusal = await CheckTemplatesAsync(caller.OrganizationId, patch.TemplateIds.Value, cancellationToken);
            if (refusal is not null)
            {
                return refusal;
            }
        }

        // Re-sending the cast's own name (any case) is not a conflict: the check excludes this row.
        if (patch.Name.IsPresent
            && await IsNameTakenAsync(caller.OrganizationId, patch.Name.Value, cast.Id, cancellationToken))
        {
            return PersonaCastResult.Conflict(PersonaCastMessages.NameTaken(patch.Name.Value));
        }

        var changed = false;
        if (patch.Name.IsPresent && !string.Equals(cast.Name, patch.Name.Value, StringComparison.Ordinal))
        {
            cast.Name = patch.Name.Value;
            changed = true;
        }

        if (patch.Description.IsPresent && !string.Equals(cast.Description, patch.Description.Value, StringComparison.Ordinal))
        {
            cast.Description = patch.Description.Value;
            changed = true;
        }

        if (patch.TemplateIds.IsPresent)
        {
            changed |= await ReplaceMembersAsync(cast.Id, patch.TemplateIds.Value, cancellationToken);
        }

        if (changed)
        {
            cast.UpdatedAt = _timeProvider.GetUtcNow();
            switch (await TrySaveAsync(cancellationToken))
            {
                case SaveFailure.NameTaken:
                    return PersonaCastResult.Conflict(PersonaCastMessages.NameTaken(cast.Name));
                case SaveFailure.ChangedConcurrently:
                    return PersonaCastResult.Conflict(PersonaCastMessages.CastChangedConcurrently);
                default:
                    break;
            }

            LogCastWritten("edited", cast.Id, caller.OrganizationId, caller.StaffUserId);
        }

        return PersonaCastResult.Updated(await ToDtoAsync(caller.OrganizationId, cast, cancellationToken));
    }

    /// <summary>Archives a cast (soft, XC-010; idempotent: an archived cast keeps its original instant).</summary>
    /// <param name="caller">The server-resolved caller.</param>
    /// <param name="castId">The cast (route).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Updated or NotFound.</returns>
    public Task<PersonaCastResult> ArchiveAsync(
        PersonaLibraryCaller caller, Guid castId, CancellationToken cancellationToken = default) =>
        SetArchivedAsync(caller, castId, archive: true, cancellationToken);

    /// <summary>Restores an archived cast (idempotent).</summary>
    /// <param name="caller">The server-resolved caller.</param>
    /// <param name="castId">The cast (route).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Updated or NotFound.</returns>
    public Task<PersonaCastResult> RestoreAsync(
        PersonaLibraryCaller caller, Guid castId, CancellationToken cancellationToken = default) =>
        SetArchivedAsync(caller, castId, archive: false, cancellationToken);

    /// <summary>
    /// The cast's member templates in cast order, joined with the organization restated (a member row can only name a
    /// template of the cast's organization, so this drops nothing; it is defense in depth). Untracked.
    /// </summary>
    /// <param name="dbContext">The persistence context.</param>
    /// <param name="organizationId">The cast's organization.</param>
    /// <param name="castId">The cast.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The templates, in order.</returns>
    internal static Task<List<PersonaTemplate>> ReadMemberTemplatesAsync(
        PulseDbContext dbContext, Guid organizationId, Guid castId, CancellationToken cancellationToken) =>
        dbContext.PersonaCastMembers
            .AsNoTracking()
            .Where(member => member.CastId == castId)
            .Join(
                dbContext.PersonaTemplates.AsNoTracking().Where(template => template.OrganizationId == organizationId),
                member => member.PersonaTemplateId,
                template => template.Id,
                (member, template) => new { member.Order, Template = template })
            .OrderBy(row => row.Order)
            .Select(row => row.Template)
            .ToListAsync(cancellationToken);

    private async Task<PersonaCastResult> SetArchivedAsync(
        PersonaLibraryCaller caller, Guid castId, bool archive, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(caller);

        var cast = await FindAsync(caller.OrganizationId, castId, tracked: true, cancellationToken);
        if (cast is null)
        {
            return PersonaCastResult.NotFound();
        }

        if ((cast.ArchivedAt is not null) != archive)
        {
            var now = _timeProvider.GetUtcNow();
            cast.ArchivedAt = archive ? now : null;
            cast.UpdatedAt = now;
            if (await TrySaveAsync(cancellationToken) is not SaveFailure.None)
            {
                // Only the row's two stamps change, so the only failure mapped here is a concurrent change of the row.
                return PersonaCastResult.Conflict(PersonaCastMessages.CastChangedConcurrently);
            }

            LogCastWritten(archive ? "archived" : "restored", cast.Id, caller.OrganizationId, caller.StaffUserId);
        }

        return PersonaCastResult.Updated(await ToDtoAsync(caller.OrganizationId, cast, cancellationToken));
    }

    /// <summary>
    /// Stages the membership replace as a diff: rows no longer listed are deleted, kept rows get their new order, new
    /// templates are added. Answers whether anything changed.
    /// </summary>
    private async Task<bool> ReplaceMembersAsync(Guid castId, IReadOnlyList<Guid> templateIds, CancellationToken cancellationToken)
    {
        var current = await _dbContext.PersonaCastMembers
            .Where(member => member.CastId == castId)
            .ToListAsync(cancellationToken);
        var byTemplate = current.ToDictionary(member => member.PersonaTemplateId);
        var wanted = new HashSet<Guid>(templateIds);
        var changed = false;

        foreach (var member in current.Where(member => !wanted.Contains(member.PersonaTemplateId)))
        {
            _dbContext.PersonaCastMembers.Remove(member);
            changed = true;
        }

        for (var order = 0; order < templateIds.Count; order++)
        {
            if (byTemplate.TryGetValue(templateIds[order], out var kept))
            {
                if (kept.Order != order)
                {
                    kept.Order = order;
                    changed = true;
                }
            }
            else
            {
                _dbContext.PersonaCastMembers.Add(new PersonaCastMember
                {
                    CastId = castId,
                    PersonaTemplateId = templateIds[order],
                    Order = order,
                });
                changed = true;
            }
        }

        return changed;
    }

    /// <summary>
    /// Every id must name a template of the organization (central filter + restated organization; archived templates
    /// count). The first one that does not is the 400, unknown and foreign alike.
    /// </summary>
    private async Task<PersonaCastResult?> CheckTemplatesAsync(
        Guid organizationId, IReadOnlyList<Guid> templateIds, CancellationToken cancellationToken)
    {
        if (templateIds.Count > PersonaCast.MaxMembers)
        {
            return PersonaCastResult.Invalid(PersonaCastMessages.TooManyMembers);
        }

        if (templateIds.Count == 0)
        {
            return null;
        }

        var ids = templateIds.ToList();
        var found = await _dbContext.PersonaTemplates
            .AsNoTracking()
            .Where(template => template.OrganizationId == organizationId && ids.Contains(template.Id))
            .Select(template => template.Id)
            .ToListAsync(cancellationToken);
        var known = found.ToHashSet();

        foreach (var id in templateIds)
        {
            if (!known.Contains(id))
            {
                return PersonaCastResult.Invalid(PersonaCastMessages.TemplateNotInLibrary(id));
            }
        }

        return null;
    }

    private async Task<PersonaCastDto> ToDtoAsync(Guid organizationId, PersonaCast cast, CancellationToken cancellationToken)
    {
        var members = await ReadMemberTemplatesAsync(_dbContext, organizationId, cast.Id, cancellationToken);
        return PersonaCastDto.FromCast(cast, members);
    }

    /// <summary>Finds a cast of the organization (central filter + restated organization).</summary>
    private Task<PersonaCast?> FindAsync(Guid organizationId, Guid castId, bool tracked, CancellationToken cancellationToken)
    {
        var query = tracked ? _dbContext.PersonaCasts : _dbContext.PersonaCasts.AsNoTracking();
        return query.FirstOrDefaultAsync(
            cast => cast.Id == castId && cast.OrganizationId == organizationId, cancellationToken);
    }

    private Task<bool> IsNameTakenAsync(Guid organizationId, string name, Guid? exceptCastId, CancellationToken cancellationToken) =>
        _dbContext.PersonaCasts
            .AsNoTracking()
            .AnyAsync(
                cast => cast.OrganizationId == organizationId
                    && cast.Name == name
                    && (exceptCastId == null || cast.Id != exceptCastId),
                cancellationToken);

    /// <summary>
    /// Whether a failed cast save is one of the races a 409 answers (<see cref="SaveFailure.NameTaken"/>: the name index;
    /// <see cref="SaveFailure.ChangedConcurrently"/>: the member primary key or a concurrency failure), or
    /// <see cref="SaveFailure.None"/> for any other failure, which the caller lets propagate.
    /// </summary>
    /// <param name="exception">The save failure.</param>
    /// <returns>The race, or <see cref="SaveFailure.None"/>.</returns>
    internal static SaveFailure ClassifySaveFailure(DbUpdateException exception)
    {
        ArgumentNullException.ThrowIfNull(exception);

        if (exception is DbUpdateConcurrencyException)
        {
            return SaveFailure.ChangedConcurrently;
        }

        if (PersonaAdminQueries.IsUniqueViolation(exception, NameIndexName))
        {
            return SaveFailure.NameTaken;
        }

        return PersonaAdminQueries.IsUniqueViolation(exception, MemberKeyName) ? SaveFailure.ChangedConcurrently : SaveFailure.None;
    }

    /// <summary>
    /// Saves; a lost race is its <see cref="SaveFailure"/> (the caller answers the 409), never a 500. The losing edit's
    /// cast and member entries are detached so nothing later on this context re-sends them. Any other failure propagates.
    /// </summary>
    private async Task<SaveFailure> TrySaveAsync(CancellationToken cancellationToken)
    {
        try
        {
            await _dbContext.SaveChangesAsync(cancellationToken);
            return SaveFailure.None;
        }
        catch (DbUpdateException ex) when (ClassifySaveFailure(ex) is not SaveFailure.None and var failure)
        {
            foreach (var entry in _dbContext.ChangeTracker.Entries()
                         .Where(entry => entry.Entity is PersonaCast or PersonaCastMember)
                         .ToList())
            {
                entry.State = EntityState.Detached;
            }

            return failure;
        }
    }

    /// <summary>A cast save race a 409 answers (see <see cref="ClassifySaveFailure"/>).</summary>
    internal enum SaveFailure
    {
        /// <summary>Saved, or a failure that is not a mapped race.</summary>
        None,

        /// <summary>The per-organization name index.</summary>
        NameTaken,

        /// <summary>The member primary key, or a concurrency failure: another edit of the cast won.</summary>
        ChangedConcurrently,
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Information,
        Message = "Persona cast {CastId} {Action} in organization {OrganizationId} by staff user {StaffUserId}.")]
    private partial void LogCastWritten(string action, Guid castId, Guid organizationId, Guid staffUserId);
}
