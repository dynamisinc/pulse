namespace Pulse.WebApi.Features.Social.PersonaAdmin;

using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// The exercise-scoped reads the persona create and edit services share (persona-management 03). Every query runs
/// through the central exercise filter AND restates the exercise in its predicate (defense in depth, COR-001), so
/// another exercise's rows are never seen.
/// </summary>
internal static class PersonaAdminQueries
{
    /// <summary>
    /// Whether <paramref name="mediaId"/> names an IMAGE asset in <paramref name="exerciseId"/> (DP-16). Another
    /// exercise's asset, an unknown id and a video all answer <c>false</c>, so callers return one text for all three.
    /// </summary>
    /// <param name="dbContext">The scoped context.</param>
    /// <param name="exerciseId">The resolved exercise.</param>
    /// <param name="mediaId">The candidate asset id.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns><c>true</c> when the id names an in-scope image.</returns>
    public static Task<bool> IsImageInExerciseAsync(
        PulseDbContext dbContext, Guid exerciseId, Guid mediaId, CancellationToken cancellationToken) =>
        dbContext.MediaAssets
            .AsNoTracking()
            .AnyAsync(
                asset => asset.Id == mediaId && asset.ExerciseId == exerciseId && asset.Kind == MediaKinds.Image,
                cancellationToken);

    /// <summary>
    /// Whether a persona OTHER than <paramref name="exceptPersonaId"/> in <paramref name="exerciseId"/> holds
    /// <paramref name="handle"/>. The comparison runs on the server under the model-wide
    /// <c>SQL_Latin1_General_CP1_CI_AS</c> collation, so it is case-insensitive, exactly like the
    /// <c>IX_Personas_ExerciseId_Handle</c> unique index it pre-empts.
    /// </summary>
    /// <param name="dbContext">The scoped context.</param>
    /// <param name="exerciseId">The resolved exercise.</param>
    /// <param name="handle">The normalized handle (no leading <c>@</c>).</param>
    /// <param name="exceptPersonaId">The persona being edited (its own handle in another case is allowed), or <c>null</c>.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns><c>true</c> when another persona holds the handle.</returns>
    public static Task<bool> IsHandleTakenAsync(
        PulseDbContext dbContext,
        Guid exerciseId,
        string handle,
        Guid? exceptPersonaId,
        CancellationToken cancellationToken) =>
        dbContext.Personas
            .AsNoTracking()
            .AnyAsync(
                persona => persona.ExerciseId == exerciseId
                    && persona.Handle == handle
                    && (exceptPersonaId == null || persona.Id != exceptPersonaId),
                cancellationToken);

    /// <summary>
    /// Whether <paramref name="personaId"/> has been USED in <paramref name="exerciseId"/> (persona-management 03,
    /// decision 4): a <see cref="Post"/> authored by it, an <see cref="InjectItemPost"/>, a <see cref="NoisePost"/>, a
    /// <see cref="PostReaction"/>, a <see cref="Follow"/> on either side, a <see cref="ContentItem"/> byline, an
    /// <see cref="Outlet"/> pairing, an active <see cref="Enrollment"/>, a <see cref="Session"/> naming it, or another
    /// persona whose <see cref="Persona.ImitatesPersonaId"/> names it (a lookalike pair). Soft-deleted
    /// content items and outlets count (the persona was still used), read through
    /// <see cref="PulseDbContext.IncludingSoftDeleted{TEntity}"/>, which keeps the exercise scope.
    /// </summary>
    /// <param name="dbContext">The scoped context.</param>
    /// <param name="exerciseId">The resolved exercise.</param>
    /// <param name="personaId">The persona.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns><c>true</c> when any reference exists.</returns>
    public static async Task<bool> IsPersonaUsedAsync(
        PulseDbContext dbContext, Guid exerciseId, Guid personaId, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(dbContext);

        // Cheapest and likeliest first; each is an indexed-or-small existence probe that stops at the first hit.
        return await dbContext.Posts.AnyAsync(row => row.ExerciseId == exerciseId && row.AuthorPersonaId == personaId, cancellationToken)
            || await dbContext.InjectItemPosts.AnyAsync(row => row.ExerciseId == exerciseId && row.PersonaId == personaId, cancellationToken)
            || await dbContext.NoisePosts.AnyAsync(row => row.ExerciseId == exerciseId && row.PersonaId == personaId, cancellationToken)
            || await dbContext.PostReactions.AnyAsync(row => row.ExerciseId == exerciseId && row.PersonaId == personaId, cancellationToken)
            || await dbContext.Follows.AnyAsync(
                row => row.ExerciseId == exerciseId && (row.FollowerPersonaId == personaId || row.FolloweePersonaId == personaId),
                cancellationToken)
            || await dbContext.IncludingSoftDeleted<ContentItem>().AnyAsync(row => row.BylinePersonaId == personaId, cancellationToken)
            || await dbContext.IncludingSoftDeleted<Outlet>().AnyAsync(row => row.PairedPersonaId == personaId, cancellationToken)

            // Active enrollments only: a revoked row grants nothing (XC-010, ActiveEnrollmentSweepTests). A persona
            // whose only enrollment was revoked and that never posted, reacted or held a session has not been used.
            || await dbContext.Enrollments.Active().AnyAsync(row => row.ExerciseId == exerciseId && row.PersonaId == personaId, cancellationToken)

            // Session is deliberately not IExerciseScoped (a plain ExerciseId column); restate the exercise here.
            || await dbContext.Sessions.AnyAsync(row => row.ExerciseId == exerciseId && row.PersonaId == personaId, cancellationToken)

            // A lookalike pair (DF-49, story 33): another persona in this exercise names this one as the account it
            // imitates. Renaming the target would silently break the pair the exercise report shows.
            || await dbContext.Personas.AnyAsync(
                row => row.ExerciseId == exerciseId && row.Id != personaId && row.ImitatesPersonaId == personaId,
                cancellationToken);
    }

