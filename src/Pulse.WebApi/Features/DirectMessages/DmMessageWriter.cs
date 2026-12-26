namespace Pulse.WebApi.Features.DirectMessages;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Social;

/// <summary>
/// THE single write path for every direct message (story 01; story 02's staff send reuses it). Sanitizes, bounds, stamps
/// scenario time from the exercise clock, assigns the per-conversation sequence, and persists the message, its
/// conversation and exactly one XC-004 <c>dm</c> event in ONE <c>SaveChanges</c>.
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
/// returns the stored message and writes nothing; the unique index is the last word under a concurrent double-submit.
/// </para>
/// <para>
/// <b>Sequence under concurrency.</b> <see cref="DmConversation.LastSequence"/> is a concurrency token and
/// <c>(ConversationId, Sequence)</c> is unique, so two concurrent sends cannot share a number: the loser's save fails, its
/// unit of work (message and telemetry) is discarded, and it retries against fresh state (up to
/// <see cref="MaxAttempts"/>).
/// </para>
/// </remarks>
public sealed class DmMessageWriter
{
    /// <summary>How many times a send is attempted against a concurrent writer before the failure surfaces.</summary>
    public const int MaxAttempts = 5;

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly ExerciseFactsReader _exerciseFacts;
    private readonly IExerciseClock? _exerciseClock;

    /// <summary>Creates the writer.</summary>
    /// <param name="dbContext">The request's persistence context.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope (COR-001).</param>
    /// <param name="exerciseFacts">Reads the exercise's stored scenario instant and time zone (the clock fallback).</param>
    /// <param name="exerciseClock">The native per-exercise scenario clock (COR-050), when the host runs one.</param>
    public DmMessageWriter(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        ExerciseFactsReader exerciseFacts,
        IExerciseClock? exerciseClock = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(exerciseFacts);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _exerciseFacts = exerciseFacts;
        _exerciseClock = exerciseClock;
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
        //    with nothing written or emitted (the always-Critical cross-exercise case).
        var resolved = await _dbContext.Personas
            .AsNoTracking()
            .Where(persona => persona.ExerciseId == exerciseId
                && (persona.Id == recipientId || persona.Id == command.SenderPersonaId))
            .Select(persona => persona.Id)
            .ToListAsync(cancellationToken);
        if (!resolved.Contains(command.SenderPersonaId))
        {
            return DmSendResult.Invalid("The sender persona is not in this exercise.");
        }

        if (!resolved.Contains(recipientId))
        {
            return DmSendResult.Invalid("The recipient persona is not in this exercise.");
        }

        // 4. One server clock read shared by the message, the conversation and the event. Scenario time is the exercise
        //    clock's (COR-053), falling back to the stored scenario instant, then the server clock; never client input.
        var now = DateTimeOffset.UtcNow;
        var facts = await _exerciseFacts.GetAsync(exerciseId, cancellationToken);
        var scenarioTime = _exerciseClock?.CurrentScenarioTime(exerciseId) ?? facts?.StoredScenarioTime ?? now;
        var (low, high) = DmConversation.OrderPair(command.SenderPersonaId, recipientId);

        for (var attempt = 1; ; attempt++)
        {
            var conversation = await _dbContext.DmConversations
                .FirstOrDefaultAsync(
                    candidate => candidate.ExerciseId == exerciseId
                        && candidate.PersonaLowId == low
                        && candidate.PersonaHighId == high,
                    cancellationToken);

            if (conversation is not null)
            {
                // Idempotent retry: the same send from the same sender is the stored row (deleted rows included, because
                // the unique index includes them).
                var existing = await _dbContext.IncludingSoftDeleted<DmMessage>()
                    .AsNoTracking()
                    .FirstOrDefaultAsync(
                        message => message.ConversationId == conversation.Id
                            && message.SenderPersonaId == command.SenderPersonaId
                            && message.ClientMessageId == command.ClientMessageId,
                        cancellationToken);
                if (existing is not null)
                {
                    return DmSendResult.Replayed(existing, recipientId);
                }
            }
            else
            {
                conversation = new DmConversation
                {
                    Id = Guid.NewGuid(),
                    ExerciseId = exerciseId,
                    PersonaLowId = low,
                    PersonaHighId = high,
                    LastSequence = 0,
                    CreatedScenarioTime = scenarioTime,
                    LastMessageWallClock = now,
                };
                _dbContext.DmConversations.Add(conversation);
            }

            var sequence = conversation.LastSequence + 1;
            conversation.LastSequence = sequence;
            conversation.LastMessageWallClock = now;

            var stored = new DmMessage
            {
                Id = Guid.NewGuid(),
                ExerciseId = exerciseId,
                ConversationId = conversation.Id,
                SenderPersonaId = command.SenderPersonaId,
                Sequence = sequence,
                Body = body,
                ClientMessageId = command.ClientMessageId,
                Origin = command.Origin,
                ActingHumanId = command.ActingHumanId,
                CreatedScenarioTime = scenarioTime,
                CreatedWallClock = now,
            };
            _dbContext.DmMessages.Add(stored);
            _dbContext.TelemetryEvents.Add(DmTelemetry.ForMessage(stored, recipientId, command.SessionId, facts?.TimeZone));

            try
            {
                // ONE SaveChanges: conversation, message and the single XC-004 event land together or not at all. The
                // write-guard validates every scoped row's ExerciseId (COR-001) and the telemetry envelope.
                await _dbContext.SaveChangesAsync(cancellationToken);
                return DmSendResult.Created(stored, recipientId);
            }
            catch (DbUpdateException) when (attempt < MaxAttempts)
            {
                // A concurrent send took this sequence, opened this pair's conversation first, or stored this very
                // clientMessageId. Discard this unit of work (message AND event) and re-run against fresh state: the
                // idempotency check above then answers the double-submit, and a sequence race takes the next number.
                _dbContext.ChangeTracker.Clear();
            }
        }
    }

    /// <summary>The length the OD-8 limit is measured in: Unicode code points (a surrogate pair is one).</summary>
    private static int CountCodePoints(string text) => text.EnumerateRunes().Count();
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
}
