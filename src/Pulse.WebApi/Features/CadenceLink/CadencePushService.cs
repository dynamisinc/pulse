namespace Pulse.WebApi.Features.CadenceLink;

using System.Collections.Generic;
using System.Linq;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Injects;
using Pulse.WebApi.Features.Injects.Import;

/// <summary>
/// Puts Cadence's injects on the run sheet and fires them (#529). Both go through the paths the spreadsheet import and the
/// console already use, so the persona, length and freeze rules are the same.
/// </summary>
public sealed class CadencePushService
{
    /// <summary>What marks a run sheet item as Cadence's. An Inject # from a spreadsheet never starts with it.</summary>
    public const string ExternalRefPrefix = "cadence:";

    /// <summary>The refusal when a Pulse controller skipped the item.</summary>
    public const string SkippedMessage = "A Pulse controller skipped this item. Unskip it in Pulse, then try again.";

    private static readonly string[] Headers =
    [
        MselImportPlanner.InjectNumberHeader, MselImportPlanner.TitleHeader, MselImportPlanner.DescriptionHeader,
        MselImportPlanner.SourceHeader, MselImportPlanner.DeliveryMethodHeader, MselImportPlanner.NotesHeader,
        MselImportPlanner.ResponsibleControllerHeader,
    ];

    private static readonly string[] HeadersWithReserve = [.. Headers, MselImportPlanner.ReserveHeader];

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly InjectImportService _import;
    private readonly InjectQueueService _queue;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The exercise-scoped persistence context.</param>
    /// <param name="exerciseContext">The server-authoritative exercise scope.</param>
    /// <param name="import">The run sheet import.</param>
    /// <param name="queue">The run sheet.</param>
    public CadencePushService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        InjectImportService import,
        InjectQueueService queue)
    {
        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _import = import;
        _queue = queue;
    }

    /// <summary>Adds the injects to the run sheet, or updates the ones already there. Sending again changes nothing.</summary>
    /// <param name="injects">The injects.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>What happened to each, a readable refusal, or a 409 when the run sheet kept changing.</returns>
    public async Task<InjectResult<CadencePushResultDto>> PushAsync(
        IReadOnlyList<CadenceInjectRequest?>? injects,
        CancellationToken cancellationToken = default)
    {
        if (injects is null || injects.Count == 0)
        {
            return InjectResult.Invalid<CadencePushResultDto>("Send at least one inject.");
        }

        if (injects.Count > MselLimits.MaxDataRows)
        {
            return InjectResult.Invalid<CadencePushResultDto>($"Send at most {MselLimits.MaxDataRows} injects at a time.");
        }

        if (injects.Any(inject => inject is null || inject.InjectId == Guid.Empty))
        {
            return InjectResult.Invalid<CadencePushResultDto>("Every inject needs an injectId.");
        }

        var rows = injects.Select((inject, index) => ToRow(inject!, index)).ToList();
        var minutes = injects.Select((inject, index) => (index, inject!.PlannedMinute))
            .ToDictionary(pair => pair.index, pair => pair.PlannedMinute);

        // PDF-13: an older Cadence does not send Reserve, and then no item moves.
        var headers = injects.Any(inject => inject!.IsReserve is not null) ? HeadersWithReserve : Headers;
        var result = await _import.ImportSentRowsAsync(new MselTable(headers, rows), minutes, cancellationToken);
        if (result.Value is not { } report)
        {
            return result.Outcome switch
            {
                InjectOutcome.Invalid => InjectResult.Invalid<CadencePushResultDto>(result.Message!),
                InjectOutcome.Conflict => InjectResult.Conflict<CadencePushResultDto>(result.Message!, null),
                _ => InjectResult.ScopeUnresolved<CadencePushResultDto>(),
            };
        }

        return InjectResult.Ok(new CadencePushResultDto
        {
            Injects = report.Rows
                .Select(row => new CadencePushedInjectDto
                {
                    InjectId = injects[row.RowNumber]!.InjectId,
                    Result = row.Status,
                    Message = row.Message,
                })
                .ToList(),
        });
    }

    /// <summary>
    /// Fires one inject, sending its latest wording first. Safe to repeat: an inject that has fired reports that it has and
    /// is not posted again.
    /// </summary>
    /// <param name="inject">The inject.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Where the item has got to, or why it was refused.</returns>
    public async Task<CadenceFireOutcome> FireAsync(CadenceInjectRequest inject, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(inject);

        // Before sending it again: what has already been published stays so, even if its persona has been archived since.
        if (await FindAsync(inject.InjectId, cancellationToken) is { } existing && Settled(existing) is { } already)
        {
            return already;
        }

        var pushed = await PushAsync([inject], cancellationToken);
        if (pushed.Value is not { } sent)
        {
            return pushed.Outcome switch
            {
                InjectOutcome.Invalid => CadenceFireOutcome.Refused(CadenceFireRefusals.Invalid, pushed.Message!),
                InjectOutcome.Conflict => CadenceFireOutcome.Refused(CadenceFireRefusals.Busy, pushed.Message!),
                _ => CadenceFireOutcome.Unauthenticated,
            };
        }

        if (sent.Injects[0] is { Result: InjectImportRowStatuses.Failed } failed)
        {
            return CadenceFireOutcome.Refused(CadenceFireRefusals.Invalid, failed.Message!);
        }

        var item = await FindAsync(inject.InjectId, cancellationToken);
        if (item is null)
        {
            // Deleted in the console in the moment since it was sent. The next try puts it back.
            return CadenceFireOutcome.Refused(CadenceFireRefusals.Busy, InjectQueueService.ImportConflictMessage);
        }

        if (Settled(item) is { } settled)
        {
            return settled;
        }

        var fired = item.Status == InjectStatuses.Failed
            ? await _queue.RetryAsync(item.Id, cancellationToken)
            : await _queue.FireAsync(item.Id, cancellationToken);
        if (fired.Value is { } now)
        {
            return CadenceFireOutcome.At(now.Status, now.Error);
        }

        // Refused. Another request may have fired it first, which is what Cadence asked for.
        var current = await FindAsync(inject.InjectId, cancellationToken);
        return (current is null ? null : Settled(current))
            ?? CadenceFireOutcome.Refused(
                fired.Message switch
                {
                    InjectQueueService.FrozenMessage => CadenceFireRefusals.Frozen,
                    InjectQueueService.EndedMessage => CadenceFireRefusals.Ended,
                    _ => CadenceFireRefusals.Busy,
                },
                fired.Message ?? InjectQueueService.ImportConflictMessage);
    }

    /// <summary>The run sheet reference for a Cadence inject.</summary>
    /// <param name="injectId">Cadence's id.</param>
    /// <returns>The reference.</returns>
    public static string ExternalRefFor(Guid injectId) => ExternalRefPrefix + injectId.ToString("D");

    /// <summary>
    /// A run sheet reference as a person may read it: <c>null</c> for a blank one, and for Cadence's, which is an internal id
    /// and not an Inject #.
    /// </summary>
    /// <param name="externalRef">The stored reference.</param>
    /// <returns>The Inject #, or <c>null</c>.</returns>
    public static string? InjectNumberOf(string? externalRef) =>
        string.IsNullOrWhiteSpace(externalRef) || externalRef.StartsWith(ExternalRefPrefix, StringComparison.Ordinal)
            ? null
            : externalRef;

    private static MselRow ToRow(CadenceInjectRequest inject, int index) => new(
        index,
        [
            ExternalRefFor(inject.InjectId), inject.Title ?? string.Empty, inject.Text ?? string.Empty,
            inject.Source ?? string.Empty, "Social Media", inject.Notes ?? string.Empty,
            inject.ResponsibleController ?? string.Empty, inject.IsReserve is true ? "Yes" : string.Empty,
        ]);

    private static CadenceFireOutcome? Settled(ItemFacts item) => item.Status switch
    {
        InjectStatuses.Fired or InjectStatuses.Firing => CadenceFireOutcome.At(item.Status, null),
        InjectStatuses.Skipped => CadenceFireOutcome.Refused(CadenceFireRefusals.Skipped, SkippedMessage),
        _ => null,
    };

    private async Task<ItemFacts?> FindAsync(Guid injectId, CancellationToken cancellationToken)
    {
        var exerciseId = _exerciseContext.CurrentExerciseId;
        var externalRef = ExternalRefFor(injectId);
        return await _dbContext.InjectItems
            .AsNoTracking()
            .Where(item => item.ExerciseId == exerciseId && item.ExternalRef == externalRef && item.DeletedAt == null)
            .Select(item => new ItemFacts(item.Id, item.Status))
            .SingleOrDefaultAsync(cancellationToken);
    }

    private sealed record ItemFacts(Guid Id, string Status);
}

/// <summary>The outcome of a fire: a status, a refusal with its code, or neither when nobody is signed in.</summary>
/// <param name="Result">Where the item has got to.</param>
/// <param name="RefusalCode">One of <see cref="CadenceFireRefusals"/>.</param>
/// <param name="RefusalMessage">The readable reason.</param>
public sealed record CadenceFireOutcome(CadenceFireResultDto? Result, string? RefusalCode, string? RefusalMessage)
{
    /// <summary>Nobody is signed in.</summary>
    public static readonly CadenceFireOutcome Unauthenticated = new(null, null, null);

    /// <summary>The item reached a status.</summary>
    /// <param name="status">The run sheet status.</param>
    /// <param name="message">Why it failed, if it did.</param>
    /// <returns>The outcome.</returns>
    public static CadenceFireOutcome At(string status, string? message) =>
        new(new CadenceFireResultDto { Status = status, Message = message }, null, null);

    /// <summary>Pulse would not fire it.</summary>
    /// <param name="code">One of <see cref="CadenceFireRefusals"/>.</param>
    /// <param name="message">The readable reason.</param>
    /// <returns>The outcome.</returns>
    public static CadenceFireOutcome Refused(string code, string message) => new(null, code, message);
}
