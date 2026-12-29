namespace Pulse.WebApi.Features.DirectMessages;

using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Social;

/// <summary>
/// THE single write path for every direct message (story 01; story 02's staff send reuses it). Sanitizes, bounds, stamps
/// scenario time from the exercise clock, assigns the per-conversation sequence, and persists the message, its
/// conversation and exactly one XC-004 <c>dm</c> event in ONE unit of work.
/// </summary>
/// <remarks>
/// <para>
/// <b>Nothing about identity or scope comes from the client.</b> The caller (an endpoint) supplies the sender persona,
/// origin and acting human from the server-resolved session; the exercise must equal the request's resolved
/// <see cref="IExerciseContext"/> scope. The recipient is the one client value, and it is resolved through the
/// exercise-scoped persona set: another exercise's persona does not resolve and the send is refused, with nothing written
/// or emitted.
/// </para>
/// <para>
/// <b>Idempotent.</b> A retry carrying the same <c>clientMessageId</c> from the same sender into the same conversation
/// returns the stored message and writes nothing; the unique index is the last word under a concurrent double-submit. If
/// that stored message has since been removed (soft-deleted), the retry is refused with
/// <see cref="DmSendOutcome.Removed"/> and its body is never replayed. The key is per sender: another member reusing the
/// same key in the same conversation sends a new message.
/// </para>
/// <para>
/// <b>Sequence under concurrency.</b> A send into an open conversation runs in ONE transaction that first increments
/// <see cref="DmConversation.LastSequence"/> in place (an atomic <c>UPDATE</c>), which holds the conversation row's lock
/// until commit. Concurrent sends into the same conversation therefore queue on that row rather than fail, and each takes
/// the next number: distinct and gap-free, with <c>(ConversationId, Sequence)</c> unique as the backstop. Only a lost race
/// is retried (up to <see cref="MaxAttempts"/>): two first sends racing to open the pair's conversation, a double-submit
/// of the same key, or a deadlock victim. Any other persistence failure surfaces at once.
/// </para>
/// <para>
/// <b>It owns its unit of work.</b> The writer opens its own transaction on the request's <see cref="PulseDbContext"/>, and
/// on a lost race it calls <c>ChangeTracker.Clear()</c>, which discards EVERYTHING tracked on that context. A caller
/// (story 02's staff send included) must therefore call <see cref="SendAsync"/> with a clean context and no ambient
/// transaction, not stage other changes on it first and expect them to survive, and save anything else separately.
/// </para>
/// </remarks>
public sealed partial class DmMessageWriter
{
    /// <summary>How many times a send is attempted against a concurrent writer before the failure surfaces.</summary>
    public const int MaxAttempts = 5;

    /// <summary>
    /// The one 400 for a recipient that cannot be messaged: unknown, in another exercise, or archived. Identical for all
    /// three, so it reveals nothing.
    /// </summary>
    public const string RecipientNotFoundError = "The recipient persona is not in this exercise.";

    /// <summary>
    /// The one 400 for a sender persona that is not in this exercise. Story 02's staff send answers an archived sender with
    /// this same text, so unknown, cross-exercise and archived senders are indistinguishable.
    /// </summary>
    public const string SenderNotFoundError = "The sender persona is not in this exercise.";

    /// <summary>SQL Server: a duplicate key in a unique index.</summary>
    private const int DuplicateKeyErrorNumber = 2601;

    /// <summary>SQL Server: a unique constraint violation.</summary>
    private const int UniqueConstraintErrorNumber = 2627;

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly ExerciseFactsReader _exerciseFacts;
    private readonly IExerciseClock? _exerciseClock;
    private readonly ILogger<DmMessageWriter> _logger;

    /// <summary>Creates the writer.</summary>
    /// <param name="dbContext">The request's persistence context.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope (COR-001).</param>
    /// <param name="exerciseFacts">Reads the exercise's stored scenario instant and time zone (the clock fallback).</param>
    /// <param name="exerciseClock">The native per-exercise scenario clock (COR-050), when the host runs one.</param>
    /// <param name="logger">Diagnostics (the scenario-time fallback warning); optional.</param>
    public DmMessageWriter(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        ExerciseFactsReader exerciseFacts,
        IExerciseClock? exerciseClock = null,
        ILogger<DmMessageWriter>? logger = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(exerciseFacts);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _exerciseFacts = exerciseFacts;
        _exerciseClock = exerciseClock;
        _logger = logger ?? NullLogger<DmMessageWriter>.Instance;
    }

