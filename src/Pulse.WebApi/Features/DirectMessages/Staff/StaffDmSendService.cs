namespace Pulse.WebApi.Features.DirectMessages.Staff;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// A controller sending a direct message AS a persona (story 02, SOC-061). It vets the chosen sender persona, then hands the
/// send to the ONE write path, <see cref="DmMessageWriter"/>, with origin <c>controller-as-persona</c> and the controller as
/// acting human (COR-018). There is no second write path. Scoped, matching the <see cref="PulseDbContext"/> unit of work.
/// </summary>
/// <remarks>
/// <para>
/// <b>Sender vetting, two untracked reads.</b> The sender must be a persona of THIS exercise (the central filter plus an
/// explicit predicate, COR-001) that is not archived. An unknown, another exercise's and an archived sender all get the
/// writer's own <see cref="DmMessageWriter.SenderNotFoundError"/> 400, byte-identical, so the refusal reveals nothing. A
/// sender a participant holds (<see cref="StaffDmHeldPersonas"/>: a live enrollment or a participant session that can
/// still be used or renewed) is refused 409 <c>participant-held-persona</c> (OD-2): staff never speak in a trainee's name
/// in a private thread. The second read is the retry check below. Both are <c>AsNoTracking</c> and open no transaction,
/// because the writer needs a clean context with no ambient transaction (see its remarks).
/// </para>
/// <para>
/// <b>Idempotent first.</b> A retry (same sender, pair and <c>clientMessageId</c> as a stored STAFF-sent message) skips the
/// archived and held checks so the writer replays it, even if the persona was archived or bound since. Only a
/// <c>controller-as-persona</c> row counts: a participant's own message under the same key never lets a controller past the
/// held refusal, nor tells them whether such a message was removed.
/// </para>
/// <para>
/// <b>Not held while paused.</b> No pause or lifecycle gate: a controller may answer as a persona while the exercise is
/// paused or frozen, as staff posts may (story 02 technical notes).
/// </para>
/// </remarks>
public sealed class StaffDmSendService
{
    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly DmMessageWriter _writer;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The request's persistence context.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope (COR-001).</param>
    /// <param name="writer">The single DM write path.</param>
    public StaffDmSendService(PulseDbContext dbContext, IExerciseContext exerciseContext, DmMessageWriter writer)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(writer);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _writer = writer;
    }

    /// <summary>Vets the sender persona and sends through <see cref="DmMessageWriter"/>.</summary>
    /// <param name="request">The body.</param>
    /// <param name="actingPersonId">The controller's person id (the staff facet id), from the session.</param>
    /// <param name="sessionId">The controller's session, for telemetry attribution.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to an HTTP status.</returns>
    public async Task<StaffDmSendResult> SendAsync(
        StaffSendDmRequest request, Guid actingPersonId, Guid sessionId, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        var scope = _exerciseContext.CurrentExerciseId;
        if (scope is not { } exerciseId || exerciseId == Guid.Empty || actingPersonId == Guid.Empty)
        {
            return StaffDmSendResult.Refused(StaffDmSendOutcome.ScopeUnresolved);
        }

        if (request.SenderPersonaId is not { } senderId || senderId == Guid.Empty)
        {
            return StaffDmSendResult.Invalid("senderPersonaId is required.");
        }

        // The sender: in THIS exercise, not archived, and held by no participant (StaffDmHeldPersonas: a live enrollment OR
        // a usable or renewable participant session carrying it). An untracked read, no transaction; the retry check below
        // is the second.
        //
        // Known race (SG-001), accepted: this check and the writer's insert are not one transaction, so a participant bound
        // to this persona in the instant between them would find one staff message already in their thread. Closing it
        // would mean holding locks across the writer's own unit of work, which it must own (see its remarks); a rebind
        // during a live staff send is an operator collision the console makes visible, not a path a trainee can drive.
        var held = StaffDmHeldPersonas.For(_dbContext, exerciseId, DateTimeOffset.UtcNow);
        var heldEnrollments = held.LiveEnrollments;
        var liveSessions = held.LiveSessions;
        var sender = await _dbContext.Personas
            .AsNoTracking()
            .Where(persona => persona.Id == senderId && persona.ExerciseId == exerciseId)
            .Select(persona => new
            {
                Archived = persona.ArchivedAt != null,
                Held = heldEnrollments.Any(enrollment => enrollment.PersonaId == persona.Id)
                    || liveSessions.Any(session => session.PersonaId == persona.Id),
            })
            .FirstOrDefaultAsync(cancellationToken);
        if (sender is null)
        {
            // Unknown or another exercise's sender: the one identical 400, ahead of everything else.
            return StaffDmSendResult.Invalid(DmMessageWriter.SenderNotFoundError);
        }

        // A retry of a send that already landed is answered by the writer's replay (or its 409 message-removed), never by
        // the archived/held checks below: the persona may have been archived or bound to a participant since the first
        // attempt, and an idempotent retry must still get the first answer. Removed rows count (the writer's replay key
        // includes them); only existence is read, never a body.
        if (!await IsRetryAsync(exerciseId, senderId, request, cancellationToken))
        {
            if (sender.Archived)
            {
                return StaffDmSendResult.Invalid(DmMessageWriter.SenderNotFoundError);
            }

            if (sender.Held)
            {
                return StaffDmSendResult.Refused(StaffDmSendOutcome.ParticipantHeldPersona);
            }
        }

        var sent = await _writer.SendAsync(
            new DmSendCommand(
                exerciseId,
                senderId,
                request.RecipientPersonaId,
                request.Body,
                request.ClientMessageId,
                TelemetryEnvelopeRules.ControllerAsPersonaOrigin,
                actingPersonId.ToString(),
                sessionId == Guid.Empty ? null : sessionId),
            cancellationToken);

        return sent.Outcome switch
        {
            DmSendOutcome.Created or DmSendOutcome.Replayed => StaffDmSendResult.Sent(sent.Message!),
            DmSendOutcome.Invalid => StaffDmSendResult.Invalid(sent.Error!),
            DmSendOutcome.Removed => StaffDmSendResult.Refused(StaffDmSendOutcome.Removed),
            _ => StaffDmSendResult.Refused(StaffDmSendOutcome.ScopeUnresolved),
        };
    }

    /// <summary>
    /// Whether a controller already stored a message as this sender under this <c>clientMessageId</c> in the pair's
    /// conversation of this exercise (origin <c>controller-as-persona</c> only; removed rows included, as in the writer's
    /// replay lookup). Untracked, no transaction.
    /// </summary>
    private async Task<bool> IsRetryAsync(
        Guid exerciseId, Guid senderId, StaffSendDmRequest request, CancellationToken cancellationToken)
    {
        if (request.RecipientPersonaId is not { } recipientId
            || recipientId == Guid.Empty
            || recipientId == senderId
            || string.IsNullOrWhiteSpace(request.ClientMessageId)
            || request.ClientMessageId.Length > DmMessage.MaxClientMessageIdLength)
        {
            return false;
        }

        var (low, high) = DmConversation.OrderPair(senderId, recipientId);
        var conversations = _dbContext.DmConversations
            .AsNoTracking()
            .Where(conversation => conversation.ExerciseId == exerciseId
                && conversation.PersonaLowId == low
                && conversation.PersonaHighId == high)
            .Select(conversation => conversation.Id);
        var clientMessageId = request.ClientMessageId;
        return await _dbContext.IncludingSoftDeleted<DmMessage>()
            .AsNoTracking()
            .AnyAsync(
                message => conversations.Contains(message.ConversationId)
                    && message.SenderPersonaId == senderId
                    && message.Origin == TelemetryEnvelopeRules.ControllerAsPersonaOrigin
                    && message.ClientMessageId == clientMessageId,
                cancellationToken);
    }
}

