namespace Pulse.WebApi.Features.Press.Authoring;

using System.Linq.Expressions;
using System.Net;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Kind;
using Pulse.WebApi.Features.Press.Outlets;

/// <summary>
/// The participant's half of the press write path (press-room story 04, #740; PRS-001, PRS-004, COR-018): the orgs a human
/// may release as, and create / autosave / read / list / delete of their org's release drafts. Every write goes through the
/// F04 funnel (<see cref="IContentPublishService"/>) as an <c>origin: participant</c> caller acting as the session's human;
/// this service never writes a <see cref="ContentItem"/> row. Scoped, like the <see cref="PulseDbContext"/> it reads.
/// </summary>
/// <remarks>
/// <para>
/// <b>Who may do what.</b> "Who may release as which org" is decided ONLY by <see cref="IReleaseOrgResolver"/>. A
/// PARTICIPANT-origin release is visible to (listable, readable, editable by) every human who may release as its
/// <c>payload.orgPersonaId</c>, and to no one else: anything else is the one bare 404, identical for an unknown,
/// cross-exercise, deleted or other-org id (XC-001). A staff-, engine- or inject-origin release filed as a participant-played
/// org is NEVER on these routes (orchestrator decision, story 04 Gate 1): a queued inject must not be readable or editable
/// by the org's PIOs before it fires. Participants see such a release only through the public read paths once published.
/// A human who may release as no org gets 403 on the orgs, list and create calls.
/// </para>
/// <para>
/// <b>Server-owned fields.</b> The exercise, origin and acting human come from the session; the outlet is the org's
/// newsroom on create and never moves; <c>boilerplate</c> and <c>crossPost</c> are carried forward on an edit (the composer
/// does not send them); <c>inputPath</c> is derived from the body and the attachment; the dek is derived with
/// <see cref="ReleaseDek.Derive"/> unless a console-authored dek is stored (R-P1).
/// </para>
/// <para>
/// <b>The edit timeline (PRS-004).</b> An edit asks the funnel to coalesce <c>edit</c> revisions by the same human within
/// <see cref="EditCoalescingWindow"/> and to write nothing for an unchanged save; the FIRST document attach always writes
/// its own <c>edit</c> revision (the evaluator's "attach" instant).
/// </para>
/// <para>
/// <b>The attachment as a media row (press defect D-15-1).</b> The PDF is stored twice, kept in step on every write
/// (create, autosave, revise, detach): as <c>payload.document { mediaId }</c> (name and size, the release's own record) and
/// as one funnel <see cref="ContentItemMedia"/> row with role <c>attachment</c>, after the images. The row is what the
/// participant permalink's <c>media[]</c> projects, signed like every image, so a reader of a PUBLISHED release gets an
/// expiring attachment-disposition download URL; a draft or scheduled release is never on the participant read path, and
/// a retraction is a tombstone with no media. A document is sent as a row only when the funnel will accept it (the caller's
/// own upload, or already a row on the release); a release written before this rule, whose document another org-mate
/// uploaded, keeps it in the payload alone until its uploader saves it or it is re-attached.
/// </para>
/// <para>
/// <b>XC-002.</b> The <see cref="ReleaseAuthorDto"/> is built field by field from the funnel's staff view; no staff field
/// (origin, inject id, featured rank, background, wall clock, acting human) is copied, and the last editor is a display name.
/// </para>
/// </remarks>
public sealed partial class ReleaseAuthorService
{
    /// <summary>The funnel's coalescing window for an author's autosave revisions (one <c>edit</c> per human per window).</summary>
    public static readonly TimeSpan EditCoalescingWindow = TimeSpan.FromSeconds(60);

    /// <summary>The most releases one list call returns (newest first).</summary>
    public const int ListLimit = 100;

    /// <summary>
    /// The most candidate rows the list reads from the database (newest first) before the in-memory payload org check. The
    /// SQL prefilter (participant releases filed under the human's org newsrooms, in the requested state) already does
    /// the narrowing; the in-memory check only confirms <c>payload.orgPersonaId</c>, so the headroom is rarely used.
    /// </summary>
    public const int ListCandidateCap = ListLimit * 2;

    /// <summary>The 400 when the body is missing.</summary>
    public const string BodyRequiredMessage = "A release body is required.";

    /// <summary>The 400 when <c>orgPersonaId</c> is missing or not an id.</summary>
    public const string OrgRequiredMessage = "orgPersonaId is required.";

    /// <summary>The 400 when an edit names another org.</summary>
    public const string OrgFixedMessage = "A release cannot move to another organization.";

    /// <summary>The 400 when a new image has no alt text.</summary>
    public const string ImageAltRequiredMessage = "Every new image needs alt text; send it in images.";

    /// <summary>The 400 for a malformed image entry.</summary>
    public const string ImageIdMessage = "images[].mediaId must be a media id.";

    /// <summary>The 400 for an unknown <c>state</c> filter.</summary>
    public const string StateFilterMessage = "state must be one of draft, scheduled, pending_approval, returned, published, retracted.";

    /// <summary>The 400 for a malformed <c>org</c> filter.</summary>
    public const string OrgFilterMessage = "org must be an organization persona id.";

    /// <summary>
    /// The most images a release may carry while a PDF is attached: the PDF is the funnel's <c>attachment</c> media row, so it
    /// takes one of the item's <see cref="ContentPublishService.MaxMediaPerItem"/> slots.
    /// </summary>
    public const int MaxImagesWithDocument = ContentPublishService.MaxMediaPerItem - 1;

    /// <summary>The 400 when a PDF is attached to a release carrying more than <see cref="MaxImagesWithDocument"/> images.</summary>
    public static readonly string DocumentImageLimitMessage =
        $"A release with a PDF attached can carry at most {MaxImagesWithDocument} images. Remove an image or the PDF.";

    /// <summary>The 409 when a participant edits anything but a draft (story 06 adds <c>returned</c>).</summary>
    public const string EditDraftOnlyMessage = "Only a draft can be edited. Cancel the embargo to edit.";

    /// <summary>The 409 when a participant deletes anything but a draft.</summary>
    public const string DeleteDraftOnlyMessage =
        "Only a draft can be deleted. Cancel the embargo first; a published release cannot be deleted.";

    private const string FallbackTimeZone = "UTC";