    /// <summary>Validates and stores one message (or returns the stored one for an idempotent retry).</summary>
    /// <param name="command">The send, with every attribution field already resolved server-side.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to an HTTP status.</returns>
    public async Task<DmSendResult> SendAsync(DmSendCommand command, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(command);

        // 1. Scope: ONLY the request's resolved scope, and the command must agree with it (COR-001).
        var scope = _exerciseContext.CurrentExerciseId;
        if (scope is not { } exerciseId || exerciseId == Guid.Empty || command.ExerciseId != exerciseId)
        {
            return DmSendResult.ScopeUnresolved();
        }

        // 2. Validate the client values before anything touches the unit of work.
        //    clientMessageId is stored and matched VERBATIM (no trimming or case folding here). Matching therefore follows the
        //    column's SQL Server collation (SQL_Latin1_General_CP1_CI_AS): case-insensitive, and trailing spaces are ignored
        //    by '='. So "Key-1" and "key-1 " name the same send for one sender in one conversation, both in the lookup below
        //    and in the unique index. Deliberately not normalised: the database is the one definition of "the same key".
        if (string.IsNullOrWhiteSpace(command.ClientMessageId))
        {
            return DmSendResult.Invalid("clientMessageId is required.");
        }

        if (command.ClientMessageId.Length > DmMessage.MaxClientMessageIdLength)
        {
            return DmSendResult.Invalid($"clientMessageId must be at most {DmMessage.MaxClientMessageIdLength} characters.");
        }

        if (command.Body is null)
        {
            return DmSendResult.Invalid("body is required.");
        }

        // NFR-004: strip, never encode. Then bound what would be stored (OD-8), counted in code points.
        var body = PostSanitizer.Sanitize(command.Body);
        if (string.IsNullOrWhiteSpace(body))
        {
            return DmSendResult.Invalid("body is empty.");
        }

        if (CountCodePoints(body) > DmMessage.MaxBodyCodePoints)
        {
            return DmSendResult.Invalid($"body must be at most {DmMessage.MaxBodyCodePoints} characters.");
        }

        if (command.RecipientPersonaId is not { } recipientId || recipientId == Guid.Empty)
        {
            return DmSendResult.Invalid("recipientPersonaId is required.");
        }

        if (recipientId == command.SenderPersonaId)
        {
            return DmSendResult.Invalid("A persona cannot message itself.");
        }

        // 3. Both personas must resolve in THIS exercise. Another exercise's recipient does not, so the send is refused here
        //    with nothing written or emitted (the always-Critical cross-exercise case). An ARCHIVED recipient is refused
        //    with the very same answer, so the refusal reveals nothing about which of the three it was.
        var resolved = await _dbContext.Personas
            .AsNoTracking()
            .Where(persona => persona.ExerciseId == exerciseId
                && (persona.Id == recipientId || persona.Id == command.SenderPersonaId))
            .Select(persona => new { persona.Id, Archived = persona.ArchivedAt != null })
            .ToListAsync(cancellationToken);
        if (!resolved.Any(persona => persona.Id == command.SenderPersonaId))
        {
            return DmSendResult.Invalid(SenderNotFoundError);
        }

        if (!resolved.Any(persona => persona.Id == recipientId && !persona.Archived))
        {
            return DmSendResult.Invalid(RecipientNotFoundError);
        }

        // 4. One server clock read shared by the message, the conversation and the event. Scenario time is the exercise
        //    clock's (COR-053), falling back to the stored scenario instant, then the server clock; never client input.
        var now = DateTimeOffset.UtcNow;
        var facts = await _exerciseFacts.GetAsync(exerciseId, cancellationToken);
        var scenarioTime = _exerciseClock?.CurrentScenarioTime(exerciseId) ?? facts?.StoredScenarioTime;
        if (scenarioTime is null)
        {
            // The OutletService precedent: never refuse a send for want of a scenario instant, but say so, because a
            // wall-clock instant shown as scenario time is visible to participants (COR-053).
            LogScenarioTimeFallback(exerciseId);
        }

        var stamped = scenarioTime ?? now;
        var (low, high) = DmConversation.OrderPair(command.SenderPersonaId, recipientId);

        for (var attempt = 1; ; attempt++)
        {
            var conversationId = await _dbContext.DmConversations
                .AsNoTracking()
                .Where(candidate => candidate.ExerciseId == exerciseId
                    && candidate.PersonaLowId == low
                    && candidate.PersonaHighId == high)
                .Select(candidate => (Guid?)candidate.Id)
                .FirstOrDefaultAsync(cancellationToken);

            try
            {
                if (conversationId is not { } openConversationId)
                {
                    // The pair's first message: conversation (already at sequence 1), message and the single XC-004 event
                    // land in ONE SaveChanges. A racing first send loses on the pair's unique index and retries into the
                    // open-conversation path below.
                    var conversation = new DmConversation
                    {
                        Id = Guid.NewGuid(),
                        ExerciseId = exerciseId,
                        PersonaLowId = low,
                        PersonaHighId = high,
                        LastSequence = 1,
                        CreatedScenarioTime = stamped,
                        LastMessageWallClock = now,
                    };
                    _dbContext.DmConversations.Add(conversation);
                    var first = Stage(command, exerciseId, conversation.Id, 1, body, stamped, now, recipientId, facts?.TimeZone);
                    await _dbContext.SaveChangesAsync(cancellationToken);
                    return DmSendResult.Created(first, recipientId);
                }

                // An open conversation: ONE transaction is the unit of work. Taking the next number is an atomic increment
                // of the conversation row, which also holds that row's lock until commit, so concurrent sends into this
                // conversation queue on it instead of failing: no two share a number, and none is skipped.
                await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);
                var claimed = await _dbContext.DmConversations
                    .Where(candidate => candidate.ExerciseId == exerciseId && candidate.Id == openConversationId)
                    .ExecuteUpdateAsync(
                        set => set
                            .SetProperty(candidate => candidate.LastSequence, candidate => candidate.LastSequence + 1)
                            .SetProperty(candidate => candidate.LastMessageWallClock, now),
                        cancellationToken);
                if (claimed != 1)
                {
                    // Conversations are never deleted (Restrict FKs, no delete path), so this is a broken invariant.
                    throw new InvalidOperationException("The DM conversation vanished while a message was being sent to it.");
                }

                // Idempotent retry, checked UNDER the lock so a concurrent double-submit sees the first one's committed row.
                // The same send from the same sender is the stored row (deleted rows included, because the unique index
                // includes them). A removed message is never replayed: its body must not come back. Either way, roll back
                // so the claimed number is returned and the sequence stays gap-free.
                var existing = await _dbContext.IncludingSoftDeleted<DmMessage>()
                    .AsNoTracking()
                    .FirstOrDefaultAsync(
                        message => message.ConversationId == openConversationId
                            && message.SenderPersonaId == command.SenderPersonaId
                            && message.ClientMessageId == command.ClientMessageId,
                        cancellationToken);
                if (existing is not null)
                {
                    await transaction.RollbackAsync(cancellationToken);
                    return existing.DeletedAt is null
                        ? DmSendResult.Replayed(existing, recipientId)
                        : DmSendResult.Removed();
                }

                var sequence = await _dbContext.DmConversations
                    .Where(candidate => candidate.ExerciseId == exerciseId && candidate.Id == openConversationId)
                    .Select(candidate => candidate.LastSequence)
                    .SingleAsync(cancellationToken);

                // The message and the single XC-004 event in one SaveChanges inside the transaction. The write-guard
                // validates every scoped row's ExerciseId (COR-001) and the telemetry envelope.
                var stored = Stage(command, exerciseId, openConversationId, sequence, body, stamped, now, recipientId, facts?.TimeZone);
                await _dbContext.SaveChangesAsync(cancellationToken);
                await transaction.CommitAsync(cancellationToken);
                return DmSendResult.Created(stored, recipientId);
            }
            catch (Exception ex) when (attempt < MaxAttempts && IsLostRace(ex))
            {
                // A concurrent first send opened this pair's conversation first, a double-submit stored this very key, or
                // SQL Server picked this attempt as a deadlock victim. The transaction (if any) has rolled back; discard
                // the tracked message AND event and re-run against fresh state.
                _dbContext.ChangeTracker.Clear();
            }
        }
    }

    /// <summary>Adds one message and its single <c>dm</c> event to the unit of work.</summary>
    private DmMessage Stage(
        DmSendCommand command,
        Guid exerciseId,
        Guid conversationId,
        long sequence,
        string body,
        DateTimeOffset scenarioTime,
        DateTimeOffset now,
        Guid recipientId,
        string? timeZone)
    {
        var stored = new DmMessage
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            ConversationId = conversationId,
            SenderPersonaId = command.SenderPersonaId,
            Sequence = sequence,
            Body = body,
            ClientMessageId = command.ClientMessageId!,
            Origin = command.Origin,
            ActingHumanId = command.ActingHumanId,
            CreatedScenarioTime = scenarioTime,
            CreatedWallClock = now,
        };
        _dbContext.DmMessages.Add(stored);
        _dbContext.TelemetryEvents.Add(DmTelemetry.ForMessage(stored, recipientId, command.SessionId, timeZone));
        return stored;
    }

    /// <summary>The length the OD-8 limit is measured in: Unicode code points (a surrogate pair is one).</summary>
    private static int CountCodePoints(string text) => text.EnumerateRunes().Count();

    /// <summary>
    /// Whether an attempt lost a race to a concurrent send, and only then: a unique index refused a row (SQL Server
    /// 2601/2627: the pair's conversation, the sequence or the key), an optimistic-concurrency miss, or SQL Server chose
    /// this attempt as a deadlock victim (1205). Anything else surfaces at once.
    /// </summary>
    private static bool IsLostRace(Exception exception) =>
        exception is DbUpdateConcurrencyException
        || (exception is DbUpdateException
            && exception.InnerException is SqlException { Number: DuplicateKeyErrorNumber or UniqueConstraintErrorNumber })
        || SqlDeadlock.IsDeadlock(exception);

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Warning,
        Message = "Exercise {ExerciseId} has no running clock and no stored scenario time; a direct message was stamped with the server clock as its scenario time.")]
    private partial void LogScenarioTimeFallback(Guid exerciseId);
}

