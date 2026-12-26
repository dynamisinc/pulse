namespace Pulse.WebApi.Features.DirectMessages.Staff;

using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// The staff DM reads (story 03, SOC-062): every conversation of the session's exercise, and one conversation's messages
/// with their provenance. For controllers and evaluators (the route's role gate). Scoped, matching the
/// <see cref="PulseDbContext"/> unit of work.
/// </summary>
/// <remarks>
/// <para>
/// <b>Read-only, and invisible to participants (XC-002).</b> Nothing here writes: no read marker, no telemetry, no tracked
/// entity. A participant can never learn that staff looked.
/// </para>
/// <para>
/// <b>Isolation (COR-001).</b> Every query runs through the central exercise filter AND restates the resolved exercise.
/// Nothing here bypasses a query filter: removed (soft-deleted) messages are hidden exactly as they are from participants.
/// </para>
/// <para>
/// <b>A conversation with no live message is not listed</b> (story 11's demo reset relies on it). The rule is applied in
/// SQL before paging, so such a conversation takes no page slot and never becomes a cursor.
/// </para>
/// <para>
/// <b>needsReply is derived, never stored (OD-3):</b> the latest live message is from a participant-held persona and the
/// other member is a persona no participant holds. "Held" is a live participant-world enrollment of this exercise naming
/// the persona.
/// </para>
/// </remarks>
public sealed class StaffDmReadService
{
    /// <summary>The default page size of both routes.</summary>
    public const int DefaultPageSize = 50;

