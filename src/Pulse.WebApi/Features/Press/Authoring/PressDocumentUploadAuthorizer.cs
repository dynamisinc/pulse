namespace Pulse.WebApi.Features.Press.Authoring;

using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Enablement;
using Pulse.WebApi.Features.Media.Documents;
using Pulse.WebApi.Features.Press.Contracts;

/// <summary>
/// Press-room story 04's <see cref="IDocumentUploadAuthorizer"/> (replacing story 02's default deny): a participant may
/// upload a release PDF only when <see cref="IReleaseOrgResolver"/> says they may release as at least one org in the
/// resolved exercise. Both <c>POST /api/media/documents</c> and <c>POST /api/press/documents</c> consult it. The media
/// route is not behind the press channel switch, so the gate checks it itself, FIRST: in a press-disabled exercise nobody
/// may upload a release PDF, and no org newsroom is provisioned by the check.
/// </summary>
public sealed class PressDocumentUploadAuthorizer : IDocumentUploadAuthorizer
{
    private readonly IReleaseOrgResolver _orgs;
    private readonly IExerciseContext _exerciseContext;
    private readonly IChannelEnablement _channels;

    /// <summary>Creates the authorizer.</summary>
    /// <param name="orgs">Who may release as which org.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope.</param>
    /// <param name="channels">The per-exercise channel switch.</param>
    public PressDocumentUploadAuthorizer(IReleaseOrgResolver orgs, IExerciseContext exerciseContext, IChannelEnablement channels)
    {
        ArgumentNullException.ThrowIfNull(orgs);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(channels);
        _orgs = orgs;
        _exerciseContext = exerciseContext;
        _channels = channels;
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

        // Before the org read: ListOrgsAsync may provision a newsroom, which must never happen with press switched off.
        if (!await _channels.IsEnabledAsync(ChannelVocabulary.Press, cancellationToken))
        {
            return false;
        }

        return (await _orgs.ListOrgsAsync(request.ActingHumanId, cancellationToken)).Count > 0;
    }
}