/// <summary>One send, with every attribution field resolved server-side by the calling endpoint.</summary>
/// <param name="ExerciseId">The server-resolved exercise; must equal the request's scope.</param>
/// <param name="SenderPersonaId">The persona the message is from (the caller's identity, never a participant body field).</param>
/// <param name="RecipientPersonaId">The other persona (the one client value), or <c>null</c> when missing.</param>
/// <param name="Body">The raw body, or <c>null</c> when missing.</param>
/// <param name="ClientMessageId">The client's idempotency key, or <c>null</c> when missing.</param>
/// <param name="Origin">Who really acted: <c>participant</c> or <c>controller-as-persona</c>.</param>
/// <param name="ActingHumanId">The human behind the send (COR-018).</param>
/// <param name="SessionId">The acting session, for telemetry attribution.</param>
public sealed record DmSendCommand(
    Guid ExerciseId,
    Guid SenderPersonaId,
    Guid? RecipientPersonaId,
    string? Body,
    string? ClientMessageId,
    string Origin,
    string ActingHumanId,
    Guid? SessionId);

/// <summary>The outcome kind of <see cref="DmMessageWriter.SendAsync"/>.</summary>
public enum DmSendOutcome
{
    /// <summary>A new message was stored with exactly one telemetry event.</summary>
    Created,

