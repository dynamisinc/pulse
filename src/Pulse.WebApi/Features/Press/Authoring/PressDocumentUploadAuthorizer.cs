namespace Pulse.WebApi.Features.Press.Authoring;

using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Media.Documents;
using Pulse.WebApi.Features.Press.Contracts;

/// <summary>
/// Press-room story 04's <see cref="IDocumentUploadAuthorizer"/> (replacing story 02's default deny): a participant may
/// upload a release PDF only when <see cref="IReleaseOrgResolver"/> says they may release as at least one org in the
/// resolved exercise. Both <c>POST /api/media/documents</c> and <c>POST /api/press/documents</c> consult it.
/// </summary>
public sealed class PressDocumentUploadAuthorizer : IDocumentUploadAuthorizer
{
    private readonly IReleaseOrgResolver _orgs;
    private readonly IExerciseContext _exerciseContext;

    /// <summary>Creates the authorizer.</summary>
    /// <param name="orgs">Who may release as which org.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope.</param>
    public PressDocumentUploadAuthorizer(IReleaseOrgResolver orgs, IExerciseContext exerciseContext)
    {
        ArgumentNullException.ThrowIfNull(orgs);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        _orgs = orgs;
        _exerciseContext = exerciseContext;
    }

    /// <inheritdoc />
    public async Task<bool> CanUploadAsync(DocumentUploadRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        // The resolver reads the AMBIENT scope; a request naming any other exercise is refused (fail closed).
        if (request.ExerciseId == Guid.Empty
            || _exerciseContext.CurrentExerciseId != request.ExerciseId
            || string.IsNullOrWhiteSpace(request.ActingHumanId))
        {
            return false;
        }

        return (await _orgs.ListOrgsAsync(request.ActingHumanId, cancellationToken)).Count > 0;
    }
}
