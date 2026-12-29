namespace Pulse.WebApi.Tests.Features.Portal.Seed;

using System;
using System.Linq;
using System.Text.RegularExpressions;
using FluentAssertions;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.News;
using Pulse.WebApi.Features.Portal.Seed;
using Xunit;

/// <summary>
/// The evergreen starter pack's content rules (exercise-portal story 21, AC "Neutral and fictional"; plain
/// <see cref="FactAttribute"/>s, no Docker): the embedded <c>filler-pack.v1.json</c> loads, holds 12-15 uniquely keyed
/// articles under <c>pulse-filler-v1</c>, carries no absolute URL, real-world domain, link, "filler" wording or crisis
/// vocabulary, keeps the town token to bodies and to phrasings that read naturally with the neutral fallback, and is
/// markup the <c>article-rich</c> profile keeps as written (NFR-004).
/// </summary>
/// <remarks>
/// The scan is the automatable half of the AC's review checklist. The other half (fictional people, businesses and
/// places; no trademarks; ordinary local-news tone) was reviewed by hand when v1 was written: every person and business
/// name is invented, places are generic ("the walking trail", "the recreation center"), and the only place name a body
/// can carry is the exercise's own configured city.
/// </remarks>
public sealed partial class FillerPackTests
{
    private static readonly string[] CrisisWords =
    [
        "emergency", "evacuat", "flood", "storm", "fire", "shelter", "warning", "alert", "injur", "dead", "death", "killed",
        "crash", "police", "hazard", "outage", "disaster", "crisis", "threat", "explosi", "spill", "contamina", "boil water",
        "tornado", "hurricane", "earthquake", "missing", "suspect", "arrest", "shooting", "victim",
    ];

    private static readonly string[] SeasonWords =
    [
        "winter", "spring", "summer", "autumn", "snow", "holiday", "christmas", "thanksgiving", "new year", "seasonal",
        "off-season", "mittens", "cocoa", "heat wave",
    ];

    [Fact]
    public void ThePack_Loads_With12To15UniquelyKeyedArticles_UnderTheVersionedSource()
    {
        var pack = FillerPack.Current;

        pack.Version.Should().Be(1);
        pack.ExternalSource.Should().Be("pulse-filler-v1");
        pack.Items.Count.Should().BeInRange(12, 15, "the story's 12-15 articles");
        pack.Items.Select(i => i.Ref).Should().OnlyHaveUniqueItems("each ExternalRef is the idempotency key");
        pack.Items.Should().OnlyContain(i => Regex.IsMatch(i.Ref, "^[a-z0-9]+(-[a-z0-9]+)*$"), "refs are stable slugs");
        pack.Items.Count.Should().BeGreaterThan(FillerSeedService.PublishNowCount, "some articles are left to schedule");
    }

    [Fact]
    public void ThePack_FitsTheFunnelsFieldLimits()
    {
        foreach (var item in FillerPack.Current.Items)
        {
            item.Headline.Length.Should().BeLessThanOrEqualTo(300, item.Ref);
            (item.Dek?.Length ?? 0).Should().BeLessThanOrEqualTo(600, item.Ref);
            (item.Kicker?.Length ?? 0).Should().BeLessThanOrEqualTo(80, item.Ref);
            (item.Category?.Length ?? 0).Should().BeLessThanOrEqualTo(80, item.Ref);
            (item.BylineName?.Length ?? 0).Should().BeLessThanOrEqualTo(160, item.Ref);
            item.Ref.Length.Should().BeLessThanOrEqualTo(128, item.Ref);
        }
    }

    [Fact]
    public void ThePack_HasNoAbsoluteUrl_RealWorldDomain_Link_OrFillerWording()
    {
        var raw = FillerPack.ReadRawJson();

        AbsoluteUrl().IsMatch(raw).Should().BeFalse("the pack carries no absolute URL");
        Domain().Matches(raw).Select(m => m.Value).Should().BeEmpty("the pack names no real-world domain");
        raw.Should().NotContain("<a ", "the pack carries no links").And.NotContain("www.");

        // The word may appear only in the staff-only ExternalSource key (pulse-filler-v1, fixed by the story), never in
        // anything a participant can read.
        foreach (var item in FillerPack.Current.Items)
        {
            string.Join(" ", item.Headline, item.Dek, item.Kicker, item.Category, item.BylineName, item.BodyHtml)
                .Should().NotContainEquivalentOf("filler", "nothing in {0} reads as filler to a participant", item.Ref);
        }

        raw.Replace("\"pulse-filler-v1\"", string.Empty, StringComparison.Ordinal)
            .Should().NotContainEquivalentOf("filler", "nothing else in the pack says filler");
    }

