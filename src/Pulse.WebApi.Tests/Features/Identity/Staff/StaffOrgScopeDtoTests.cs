namespace Pulse.WebApi.Tests.Features.Identity.Staff;

using System.Text.Json;
using FluentAssertions;
using Pulse.WebApi.Features.Identity.Staff;
using Xunit;

/// <summary>
/// identity-auth-roles/27 (#835) — the fixed wire shapes of <c>GET</c> / <c>POST /api/staff/org-scope</c>. Model-only (no
/// host, no SQL), so it runs on every machine.
/// </summary>
public sealed class StaffOrgScopeDtoTests
{
    [Fact]
    public void TheOrgScopeWireShapes_AreFixed()
    {
        JsonSerializer.Serialize(new StaffOrgScopeDto { IsOrgAdmin = true }).Should().Be("{\"isOrgAdmin\":true}");
        JsonSerializer.Serialize(new StaffOrgScopeErrorDto { Error = StaffAuthEndpoints.NotOrgAdminError })
            .Should().Be("{\"error\":\"not-org-admin\"}");
        StaffAuthEndpoints.OrgScopeRoute.Should().Be("/api/staff/org-scope");
    }
}