    /// <summary>The largest page size a caller may ask for.</summary>
    public const int MaxPageSize = 100;

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The request's persistence context.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope (COR-001).</param>
    public StaffDmReadService(PulseDbContext dbContext, IExerciseContext exerciseContext)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
    }

    /// <summary>
    /// One page of the exercise's conversations, newest activity first, keyset-paged by (latest message wall clock, id).
    /// </summary>
    /// <param name="needsReply">Only rows whose <c>needsReply</c> equals this, or <c>null</c> for all.</param>
    /// <param name="personaId">Only conversations this persona is a member of, or <c>null</c> for all.</param>
    /// <param name="before">The cursor from a previous page's <c>nextBefore</c>, or <c>null</c> for the first page.</param>
    /// <param name="limit">The page size, or <c>null</c> for <see cref="DefaultPageSize"/>.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome.</returns>
    public async Task<StaffDmReadResult<StaffDmConversationPageDto>> ListConversationsAsync(
        bool? needsReply, Guid? personaId, string? before, int? limit, CancellationToken cancellationToken = default)
    {
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return StaffDmReadResult<StaffDmConversationPageDto>.ScopeUnresolved();
        }

        if (limit is < 1 or > MaxPageSize)
        {
            return StaffDmReadResult<StaffDmConversationPageDto>.Invalid($"limit must be between 1 and {MaxPageSize}.");
        }

        (DateTimeOffset WallClock, Guid Id)? cursor = null;
        if (before is not null)
        {
            if (!TryParseCursor(before, out var parsed))
            {
                return StaffDmReadResult<StaffDmConversationPageDto>.Invalid("before is not a valid cursor.");
            }

            cursor = parsed;
        }

        var pageSize = limit ?? DefaultPageSize;

        // "Held": a live participant-world enrollment of this exercise naming the persona (a staff enrollment never carries
        // a persona: CK_Enrollments_PersonaId_ParticipantRolesOnly).
        var held = _dbContext.Enrollments.Active().Where(enrollment => enrollment.ExerciseId == exerciseId);

        var conversations = _dbContext.DmConversations
            .AsNoTracking()
            .Where(conversation => conversation.ExerciseId == exerciseId);
        if (personaId is { } member)
        {
            conversations = conversations.Where(
                conversation => conversation.PersonaLowId == member || conversation.PersonaHighId == member);
        }

        // The latest LIVE message is a correlated scalar TOP 1 by sequence (a backward seek on the (ConversationId,
        // Sequence) index that steps past removed rows), as in the participant list; the sender likewise. Both held flags
        // and needsReply are computed in SQL, so the filter and the "no live message" rule apply BEFORE paging.
        var rows = conversations
            .Select(conversation => new
            {
                conversation.Id,
                conversation.PersonaLowId,
                conversation.PersonaHighId,
                conversation.LastMessageWallClock,
                LastId = _dbContext.DmMessages
                    .Where(message => message.ConversationId == conversation.Id)
                    .OrderByDescending(message => message.Sequence)
                    .Select(message => (Guid?)message.Id)
                    .FirstOrDefault(),
                LastSender = _dbContext.DmMessages
                    .Where(message => message.ConversationId == conversation.Id)
                    .OrderByDescending(message => message.Sequence)
                    .Select(message => (Guid?)message.SenderPersonaId)
                    .FirstOrDefault(),
                LowHeld = held.Any(enrollment => enrollment.PersonaId == conversation.PersonaLowId),
                HighHeld = held.Any(enrollment => enrollment.PersonaId == conversation.PersonaHighId),
            })
            .Where(row => row.LastId != null)
            .Select(row => new
            {
                row.Id,
                row.PersonaLowId,
                row.PersonaHighId,
                row.LastMessageWallClock,
                row.LastId,
                row.LowHeld,
                row.HighHeld,
                NeedsReply = (row.LastSender == row.PersonaLowId && row.LowHeld && !row.HighHeld)
                    || (row.LastSender == row.PersonaHighId && row.HighHeld && !row.LowHeld),
            });

        if (needsReply is { } wanted)
        {
            rows = rows.Where(row => row.NeedsReply == wanted);
        }

        if (cursor is { } after)
        {
            // Newest first, ties broken by id ascending: the next page is strictly after the cursor in that order.
            rows = rows.Where(row => row.LastMessageWallClock < after.WallClock
                || (row.LastMessageWallClock == after.WallClock && row.Id.CompareTo(after.Id) > 0));
        }

        var page = await rows
            .OrderByDescending(row => row.LastMessageWallClock)
            .ThenBy(row => row.Id)
            .Take(pageSize + 1)
            .ToListAsync(cancellationToken);

        var hasMore = page.Count > pageSize;
        if (hasMore)
        {
            page.RemoveAt(page.Count - 1);
        }

        var nextBefore = hasMore ? FormatCursor(page[^1].LastMessageWallClock, page[^1].Id) : null;
        if (page.Count == 0)
        {
            return StaffDmReadResult<StaffDmConversationPageDto>.Ok(new StaffDmConversationPageDto { Items = [], NextBefore = null });
        }

        var lastIds = page.Select(row => row.LastId!.Value).ToArray();
        var lastMessages = await _dbContext.DmMessages
            .AsNoTracking()
            .Where(message => message.ExerciseId == exerciseId && lastIds.Contains(message.Id))
            .Select(message => new
            {
                message.Id,
                message.Body,
                message.SenderPersonaId,
                message.Origin,
                message.CreatedScenarioTime,
                message.CreatedWallClock,
            })
            .ToDictionaryAsync(message => message.Id, cancellationToken);

        var personaIds = page.SelectMany(row => new[] { row.PersonaLowId, row.PersonaHighId }).Distinct().ToArray();
        var personas = await _dbContext.Personas
            .AsNoTracking()
            .Where(persona => persona.ExerciseId == exerciseId && personaIds.Contains(persona.Id))
            .ToDictionaryAsync(persona => persona.Id, cancellationToken);

        var items = new List<StaffDmConversationDto>(page.Count);
        foreach (var row in page)
        {
            // A message removed between the two reads, or a member that no longer resolves in scope, drops the row rather
            // than render it half-known. The cursor still comes from the paged SQL rows, so paging stays exact.
            if (!lastMessages.TryGetValue(row.LastId!.Value, out var last)
                || !personas.TryGetValue(row.PersonaLowId, out var low)
                || !personas.TryGetValue(row.PersonaHighId, out var high))
            {
                continue;
            }

            items.Add(new StaffDmConversationDto
            {
                Id = row.Id.ToString(),
                Personas =
                [
                    StaffDmPersonaDto.FromPersona(low, row.LowHeld),
                    StaffDmPersonaDto.FromPersona(high, row.HighHeld),
                ],
                LastMessage = new StaffDmLastMessageDto
                {
                    // The same cut as the participant preview (its factory reads only the body here).
                    Preview = ParticipantDmLastMessageDto.From(last.Body, last.CreatedScenarioTime, fromSelf: false).Preview,
                    SenderPersonaId = last.SenderPersonaId.ToString(),
                    Origin = last.Origin,
                    ScenarioTime = last.CreatedScenarioTime.ToString("O", CultureInfo.InvariantCulture),
                    WallClockTime = last.CreatedWallClock.ToString("O", CultureInfo.InvariantCulture),
                },
                NeedsReply = row.NeedsReply,
            });
        }

        return StaffDmReadResult<StaffDmConversationPageDto>.Ok(new StaffDmConversationPageDto
        {
            Items = items,
            NextBefore = nextBefore,
        });
    }

    /// <summary>
    /// One page of a conversation's live messages with provenance, ordered by sequence (oldest of the page first). Another
    /// exercise's or an unknown conversation is not found; a conversation whose messages were all removed is an empty page.
    /// </summary>
    /// <param name="conversationId">The conversation id from the route.</param>
    /// <param name="before">Only messages with a lower sequence (exclusive), or <c>null</c> for the latest page.</param>
    /// <param name="limit">The page size, or <c>null</c> for <see cref="DefaultPageSize"/>.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome.</returns>
    public async Task<StaffDmReadResult<IReadOnlyList<StaffDmMessageDto>>> ReadMessagesAsync(
        Guid conversationId, long? before, int? limit, CancellationToken cancellationToken = default)
    {
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return StaffDmReadResult<IReadOnlyList<StaffDmMessageDto>>.ScopeUnresolved();
        }

        var exists = await _dbContext.DmConversations
            .AsNoTracking()
            .AnyAsync(
                conversation => conversation.Id == conversationId && conversation.ExerciseId == exerciseId,
                cancellationToken);
        if (!exists)
        {
            return StaffDmReadResult<IReadOnlyList<StaffDmMessageDto>>.NotFound();
        }

        if (before is < 1)
        {
            return StaffDmReadResult<IReadOnlyList<StaffDmMessageDto>>.Invalid("before must be a positive sequence.");
        }

        if (limit is < 1 or > MaxPageSize)
        {
            return StaffDmReadResult<IReadOnlyList<StaffDmMessageDto>>.Invalid($"limit must be between 1 and {MaxPageSize}.");
        }

        var query = _dbContext.DmMessages
            .AsNoTracking()
            .Where(message => message.ExerciseId == exerciseId && message.ConversationId == conversationId);
        if (before is { } upper)
        {
            query = query.Where(message => message.Sequence < upper);
        }

        var page = await query
            .OrderByDescending(message => message.Sequence)
            .Take(limit ?? DefaultPageSize)
            .ToListAsync(cancellationToken);

        IReadOnlyList<StaffDmMessageDto> messages = page
            .OrderBy(message => message.Sequence)
            .Select(StaffDmMessageDto.FromMessage)
            .ToList();
        return StaffDmReadResult<IReadOnlyList<StaffDmMessageDto>>.Ok(messages);
    }

    /// <summary>The opaque list cursor: the row's wall-clock UTC ticks and id.</summary>
    /// <param name="wallClock">The row's latest-message wall clock.</param>
    /// <param name="id">The row's id.</param>
    /// <returns>The cursor.</returns>
    internal static string FormatCursor(DateTimeOffset wallClock, Guid id) =>
        string.Create(CultureInfo.InvariantCulture, $"{wallClock.UtcTicks}.{id:N}");

    /// <summary>Parses a cursor made by <see cref="FormatCursor"/>.</summary>
    /// <param name="cursor">The client's cursor.</param>
    /// <param name="parsed">The wall clock and id.</param>
    /// <returns>Whether it parsed.</returns>
    internal static bool TryParseCursor(string cursor, out (DateTimeOffset WallClock, Guid Id) parsed)
    {
        parsed = default;
        var dot = cursor.IndexOf('.', StringComparison.Ordinal);
        if (dot <= 0
            || !long.TryParse(cursor.AsSpan(0, dot), NumberStyles.None, CultureInfo.InvariantCulture, out var ticks)
            || ticks < DateTimeOffset.MinValue.UtcTicks
            || ticks > DateTimeOffset.MaxValue.UtcTicks
            || !Guid.TryParseExact(cursor.AsSpan(dot + 1), "N", out var id))
        {
            return false;
        }

        parsed = (new DateTimeOffset(ticks, TimeSpan.Zero), id);
        return true;
    }
}