    /// <summary>
    /// The ONE author-route visibility predicate on a content row: a release written by a participant. Applied by the list
    /// and by <see cref="ResolveReleaseAsync"/> (so by every route stories 05 and 06 build on); the org check follows.
    /// </summary>
    private static readonly Expression<Func<ContentItem, bool>> AuthorVisible = item =>
        item.Kind == ChannelVocabulary.KindRelease && item.Origin == ChannelVocabulary.OriginParticipant;

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly IContentPublishService _funnel;
    private readonly IReleaseOrgResolver _orgs;
    private readonly ContentProjector _projector;
    private readonly ISanitizerProfileRegistry _profiles;
    private readonly IExerciseClock _clock;
    private readonly ExerciseFactsReader _exerciseFacts;
    private readonly TimeProvider _time;
    private readonly IMediaUrlSigner? _signer;
    private readonly ILogger<ReleaseAuthorService> _logger;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The exercise-scoped persistence context (reads only; writes go through the funnel).</param>
    /// <param name="exerciseContext">The server-resolved exercise scope.</param>
    /// <param name="funnel">The F04 publish funnel.</param>
    /// <param name="orgs">Who may release as which org (the only place it is decided).</param>
    /// <param name="projector">The funnel's projector (the staff view the author DTO is built from).</param>
    /// <param name="profiles">The body sanitizer profiles (a COPY of the body is sanitized to derive the dek).</param>
    /// <param name="clock">The native scenario clock (COR-053).</param>
    /// <param name="exerciseFacts">The exercise's time zone and stored scenario instant.</param>
    /// <param name="time">The server wall clock.</param>
    /// <param name="logger">Diagnostics.</param>
    /// <param name="signer">Signs a letterhead logo URL; optional (no logo without it).</param>
    public ReleaseAuthorService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        IContentPublishService funnel,
        IReleaseOrgResolver orgs,
        ContentProjector projector,
        ISanitizerProfileRegistry profiles,
        IExerciseClock clock,
        ExerciseFactsReader exerciseFacts,
        TimeProvider time,
        ILogger<ReleaseAuthorService> logger,
        IMediaUrlSigner? signer = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(funnel);
        ArgumentNullException.ThrowIfNull(orgs);
        ArgumentNullException.ThrowIfNull(projector);
        ArgumentNullException.ThrowIfNull(profiles);
        ArgumentNullException.ThrowIfNull(clock);
        ArgumentNullException.ThrowIfNull(exerciseFacts);
        ArgumentNullException.ThrowIfNull(time);
        ArgumentNullException.ThrowIfNull(logger);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _funnel = funnel;
        _orgs = orgs;
        _projector = projector;
        _profiles = profiles;
        _clock = clock;
        _exerciseFacts = exerciseFacts;
        _time = time;
        _logger = logger;
        _signer = signer;
    }

    /// <summary>
    /// The release state of a foundation status, in E5's participant vocabulary (PC-2). The ONE mapping: story 06 extends it
    /// with <c>pending_approval</c> / <c>returned</c> (E5 states on a foundation <c>draft</c>, from approval records).
    /// </summary>
    /// <param name="status">The <c>ContentItem.Status</c>.</param>
    /// <returns>The <see cref="PressVocabulary.ReleaseStates"/> value.</returns>
    public static string StateOf(string status) => status switch
    {
        ChannelVocabulary.StatusScheduled => PressVocabulary.StateScheduled,
        ChannelVocabulary.StatusPublished => PressVocabulary.StatePublished,
        ChannelVocabulary.StatusRetracted => PressVocabulary.StateRetracted,
        _ => PressVocabulary.StateDraft,
    };

    /// <summary><c>GET /api/press/orgs</c>: the orgs <paramref name="humanId"/> may release as, with letterhead defaults.</summary>
    /// <param name="humanId">The session's acting human.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The orgs (403 when none).</returns>
    public async Task<ReleaseAuthorResult<IReadOnlyList<ReleaseOrgDto>>> ListOrgsAsync(
        string humanId, CancellationToken cancellationToken = default)
    {
        if (Scope() is null || string.IsNullOrWhiteSpace(humanId))
        {
            return ReleaseAuthorResult.Refused<IReadOnlyList<ReleaseOrgDto>>(ReleaseAuthorOutcome.Unauthorized);
        }

        var orgs = await _orgs.ListOrgsAsync(humanId, cancellationToken);
        if (orgs.Count == 0)
        {
            return ReleaseAuthorResult.Refused<IReadOnlyList<ReleaseOrgDto>>(ReleaseAuthorOutcome.Forbidden);
        }

        var outletIds = orgs.Select(org => org.OutletId).ToList();
        var newsrooms = await _dbContext.Outlets
            .AsNoTracking()
            .Where(outlet => outletIds.Contains(outlet.Id))
            .ToListAsync(cancellationToken);
        var logos = await SignLogosAsync(newsrooms, cancellationToken);
        var byId = newsrooms.ToDictionary(outlet => outlet.Id);

        return ReleaseAuthorResult.Ok<IReadOnlyList<ReleaseOrgDto>>(orgs
            .Where(org => byId.ContainsKey(org.OutletId))
            .Select(org =>
            {
                var handle = "@" + org.Handle;
                return new ReleaseOrgDto
                {
                    PersonaId = org.PersonaId.ToString(),
                    OutletId = org.OutletId.ToString(),
                    Name = org.Name,
                    Handle = handle,

                    // The newsroom is paired with the org persona itself, so a cross-post goes out as the org's handle.
                    PairedHandle = handle,
                    Letterhead = PressLetterhead.Read(byId[org.OutletId].SkinOverridesJson, logos.GetValueOrDefault(org.OutletId)),

                    // Approval routing is story 06's; off by default (PRS-016).
                    ApprovalRequired = false,
                };
            })
            .ToList());
    }

    /// <summary>
    /// <c>GET /api/press/releases?org=&amp;state=</c>: the releases of the orgs <paramref name="humanId"/> may release as,
    /// newest first, at most <see cref="ListLimit"/>.
    /// </summary>
    /// <param name="humanId">The session's acting human.</param>
    /// <param name="org">An optional org persona filter (one of the human's orgs; another org lists nothing).</param>
    /// <param name="state">An optional <see cref="PressVocabulary.ReleaseStates"/> filter.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The releases (403 when the human may release as no org).</returns>
    public async Task<ReleaseAuthorResult<IReadOnlyList<ReleaseAuthorDto>>> ListAsync(
        string humanId, string? org, string? state, CancellationToken cancellationToken = default)
    {
        if (Scope() is null || string.IsNullOrWhiteSpace(humanId))
        {
            return ReleaseAuthorResult.Refused<IReadOnlyList<ReleaseAuthorDto>>(ReleaseAuthorOutcome.Unauthorized);
        }

        var orgs = await _orgs.ListOrgsAsync(humanId, cancellationToken);
        if (orgs.Count == 0)
        {
            return ReleaseAuthorResult.Refused<IReadOnlyList<ReleaseAuthorDto>>(ReleaseAuthorOutcome.Forbidden);
        }

        if (!string.IsNullOrWhiteSpace(state) && !PressVocabulary.IsReleaseState(state))
        {
            return ReleaseAuthorResult.Refused<IReadOnlyList<ReleaseAuthorDto>>(ReleaseAuthorOutcome.Invalid, StateFilterMessage);
        }

        var personaIds = orgs.Select(o => o.PersonaId).ToHashSet();
        if (!string.IsNullOrWhiteSpace(org))
        {
            if (!TryParseId(org, out var orgId))
            {
                return ReleaseAuthorResult.Refused<IReadOnlyList<ReleaseAuthorDto>>(ReleaseAuthorOutcome.Invalid, OrgFilterMessage);
            }

            // Another org's id lists nothing: it never confirms that org exists.
            personaIds.IntersectWith([orgId]);
        }

        if (personaIds.Count == 0)
        {
            return ReleaseAuthorResult.Ok<IReadOnlyList<ReleaseAuthorDto>>([]);
        }

        // Releases are filed under their org's newsroom (R-P1 handoff); the payload's org is the authority, re-checked below.
        var outletIds = await _dbContext.IncludingSoftDeleted<Outlet>()
            .AsNoTracking()
            .Where(o => o.ChannelId == ChannelVocabulary.Press && o.PairedPersonaId != null && personaIds.Contains(o.PairedPersonaId.Value))
            .Select(o => o.Id)
            .ToListAsync(cancellationToken);
        var query = _dbContext.ContentItems
            .AsNoTracking()
            .Where(AuthorVisible)
            .Where(item => outletIds.Contains(item.OutletId));
        if (!string.IsNullOrWhiteSpace(state))
        {
            // The state filter runs in SQL: the foundation statuses that map to the requested state (none yet for the
            // approval states, which story 06 derives).
            var statuses = ChannelVocabulary.ContentStatuses
                .Where(status => string.Equals(StateOf(status), state, StringComparison.Ordinal))
                .ToList();
            query = query.Where(item => statuses.Contains(item.Status));
        }

        var candidates = await query
            .OrderByDescending(item => item.CreatedScenarioTime)

            // Ties (a frozen scenario clock) by the server wall clock, then the id: ordering only, never shown (COR-053).
            .ThenByDescending(item => item.CreatedWallClock)
            .ThenByDescending(item => item.Id)
            .Take(ListCandidateCap)
            .Select(item => new { item.Id, item.PayloadJson })
            .ToListAsync(cancellationToken);

        var ids = candidates
            .Where(c => OrgOf(c.PayloadJson) is { } orgPersonaId && personaIds.Contains(orgPersonaId))
            .Take(ListLimit)
            .Select(c => c.Id)
            .ToList();
        var items = await _dbContext.ContentItems
            .AsNoTracking()
            .Where(item => ids.Contains(item.Id))
            .ToDictionaryAsync(item => item.Id, cancellationToken);

        var releases = new List<ReleaseAuthorDto>(ids.Count);
        foreach (var id in ids)
        {
            if (items.TryGetValue(id, out var item)
                && await ToAuthorAsync(await _projector.ToStaffAsync(item, cancellationToken), cancellationToken) is { } dto)
            {
                releases.Add(dto);
            }
        }

        return ReleaseAuthorResult.Ok<IReadOnlyList<ReleaseAuthorDto>>(releases);
    }

    /// <summary><c>GET /api/press/releases/{id}</c>: one release of an org the human may release as.</summary>
    /// <param name="humanId">The session's acting human.</param>
    /// <param name="id">The release id.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The release, or the one 404.</returns>
    public async Task<ReleaseAuthorResult<ReleaseAuthorDto>> GetAsync(
        string humanId, Guid id, CancellationToken cancellationToken = default)
    {
        if (Scope() is null || string.IsNullOrWhiteSpace(humanId))
        {
            return ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.Unauthorized);
        }

        var release = await ResolveReleaseAsync(humanId, id, cancellationToken);
        if (release is null
            || await ToAuthorAsync(await _projector.ToStaffAsync(release.Item, cancellationToken), cancellationToken) is not { } dto)
        {
            return ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.NotFound);
        }

        return ReleaseAuthorResult.Ok<ReleaseAuthorDto>(dto);
    }

    /// <summary>
    /// The release <paramref name="id"/> if <paramref name="humanId"/> may see it (a PARTICIPANT-origin release of an org they
    /// may release as, in the resolved exercise), else null; a staff, engine or inject release is null like an unknown id. The visibility rule stories 05 and 06 build on. Never writes.
    /// </summary>
    /// <param name="humanId">The session's acting human.</param>
    /// <param name="id">The release id.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The release (untracked) and its org, or null for the one 404.</returns>
    public async Task<ResolvedRelease?> ResolveReleaseAsync(string humanId, Guid id, CancellationToken cancellationToken = default)
    {
        if (Scope() is not { } exerciseId || string.IsNullOrWhiteSpace(humanId) || id == Guid.Empty)
        {
            return null;
        }

        var item = await _dbContext.ContentItems
            .AsNoTracking()
            .Where(AuthorVisible)
            .FirstOrDefaultAsync(candidate => candidate.Id == id && candidate.ExerciseId == exerciseId, cancellationToken);
        if (item is null || OrgOf(item.PayloadJson) is not { } orgPersonaId
            || !await _orgs.CanReleaseAsync(humanId, orgPersonaId, cancellationToken))
        {
            return null;
        }

        return new ResolvedRelease(item, orgPersonaId, StateOf(item.Status));
    }

    /// <summary>
    /// <c>POST /api/press/releases</c>: creates a draft through the funnel, filed under the org's newsroom, with the contact
    /// pre-filled from the letterhead when none is sent, and ONE <c>press_draft_created</c> event in the same transaction.
    /// A create carrying a document is followed by one funnel edit, so the first attach is an explicit <c>edit</c> revision.
    /// </summary>
    /// <param name="humanId">The session's acting human.</param>
    /// <param name="request">The untrusted write.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>201 with the new release, or the refusal.</returns>
    public async Task<ReleaseAuthorResult<ReleaseAuthorDto>> CreateAsync(
        string humanId, ReleaseWriteRequest? request, CancellationToken cancellationToken = default)
    {
        if (Scope() is not { } exerciseId || string.IsNullOrWhiteSpace(humanId))
        {
            return ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.Unauthorized);
        }

        // First, before anything is staged: the resolver may provision the org's newsroom (story 01's contract).
        var orgs = await _orgs.ListOrgsAsync(humanId, cancellationToken);
        if (orgs.Count == 0)
        {
            return ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.Forbidden);
        }

        if (request is null)
        {
            return ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.Invalid, BodyRequiredMessage);
        }

        if (!TryParseId(request.OrgPersonaId, out var personaId))
        {
            return ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.Invalid, OrgRequiredMessage);
        }

        // An org the human may not release as answers exactly like an unknown persona.
        if (orgs.FirstOrDefault(o => o.PersonaId == personaId) is not { } org)
        {
            return ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.NotFound);
        }

        var images = await ResolveImagesAsync(humanId, request, attached: new Dictionary<Guid, string?>(), cancellationToken);
        if (images.Refusal is { } imageRefusal)
        {
            return imageRefusal;
        }

        var document = await ResolveDocumentAsync(
            humanId, request.DocumentMediaId, current: null, attachedRows: [], cancellationToken);
        if (document.NotFound)
        {
            return ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.NotFound);
        }

        if (document.AsRow && images.Media!.Count > MaxImagesWithDocument)
        {
            // Refused before anything is written: the PDF's row would take the item past the funnel's media cap.
            return ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.Invalid, DocumentImageLimitMessage);
        }

        var contact = request.Contact;
        if (contact is null)
        {
            var skin = await _dbContext.Outlets
                .AsNoTracking()
                .Where(outlet => outlet.Id == org.OutletId)
                .Select(outlet => outlet.SkinOverridesJson)
                .FirstOrDefaultAsync(cancellationToken);
            contact = PressLetterhead.Read(skin, logo: null).DefaultContact;
        }

        var body = WordHtmlNormalizer.Normalize(request.BodyHtml);
        var sanitized = SanitizedCopy(body);
        var inputPath = InputPathOf(sanitized, document.MediaId is not null);
        var fields = new ReleaseFields(
            request.Headline ?? string.Empty,
            ReleaseDek.Derive(request.Headline, sanitized, org.Name),
            body,
            WithAttachment(images.Media!, document),
            Payload(personaId, inputPath, contact, request.Dateline, document.MediaId, boilerplate: null, crossPost: null));
        var caller = Caller(humanId);

        // One transaction around the funnel's writes and the draft event (EnrollmentService precedent). The create is
        // ATOMIC ONLY ON A RELATIONAL PROVIDER (SQL Server in every deployed host): the EF in-memory test provider has no
        // transactions, so there a refusal after the funnel create leaves the draft behind. On SQL a refusal returns before
        // the commit and the disposed transaction rolls everything back.
        await using var transaction = _dbContext.Database.IsRelational()
            ? await _dbContext.Database.BeginTransactionAsync(cancellationToken)
            : null;

        // The draft first WITHOUT its document, so the attach below is an explicit edit revision (FU-9).
        var withoutDocument = fields with
        {
            Media = images.Media!,
            Payload = Payload(
                personaId, InputPathOf(sanitized, hasDocument: false), contact, request.Dateline, null, boilerplate: null, crossPost: null),
        };
        var created = await _funnel.CreateDraftAsync(Write(withoutDocument, org.OutletId.ToString(), version: 0), caller, cancellationToken);
        if (created.Outcome != ContentPublishOutcome.Ok || created.Item is not { } item)
        {
            return await FailedAsync(releaseId: null, created, WriteDisposition.RolledBack, cancellationToken);
        }

        if (document.MediaId is not null)
        {
            var attached = await _funnel.UpdateDraftAsync(
                Guid.Parse(item.Id), Write(fields, outletId: string.Empty, item.Version), caller, options: null, cancellationToken);
            if (attached.Outcome != ContentPublishOutcome.Ok || attached.Item is not { } withDocument)
            {
                return await FailedAsync(releaseId: null, attached, WriteDisposition.RolledBack, cancellationToken);
            }

            item = withDocument;
        }

        var time = await TimeAsync(exerciseId, cancellationToken);
        _dbContext.TelemetryEvents.Add(PressTelemetry.ForDraftCreated(
            new PressEventTarget(exerciseId, Guid.Parse(item.Id), personaId), inputPath, caller, time));
        await _dbContext.SaveChangesAsync(cancellationToken);
        if (transaction is not null)
        {
            await transaction.CommitAsync(cancellationToken);
        }

        // Committed: if it cannot be shown (no projection, or the projection throws), the 500 names the new release so the
        // client adopts it instead of re-creating. Nothing after the commit may surface as an id-less 500.
        ReleaseAuthorDto? dto;
        try
        {
            dto = await ToAuthorAsync(item, cancellationToken);
        }