    /// <summary>The per-exercise unique handle index (migration <c>PersonaHandleUniqueIndex</c>).</summary>
    public const string HandleIndexName = "IX_Personas_ExerciseId_Handle";

    /// <summary>
    /// Whether a save failed on the per-exercise unique HANDLE index (SQL Server 2601 duplicate key / 2627 unique
    /// constraint whose message names <see cref="HandleIndexName"/>). Any other unique violation is not a handle
    /// collision, so callers let it propagate rather than answer a misleading 409.
    /// </summary>
    /// <param name="exception">The save failure.</param>
    /// <returns><c>true</c> only for a handle-index violation.</returns>
    public static bool IsHandleUniqueViolation(DbUpdateException exception) =>
        IsUniqueViolation(exception, HandleIndexName);

    /// <summary>
    /// Whether a save failed on the unique index <paramref name="indexName"/> (SQL Server 2601 duplicate key / 2627
    /// unique constraint whose message names the index). Generalized by persona-management 01 (#53) so the template
    /// library's per-organization handle index (<c>IX_PersonaTemplates_OrganizationId_Handle</c>) maps its race to the
    /// same 409. Any other unique violation answers <c>false</c>, so callers let it propagate.
    /// </summary>
    /// <param name="exception">The save failure.</param>
    /// <param name="indexName">The unique index whose violation the caller maps to a 409.</param>
    /// <returns><c>true</c> only for a violation of <paramref name="indexName"/>.</returns>
    public static bool IsUniqueViolation(DbUpdateException exception, string indexName)
    {
        ArgumentNullException.ThrowIfNull(exception);
        ArgumentException.ThrowIfNullOrEmpty(indexName);

        return exception.InnerException is SqlException { Number: 2601 or 2627 } sql
            && sql.Message.Contains(indexName, StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// Whether an ACTIVE participant-world enrollment (<c>participant</c> or <c>pio</c>) in <paramref name="exerciseId"/>
    /// names <paramref name="personaId"/> — a participant's account, which cannot be archived (#53). A revoked enrollment
    /// grants nothing and does not count. The citizen account made for a participant counts too while they post as an
    /// organization (#1099).
    /// </summary>
    /// <param name="dbContext">The scoped context.</param>
    /// <param name="exerciseId">The resolved exercise.</param>
    /// <param name="personaId">The persona.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns><c>true</c> when a participant is bound to the persona.</returns>
    public static async Task<bool> IsParticipantBoundAsync(
        PulseDbContext dbContext, Guid exerciseId, Guid personaId, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(dbContext);

        return await dbContext.Enrollments.Active().AnyAsync(
                row => row.ExerciseId == exerciseId
                    && row.PersonaId == personaId
                    && (row.Role == EnrollmentRoles.Participant || row.Role == EnrollmentRoles.Pio),
                cancellationToken)

            // #1099: a participant moved to an organization persona still owns the citizen account made in their name.
            || await dbContext.Accounts.AnyAsync(
                row => row.ExerciseId == exerciseId && row.CitizenPersonaId == personaId, cancellationToken);
    }
}
