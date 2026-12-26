namespace Pulse.WebApi.Features.DirectMessages;

using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Media;

/// <summary>
/// The participant DM reads and the read marker (story 01): the conversation list, one conversation's messages, and
/// "read up to". Every read goes through <see cref="DmAccess"/> (membership) on top of the central exercise filter.
/// Scoped, matching the <see cref="PulseDbContext"/> unit of work.
/// </summary>
/// <remarks>
/// <para>
/// <b>Order is by sequence, never by time</b> (the scenario clock can freeze or jump). The conversation list is ordered by
/// the latest message's server wall clock, which is used only to order and never projected.
/// </para>
/// <para>
/// <b>A conversation with no live message is not listed</b> (stories 10 and 11 soft-delete messages); the soft-delete
/// filter hides deleted messages from every read here.
/// </para>
/// </remarks>
public sealed partial class DmReadService
{
    /// <summary>The default page size for a conversation's messages.</summary>
    public const int DefaultPageSize = 50;

    /// <summary>The largest page size a caller may ask for.</summary>
    public const int MaxPageSize = 100;

    /// <summary>SQL Server: a duplicate key in a unique index.</summary>
    private const int DuplicateKeyErrorNumber = 2601;

    /// <summary>SQL Server: a unique constraint violation.</summary>
    private const int UniqueConstraintErrorNumber = 2627;

    private readonly PulseDbContext _dbContext;
    private readonly DmAccess _access;
    private readonly IMediaUrlSigner _mediaUrlSigner;
    private readonly ILogger<DmReadService> _logger;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The request's persistence context.</param>
    /// <param name="access">The membership check.</param>
    /// <param name="mediaUrlSigner">Signs counterpart avatar URLs.</param>
    /// <param name="logger">Diagnostics for an avatar-signing failure the list degrades around; optional.</param>
    public DmReadService(
        PulseDbContext dbContext,
        DmAccess access,
        IMediaUrlSigner mediaUrlSigner,
        ILogger<DmReadService>? logger = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(access);
        ArgumentNullException.ThrowIfNull(mediaUrlSigner);

        _dbContext = dbContext;
        _access = access;
        _mediaUrlSigner = mediaUrlSigner;
        _logger = logger ?? NullLogger<DmReadService>.Instance;
    }

    /// <summary>The caller's conversations, newest activity first.</summary>
    /// <param name="identities">The caller's resolved identities.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The participant-safe rows.</returns>
    public async Task<IReadOnlyList<ParticipantDmConversationDto>> ListConversationsAsync(
        DmIdentityResolution identities, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(identities);

        var selfIds = identities.PersonaIds.ToArray();

        // Every per-conversation part is a seek, never a scan of history (story 04 polls this list):
        //  - the caller's read marker is a LEFT JOIN on the (ConversationId, PersonaId) unique index, keyed by the caller's
        //    side of the pair (DmAccess.SelfIn, the row mark-read writes), so at most one row per conversation;
        //  - the latest LIVE message's id is a correlated scalar TOP 1 by sequence: a backward seek on the
        //    (ConversationId, Sequence) index that steps past removed rows (the soft-delete filter hides them). A scalar on
        //    purpose: projecting the whole row with FirstOrDefault makes EF number EVERY message in the exercise
        //    (ROW_NUMBER over the full table) instead;
        //  - unread is the counterpart's live messages ABOVE the marker: a range seek over the unread tail only. The marker
        //    must be a joined column, not a nested subquery: nested, SQL Server seeks the whole conversation and filters
        //    the sequence afterwards. (LastSequence minus the marker is not exact: it would count the caller's own messages
        //    and removed ones.)
        // Both message parts stay inside that index (its included columns), with no lookup per message. Then the latest
        // messages themselves by primary key, in one more round trip.
        var conversations = await (
                from conversation in _access.MemberConversations(identities)
                join state in _dbContext.DmReadStates
                    on new
                    {
                        ConversationId = conversation.Id,
                        PersonaId = selfIds.Contains(conversation.PersonaLowId)
                            ? conversation.PersonaLowId
                            : conversation.PersonaHighId,
                    }
                    equals new { state.ConversationId, state.PersonaId } into states
                from state in states.DefaultIfEmpty()
                orderby conversation.LastMessageWallClock descending, conversation.Id
                select new
                {
                    Conversation = conversation,
                    LastId = _dbContext.DmMessages
                        .Where(message => message.ConversationId == conversation.Id)
                        .OrderByDescending(message => message.Sequence)
                        .Select(message => (Guid?)message.Id)
                        .FirstOrDefault(),
                    Unread = _dbContext.DmMessages.Count(message => message.ConversationId == conversation.Id
                        && message.Sequence > (state == null ? 0L : state.LastReadSequence)
                        && !selfIds.Contains(message.SenderPersonaId)),
                })
            .AsNoTracking()
            .ToListAsync(cancellationToken);
        if (conversations.Count == 0)
        {
            return [];
        }

        var lastIds = conversations.Where(row => row.LastId is not null).Select(row => row.LastId!.Value).ToArray();
        var lastMessages = await _dbContext.DmMessages
            .AsNoTracking()
            .Where(message => lastIds.Contains(message.Id))
            .Select(message => new { message.Id, message.Body, message.CreatedScenarioTime, message.SenderPersonaId })
            .ToDictionaryAsync(message => message.Id, cancellationToken);

        var counterpartIds = conversations
            .Select(row => DmAccess.CounterpartIn(row.Conversation, identities))
            .Distinct()
            .ToArray();
        var counterparts = await _dbContext.Personas
            .AsNoTracking()
            .Where(persona => counterpartIds.Contains(persona.Id))
            .ToDictionaryAsync(persona => persona.Id, cancellationToken);
        var avatarUrls = await SignAvatarsAsync(counterparts.Values, cancellationToken);

        var rows = new List<ParticipantDmConversationDto>(conversations.Count);
        foreach (var row in conversations)
        {
            var conversation = row.Conversation;
            var last = row.LastId is { } lastId ? lastMessages.GetValueOrDefault(lastId) : null;
            // No live message (all removed): the conversation is not listed. A counterpart that no longer resolves in
            // scope is not listed either, rather than rendered with a guessed name.
            if (last is null
                || !counterparts.TryGetValue(DmAccess.CounterpartIn(conversation, identities), out var counterpart))
            {
                continue;
            }

            rows.Add(new ParticipantDmConversationDto
            {
                Id = conversation.Id.ToString(),
                Counterpart = ParticipantDmCounterpartDto.FromPersona(
                    counterpart,
                    counterpart.AvatarMediaId is { } avatarId ? avatarUrls.GetValueOrDefault(avatarId) : null),
                LastMessage = ParticipantDmLastMessageDto.From(
                    last.Body, last.CreatedScenarioTime, identities.Holds(last.SenderPersonaId)),
                UnreadCount = row.Unread,
            });
        }

        return rows;
    }

