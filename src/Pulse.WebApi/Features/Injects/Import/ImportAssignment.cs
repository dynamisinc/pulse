namespace Pulse.WebApi.Features.Injects.Import;

using System.Collections.Generic;

/// <summary>
/// Who imported items go to (#1112). The file's <c>Responsible Controller</c> decides when it names one staff member of the
/// exercise; the importer's choice covers the other NEW items. An existing item keeps whoever it has.
/// </summary>
/// <param name="NewItemsTo">Who a new item goes to when the file names nobody, or <c>null</c> to leave it unassigned.</param>
/// <param name="Names">The display names of the exercise's staff, for the report.</param>
public sealed record ImportAssignment(Guid? NewItemsTo, IReadOnlyDictionary<Guid, string> Names)
{
    /// <summary>The display name for <paramref name="assigneeId"/>, or <c>null</c> when nobody (or nobody known) is assigned.</summary>
    /// <param name="assigneeId">The staff id.</param>
    /// <returns>The name.</returns>
    public string? NameOf(Guid? assigneeId) =>
        assigneeId is { } id && Names.TryGetValue(id, out var name) ? name : null;
}
