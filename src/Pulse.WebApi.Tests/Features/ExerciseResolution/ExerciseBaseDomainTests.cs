namespace Pulse.WebApi.Tests.Features.ExerciseResolution;

using System;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Data.Extensions;
using Pulse.WebApi.Features.ExerciseResolution;

/// <summary>
/// #322, towards #679 (Tier-2): <c>{label}.{base domain}</c> finds the exercise stored under that bare label, nothing else
/// does, and the CORS list always gives the same answer as resolution.
/// </summary>
public class ExerciseBaseDomainTests
{
    private const string Base = "pulse.example.com";
    private static readonly Guid Flood = Guid.NewGuid();

    [Theory]
    [InlineData("flood-1a2b3c4d.pulse.example.com", true)]
    [InlineData("FLOOD-1a2b3c4d.Pulse.Example.com", true)]
    [InlineData("pulse.example.com", false)] // the base domain itself is no exercise
    [InlineData("other.pulse.example.com", false)]
    [InlineData("a.flood-1a2b3c4d.pulse.example.com", false)]
    [InlineData("flood-1a2b3c4d.a.pulse.example.com", false)]
    [InlineData("flood-1a2b3c4d.evil-pulse.example.com", false)]
    [InlineData("flood-1a2b3c4d.evilpulse.example.com", false)]
    [InlineData("flood-1a2b3c4d.pulse.example.com.evil.com", false)]
    [InlineData("flood-1a2b3c4d.example.com", false)]
    [InlineData("flood-1a2b3c4dpulse.example.com", false)]
    [InlineData(".pulse.example.com", false)]
    [InlineData("flood-1a2b3c4d.pulse.example.com.", false)]
    [InlineData("cloud.example.com", false)] // sibling products beside the base domain
    [InlineData("cadence.example.com", false)]
    public async Task OnlyOneLabelDirectlyUnderTheBaseDomain_FindsTheExercise(string host, bool found)
    {
        await using var db = await SeedAsync((Flood, "flood-1a2b3c4d", null));

        (await ResolveAsync(db, Base, host)).Should().Be(found ? Flood : null);
        if (ExerciseHostName.TryNormalize(host, out var normalized))
        {
            (await IsAllowedAsync(db, Base, normalized)).Should().Be(found, "CORS follows resolution");
        }
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("com")]
    [InlineData("https://pulse.example.com")]
    [InlineData(".pulse.example.com")]
    [InlineData("*.pulse.example.com")]
    public async Task WithNoUsableBaseDomain_ALabelIsNotAnAddress(string? baseDomain)
    {
        await using var db = await SeedAsync((Flood, "flood-1a2b3c4d", null));

        (await ResolveAsync(db, baseDomain, "flood-1a2b3c4d.pulse.example.com")).Should().BeNull();
        (await IsAllowedAsync(db, baseDomain, "flood-1a2b3c4d.pulse.example.com")).Should().BeFalse();
    }

    [Fact]
    public async Task FullStoredNames_KeepWorking_AndTheBaseDomainCanBeGivenToAnExerciseOnPurpose()
    {
        var landing = Guid.NewGuid();
        await using var db = await SeedAsync((Flood, "flood.pulse.example.com", "uat.example.com"), (landing, Base, null));

        (await ResolveAsync(db, Base, "flood.pulse.example.com")).Should().Be(Flood);
        (await ResolveAsync(db, Base, "uat.example.com")).Should().Be(Flood);
        (await ResolveAsync(db, Base, Base)).Should().Be(landing);
    }

    [Fact]
    public async Task ALabelAndAFullNameForTheSameAddress_ResolveToNeither()
    {
        await using var db = await SeedAsync(
            (Flood, "flood", null), (Guid.NewGuid(), "flood.pulse.example.com", null));

        (await ResolveAsync(db, Base, "flood.pulse.example.com")).Should().BeNull("ambiguous fails closed");
    }

    [Fact]
    public async Task ABrandedDomainIsNeverALabel()
    {
        await using var db = await SeedAsync((Flood, "x.example.org", "flood"));

        (await ResolveAsync(db, Base, "flood.pulse.example.com")).Should().BeNull();
        (await IsAllowedAsync(db, Base, "flood.pulse.example.com")).Should().BeFalse();
    }

    [Theory]
    [InlineData("full.example.com", null, "full.example.com", false)] // the unique index refuses this one, without a race
    [InlineData("x.example.org", "site.example.com", "site.example.com", true)] // another exercise's site address
    [InlineData("flood", null, "flood.pulse.example.com", true)] // the same address, stored the other way
    [InlineData("flood.pulse.example.com", null, "flood", true)]
    [InlineData("x.example.org", "flood.pulse.example.com", "flood", true)]
    [InlineData("x.example.org", "flood", "flood.pulse.example.com", false)] // a branded domain is never a label
    [InlineData("flood", null, "storm", false)]
    [InlineData("flood", null, "flood.example.org", false)]
    public async Task ANewExercise_CannotShareAnotherExercisesAddress(
        string stored, string? branded, string proposed, bool taken)
    {
        await using var services = await SeedAsync((Flood, stored, branded));
        await using var scope = services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<PulseDbContext>();

        (await db.IsAddressTakenAsync(new ExerciseBaseDomain(Base), proposed, CancellationToken.None)).Should().Be(taken);
    }

    private static Task<Guid?> ResolveAsync(ServiceProvider db, string? baseDomain, string host)
        => new HostExerciseResolver(
            db.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<HostExerciseResolver>.Instance,
            new ExerciseBaseDomain(baseDomain)).ResolveExerciseIdAsync(host, CancellationToken.None);

    private static async Task<bool> IsAllowedAsync(ServiceProvider db, string? baseDomain, string host)
    {
        using var directory = new ExerciseSiteDirectory(
            db.GetRequiredService<IServiceScopeFactory>(),
            TimeProvider.System,
            NullLogger<ExerciseSiteDirectory>.Instance,
            new ExerciseBaseDomain(baseDomain));
        return await directory.IsExerciseAddressAsync(host, CancellationToken.None);
    }

    private static async Task<ServiceProvider> SeedAsync(params (Guid Id, string Hostname, string? Branded)[] exercises)
    {
        var name = Guid.NewGuid().ToString();
        var services = new ServiceCollection()
            .AddExerciseScoping()
            .AddDbContext<PulseDbContext>(options => options.UseInMemoryDatabase(name))
            .BuildServiceProvider();
        await using var scope = services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<PulseDbContext>();
        foreach (var (id, hostname, branded) in exercises)
        {
            db.Exercises.Add(new Exercise
            {
                Id = id,
                OrganizationId = Organization.DefaultOrganizationId,
                Name = "E",
                Hostname = hostname,
                BrandedDomain = branded,
                TimeZone = "UTC",
                Status = "active",
            });
        }

        await db.SaveChangesAsync();
        return services;
    }
}
