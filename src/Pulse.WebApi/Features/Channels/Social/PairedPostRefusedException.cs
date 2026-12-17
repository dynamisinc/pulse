namespace Pulse.WebApi.Features.Channels.Social;

/// <summary>
/// Thrown by <see cref="PairedSocialPoster"/> when the paired post was REFUSED (channels-foundation story 18): the supplied
/// text is over 280 code points, the item is not published, or the post funnel refused the write. The publish funnel
/// catches it like any side-effect fault (one warning log line carrying this message, the publish still succeeds, and the
/// result reports <c>ContentPublishService.PairedPostFailedMessage</c>), so a refusal never blocks or fails a publish.
/// The message is a readable reason and never carries post text, a secret or a staff identity.
/// </summary>
public sealed class PairedPostRefusedException : Exception
{
    /// <summary>Creates the exception with a default message.</summary>
    public PairedPostRefusedException()
        : base("The paired Social post was refused.")
    {
    }

    /// <summary>Creates the exception with a readable reason.</summary>
    /// <param name="message">The reason.</param>
    public PairedPostRefusedException(string message)
        : base(message)
    {
    }

    /// <summary>Creates the exception with a readable reason and the inner exception.</summary>
    /// <param name="message">The reason.</param>
    /// <param name="innerException">The inner exception.</param>
    public PairedPostRefusedException(string message, Exception innerException)
        : base(message, innerException)
    {
    }
}