/// <summary>The outcome kind of <see cref="StaffDmSendService.SendAsync"/>.</summary>
public enum StaffDmSendOutcome
{
    /// <summary>Stored (or an idempotent retry of a stored message): 200 with the message.</summary>
    Sent,

    /// <summary>Validation, including an unknown/foreign/archived sender or recipient (400). Nothing written.</summary>
    Invalid,

    /// <summary>The sender is held by a participant (409 <c>participant-held-persona</c>). Nothing written.</summary>
    ParticipantHeldPersona,

    /// <summary>A retry whose key names a removed message (409 <c>message-removed</c>). Nothing written.</summary>
    Removed,

    /// <summary>No resolved scope or acting human (401). Nothing written.</summary>
    ScopeUnresolved,
}

/// <summary>The result of a staff send.</summary>
public sealed class StaffDmSendResult
{
    private StaffDmSendResult(StaffDmSendOutcome outcome, DmMessage? message, string? error)
    {
        Outcome = outcome;
        Message = message;
        Error = error;
    }

    /// <summary>Which outcome occurred.</summary>
    public StaffDmSendOutcome Outcome { get; }

    /// <summary>The stored message for <see cref="StaffDmSendOutcome.Sent"/>.</summary>
    public DmMessage? Message { get; }

    /// <summary>The validation message for <see cref="StaffDmSendOutcome.Invalid"/>.</summary>
    public string? Error { get; }

    /// <summary>A stored (or replayed) message.</summary>
    /// <param name="message">The message.</param>
    /// <returns>The result.</returns>
    public static StaffDmSendResult Sent(DmMessage message) => new(StaffDmSendOutcome.Sent, message, null);

    /// <summary>A validation failure.</summary>
    /// <param name="error">Why.</param>
    /// <returns>The result.</returns>
    public static StaffDmSendResult Invalid(string error) => new(StaffDmSendOutcome.Invalid, null, error);

    /// <summary>A refusal with no payload.</summary>
    /// <param name="outcome">The refusal kind.</param>
    /// <returns>The result.</returns>
    public static StaffDmSendResult Refused(StaffDmSendOutcome outcome) => new(outcome, null, null);
}