/// <summary>The outcome kind of a staff DM read.</summary>
public enum StaffDmReadOutcome
{
    /// <summary>Served.</summary>
    Ok,

    /// <summary>Unknown or another exercise's conversation (404, indistinguishable).</summary>
    NotFound,

    /// <summary>A bad query value (400).</summary>
    Invalid,

    /// <summary>No resolved scope (401, fail closed; never an empty 200).</summary>
    ScopeUnresolved,
}

/// <summary>The result of a staff DM read.</summary>
/// <typeparam name="T">The payload type.</typeparam>
public sealed class StaffDmReadResult<T>
{
    private StaffDmReadResult(StaffDmReadOutcome outcome, T? value, string? error)
    {
        Outcome = outcome;
        Value = value;
        Error = error;
    }

    /// <summary>Which outcome occurred.</summary>
    public StaffDmReadOutcome Outcome { get; }

    /// <summary>The payload for <see cref="StaffDmReadOutcome.Ok"/>.</summary>
    public T? Value { get; }

    /// <summary>The validation message for <see cref="StaffDmReadOutcome.Invalid"/>.</summary>
    public string? Error { get; }

#pragma warning disable CA1000 // A static factory on the generic result is the house result-object shape.

    /// <summary>Served.</summary>
    /// <param name="value">The payload.</param>
    /// <returns>The result.</returns>
    public static StaffDmReadResult<T> Ok(T value) => new(StaffDmReadOutcome.Ok, value, null);

    /// <summary>Not found (404).</summary>
    /// <returns>The result.</returns>
    public static StaffDmReadResult<T> NotFound() => new(StaffDmReadOutcome.NotFound, default, null);

    /// <summary>Invalid (400).</summary>
    /// <param name="error">Why.</param>
    /// <returns>The result.</returns>
    public static StaffDmReadResult<T> Invalid(string error) => new(StaffDmReadOutcome.Invalid, default, error);

    /// <summary>No scope (401).</summary>
    /// <returns>The result.</returns>
    public static StaffDmReadResult<T> ScopeUnresolved() => new(StaffDmReadOutcome.ScopeUnresolved, default, null);
#pragma warning restore CA1000
}