#pragma warning disable CA1031 // After the commit, ANY projection failure must still name the committed draft.
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            LogProjectionThrewAfterCommit(ex, item.Id);
            dto = null;
        }
#pragma warning restore CA1031

        return dto is not null
            ? ReleaseAuthorResult.Created<ReleaseAuthorDto>(dto)
            : Unprojected(item.Id, committedCreate: true);
    }

    /// <summary>
    /// <c>PUT /api/press/releases/{id}</c>: the autosave. Saves through the funnel with the CURRENT <c>version</c> (stale =
    /// 409 with the release as it is), coalescing same-human <c>edit</c> revisions within <see cref="EditCoalescingWindow"/>
    /// and writing nothing for an unchanged save.
    /// </summary>
    /// <param name="humanId">The session's acting human.</param>
    /// <param name="id">The release id.</param>
    /// <param name="request">The untrusted write (PUT-replace of the composer's fields).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>200 with the release, or the refusal.</returns>
    public async Task<ReleaseAuthorResult<ReleaseAuthorDto>> UpdateAsync(
        string humanId, Guid id, ReleaseWriteRequest? request, CancellationToken cancellationToken = default)
    {
        if (Scope() is null || string.IsNullOrWhiteSpace(humanId))
        {
            return ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.Unauthorized);
        }

        var release = await ResolveReleaseAsync(humanId, id, cancellationToken);
        if (release is null)
        {
            return ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.NotFound);
        }

        if (request is null)
        {
            return ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.Invalid, BodyRequiredMessage);
        }

        // Only a draft is edited here (story 06 adds returned). A scheduled release is unscheduled first (Q-E5-9); a later
        // schedule between this read and the save bumps the version, so the funnel's version check still refuses it.
        if (release.State != PressVocabulary.StateDraft)
        {
            var current = await ToAuthorAsync(await _projector.ToStaffAsync(release.Item, cancellationToken), cancellationToken);
            return ReleaseAuthorResult.Conflict<ReleaseAuthorDto>(current, [EditDraftOnlyMessage]);
        }

        var prepared = await PrepareEditAsync(humanId, release, request, cancellationToken);
        if (prepared.Refusal is { } refusal)
        {
            return refusal;
        }

        // The FIRST attach of a document is always its own edit revision (the evaluator's attach instant, FU-9).
        var options = new DraftUpdateOptions
        {
            EditCoalescingWindow = prepared.FirstAttach ? null : EditCoalescingWindow,
            SkipUnchanged = true,
            AcceptAttachedMedia = true,
        };

        var result = await _funnel.UpdateDraftAsync(release.Item.Id, prepared.Write!, Caller(humanId), options, cancellationToken);
        if (result.Outcome != ContentPublishOutcome.Ok || result.Item is not { } updated)
        {
            return await FailedAsync(release.Item.Id, result, cancellationToken);
        }

        return await ToAuthorAsync(updated, cancellationToken) is { } dto
            ? ReleaseAuthorResult.Ok<ReleaseAuthorDto>(dto)
            : Unprojected(updated.Id, committedCreate: false);
    }

    /// <summary>
    /// The composer's fields as the funnel write for an edit of <paramref name="release"/>: the org is fixed, images and the
    /// attachment are resolved under the own-upload rule, the body is Word-normalized, the dek follows the R-P1 rule, and
    /// <c>boilerplate</c> / <c>crossPost</c> are carried forward. Shared by the autosave (<see cref="UpdateAsync"/>) and
    /// story 05's revise, so both write a release the same way. Never writes.
    /// </summary>
    /// <remarks>
    /// The carried fields are read from the row loaded TRACKED on the scoped context the funnel shares (story 05 cold review
    /// W-1). The funnel's own tracked load then resolves to that same instance, so its version check and the <c>Version</c>
    /// concurrency token both compare against the version these fields were read at: a commit by anyone else after this read
    /// is a 409, never an overwrite of their fields with older values.
    /// </remarks>
    /// <param name="humanId">The session's acting human.</param>
    /// <param name="release">The release, as <see cref="ResolveReleaseAsync"/> resolved it for this human.</param>
    /// <param name="request">The untrusted write (PUT-replace of the composer's fields; its <c>version</c> is kept).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The write, or the refusal (the one 404, or a 400).</returns>
    public async Task<ReleaseEditPreparation> PrepareEditAsync(
        string humanId, ResolvedRelease release, ReleaseWriteRequest request, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(release);
        ArgumentNullException.ThrowIfNull(request);

        // Tracked (and the explicit exercise predicate restates the central filter): see the remarks.
        var item = await _dbContext.ContentItems
            .Where(AuthorVisible)
            .FirstOrDefaultAsync(
                candidate => candidate.Id == release.Item.Id && candidate.ExerciseId == release.Item.ExerciseId, cancellationToken);
        var stored = item is null
            ? null
            : ReleasePayloadReader.Read(ReleasePayloadReader.TryParseObject(item.PayloadJson) ?? [], fromStore: true, []);
        if (item is null || stored is null)
        {
            return ReleaseEditPreparation.Refuse(ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.NotFound));
        }

        if (!string.IsNullOrWhiteSpace(request.OrgPersonaId)
            && !(TryParseId(request.OrgPersonaId, out var requestedOrg) && requestedOrg == release.OrgPersonaId))
        {
            // An org the human may not release as is the one 404; one they may is still not a move this route makes.
            return ReleaseEditPreparation.Refuse(
                TryParseId(request.OrgPersonaId, out var other) && await _orgs.CanReleaseAsync(humanId, other, cancellationToken)
                    ? ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.Invalid, OrgFixedMessage)
                    : ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.NotFound));
        }

        var attachedImages = await AttachedImagesAsync(item.Id, cancellationToken);
        var images = await ResolveImagesAsync(humanId, request, attachedImages, cancellationToken);
        if (images.Refusal is { } imageRefusal)
        {
            return ReleaseEditPreparation.Refuse(imageRefusal);
        }

        var attachedDocuments = await AttachedDocumentsAsync(item.Id, cancellationToken);
        var document = await ResolveDocumentAsync(
            humanId, request.DocumentMediaId, stored.DocumentMediaId, attachedDocuments, cancellationToken);
        if (document.NotFound)
        {
            return ReleaseEditPreparation.Refuse(ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.NotFound));
        }

        if (document is { MediaId: { } documentId, AsRow: true } && images.Media!.Count > MaxImagesWithDocument)
        {
            // A release written before D-15-1 already carries this PDF in its payload alone, with every image slot used: its
            // save keeps the PDF payload-only (as it was) rather than refuse an autosave the human did nothing to cause. Any
            // other case (attaching a PDF, or adding an image past the cap while one is attached) is the readable 400.
            if (documentId == stored.DocumentMediaId && !attachedDocuments.Contains(documentId))
            {
                document = document with { AsRow = false };
            }
            else
            {
                return ReleaseEditPreparation.Refuse(
                    ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.Invalid, DocumentImageLimitMessage));
            }
        }

        var body = WordHtmlNormalizer.Normalize(request.BodyHtml);
        var sanitized = SanitizedCopy(body);

        // R-P1: a dek this service derived (or none) follows the content; a console-authored dek is kept.
        var orgName = await _dbContext.IncludingSoftDeleted<Outlet>()
            .AsNoTracking()
            .Where(outlet => outlet.Id == item.OutletId)
            .Select(outlet => outlet.Name)
            .FirstOrDefaultAsync(cancellationToken) ?? stored.OrgName;
        var derivedBefore = string.IsNullOrWhiteSpace(item.Dek)
            || string.Equals(item.Dek, ReleaseDek.Derive(item.Headline, item.BodyHtml, stored.OrgName), StringComparison.Ordinal);
        var dek = derivedBefore ? ReleaseDek.Derive(request.Headline, sanitized, orgName) : item.Dek!;

        var fields = new ReleaseFields(
            request.Headline ?? string.Empty,
            dek,
            body,
            WithAttachment(images.Media!, document),
            Payload(
                release.OrgPersonaId,
                InputPathOf(sanitized, document.MediaId is not null),
                request.Contact,
                request.Dateline,
                document.MediaId,
                stored.Boilerplate,
                stored.CrossPost));

        var firstAttach = stored.DocumentMediaId is null && document.MediaId is not null;
        return new ReleaseEditPreparation(Write(fields, outletId: string.Empty, request.Version), firstAttach, Refusal: null);
    }

    /// <summary>
    /// <c>DELETE /api/press/releases/{id}</c>: soft-deletes an org draft through the funnel (XC-010, revisions kept). Any
    /// state but <c>draft</c> is a 409 (a scheduled release is unscheduled first, Q-E5-9; a published one is never deleted
    /// by a participant).
    /// </summary>
    /// <param name="humanId">The session's acting human.</param>
    /// <param name="id">The release id.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>204, 404 or 409.</returns>
    public async Task<ReleaseAuthorResult<ReleaseAuthorDto>> DeleteAsync(
        string humanId, Guid id, CancellationToken cancellationToken = default)
    {
        if (Scope() is null || string.IsNullOrWhiteSpace(humanId))
        {
            return ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.Unauthorized);
        }

        var release = await ResolveReleaseAsync(humanId, id, cancellationToken);
        if (release is null)
        {
            return ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.NotFound);
        }

        if (release.State != PressVocabulary.StateDraft)
        {
            var current = await ToAuthorAsync(await _projector.ToStaffAsync(release.Item, cancellationToken), cancellationToken);
            return ReleaseAuthorResult.Conflict<ReleaseAuthorDto>(current, [DeleteDraftOnlyMessage]);
        }

        // The funnel re-checks "still a draft, still this version" on the item it loads and saves on the concurrency token,
        // so a publish or schedule between the read above and this delete is a 409, never a participant retract (Q6).
        var result = await _funnel.SoftDeleteAsync(
            release.Item.Id,
            Caller(humanId),
            new SoftDeleteOptions { RequireStatus = ChannelVocabulary.StatusDraft, ExpectedVersion = release.Item.Version },
            cancellationToken);
        if (result.Outcome == ContentPublishOutcome.Ok)
        {
            return new ReleaseAuthorResult<ReleaseAuthorDto> { Outcome = ReleaseAuthorOutcome.Deleted };
        }

        if (result.Outcome == ContentPublishOutcome.Conflict && result.Item is { } now && StateOf(now.Status) != PressVocabulary.StateDraft)
        {
            return ReleaseAuthorResult.Conflict<ReleaseAuthorDto>(await ToAuthorAsync(now, cancellationToken), [DeleteDraftOnlyMessage]);
        }

        return await FailedAsync(release.Item.Id, result, cancellationToken);
    }

    /// <summary>
    /// The release as it is NOW in the database, as this human's author view, for a 409's <c>item</c>: re-read without
    /// tracking (by id, in scope, participant origin only), never the tracked instance an edit's preparation read, which can
    /// be older than the row after a lost race (story 05 re-review S-1). Null when it is no longer there or no longer
    /// projects.
    /// </summary>
    /// <param name="id">The release id.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The current author view, or null.</returns>
    /// <remarks>
    /// This does NOT check org membership: the caller must already have resolved the release for this human through
    /// <see cref="ResolveReleaseAsync"/> (the org check). It only narrows by exercise scope and participant origin.
    /// </remarks>
    internal async Task<ReleaseAuthorDto?> CurrentAuthorViewAsync(Guid id, CancellationToken cancellationToken = default)
    {
        if (Scope() is not { } exerciseId)
        {
            return null;
        }

        var row = await _dbContext.ContentItems
            .AsNoTracking()
            .Where(AuthorVisible)
            .FirstOrDefaultAsync(candidate => candidate.Id == id && candidate.ExerciseId == exerciseId, cancellationToken);
        return row is null ? null : await ToAuthorAsync(await _projector.ToStaffAsync(row, cancellationToken), cancellationToken);
    }

    /// <summary>
    /// The author view of a funnel staff view, field by field (XC-002): nothing staff-only is copied. Null when the stored
    /// payload no longer reads as a release (fail closed).
    /// </summary>
    /// <param name="staff">The funnel's staff view of a release.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The author DTO, or null.</returns>
    public async Task<ReleaseAuthorDto?> ToAuthorAsync(ChannelContentStaffDto staff, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(staff);

        var payload = ReleasePayloadReader.Read(staff.Payload, fromStore: true, []);
        if (payload is null || !Guid.TryParse(staff.Id, out var itemId))
        {
            return null;
        }

        var state = StateOf(staff.Status);
        return new ReleaseAuthorDto
        {
            Id = staff.Id,
            OrgPersonaId = payload.OrgPersonaId.ToString(),
            State = state,
            Headline = staff.Headline,
            BodyHtml = staff.BodyHtml,
            Payload = ReleasePayloadReader.ToAuthor(payload),
            Media = staff.Media,
            ScheduledScenarioTime = state == PressVocabulary.StateScheduled ? staff.ScheduledScenarioTime : null,
            UpdatedScenarioTime = staff.UpdatedScenarioTime,
            LastEditedBy = await LastEditedByAsync(itemId, staff.ActingHumanId, cancellationToken),
            ReturnNote = null,
            Permalink = staff.Permalink,
            Version = staff.Version,
            Revisions = staff.Revisions,
        };
    }

    /// <summary>The org persona of a stored release payload, or null when it does not read.</summary>
    private static Guid? OrgOf(string? payloadJson) =>
        ReleasePayloadReader.TryParseObject(payloadJson) is { } payload
            && ReleasePayloadReader.Read(payload, fromStore: true, []) is { } release
                ? release.OrgPersonaId
                : null;

    private static bool TryParseId(string? value, out Guid id) => Guid.TryParse(value, out id) && id != Guid.Empty;

    private static ContentCaller Caller(string humanId) =>
        new() { Origin = ChannelVocabulary.OriginParticipant, ActingHumanId = humanId };

    /// <summary>The input path: <c>rich</c> (a body), <c>attachment</c> (only a PDF) or <c>both</c>.</summary>
    private static string InputPathOf(string sanitizedBody, bool hasDocument)
    {
        var hasBody = sanitizedBody.Length > 0
            && PressPlainText.Clean(WebUtility.HtmlDecode(AnyTag().Replace(sanitizedBody, " ")), multiline: false)
                .Any(char.IsLetterOrDigit);
        return (hasBody, hasDocument) switch
        {
            (true, true) => PressVocabulary.InputPathBoth,
            (false, true) => PressVocabulary.InputPathAttachment,
            _ => PressVocabulary.InputPathRich,
        };
    }

    private static JsonObject Payload(
        Guid orgPersonaId,
        string inputPath,
        ReleaseContactDto? contact,
        string? dateline,
        Guid? documentMediaId,
        string? boilerplate,
        ReleaseCrossPostDto? crossPost) => new()
    {
        ["orgPersonaId"] = orgPersonaId.ToString(),
        ["inputPath"] = inputPath,
        ["contact"] = contact is null
            ? null
            : new JsonObject
            {
                ["name"] = contact.Name,
                ["title"] = contact.Title,
                ["phone"] = contact.Phone,
                ["email"] = contact.Email,
            },
        ["dateline"] = dateline,
        ["document"] = documentMediaId is { } mediaId ? new JsonObject { ["mediaId"] = mediaId.ToString() } : null,
        ["boilerplate"] = boilerplate,
        ["crossPost"] = crossPost is null ? null : new JsonObject { ["text"] = crossPost.Text },
    };

    private static ContentWriteRequest Write(ReleaseFields fields, string outletId, int version) => new()
    {
        Kind = ChannelVocabulary.KindRelease,
        OutletId = outletId,
        Headline = fields.Headline,
        Dek = fields.Dek,
        BodyHtml = fields.BodyHtml,
        Media = fields.Media,
        Payload = (JsonObject)fields.Payload.DeepClone(),
        Version = version,
    };

    private Guid? Scope() => _exerciseContext.CurrentExerciseId is { } scope && scope != Guid.Empty ? scope : null;

    /// <summary>A sanitized COPY of the body (the funnel sanitizes the stored one itself), for the dek and input path.</summary>
    private string SanitizedCopy(string body) =>
        body.Length > ContentPublishService.MaxRawBodyLength ? string.Empty : _profiles.Sanitize(ISanitizerProfileRegistry.RichTables, body);

    /// <summary>The image rows on the release now: asset id → stored alt, in order.</summary>
    private async Task<Dictionary<Guid, string?>> AttachedImagesAsync(Guid itemId, CancellationToken cancellationToken)
    {
        var rows = await _dbContext.ContentItemMedia
            .AsNoTracking()
            .Where(row => row.ContentItemId == itemId)
            .OrderBy(row => row.SortOrder)
            .Select(row => new { row.MediaAssetId, row.Alt })
            .ToListAsync(cancellationToken);
        var ids = rows.Select(row => row.MediaAssetId).ToList();
        var images = await _dbContext.MediaAssets
            .AsNoTracking()
            .Where(asset => ids.Contains(asset.Id) && asset.Kind == MediaKinds.Image)
            .Select(asset => asset.Id)
            .ToListAsync(cancellationToken);
        return rows.Where(row => images.Contains(row.MediaAssetId)).DistinctBy(row => row.MediaAssetId)
            .ToDictionary(row => row.MediaAssetId, row => row.Alt);
    }

    /// <summary>The document rows on the release now (asset ids of live <c>document</c> media rows).</summary>
    private async Task<HashSet<Guid>> AttachedDocumentsAsync(Guid itemId, CancellationToken cancellationToken)
    {
        var ids = await _dbContext.ContentItemMedia
            .AsNoTracking()
            .Where(row => row.ContentItemId == itemId)
            .Select(row => row.MediaAssetId)
            .ToListAsync(cancellationToken);
        var documents = await _dbContext.MediaAssets
            .AsNoTracking()
            .Where(asset => ids.Contains(asset.Id) && asset.Kind == MediaKinds.Document)
            .Select(asset => asset.Id)
            .ToListAsync(cancellationToken);
        return documents.ToHashSet();
    }

    /// <summary>
    /// The write's media rows: the images, then the document as one <c>attachment</c> row when it is attached AND the
    /// funnel will take it as a row (see <see cref="ResolveDocumentAsync"/>). The participant permalink signs this row.
    /// </summary>
    private static IReadOnlyList<ContentMediaWriteRequest> WithAttachment(
        IReadOnlyList<ContentMediaWriteRequest> images, DocumentResolution document) =>
        document is { MediaId: { } mediaId, AsRow: true }
            ? [.. images, new ContentMediaWriteRequest { MediaId = mediaId.ToString(), Role = ChannelVocabulary.MediaRoleAttachment }]
            : images;

    /// <summary>
    /// The write's images as funnel media rows: <c>images</c> first (a NEW image needs alt text and must be the human's own
    /// image upload in this exercise, else the one 404), then <c>imageMediaIds</c> (already attached only; they keep their
    /// stored alt).
    /// </summary>
    private async Task<ImageResolution> ResolveImagesAsync(
        string humanId, ReleaseWriteRequest request, Dictionary<Guid, string?> attached, CancellationToken cancellationToken)
    {
        var media = new List<ContentMediaWriteRequest>();
        var newIds = new List<Guid>();
        foreach (var image in request.Images ?? [])
        {
            if (image is null || !TryParseId(image.MediaId, out var mediaId))
            {
                return ImageResolution.Refuse(ReleaseAuthorOutcome.Invalid, ImageIdMessage);
            }

            var alt = string.IsNullOrWhiteSpace(image.Alt) ? null : image.Alt;
            if (attached.TryGetValue(mediaId, out var storedAlt))
            {
                media.Add(new ContentMediaWriteRequest { MediaId = mediaId.ToString(), Role = ChannelVocabulary.MediaRoleInline, Alt = alt ?? storedAlt });
                continue;
            }

            if (alt is null)
            {
                return ImageResolution.Refuse(ReleaseAuthorOutcome.Invalid, ImageAltRequiredMessage);
            }

            newIds.Add(mediaId);
            media.Add(new ContentMediaWriteRequest { MediaId = mediaId.ToString(), Role = ChannelVocabulary.MediaRoleInline, Alt = alt });
        }

        foreach (var raw in request.ImageMediaIds ?? [])
        {
            if (!TryParseId(raw, out var mediaId))
            {
                return ImageResolution.Refuse(ReleaseAuthorOutcome.Invalid, ImageIdMessage);
            }

            if (media.Any(m => m.MediaId == mediaId.ToString()))
            {
                continue;
            }

            if (!attached.TryGetValue(mediaId, out var storedAlt))
            {
                return ImageResolution.Refuse(ReleaseAuthorOutcome.Invalid, ImageAltRequiredMessage);
            }

            media.Add(new ContentMediaWriteRequest { MediaId = mediaId.ToString(), Role = ChannelVocabulary.MediaRoleInline, Alt = storedAlt });
        }

        if (newIds.Count > 0)
        {
            var own = await _dbContext.MediaAssets
                .AsNoTracking()
                .Where(asset => newIds.Contains(asset.Id) && asset.Kind == MediaKinds.Image && asset.UploadedByHumanId == humanId)
                .Select(asset => asset.Id)
                .ToListAsync(cancellationToken);
            if (newIds.Distinct().Any(newId => !own.Contains(newId)))
            {
                return ImageResolution.Refuse(ReleaseAuthorOutcome.NotFound);
            }
        }

        return new ImageResolution(media, null);
    }

    /// <summary>
    /// The attachment: none, the release's CURRENT document (whoever uploaded it), or the human's own document upload in
    /// this exercise. Anything else is the one 404. <see cref="DocumentResolution.AsRow"/> says whether it may also be
    /// sent as the funnel's <c>attachment</c> media row: exactly the funnel's own participant rule (the caller's own upload,
    /// or an id already a row on the release), so the row never makes the funnel refuse a save the payload alone allows.
    /// </summary>
    private async Task<DocumentResolution> ResolveDocumentAsync(
        string humanId, string? requested, Guid? current, HashSet<Guid> attachedRows, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(requested))
        {
            return new DocumentResolution(null, NotFound: false, AsRow: false);
        }

        if (!TryParseId(requested, out var mediaId))
        {
            return new DocumentResolution(null, NotFound: true, AsRow: false);
        }

        var own = await _dbContext.MediaAssets
            .AsNoTracking()
            .AnyAsync(
                asset => asset.Id == mediaId && asset.Kind == MediaKinds.Document && asset.UploadedByHumanId == humanId,
                cancellationToken);
        if (mediaId == current)
        {
            return new DocumentResolution(mediaId, NotFound: false, AsRow: own || attachedRows.Contains(mediaId));
        }

        return own
            ? new DocumentResolution(mediaId, NotFound: false, AsRow: true)
            : new DocumentResolution(null, NotFound: true, AsRow: false);
    }

    /// <summary>A funnel refusal as the author result (a 409 carries the release as it is now, as the author sees it).</summary>
    private Task<ReleaseAuthorResult<ReleaseAuthorDto>> FailedAsync(
        Guid releaseId, ContentPublishResult result, CancellationToken cancellationToken) =>
        FailedAsync(releaseId, result, WriteDisposition.SavedByTheFunnel, cancellationToken);

    /// <summary>
    /// A funnel refusal as the author result; <paramref name="disposition"/> says what became of the write. A 409 re-reads
    /// the known <paramref name="releaseId"/> (null only for a create, whose conflict is rolled back and never shown), so a
    /// conflict the funnel answered without an item still carries the release as it is now.
    /// </summary>
    private async Task<ReleaseAuthorResult<ReleaseAuthorDto>> FailedAsync(
        Guid? releaseId, ContentPublishResult result, WriteDisposition disposition, CancellationToken cancellationToken)
    {
        switch (result.Outcome)
        {
            case ContentPublishOutcome.Conflict or ContentPublishOutcome.Held when disposition == WriteDisposition.RolledBack:
                // Inside the create's transaction: the item the funnel returned is about to be rolled back, so it is never
                // shown and no id is offered. A 500 without an id: nothing survived, the create may simply be retried.
                LogCreateConflictRolledBack(result.Outcome);
                return ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.ServerError);
            case ContentPublishOutcome.Conflict:
            case ContentPublishOutcome.Held:
                var current = releaseId is { } known ? await CurrentAuthorViewAsync(known, cancellationToken) : null;
                return ReleaseAuthorResult.Conflict<ReleaseAuthorDto>(current, result.Errors);
            case ContentPublishOutcome.Invalid:
                return ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.Invalid, [.. result.Errors]);
            case ContentPublishOutcome.NotFound:
                return ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.NotFound);
            default:
                // Ok without a projected item. Inside the create's transaction (RolledBack) the caller returns before the
                // commit, so the create is undone on SQL and no id is offered; outside it the funnel saved the change. A
                // 500 either way, never a 404.
                if (disposition == WriteDisposition.RolledBack)
                {
                    LogUnprojectedRolledBack(result.Outcome);
                }
                else
                {
                    LogUnprojectedSaved(result.Outcome);
                }

                return ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.ServerError);
        }
    }

    /// <summary>
    /// The display name of the release's last editor among the exercise's participant accounts: the latest revision's human,
    /// else the creator. A staff editor (no participant account) is null; never an id (Q-E5-4, XC-002).
    /// </summary>
    private async Task<ReleaseLastEditedByDto?> LastEditedByAsync(Guid itemId, string? creatorHumanId, CancellationToken cancellationToken)
    {
        var humanId = await _dbContext.ContentItemRevisions
            .AsNoTracking()
            .Where(revision => revision.ContentItemId == itemId)
            .OrderByDescending(revision => revision.Number)
            .Select(revision => revision.ActingHumanId)
            .FirstOrDefaultAsync(cancellationToken) ?? creatorHumanId;
        if (string.IsNullOrWhiteSpace(humanId))
        {
            return null;
        }

        var accountId = Guid.TryParse(humanId, out var parsed) ? parsed : Guid.Empty;
        var name = await _dbContext.Accounts
            .AsNoTracking()
            .Where(a => a.ActingHumanId == humanId
                || ((a.ActingHumanId == null || a.ActingHumanId == string.Empty) && a.Id == accountId))
            .Select(a => a.DisplayName)
            .FirstOrDefaultAsync(cancellationToken);
        return string.IsNullOrWhiteSpace(name) ? null : new ReleaseLastEditedByDto { DisplayName = name };
    }

    /// <summary>The one clock read for the draft event: native clock, then the stored instant, then the wall clock.</summary>
    private async Task<ContentEventTime> TimeAsync(Guid exerciseId, CancellationToken cancellationToken)
    {
        var facts = await _exerciseFacts.GetAsync(exerciseId, cancellationToken);
        var now = _time.GetUtcNow();
        var scenario = _clock.CurrentScenarioTime(exerciseId) ?? facts?.StoredScenarioTime ?? now;
        var timeZone = facts?.TimeZone is { } zone && !string.IsNullOrWhiteSpace(zone) ? zone : FallbackTimeZone;
        return new ContentEventTime(now, scenario, timeZone);
    }

    /// <summary>Signs the newsrooms' logos; a storage fault degrades to logo-less letterheads, never a failed read.</summary>
    private async Task<IReadOnlyDictionary<Guid, ContentMediaDto>> SignLogosAsync(
        IReadOnlyCollection<Outlet> newsrooms, CancellationToken cancellationToken)
    {
        var mediaIds = newsrooms.Select(outlet => outlet.LogoMediaId).OfType<Guid>().Distinct().ToList();
        if (_signer is null || mediaIds.Count == 0)
        {
            return new Dictionary<Guid, ContentMediaDto>();
        }

        var assets = await _dbContext.MediaAssets
            .AsNoTracking()
            .Where(asset => mediaIds.Contains(asset.Id) && asset.Kind == MediaKinds.Image)
            .ToListAsync(cancellationToken);
        if (assets.Count == 0)
        {
            return new Dictionary<Guid, ContentMediaDto>();
        }

        IReadOnlyDictionary<Guid, string> urls;
        try
        {
            urls = await _signer.GetReadUrlsAsync(assets, cancellationToken);
        }
#pragma warning disable CA1031 // A storage fault must degrade the letterhead to no logo, never fail the read.
        catch (Exception ex) when (ex is not OperationCanceledException and not ExerciseScopeViolationException)
        {
            LogLogoSigningFailed(ex);
            return new Dictionary<Guid, ContentMediaDto>();
        }
#pragma warning restore CA1031

        var byId = assets.ToDictionary(asset => asset.Id);
        var logos = new Dictionary<Guid, ContentMediaDto>();
        foreach (var outlet in newsrooms)
        {
            if (outlet.LogoMediaId is { } mediaId && byId.TryGetValue(mediaId, out var asset) && urls.TryGetValue(mediaId, out var url))
            {
                logos[outlet.Id] = new ContentMediaDto
                {
                    Id = asset.Id.ToString(),
                    Kind = asset.Kind,
                    Role = ChannelVocabulary.MediaRoleInline,
                    Url = url,
                    ContentType = asset.ContentType,
                    Width = asset.Width,
                    Height = asset.Height,
                    DurationSec = asset.DurationSec,
                    Alt = outlet.Name,
                };
            }
        }

        return logos;
    }

    [GeneratedRegex(@"<[^>]*>", RegexOptions.None, 250)]
    private static partial Regex AnyTag();

    [LoggerMessage(EventId = 1, Level = LogLevel.Warning, Message = "Press letterhead logo signing failed; serving the orgs without logos.")]
    private partial void LogLogoSigningFailed(Exception exception);

    [LoggerMessage(EventId = 2, Level = LogLevel.Error, Message = "A press release write ended {Outcome} without a projected item; the funnel saved it.")]
    private partial void LogUnprojectedSaved(ContentPublishOutcome outcome);

    [LoggerMessage(EventId = 3, Level = LogLevel.Error, Message = "Press release {ContentItemId} was committed but no longer projects as a release.")]
    private partial void LogCommittedButUnprojected(string contentItemId);

    [LoggerMessage(
        EventId = 4,
        Level = LogLevel.Error,
        Message = "A press release create ended {Outcome} without a projected item before its commit; the create was rolled back.")]
    private partial void LogUnprojectedRolledBack(ContentPublishOutcome outcome);

    [LoggerMessage(
        EventId = 5,
        Level = LogLevel.Error,
        Message = "A press release create ended {Outcome} inside its transaction; the create was rolled back and its item is not shown.")]
    private partial void LogCreateConflictRolledBack(ContentPublishOutcome outcome);

    [LoggerMessage(EventId = 6, Level = LogLevel.Error, Message = "Projecting committed press release {ContentItemId} threw.")]
    private partial void LogProjectionThrewAfterCommit(Exception exception, string contentItemId);

    /// <summary>
    /// A committed write whose release cannot be shown: logged, then a detail-free 500 (never a 404). A committed CREATE
    /// carries the new id so the client adopts it rather than filing another draft.
    /// </summary>
    private ReleaseAuthorResult<ReleaseAuthorDto> Unprojected(string contentItemId, bool committedCreate)
    {
        LogCommittedButUnprojected(contentItemId);
        return new ReleaseAuthorResult<ReleaseAuthorDto>
        {
            Outcome = ReleaseAuthorOutcome.ServerError,
            CommittedId = committedCreate ? contentItemId : null,
        };
    }

    /// <summary>What became of a write that ended without a projected item (for the log only).</summary>
    private enum WriteDisposition
    {
        /// <summary>The funnel saved it (an update or delete outside a service transaction).</summary>
        SavedByTheFunnel,

        /// <summary>Inside the create's transaction, returned before the commit: rolled back on a relational provider.</summary>
        RolledBack,
    }

    /// <summary>The composer's fields for one funnel write.</summary>
    private sealed record ReleaseFields(
        string Headline, string Dek, string BodyHtml, IReadOnlyList<ContentMediaWriteRequest> Media, JsonObject Payload);

    private sealed record ImageResolution(IReadOnlyList<ContentMediaWriteRequest>? Media, ReleaseAuthorResult<ReleaseAuthorDto>? Refusal)
    {
        public static ImageResolution Refuse(ReleaseAuthorOutcome outcome, params string[] errors) =>
            new(null, ReleaseAuthorResult.Refused<ReleaseAuthorDto>(outcome, errors));
    }

    /// <summary>The resolved attachment.</summary>
    /// <param name="MediaId">The document, or null for none.</param>
    /// <param name="NotFound">The one 404.</param>
    /// <param name="AsRow">Whether the document is also written as the funnel's <c>attachment</c> media row.</param>
    private sealed record DocumentResolution(Guid? MediaId, bool NotFound, bool AsRow);
}

