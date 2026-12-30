namespace Pulse.WebApi.Tests.Features.Evaluation;

using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Evaluation;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;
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

    [Theory]
    [InlineData("\u200b")]
    [InlineData("\ufeff")]
    [InlineData(" \u200b \u200b ")]
    [InlineData("\u200b\n\ufeff\t\u2060")]
    [InlineData("\u200e\u200f\u00ad")]
    [InlineData("\u00a0\u3000\u200b")]
    [InlineData("\U000E0001")]
    [InlineData(" \U000E0041\U000E007F\U0001D173 ")]
    public void TryNormalizeBody_RefusesABodyWithNoVisibleCharacter_AsEmpty(string raw)
    {
        EvaluatorNoteService.TryNormalizeBody(raw, out _, out var error).Should().BeFalse(
            "a body of only whitespace and format characters (Cf) shows nothing");
        error.Should().Be("body must not be empty.");
    }

    [Theory]
    [InlineData("\u200bx\u200b", "\u200bx\u200b")]
    [InlineData("\ufeff ok", "\ufeff ok")]
    [InlineData("\u00a0.", ".")]
    public void TryNormalizeBody_AcceptsAVisibleCharacter_AmongFormatCharacters(string raw, string expected)
    {
        EvaluatorNoteService.TryNormalizeBody(raw, out var body, out var error).Should().BeTrue(error);
        body.Should().Be(expected, "only the visibility test looks past format characters; the body is stored as trimmed");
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
            ("a body of only zero-width and format characters", NoteKit.Json("{\"body\":\" \\u200b\\ufeff\\u2060 \",\"anchorKind\":\"moment\"}")),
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

    [RequiresDockerTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task OnRealKestrel_ABodyOver16KiB_Is413_AndWritesNothing(bool chunked)
    {
        // TestServer does not enforce body-size limits; Kestrel does, so this boots the real host on a loopback socket. The
        // chunked case sends no Content-Length, so the limit has to hold while the body streams in (W-001).
        var world = await _seed.WorldAsync();
        var (token, evaluatorId) = await _seed.StaffAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Evaluator)]);
        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        factory.UseKestrel(0);
        factory.StartServer();
        var address = factory.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.First();

        using var client = new HttpClient { BaseAddress = new Uri(address) };
        client.DefaultRequestHeaders.Host = world.Host;
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);

        using (var underLimit = await client.PostAsync(NoteKit.NotesRoute, NoteKit.Moment("a normal note over real Kestrel")))
        {
            underLimit.StatusCode.Should().Be(HttpStatusCode.Created, "precondition: the session and host resolve over Kestrel");
        }

        var oversized = Encoding.UTF8.GetBytes(
            $"{{\"body\":\"{new string('a', EvaluationEndpoints.MaxNoteRequestBodyBytes + 1024)}\",\"anchorKind\":\"moment\"}}");
        using var request = new HttpRequestMessage(HttpMethod.Post, NoteKit.NotesRoute)
        {
            Content = chunked ? new UnknownLengthContent(oversized) : new ByteArrayContent(oversized),
        };
        request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
        if (chunked)
        {
            request.Headers.TransferEncodingChunked = true;
        }

        using var over = await client.SendAsync(request);

        over.StatusCode.Should().Be(
            HttpStatusCode.RequestEntityTooLarge, "the route bounds its body at 16 KiB and refuses it while it is read (chunked: {0})", chunked);
        request.Content.Headers.ContentLength.Should().Be(chunked ? null : (long?)oversized.Length, "precondition: chunked sends no Content-Length");
        (await NoteKit.CountByAuthorAsync(_fixture, evaluatorId)).Should().Be(1, "only the normal note is written");
    }

    /// <summary>A body whose length is not computed up front, so the client must send it chunked.</summary>
    private sealed class UnknownLengthContent(byte[] bytes) : HttpContent
    {
        protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context) =>
            stream.WriteAsync(bytes, 0, bytes.Length);

        protected override bool TryComputeLength(out long length)
        {
            length = -1;
            return false;
        }
    }
}
