namespace Pulse.WebApi.Features.CadenceLink;

/// <summary>The switch for the Cadence connection (#529). Off unless an environment turns it on.</summary>
public sealed class CadenceLinkOptions
{
    /// <summary>The configuration section (app setting <c>CadenceLink__Enabled</c>).</summary>
    public const string SectionName = "CadenceLink";

    /// <summary>Whether keys can be made and used. Off, every key is refused, including ones made earlier.</summary>
    public bool Enabled { get; set; }
}
