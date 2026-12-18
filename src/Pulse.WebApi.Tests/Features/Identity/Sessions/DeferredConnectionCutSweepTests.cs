namespace Pulse.WebApi.Tests.Features.Identity.Sessions;

using System;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using FluentAssertions;
using Xunit;

/// <summary>
/// #858 round-3 review (S-3) — pins every caller that issues a session INSIDE its own transaction. There,
/// <c>SessionIssuer.IssueAsync</c> defers the hub-connection cut of the sessions it revoked
/// (<c>SessionIssueResult.DeferredConnectionCuts</c>), and nothing cuts them unless the caller calls
/// <c>CutDeferredConnectionsAsync</c> after its commit. A future caller that opens a transaction around
/// <c>IssueAsync</c> and forgets the call would leave live connections on revoked sessions with no failing test — so
/// this source sweep fails it. Model-only (no SQL), so it runs on every machine.
/// </summary>
public sealed class DeferredConnectionCutSweepTests
{
    private static readonly Regex IssueCall = new(@"\b_sessionIssuer\.IssueAsync\(", RegexOptions.CultureInvariant);
    private static readonly Regex CutCall = new(@"\b_sessionIssuer\.CutDeferredConnectionsAsync\(", RegexOptions.CultureInvariant);
    private static readonly Regex OpensTransaction = new(@"\.BeginTransactionAsync\(", RegexOptions.CultureInvariant);

    /// <summary>Reviewed callers that open a transaction for other work but issue their session before it.</summary>
    private static readonly System.Collections.Generic.Dictionary<string, string> IssuesOutsideTheirTransaction = new(StringComparer.Ordinal)
    {
        ["JoinLoginService.cs"] = "the personal-link sign-in issues first, then records the link use in its own transaction",
        ["ParticipantLoginService.cs"] = "the password sign-in's only transaction spends a temporary password, a branch that mints NO session (identity-auth-roles/21)",
    };

    [Fact]
    public void EveryCallerThatIssuesInsideATransaction_CutsTheDeferredConnections_ForEveryIssue()
    {
        var sources = ProductionSourceFiles()
            .Select(path => (Path: path, Text: File.ReadAllText(path)))
            .Where(file => IssueCall.IsMatch(file.Text))
            .ToList();

        sources.Should().NotBeEmpty("the sweep must find the session issuers' callers, or it has rotted");

        var inTransaction = sources.Where(file => OpensTransaction.IsMatch(file.Text)).ToList();
        inTransaction.Select(file => Path.GetFileName(file.Path)).Should().Contain(
            ["OrgStaffLoginService.cs", "StaffLoginService.cs"],
            "the staff mints issue inside their person-lock transaction (#839); the sweep must see them");

        // The reviewed exceptions: callers that open a transaction for OTHER work but issue the session OUTSIDE it (so the
        // issuer cuts its own connections). Pinned, and each is re-checked: every IssueAsync precedes its first transaction.
        foreach (var exempt in inTransaction.Where(file => IssuesOutsideTheirTransaction.ContainsKey(Path.GetFileName(file.Path))))
        {
            var firstTransaction = OpensTransaction.Match(exempt.Text).Index;
            IssueCall.Matches(exempt.Text).Should().OnlyContain(
                issue => issue.Index < firstTransaction,
                "{0} is exempt only while it issues before it opens any transaction ({1})",
                Path.GetFileName(exempt.Path),
                IssuesOutsideTheirTransaction[Path.GetFileName(exempt.Path)]);
        }

        var offenders = inTransaction
            .Where(file => !IssuesOutsideTheirTransaction.ContainsKey(Path.GetFileName(file.Path)))
            .Where(file => CutCall.Matches(file.Text).Count < IssueCall.Matches(file.Text).Count)
            .Select(file => Path.GetFileName(file.Path))
            .ToList();

        offenders.Should().BeEmpty(
            "a caller that issues a session inside its own transaction must call "
            + "_sessionIssuer.CutDeferredConnectionsAsync(issued) after its commit, once per IssueAsync — otherwise the "
            + "sessions the issue revoked keep their live hub connections. Offending file(s): " + string.Join(", ", offenders));
    }

    private static string[] ProductionSourceFiles()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !File.Exists(Path.Combine(directory.FullName, "pulse.slnx")))
        {
            directory = directory.Parent;
        }

        if (directory is null)
        {
            throw new InvalidOperationException("pulse.slnx not found above the test binary; the sweep cannot find the source.");
        }

        var root = Path.Combine(directory.FullName, "src", "Pulse.WebApi");
        return Directory.EnumerateFiles(root, "*.cs", SearchOption.AllDirectories)
            .Where(path => !path.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}", StringComparison.Ordinal)
                && !path.Contains($"{Path.DirectorySeparatorChar}bin{Path.DirectorySeparatorChar}", StringComparison.Ordinal))
            .ToArray();
    }
}
