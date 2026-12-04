namespace Pulse.WebApi.Tests.Features.Ops.Organizations;

using System.Linq;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Xunit;

/// <summary>
/// #862 F5 — the premise of the ops re-issue's fail-closed facet check, pinned on the EF model (no database): a staff facet
/// is linked to its person by the SHARED KEY. <c>StaffUser.Id</c> is both the facet's primary key and its foreign key to
/// <c>Person.Id</c>, and there is no other link column, so a person has at most one facet: the "mixed facets" case (one
/// Pulse-local, one IdP) cannot be stored. If a separate link column is ever added, this fails and the check in
/// <c>OpsOrganizationService.ReissueAdminInviteAsync</c> must be revisited to look facets up by it.
/// </summary>
public sealed class StaffFacetLinkModelTests
{
    [Fact]
    public void AStaffFacet_IsLinkedToItsPersonByItsPrimaryKey_SoAPersonHasAtMostOneFacet()
    {
        var options = new DbContextOptionsBuilder<PulseDbContext>()
            .UseSqlServer("Server=unused;Database=unused;Trusted_Connection=False;")
            .Options;
        using var context = new PulseDbContext(options, new ExerciseContext(), new OrganizationContext());
        var staffUser = context.Model.FindEntityType(typeof(StaffUser))!;

        var toPerson = staffUser.GetForeignKeys().Where(fk => fk.PrincipalEntityType.ClrType == typeof(Person)).ToList();
        toPerson.Should().ContainSingle("exactly one relationship links a facet to a person");
        toPerson[0].Properties.Select(p => p.Name).Should().Equal(["Id"], "the link is the shared key StaffUser.Id = Person.Id");
        toPerson[0].IsUnique.Should().BeTrue("one-to-one: a person has at most one facet");
        staffUser.FindPrimaryKey()!.Properties.Select(p => p.Name).Should().Equal(["Id"]);
    }
}
