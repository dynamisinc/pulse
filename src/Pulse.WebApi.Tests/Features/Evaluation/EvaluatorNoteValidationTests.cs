namespace Pulse.WebApi.Tests.Features.Evaluation;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Evaluation;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// Evaluator-tools story 02, B3: every invalid body is a 400 ProblemDetails and writes nothing. The body rules are pinned
/// directly on <see cref="EvaluatorNoteService.TryNormalizeBody"/> (no host) and end to end over HTTP (real SQL).
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class EvaluatorNoteValidationTests
{
    private readonly MsSqlContainerFixture _fixture;
    private readonly TimelineSeeder _seed;

    public EvaluatorNoteValidationTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _seed = new TimelineSeeder(fixture);
    }

    [Theory]
    [InlineData("hello", "hello")]
    [InlineData("  padded  ", "padded")]
    [InlineData("a\r\nb", "a\nb")]
    [InlineData("a\nb", "a\nb")]
    [InlineData("a\tb", "a b")]
    [InlineData("a\t\tb", "a  b")]
    [InlineData("\tlead and trail\t", "lead and trail")]
    [InlineData("<b>kept</b>", "<b>kept</b>")]
    public void TryNormalizeBody_AcceptsPlainText_TurningCrlfIntoLf_AndEachTabIntoOneSpace(string raw, string expected)
    {
        EvaluatorNoteService.TryNormalizeBody(raw, out var body, out var error).Should().BeTrue(error);
        body.Should().Be(expected);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("\r\n\t \n")]
    [InlineData("bell \u0007 here")]
    [InlineData("lone \r carriage return")]
    [InlineData("nul \0 here")]
    [InlineData("escape \u001b[31m")]
    [InlineData("next line \u0085 here")]
    [InlineData("delete \u007f here")]
    public void TryNormalizeBody_RefusesAnEmptyBody_AndAnyControlCharacterButALineBreak(string? raw)
    {
        EvaluatorNoteService.TryNormalizeBody(raw, out _, out var error).Should().BeFalse();
        error.Should().NotBeNullOrWhiteSpace();
    }

    [Fact]
    public void TryNormalizeBody_CountsTheLimitAfterTrimming()
    {
        var limit = new string('x', EvaluatorNotePolicy.MaxBodyLength);
        EvaluatorNoteService.TryNormalizeBody($"  {limit}\n ", out var body, out _).Should().BeTrue();
        body.Should().HaveLength(500);
        EvaluatorNoteService.TryNormalizeBody(limit + "y", out _, out _).Should().BeFalse("501 characters is over the limit");
    }

    [RequiresDockerFact]
    public async Task ABadBodyCategoryOrAnchor_Is400_AndWritesNothing()
    {
        var world = await _seed.WorldAsync();
        var (token, evaluatorId) = await _seed.StaffAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Evaluator)]);
        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var client = factory.Client(world.Host, token);

        var post = world.ParticipantPostId.ToString();
        var tooLong = new string('x', 501);
        var cases = new (string Why, HttpContent Content)[]
        {
            ("no body", NoteKit.Json("{\"anchorKind\":\"moment\"}")),
            ("an empty body", NoteKit.Json("{\"body\":\"\",\"anchorKind\":\"moment\"}")),
            ("a whitespace-only body", NoteKit.Json("{\"body\":\"  \\r\\n\\t \",\"anchorKind\":\"moment\"}")),
            ("a body over 500 characters", NoteKit.Json($"{{\"body\":\"{tooLong}\",\"anchorKind\":\"moment\"}}")),
            ("a control character", NoteKit.Json("{\"body\":\"bell \\u0007\",\"anchorKind\":\"moment\"}")),
            ("a lone carriage return", NoteKit.Json("{\"body\":\"a\\rb\",\"anchorKind\":\"moment\"}")),
            ("an unknown category", NoteKit.Json("{\"category\":\"praise\",\"body\":\"x\",\"anchorKind\":\"moment\"}")),
            ("a category in the wrong case", NoteKit.Json("{\"category\":\"Strength\",\"body\":\"x\",\"anchorKind\":\"moment\"}")),
            ("an empty category", NoteKit.Json("{\"category\":\"\",\"body\":\"x\",\"anchorKind\":\"moment\"}")),
            ("no anchor kind", NoteKit.Json("{\"body\":\"x\"}")),
            ("an unknown anchor kind", NoteKit.Json("{\"body\":\"x\",\"anchorKind\":\"article\"}")),
            ("a post anchor with no post id", NoteKit.Json("{\"body\":\"x\",\"anchorKind\":\"post\"}")),
            ("a post anchor with an empty post id", NoteKit.Json("{\"body\":\"x\",\"anchorKind\":\"post\",\"anchorPostId\":\"\"}")),
            ("a post anchor with a malformed post id", NoteKit.Json("{\"body\":\"x\",\"anchorKind\":\"post\",\"anchorPostId\":\"not-a-guid\"}")),
            ("a moment anchor with a post id", NoteKit.Json($"{{\"body\":\"x\",\"anchorKind\":\"moment\",\"anchorPostId\":\"{post}\"}}")),
            ("a field of the wrong type", NoteKit.Json("{\"body\":5,\"anchorKind\":\"moment\"}")),
            ("malformed JSON", NoteKit.Json("{\"body\":")),
            ("a JSON array", NoteKit.Json("[]")),
            ("no content", new StringContent(string.Empty, Encoding.UTF8, "application/json")),
            ("a non-JSON content type", new StringContent("{\"body\":\"x\",\"anchorKind\":\"moment\"}", Encoding.UTF8, "text/plain")),
        };

        foreach (var (why, content) in cases)
        {
            using (content)
            using (var response = await client.PostAsync(NoteKit.NotesRoute, content))
            {
                response.StatusCode.Should().Be(HttpStatusCode.BadRequest, why);
                response.Content.Headers.ContentType?.MediaType.Should().Be("application/problem+json", $"{why} answers ProblemDetails");
                response.Headers.CacheControl?.NoStore.Should().BeTrue(why);
            }
        }

        (await NoteKit.CountByAuthorAsync(_fixture, evaluatorId)).Should().Be(0, "no invalid request writes a row");

        // The limits themselves are accepted: 500 characters after trimming, a tab turned into a space.
        var atLimit = await NoteKit.CreateAsync(client, NoteKit.Moment($"  {new string('y', 500)}\t"));
        atLimit.GetProperty("text").GetString().Should().HaveLength(500);
        (await NoteKit.NotesAsync(_fixture, world.ExerciseId)).Single().Body.Should().Be(new string('y', 500));
    }
}
