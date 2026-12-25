namespace Pulse.WebApi.Features.CadenceLink;

/// <summary>
/// The settings for opening Pulse from Cadence without signing in again. Off unless an environment turns it on. It also
/// needs the Cadence connection itself (<see cref="CadenceLinkOptions"/>).
/// </summary>
public sealed class CadenceSignOnOptions
{
    /// <summary>The configuration section (app settings <c>CadenceSignOn__Enabled</c>, <c>CadenceSignOn__PublicKeys__0</c>).</summary>
    public const string SectionName = "CadenceSignOn";

    /// <summary>Whether staff can sign in from Cadence. Off, statements and unused codes are refused.</summary>
    public bool Enabled { get; set; }

    /// <summary>
    /// The public halves of the keys Cadence signs with: P-256, as PEM or as the base64 inside it. List the old and the new
    /// one while a key is being replaced. Public, but whoever can change this list can sign in as any staff member.
    /// </summary>
    public IList<string> PublicKeys { get; init; } = [];
}
