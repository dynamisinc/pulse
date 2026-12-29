namespace Pulse.WebApi.Features.DirectMessages;

using System.Linq.Expressions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// THE per-conversation access check for participant DM routes (story 01): a caller may list and read only conversations
/// where one of its identities is a member. Every participant query that touches a conversation goes through here; there
/// is no second copy of the rule.
/// </summary>
/// <remarks>
/// <para>
/// <b>Two independent locks.</b> <see cref="PulseDbContext"/>'s central filter isolates exercises (COR-001); this class
/// isolates conversations inside an exercise. The membership predicate also restates the exercise, so it is never the
/// only thing between two exercises.
/// </para>
/// <para>
/// <b>Not a member reads exactly like unknown.</b> <see cref="FindMemberConversationAsync"/> answers <c>null</c> for both an
/// unknown id, another exercise's conversation, and a conversation between two other personas; the endpoint maps all three
/// to the same bare 404.
/// </para>
/// </remarks>
public sealed class DmAccess
{
    private readonly PulseDbContext _dbContext;

    /// <summary>Creates the access check over the request's persistence context.</summary>
    /// <param name="dbContext">The request's persistence context (bound to the resolved exercise scope).</param>
    public DmAccess(PulseDbContext dbContext)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        _dbContext = dbContext;
    }

    /// <summary>The membership predicate: the conversation is in the caller's exercise and one of its identities is a member.</summary>
    /// <param name="identities">The caller's resolved identities.</param>
    /// <returns>A translatable predicate.</returns>
    public static Expression<Func<DmConversation, bool>> MemberOf(DmIdentityResolution identities)
    {
        ArgumentNullException.ThrowIfNull(identities);

        var exerciseId = identities.ExerciseId;
        var personaIds = identities.PersonaIds.ToArray();
        return conversation => conversation.ExerciseId == exerciseId
            && (personaIds.Contains(conversation.PersonaLowId) || personaIds.Contains(conversation.PersonaHighId));
    }

    /// <summary>Every conversation the caller is a member of, as a query (untracked).</summary>
    /// <param name="identities">The caller's resolved identities.</param>
    /// <returns>The member conversations.</returns>
    public IQueryable<DmConversation> MemberConversations(DmIdentityResolution identities)
    {
        ArgumentNullException.ThrowIfNull(identities);

        if (identities.Outcome != DmIdentityOutcome.Resolved)
        {
            // Fail closed: a caller with no identities is a member of nothing.
            return _dbContext.DmConversations.AsNoTracking().Where(_ => false);
        }

        return _dbContext.DmConversations.AsNoTracking().Where(MemberOf(identities));
    }

    /// <summary>The conversation <paramref name="conversationId"/> when the caller is a member; otherwise <c>null</c>.</summary>
    /// <param name="conversationId">The conversation id from the route.</param>
    /// <param name="identities">The caller's resolved identities.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The conversation, or <c>null</c> (unknown, another exercise's, or not a member: indistinguishable).</returns>
    public Task<DmConversation?> FindMemberConversationAsync(
        Guid conversationId, DmIdentityResolution identities, CancellationToken cancellationToken = default) =>
        MemberConversations(identities)
            .Where(conversation => conversation.Id == conversationId)
            .FirstOrDefaultAsync(cancellationToken);

    /// <summary>The caller's own member persona in <paramref name="conversation"/>.</summary>
    /// <param name="conversation">A conversation the caller is a member of.</param>
    /// <param name="identities">The caller's resolved identities.</param>
    /// <returns>The member persona the caller acts as here.</returns>
    public static Guid SelfIn(DmConversation conversation, DmIdentityResolution identities)
    {
        ArgumentNullException.ThrowIfNull(conversation);
        ArgumentNullException.ThrowIfNull(identities);

        return identities.Holds(conversation.PersonaLowId) ? conversation.PersonaLowId : conversation.PersonaHighId;
    }

    /// <summary>The other member of <paramref name="conversation"/>.</summary>
    /// <param name="conversation">A conversation the caller is a member of.</param>
    /// <param name="identities">The caller's resolved identities.</param>
    /// <returns>The counterpart persona.</returns>
    public static Guid CounterpartIn(DmConversation conversation, DmIdentityResolution identities)
    {
        var self = SelfIn(conversation, identities);
        return self == conversation.PersonaLowId ? conversation.PersonaHighId : conversation.PersonaLowId;
    }
}