    [Fact]
    public void ThePack_IsNonCrisis()
    {
        foreach (var item in FillerPack.Current.Items)
        {
            var text = string.Join(" ", item.Headline, item.Dek, item.Kicker, item.Category, item.BylineName, item.BodyHtml);
            foreach (var word in CrisisWords)
            {
                text.Should().NotContainEquivalentOf(word, "{0} must read as an ordinary, calm local story", item.Ref);
            }
        }
    }

    [Fact]
    public void ThePack_IsSeasonNeutral_SoItFitsAnExerciseAtAnyTimeOfYear()
    {
        foreach (var item in FillerPack.Current.Items)
        {
            var text = string.Join(" ", item.Headline, item.Dek, item.Kicker, item.Category, item.BylineName, item.BodyHtml);
            foreach (var word in SeasonWords)
            {
                text.Should().NotContainEquivalentOf(word, "{0} must read the same in any month", item.Ref);
            }
        }
    }

    [Fact]
    public void TheTownToken_IsOnlyInBodies_AndOnlyWhereTheNeutralFallbackReadsNaturally()
    {
        foreach (var item in FillerPack.Current.Items)
        {
            new[] { item.Headline, item.Dek, item.Kicker, item.Category, item.BylineName }
                .Should().OnlyContain(field => field == null || !field.Contains("{{", StringComparison.Ordinal), item.Ref);

            foreach (Match match in Regex.Matches(item.BodyHtml, @"(\w+)\s+\{\{town\}\}"))
            {
                match.Groups[1].Value.Should().BeOneOf(["in", "around", "across"], "'{0} town' must read naturally ({1})", match.Groups[1].Value, item.Ref);
            }

            Regex.Matches(item.BodyHtml, @"\{\{(\w+)\}\}").Select(m => m.Value).Should().NotContain(t => t != FillerPack.TownToken, item.Ref);
        }

        FillerPack.Current.Items.Should().Contain(i => i.BodyHtml.Contains(FillerPack.TownToken, StringComparison.Ordinal));
    }

    [Fact]
    public void RenderBody_UsesTheEncodedCityName_OrTheNeutralFallback()
    {
        const string body = "<p>Families from across {{town}} are welcome.</p>";

        FillerPack.RenderBody(body, null).Should().Be("<p>Families from across town are welcome.</p>");
        FillerPack.RenderBody(body, "  ").Should().Be("<p>Families from across town are welcome.</p>");
        FillerPack.RenderBody(body, " Fairhaven ").Should().Be("<p>Families from across Fairhaven are welcome.</p>");
        FillerPack.RenderBody(body, "<b>Bay</b> & Co").Should().Be("<p>Families from across &lt;b&gt;Bay&lt;/b&gt; &amp; Co are welcome.</p>");
    }

    [Fact]
    public void EveryBody_UsesOnlyMarkupTheArticleRichProfileKeeps()
    {
        foreach (var item in FillerPack.Current.Items)
        {
            var body = FillerPack.RenderBody(item.BodyHtml, null);
            var sanitized = ContentSanitizer.Sanitize(body, ArticleBodyProfile.Profile);

            Tags(sanitized).Should().Equal(Tags(body), "{0}: no element is stripped by the NFR-004 profile", item.Ref);
            Text(sanitized).Should().Be(Text(body), "{0}: no text is lost to sanitization", item.Ref);
        }
    }

    [Fact]
    public void Parse_RefusesADuplicateRef_OrAnIncompleteItem()
    {
        const string duplicate = """{"version":1,"externalSource":"x","items":[{"ref":"a","headline":"h","bodyHtml":"<p>b</p>"},{"ref":"a","headline":"h","bodyHtml":"<p>b</p>"}]}""";
        const string incomplete = """{"version":1,"externalSource":"x","items":[{"ref":"a","headline":"","bodyHtml":"<p>b</p>"}]}""";

        FluentActions.Invoking(() => FillerPack.Parse(duplicate)).Should().Throw<InvalidOperationException>();
        FluentActions.Invoking(() => FillerPack.Parse(incomplete)).Should().Throw<InvalidOperationException>();
    }

    private static string[] Tags(string html) =>
        Regex.Matches(html, @"</?([a-z0-9-]+)").Select(m => m.Value).ToArray();

    private static string Text(string html) =>
        Regex.Replace(System.Net.WebUtility.HtmlDecode(Regex.Replace(html, "<[^>]+>", " ")), @"\s+", " ").Trim();

    [GeneratedRegex(@"[a-z][a-z0-9+.-]*://", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex AbsoluteUrl();

    [GeneratedRegex(@"\b[a-z0-9-]+\.(com|org|net|gov|edu|io|co|us|info|biz|tv|news|app|ly|me)\b", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Domain();
}
