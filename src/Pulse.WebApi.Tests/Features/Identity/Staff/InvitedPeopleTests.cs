namespace Pulse.WebApi.Tests.Features.Identity.Staff;

using System;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Identity.Credentials;
using Xunit;

/// <summary>#1131 on real SQL: only an enabled person of the organization with no way to sign in counts as invited.</summary>
[Collection(MsSqlCollection.Name)]
public sealed class InvitedPeopleTests
{
    private readonly MsSqlContainerFixture _fixture;
    private readonly CredentialTestWorld _world;

    public InvitedPeopleTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _world = new CredentialTestWorld(fixture);
    }

    [RequiresDockerFact]
    public async Task In_IsOnlyThePeopleWithNoWayToSignInYet()
    {
        var (org, _) = await _world.SeedOrganizationAsync();
        var (otherOrg, _) = await _world.SeedOrganizationAsync();
        await _world.SeedPersonAsync(org);
        var invited = await SeedWithoutPasswordAsync(org);
        await SeedWithoutPasswordAsync(org, disabled: true);
        await SeedWithoutPasswordAsync(otherOrg);
        var outside = await SeedWithoutPasswordAsync(org, externalSubject: "dynamis|sam");
        var connected = await SeedWithoutPasswordAsync(org);
        await using (var db = _fixture.CreateContext())
        {
            db.StaffWorkAccounts.Add(new StaffWorkAccount
            {
                PersonId = connected,
                Issuer = "https://issuer.example.com",
                Subject = connected.ToString("N"),
                Email = (await db.People.SingleAsync(person => person.Id == connected)).Email!,
                LinkedAt = DateTimeOffset.UtcNow,
            });
            await db.SaveChangesAsync();
        }

        await using var read = _fixture.CreateContext();
        var ids = await InvitedPeople.In(read, org).ToListAsync();

        ids.Should().Equal([invited], "a password, a work account or an outside sign-in each means they can sign in");
        ids.Should().NotContain(outside);
    }

    private async Task<Guid> SeedWithoutPasswordAsync(Guid org, bool disabled = false, string? externalSubject = null)
    {
        var (id, _) = await _world.SeedPersonAsync(org, disabled: disabled);
        await using var db = _fixture.CreateContext();
        await db.People.Where(person => person.Id == id)
            .ExecuteUpdateAsync(set => set.SetProperty(person => person.PasswordHash, (string?)null));
        await db.StaffUsers.Where(staff => staff.Id == id)
            .ExecuteUpdateAsync(set => set.SetProperty(staff => staff.ExternalSubject, externalSubject ?? $"pulse|{id:N}"));
        return id;
    }
}
