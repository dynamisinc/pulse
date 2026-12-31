namespace Pulse.WebApi.Tests.Features.ExerciseLifecycleAdmin;

using System.Linq;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseLifecycleAdmin;
using Xunit;

/// <summary>The tables that go with a deleted exercise (#581), checked against the EF model with no database.</summary>
public sealed class ExerciseRowSetTests
{
    [Fact]
    public void EveryTableThatNamesAnExercise_IsEitherDeletedWithItOrKeptOnPurpose()
    {
        using var context = NewContext();
        var decided = ExerciseRowSet.InDeleteOrder(context.Model).Select(type => type.ClrType)
            .Concat(ExerciseRowSet.Kept)
            .Append(typeof(Exercise))
            .ToHashSet();

        context.Model.GetEntityTypes()
            .Where(type => !type.IsOwned())
            .Where(type => type.GetProperties().Any(property => property.Name.EndsWith("ExerciseId", System.StringComparison.Ordinal)))
            .Select(type => type.ClrType)
            .Should().OnlyContain(type => decided.Contains(type), "a table left out would keep a deleted exercise's rows");
    }

    [Fact]
    public void EveryTableOfAnExercise_IsEitherCopiedWithIt_OrLeftBehindOnPurpose()
    {
        using var context = NewContext();
        var owned = ExerciseRowSet.InDeleteOrder(context.Model).Select(type => type.ClrType).Concat(ExerciseRowSet.Kept).ToHashSet();

        ExerciseCopier.CopiedTypes.Intersect(ExerciseCopier.LeftBehindTypes).Should().BeEmpty();
        ExerciseCopier.CopiedTypes.Union(ExerciseCopier.LeftBehindTypes)
            .Should().BeEquivalentTo(owned, "a copy of an exercise has to take or leave each table knowingly (#76)");
    }

    [Fact]
    public void EveryTableOfAnExercise_IsEitherClearedByAReset_OrKeptOnPurpose()
    {
        using var context = NewContext();
        var owned = ExerciseRowSet.InDeleteOrder(context.Model).Select(type => type.ClrType).Concat(ExerciseRowSet.Kept).ToList();

        ExerciseResetter.ClearedTypes.Concat(ExerciseResetter.PartlyClearedTypes).Concat(ExerciseResetter.KeptTypes)
            .Should().BeEquivalentTo(owned, "a reset has to clear or keep each table knowingly, and only one of the two (#580)");
    }

    [Fact]
    public void EveryDependentGoesBeforeWhatItPointsAt()
    {
        using var context = NewContext();
        var order = ExerciseRowSet.InDeleteOrder(context.Model).ToList();

        foreach (var type in order)
        {
            foreach (var principal in type.GetForeignKeys().Select(key => key.PrincipalEntityType))
            {
                if (principal != type && order.Contains(principal))
                {
                    order.IndexOf(type).Should().BeLessThan(order.IndexOf(principal), "{0} points at {1}", type.Name, principal.Name);
                }
            }
        }
    }

    [Fact]
    public void NothingOutsideTheSet_PointsIntoIt_ExceptCredentialTokens()
    {
        using var context = NewContext();
        var set = ExerciseRowSet.InDeleteOrder(context.Model).Select(type => type.ClrType).Append(typeof(Exercise)).ToHashSet();

        context.Model.GetEntityTypes()
            .Where(type => !type.IsOwned() && !set.Contains(type.ClrType))
            .Where(type => type.GetForeignKeys().Any(key => set.Contains(key.PrincipalEntityType.ClrType)))
            .Select(type => type.ClrType)
            .Should().Equal([typeof(CredentialToken)], "another table would block the delete, or lose rows it should keep");
    }

    private static PulseDbContext NewContext() =>
        new(new DbContextOptionsBuilder<PulseDbContext>().UseSqlServer("Server=unused").Options);
}