    /// <summary>One page of a conversation's messages, ordered by sequence (oldest of the page first).</summary>
    /// <param name="conversationId">The conversation id from the route.</param>
    /// <param name="before">Only messages with a lower sequence (exclusive), or <c>null</c> for the latest page.</param>
    /// <param name="limit">The page size, or <c>null</c> for <see cref="DefaultPageSize"/>.</param>
    /// <param name="identities">The caller's resolved identities.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome.</returns>
    public async Task<DmReadResult<IReadOnlyList<ParticipantDmMessageDto>>> ReadMessagesAsync(
        Guid conversationId,
        long? before,
        int? limit,
        DmIdentityResolution identities,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(identities);

        // Membership first, as MarkReadAsync does: a non-member gets the bare 404 whatever its paging values, so a 400
        // never confirms that the conversation exists.
        var conversation = await _access.FindMemberConversationAsync(conversationId, identities, cancellationToken);
        if (conversation is null)
        {
            return DmReadResult<IReadOnlyList<ParticipantDmMessageDto>>.NotFound();
        }

        if (before is < 1)
        {
            return DmReadResult<IReadOnlyList<ParticipantDmMessageDto>>.Invalid("before must be a positive sequence.");
        }

        if (limit is < 1 or > MaxPageSize)
        {
            return DmReadResult<IReadOnlyList<ParticipantDmMessageDto>>.Invalid($"limit must be between 1 and {MaxPageSize}.");
        }

        var query = _dbContext.DmMessages
            .AsNoTracking()
            .Where(message => message.ConversationId == conversation.Id);
        if (before is { } upper)
        {
            query = query.Where(message => message.Sequence < upper);
        }

        var page = await query
            .OrderByDescending(message => message.Sequence)
            .Take(limit ?? DefaultPageSize)
            .ToListAsync(cancellationToken);

        IReadOnlyList<ParticipantDmMessageDto> messages = page
            .OrderBy(message => message.Sequence)
            .Select(message => ParticipantDmMessageDto.FromMessage(message, identities))
            .ToList();
        return DmReadResult<IReadOnlyList<ParticipantDmMessageDto>>.Ok(messages);
    }