    /// <summary>An idempotent retry: the stored message is returned and nothing was written.</summary>
    Replayed,

    /// <summary>The request failed validation, including a recipient outside this exercise (400). Nothing was written.</summary>
    Invalid,

    /// <summary>No exercise scope, or a command that disagrees with it (401). Nothing was written.</summary>
    ScopeUnresolved,

    /// <summary>
    /// A retry whose key names a message that has since been removed (409 <c>message-removed</c>). Nothing was written and
    /// the removed body is not returned.
    /// </summary>
    Removed,
}

/// <summary>The result of a send.</summary>
public sealed class DmSendResult
{
    private DmSendResult(DmSendOutcome outcome, DmMessage? message, Guid? recipientPersonaId, string? error)
    {
        Outcome = outcome;
        Message = message;
        RecipientPersonaId = recipientPersonaId;
        Error = error;
    }

    /// <summary>Which outcome occurred.</summary>
    public DmSendOutcome Outcome { get; }

    /// <summary>The stored message for <see cref="DmSendOutcome.Created"/> and <see cref="DmSendOutcome.Replayed"/>.</summary>
    public DmMessage? Message { get; }

    /// <summary>The recipient, for <see cref="DmSendOutcome.Created"/> and <see cref="DmSendOutcome.Replayed"/>.</summary>
    public Guid? RecipientPersonaId { get; }

    /// <summary>The validation message for <see cref="DmSendOutcome.Invalid"/>.</summary>
    public string? Error { get; }

    /// <summary>A newly stored message.</summary>
    /// <param name="message">The message.</param>
    /// <param name="recipientPersonaId">The recipient.</param>
    /// <returns>The result.</returns>
    public static DmSendResult Created(DmMessage message, Guid recipientPersonaId) =>
        new(DmSendOutcome.Created, message, recipientPersonaId, null);

    /// <summary>An idempotent retry.</summary>
    /// <param name="message">The previously stored message.</param>
    /// <param name="recipientPersonaId">The recipient.</param>
    /// <returns>The result.</returns>
    public static DmSendResult Replayed(DmMessage message, Guid recipientPersonaId) =>
        new(DmSendOutcome.Replayed, message, recipientPersonaId, null);

    /// <summary>A validation failure.</summary>
    /// <param name="error">Why.</param>
    /// <returns>The result.</returns>
    public static DmSendResult Invalid(string error) => new(DmSendOutcome.Invalid, null, null, error);

    /// <summary>No scope.</summary>
    /// <returns>The result.</returns>
    public static DmSendResult ScopeUnresolved() => new(DmSendOutcome.ScopeUnresolved, null, null, null);

    /// <summary>A retry of a removed message.</summary>
    /// <returns>The result.</returns>
    public static DmSendResult Removed() => new(DmSendOutcome.Removed, null, null, null);
}
