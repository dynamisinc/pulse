namespace Pulse.WebApi.Tests.Features.Social.PersonaCasts;

using FluentAssertions;
using Pulse.WebApi.Features.Social.PersonaAdmin;
using Pulse.WebApi.Features.Social.PersonaCasts;
using Xunit;

/// <summary>
/// How the cast seed treats a persona-create refusal for one template (#980 re-review). The org-isolation refusal is
/// never a skip: it fails the seed closed, so a scoping bug can never pass as a quiet partial seed.
/// </summary>
public sealed class PersonaCastSeedRefusalTests
{
    [Fact]
    public void TheOrgIsolationRefusal_FailsTheSeed_NeverSkips()
    {
        PersonaCastSeedService.ClassifyRefusal(PersonaCreateResult.Invalid(PersonaAdminMessages.TemplateNotFound))
            .Should().Be(PersonaCastSeedService.SeedRefusal.Fail);
    }

    [Fact]
    public void AValueRuleRefusal_IsANotCreatableSkip()
    {
        PersonaCastSeedService.ClassifyRefusal(PersonaCreateResult.Invalid("handle must be 1 to 30 letters, digits or underscores."))
            .Should().Be(PersonaCastSeedService.SeedRefusal.NotCreatable);
    }

    [Fact]
    public void AHandleConflict_IsAnAlreadyInExerciseSkip()
    {
        PersonaCastSeedService.ClassifyRefusal(new PersonaCreateResult(PersonaCreateOutcome.Conflict, Error: "taken"))
            .Should().Be(PersonaCastSeedService.SeedRefusal.AlreadyInExercise);
    }

    [Fact]
    public void AnUnresolvedScope_OrNoRefusalAtAll_FailsTheSeed()
    {
        PersonaCastSeedService.ClassifyRefusal(new PersonaCreateResult(PersonaCreateOutcome.ScopeUnresolved))
            .Should().Be(PersonaCastSeedService.SeedRefusal.Fail);
        PersonaCastSeedService.ClassifyRefusal(null).Should().Be(PersonaCastSeedService.SeedRefusal.Fail);
    }
}
