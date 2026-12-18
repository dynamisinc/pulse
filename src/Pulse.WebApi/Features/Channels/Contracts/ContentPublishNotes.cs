namespace Pulse.WebApi.Features.Channels.Contracts;

/// <summary>
/// Staff-facing notes an observer adds while the funnel runs a change (weather story 04, cold-review M-2): the funnel
/// appends them to that change's <c>sideEffectWarnings</c>, so a lifecycle step that could not be completed is reported
/// on the result of the call that caused it, never only in a log. Scoped (one per request, shared by the funnel and the
/// observers it resolves); empty unless an observer adds to it, so every other kind's results are unchanged.
/// </summary>
/// <remarks>Notes are staff-only text (they may name ids); a participant surface never sees a funnel result.</remarks>
public sealed class ContentPublishNotes
{
    private readonly List<string> _notes = [];
    private readonly Lock _lock = new();

    /// <summary>Adds a note to the current change's result.</summary>
    /// <param name="note">A readable, staff-facing sentence.</param>
    public void Add(string note)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(note);
        lock (_lock)
        {
            _notes.Add(note);
        }
    }

    /// <summary>Takes every note added so far, leaving none.</summary>
    /// <returns>The notes, in the order they were added.</returns>
    public IReadOnlyList<string> Drain()
    {
        lock (_lock)
        {
            var taken = _notes.ToList();
            _notes.Clear();
            return taken;
        }
    }
}