    /// <summary>
    /// Moves the caller's read marker on a conversation forward to <paramref name="upToSequence"/> (capped at the latest
    /// message; never backwards).
    /// </summary>
    /// <param name="conversationId">The conversation id from the route.</param>
    /// <param name="upToSequence">The highest sequence the caller has read.</param>
    /// <param name="identities">The caller's resolved identities.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome.</returns>
    public async Task<DmReadResult<bool>> MarkReadAsync(
        Guid conversationId, long? upToSequence, DmIdentityResolution identities, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(identities);

        var conversation = await _access.FindMemberConversationAsync(conversationId, identities, cancellationToken);
        if (conversation is null)
        {
            return DmReadResult<bool>.NotFound();
        }

        if (upToSequence is not { } requested || requested < 1)
        {
            return DmReadResult<bool>.Invalid("upToSequence must be a positive sequence.");
        }

        var target = Math.Min(requested, conversation.LastSequence);
        var self = DmAccess.SelfIn(conversation, identities);

        // Monotonic by construction. Create the row if there is none; then, once it exists, raise it with ONE conditional
        // UPDATE that only ever moves it UP (WHERE LastReadSequence < target). Concurrent mark-reads land in any order and
        // the highest wins; a lower one is a no-op, never a move backwards. The UPDATE runs whenever the row was not
        // created by THIS request, including when a concurrent request created it (lower, perhaps) a moment ago. The
        // central exercise filter applies to ExecuteUpdate too, and ExerciseId is not touched.
        var exists = await _dbContext.DmReadStates
            .AnyAsync(state => state.ConversationId == conversation.Id && state.PersonaId == self, cancellationToken);
        if (!exists)
        {
            _dbContext.DmReadStates.Add(new DmReadState
            {
                Id = Guid.NewGuid(),
                ExerciseId = conversation.ExerciseId,
                ConversationId = conversation.Id,
                PersonaId = self,
                LastReadSequence = target,
            });

            try
            {
                await _dbContext.SaveChangesAsync(cancellationToken);
                return DmReadResult<bool>.Ok(true);
            }
            catch (DbUpdateException ex)
                when (ex.InnerException is SqlException { Number: DuplicateKeyErrorNumber or UniqueConstraintErrorNumber })
            {
                // A concurrent first mark-read created the row: drop ours and raise theirs below.
                _dbContext.ChangeTracker.Clear();
            }
        }

        await _dbContext.DmReadStates
            .Where(state => state.ConversationId == conversation.Id
                && state.PersonaId == self
                && state.LastReadSequence < target)
            .ExecuteUpdateAsync(set => set.SetProperty(state => state.LastReadSequence, target), cancellationToken);
        return DmReadResult<bool>.Ok(true);
    }

    /// <summary>
    /// Signs the counterparts' avatars in one call. A signing failure degrades the list to avatar-less rows, never fails it
    /// (the same rule as <c>PersonaReadService</c>); cancellation and a scope violation are not absorbed.
    /// </summary>
    private async Task<IReadOnlyDictionary<Guid, string>> SignAvatarsAsync(
        IEnumerable<Persona> personas, CancellationToken cancellationToken)
    {
        var mediaIds = personas
            .Select(persona => persona.AvatarMediaId)
            .OfType<Guid>()
            .Distinct()
            .ToArray();
        if (mediaIds.Length == 0)
        {
            return new Dictionary<Guid, string>();
        }

        var assets = await _dbContext.MediaAssets
            .AsNoTracking()
            .Where(asset => mediaIds.Contains(asset.Id))
            .ToListAsync(cancellationToken);
        if (assets.Count == 0)
        {
            return new Dictionary<Guid, string>();
        }

        try
        {
            return await _mediaUrlSigner.GetReadUrlsAsync(assets, cancellationToken);
        }
#pragma warning disable CA1031 // A storage fault must degrade the list to avatar-less rows, never fail it.
        catch (Exception ex) when (ex is not OperationCanceledException and not ExerciseScopeViolationException)
        {
            LogAvatarSigningFailed(ex, assets.Count);
            return new Dictionary<Guid, string>();
        }
#pragma warning restore CA1031
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Warning,
        Message = "Signing {AssetCount} DM counterpart avatar(s) failed; the conversations are listed without avatarUrl.")]
    private partial void LogAvatarSigningFailed(Exception exception, int assetCount);
}

/// <summary>The outcome kind of a participant DM read.</summary>
public enum DmReadOutcome
{
    /// <summary>Served.</summary>
    Ok,

    /// <summary>Unknown, another exercise's, or not a member (404, indistinguishable).</summary>
    NotFound,

    /// <summary>Bad query or body (400).</summary>
    Invalid,
}

/// <summary>The result of a participant DM read.</summary>
/// <typeparam name="T">The payload type.</typeparam>
public sealed class DmReadResult<T>
{
    private DmReadResult(DmReadOutcome outcome, T? value, string? error)
    {
        Outcome = outcome;
        Value = value;
        Error = error;
    }

    /// <summary>Which outcome occurred.</summary>
    public DmReadOutcome Outcome { get; }

    /// <summary>The payload for <see cref="DmReadOutcome.Ok"/>.</summary>
    public T? Value { get; }

    /// <summary>The validation message for <see cref="DmReadOutcome.Invalid"/>.</summary>
    public string? Error { get; }

    /// <summary>Served.</summary>
    /// <param name="value">The payload.</param>
    /// <returns>The result.</returns>
#pragma warning disable CA1000 // A static factory on the generic result is the house result-object shape.
    public static DmReadResult<T> Ok(T value) => new(DmReadOutcome.Ok, value, null);

    /// <summary>Not found (404).</summary>
    /// <returns>The result.</returns>
    public static DmReadResult<T> NotFound() => new(DmReadOutcome.NotFound, default, null);

    /// <summary>Invalid (400).</summary>
    /// <param name="error">Why.</param>
    /// <returns>The result.</returns>
    public static DmReadResult<T> Invalid(string error) => new(DmReadOutcome.Invalid, default, error);
#pragma warning restore CA1000
}