/// <summary>The outcome of <see cref="ReleaseAuthorService.PrepareEditAsync"/>: the funnel write, or the refusal.</summary>
/// <param name="Write">The funnel write (its <c>version</c> is the request's), or null on a refusal.</param>
/// <param name="FirstAttach">Whether this edit attaches the release's first document (its own <c>edit</c> revision).</param>
/// <param name="Refusal">The refusal (the one 404, or a 400), or null.</param>
public sealed record ReleaseEditPreparation(ContentWriteRequest? Write, bool FirstAttach, ReleaseAuthorResult<ReleaseAuthorDto>? Refusal)
{
    /// <summary>A refusal.</summary>
    /// <param name="refusal">The refusal.</param>
    /// <returns>The preparation.</returns>
    public static ReleaseEditPreparation Refuse(ReleaseAuthorResult<ReleaseAuthorDto> refusal) => new(null, false, refusal);
}

/// <summary>A release the calling human may see (story 04's visibility rule), for stories 05 and 06.</summary>
/// <param name="Item">The release row (untracked).</param>
/// <param name="OrgPersonaId">The org it is issued as (<c>payload.orgPersonaId</c>).</param>
/// <param name="State">Its E5 state (<see cref="ReleaseAuthorService.StateOf"/>).</param>
public sealed record ResolvedRelease(ContentItem Item, Guid OrgPersonaId, string State);
