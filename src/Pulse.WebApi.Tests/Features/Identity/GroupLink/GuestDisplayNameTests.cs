namespace Pulse.WebApi.Tests.Features.Identity.GroupLink;

using FluentAssertions;
using Pulse.WebApi.Features.Identity.GroupLink;

/// <summary>easy-login/15: what a guest may call themselves, and when two names are the same.</summary>
public sealed class GuestDisplayNameTests
{
    [Theory]
    [InlineData("Maria Lopez", "Maria Lopez")]
    [InlineData("  Maria   Lopez  ", "Maria Lopez")]
    [InlineData("Dr. J. O\u2019Neil-Smith (EOC)", "Dr. J. O'Neil-Smith (EOC)")]
    [InlineData("Jose\u0301 Ni\u00F1o", "Jos\u00E9 Ni\u00F1o")]
    [InlineData("\uFF2D\uFF41\uFF52\uFF49\uFF41", "Maria")]
    [InlineData("\u738B\u5C0F\u660E", "\u738B\u5C0F\u660E")]
    [InlineData("\u0418\u0432\u0430\u043D \u041F\u0435\u0442\u0440\u043E\u0432", "\u0418\u0432\u0430\u043D \u041F\u0435\u0442\u0440\u043E\u0432")]
    [InlineData("\u0645\u062D\u0645\u062F \u0639\u0644\u064A", "\u0645\u062D\u0645\u062F \u0639\u0644\u064A")]
    [InlineData("\u0930\u093E\u091C \u0915\u0941\u092E\u093E\u0930", "\u0930\u093E\u091C \u0915\u0941\u092E\u093E\u0930")]
    public void ARealName_IsAccepted_AndTidied(string raw, string expected)
    {
        GuestDisplayName.TryNormalize(raw, out var name, out _).Should().BeTrue();
        name.Should().Be(expected);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public void NoName_SaysSo(string? raw) => Refused(raw, GuestDisplayName.RequiredMessage);

    [Theory]
    [InlineData("Mar\u200Bia")] // zero-width space
    [InlineData("Mar\u200Dia")] // zero-width joiner
    [InlineData("\u202EairaM")] // right-to-left override
    [InlineData("Maria\u2066x\u2069")] // bidi isolates
    [InlineData("Maria\u0007")] // control
    [InlineData("Maria\nLopez")]
    [InlineData("\uFEFFMaria")]
    [InlineData("Maria\u00AD")] // soft hyphen
    [InlineData("\u3164\u3164\u3164")] // Hangul filler draws nothing
    [InlineData("\u115F\u1160")]
    [InlineData("Maria\uFE0F")]
    [InlineData("Maria \u2714")] // a tick that could pass for a verified badge
    [InlineData("Maria \U0001F600")]
    [InlineData("<b>Maria</b>")]
    [InlineData("Maria@fema")]
    [InlineData("12345")]
    [InlineData("---")]
    [InlineData("Fulc\u043E County")] // Cyrillic o in a Latin name
    [InlineData("a\u0301\u0302\u0303\u0304\u0305")] // stacked marks
    [InlineData("Maria\uD800")]
    public void InvisibleControlOrMisleadingCharacters_AreRefused(string raw) => Refused(raw, GuestDisplayName.CharactersMessage);

    [Fact]
    public void Length_IsBounded()
    {
        Refused("M", GuestDisplayName.TooShortMessage);
        Refused(new string('m', GuestDisplayName.MaxLength + 1), GuestDisplayName.TooLongMessage);
        Refused(new string('m', GuestDisplayName.MaxRawLength + 1), GuestDisplayName.TooLongMessage);
        GuestDisplayName.TryNormalize(new string('m', GuestDisplayName.MaxLength), out _, out _).Should().BeTrue();
    }

    [Theory]
    [InlineData("Fulco E.M.", "FulcoEM")]
    [InlineData("JOS\u00C9 NINO", "Jose Ni\u00F1o")]
    [InlineData("Mary-Ann", "mary ann")]
    public void Key_TreatsLookalikesAsOneName(string first, string second) =>
        GuestDisplayName.Key(first).Should().Be(GuestDisplayName.Key(second)).And.NotBeEmpty();

    [Fact]
    public void Key_AnInitial_MakesADifferentName() =>
        GuestDisplayName.Key("Maria Lopez B").Should().NotBe(GuestDisplayName.Key("Maria Lopez"));

    private static void Refused(string? raw, string message)
    {
        GuestDisplayName.TryNormalize(raw, out var name, out var error).Should().BeFalse();
        name.Should().BeNull();
        error.Should().Be(message);
    }
}
