namespace Pulse.WebApi.Tests.Features.Press.Conformance;

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Features.Media.Documents;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Tests.Features.Media;

/// <summary>
/// Press-room story 15 (#751) AC "Hostile attachments and paste (NFR-004)", the server half, over the REAL pipeline:
/// story 02's hostile-PDF corpus (plus disguised non-PDFs) through the PRESS upload route — every refusal stores nothing —
/// a Word-paste corpus (scripts, event handlers, <c>javascript:</c>, data URIs, CSS expressions, conditional comments,
/// embedded SVG/MathML) through create, autosave and revise, with the stored row, the author view and the citizen's
/// release page all stripped and the prose kept; and the attachment as a citizen downloads it: <c>Content-Disposition:
/// attachment</c>, <c>application/pdf</c>, <c>nosniff</c>, <c>CSP: sandbox</c>. The browser half (a stored payload never
/// executes in another session's DOM) is the Playwright e2e's.
/// </summary>
public sealed class PressHostileContentConformanceTests : IClassFixture<PressConformanceHostFixture>
{
    /// <summary>Markup that must never survive ingest, in any surface (case-insensitive).</summary>
    private static readonly Regex Executable = new(
        @"<\s*(script|style|iframe|object|embed|svg|math|meta|link|base|form|frame|frameset|xml|template)\b"
        + @"|\son[a-z]+\s*="
        + @"|javascript\s*:|vbscript\s*:|livescript\s*:"
        + @"|(src|href|xlink:href|action|formaction|background|poster|data)\s*=\s*[""']?\s*data\s*:"
        + @"|expression\s*\(|behavior\s*:|-moz-binding|url\s*\(\s*['""]?\s*javascript"
        + @"|srcdoc\s*=|<!--\s*\[if|<!\[endif",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    private readonly PressConformanceHost _host;

    public PressHostileContentConformanceTests(PressConformanceHostFixture fixture)
    {
        ArgumentNullException.ThrowIfNull(fixture);
        _host = fixture.Host;
    }

    private static string CorpusDirectory => Path.Combine(AppContext.BaseDirectory, "Features", "Media", "Documents", "Corpus");

    /// <summary>Story 02's corpus files (the verdict of each is pinned by <c>DocumentScanCorpusTests</c>).</summary>
    public static TheoryData<string> CorpusFiles()
    {
        var data = new TheoryData<string>();
        foreach (var file in Directory.EnumerateFiles(CorpusDirectory, "*.pdf").Select(Path.GetFileName).Order(StringComparer.Ordinal))
        {
            data.Add(file!);
        }

        return data;
    }

    /// <summary>Word / browser paste payloads; each carries the sentinel prose "Shelters are open" that must survive.</summary>
    public static TheoryData<string, string> PasteCorpus() => new()
    {
        {
            // Gate-1 W-003: entity-encoded markup in the FIRST block, so the dek derivation (which HTML-decodes) sees it.
            "entity-encoded-script-in-the-dek-sentence",
            """<p>&lt;script&gt;alert(1)&lt;/script&gt;Shelters are open at three schools &lt;iframe src=x&gt;&lt;/iframe&gt; &amp;lt;style&amp;gt; tonight.</p><p>More.</p>"""
        },
        {
            "word-document-with-head-script-and-style",
            """
            <html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word">
            <head><meta name=Generator content="Microsoft Word 15"><style>p.MsoNormal{margin:0;width:expression(alert(1));behavior:url(#default#VML)}</style>
            <script>alert('word')</script><link rel=stylesheet href="javascript:alert(1)"></head>
            <body lang=EN-US style='tab-interval:.5in'><!--StartFragment--><p class=MsoNormal><b>Shelters are open</b> at three schools.<o:p></o:p></p><!--EndFragment--></body></html>
            """
        },
        {
            "event-handlers-on-word-markup",
            """<p class=MsoNormal onmouseover="alert(1)" onclick='steal()'>Shelters are open <span onfocus=alert(2) style="mso-bidi-font-weight:bold">now</span>.</p><img src=x onerror="alert(3)" alt="map">"""
        },
        {
            "javascript-and-vbscript-urls",
            """<p>Shelters are open. <a href="javascript:alert(document.cookie)">Details</a> <a href=" JaVaScRiPt:alert(1)">More</a> <a href="vbscript:msgbox(1)">VB</a> <a href="&#106;avascript:alert(1)">Entity</a></p>"""
        },
        {
            "data-uris",
            """<p>Shelters are open.</p><img src="data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+" alt="x"><a href="data:text/html,<script>alert(1)</script>">open</a><iframe src="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=="></iframe>"""
        },
        {
            "css-expressions-and-bindings",
            """<p style="width:expression(alert(1));background:url(javascript:alert(2));-moz-binding:url(evil.xml#x)">Shelters are open.</p><table><tr><td style="behavior:url(#default#time2)">Route 9</td></tr></table>"""
        },
        {
            "conditional-comments-and-vml",
            """<!--[if gte mso 9]><xml><w:WordDocument><w:View>Normal</w:View></w:WordDocument></xml><![endif]--><!--[if !supportLists]--><p>Shelters are open.</p><!--[endif]--><v:shape onclick="alert(1)"></v:shape>"""
        },
        {
            "svg-mathml-and-mutation",
            """<p>Shelters are open.</p><svg><script>alert(1)</script><animate onbegin=alert(2) attributeName=x></svg><math><mtext><table><mglyph><style><img src=x onerror=alert(3)></style></mglyph></table></mtext></math><noscript><p title="</noscript><img src=x onerror=alert(4)>"></noscript>"""
        },
        {
            "forms-frames-and-base",
            """<base href="javascript:alert(1)//"><form action="javascript:alert(2)"><button formaction="javascript:alert(3)">Go</button></form><p>Shelters are open.</p><object data="javascript:alert(4)"></object><embed src="javascript:alert(5)">"""
        },
    };

    [Theory]
    [MemberData(nameof(CorpusFiles))]
    public async Task EveryCorpusPdf_ThroughThePressUploadRoute_GetsTheScannersVerdict_AndARefusalStoresNothing(string fileName)
    {
        var host = _host;
        var world = await PressConformanceWorld.SeedAsync(host);
        using var author = await world.ClientAsync(PressCaller.PioGranted);
        var bytes = await File.ReadAllBytesAsync(Path.Combine(CorpusDirectory, fileName));

        using var response = await author.PostAsync(
            new Uri("/api/press/documents", UriKind.Relative), MediaTestFiles.Form(bytes, fileName, "application/pdf"));
        var body = await response.Content.ReadAsStringAsync();

        var sniffed = MediaSniffer.Sniff(bytes.AsSpan(0, Math.Min(bytes.Length, MediaSniffer.ReadHeadLength)));
        if (sniffed?.Kind != MediaKinds.Document)
        {
            response.StatusCode.Should().Be(HttpStatusCode.UnsupportedMediaType, "{0} is not a PDF by its bytes", fileName);
            await AssertNothingStoredAsync(host, world);
            return;
        }

        var verdict = PdfDenyListScanner.Scan(bytes);
        if (verdict.Accepted)
        {
            // The benign fixtures and the three DOCUMENTED known misses (DocumentScanCorpusTests pins which is which).
            response.StatusCode.Should().Be(HttpStatusCode.Created, body);
            return;
        }

        response.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity, "{0} carries {1}", fileName, verdict.Reason);
        using var json = JsonDocument.Parse(body);
        json.RootElement.GetProperty("reason").GetString().Should().Be(verdict.Reason);
        await AssertNothingStoredAsync(host, world);
    }

    [Theory]
    [InlineData("html-named-pdf.pdf", "html")]
    [InlineData("svg-named-pdf.pdf", "svg")]
    [InlineData("exe-named-pdf.pdf", "exe")]
    [InlineData("html-then-pdf.pdf", "html-then-pdf")]
    [InlineData("exe-then-pdf.pdf", "exe-then-pdf")]
    [InlineData("png-script-polyglot.pdf", "png-polyglot")]
    [InlineData("statement.docx", "docx")]
    public async Task ADisguisedNonPdf_IsRefused415_AndStoresNothing(string fileName, string kind)
    {
        var host = _host;
        var world = await PressConformanceWorld.SeedAsync(host);
        using var author = await world.ClientAsync(PressCaller.PioGranted);
        var bytes = kind switch
        {
            "html" => MediaTestFiles.Html(),
            "svg" => MediaTestFiles.Svg(),
            "exe" => MediaTestFiles.WindowsExe(),
            "html-then-pdf" => MediaTestFiles.HtmlThenPdf(),
            "exe-then-pdf" => MediaTestFiles.ExeThenPdf(),
            "png-polyglot" => MediaTestFiles.PngScriptPolyglot(),
            _ => MediaTestFiles.Docx(),
        };

        using var response = await author.PostAsync(
            new Uri("/api/press/documents", UriKind.Relative), MediaTestFiles.Form(bytes, fileName, "application/pdf"));

        response.StatusCode.Should().Be(HttpStatusCode.UnsupportedMediaType, "only bytes that ARE a PDF enter (the name and type are the client's)");
        await AssertNothingStoredAsync(host, world);
    }

    [Theory]
    [MemberData(nameof(PasteCorpus))]
    public async Task AHostilePaste_IsStrippedOnCreateAutosaveAndRevise_InTheRowTheAuthorViewAndTheReleasePage(string name, string html)
    {
        var host = _host;
        var world = await PressConformanceWorld.SeedAsync(host);
        using var author = await world.ClientAsync(PressCaller.PioGranted);

        // Create with the paste in the body AND in every plain-text field the composer sends — headline, dateline, contact
        // and an image's alt text. Gate-2 W4: the autosave and the revise send them hostile again, not just the create.
        var hostileText = "<script>alert('t')</script><img src=x onerror=alert(1)>Fulton";
        var imageId = await PressConformanceWorld.UploadImageAsync(author);
        ReleaseWriteRequest Hostile(string headline, string body, int version) => world.Write(headline: hostileText + " " + headline, bodyHtml: body, version: version) with
        {
            Dateline = hostileText + " COUNTY, Ga. —",
            Contact = new ReleaseContactDto { Name = hostileText + " PIO", Title = "<b onclick=x>PIO</b>", Phone = "404-555-0142", Email = "pio@fulton.example" },
            Images = [new ReleaseImageWriteDto { MediaId = imageId, Alt = hostileText + " map <a href=\"javascript:alert(4)\">of shelters</a>" }],
        };

        using var created = await author.PostAsJsonAsync("/api/press/releases", Hostile("shelters", html, version: 0));
        var createdBody = await created.Content.ReadAsStringAsync();
        created.StatusCode.Should().Be(HttpStatusCode.Created, "{0}: a hostile paste is stripped, not refused — {1}", name, createdBody);
        var release = JsonSerializer.Deserialize<ReleaseAuthorDto>(createdBody)!;
        await AssertStrippedAsync(world, release.Id, createdBody, name, "create");

        // Autosave the same paste over it.
        using var saved = await author.PutAsJsonAsync($"/api/press/releases/{release.Id}", Hostile("Shelters update", html, release.Version));
        var savedBody = await saved.Content.ReadAsStringAsync();
        saved.StatusCode.Should().Be(HttpStatusCode.OK, savedBody);
        var current = JsonSerializer.Deserialize<ReleaseAuthorDto>(savedBody)!;
        await AssertStrippedAsync(world, release.Id, savedBody, name, "autosave");

        // Publish, then revise with the paste (and a hostile revision note, Gate-2 W3), then read the release page as a citizen.
        var published = await PressConformanceWorld.PublishAsync(author, current);
        using var revised = await author.PostAsJsonAsync($"/api/press/releases/{release.Id}/revise", new
        {
            kind = "update",
            note = hostileText + " <a href=\"javascript:alert(5)\" onclick=\"x()\">Adds a shelter</a>.",
            fields = Hostile("Shelters update (revised)", html + "<p>Revision two.</p>", published.Version),
        });
        var revisedBody = await revised.Content.ReadAsStringAsync();
        revised.StatusCode.Should().Be(HttpStatusCode.OK, revisedBody);
        await AssertStrippedAsync(world, release.Id, revisedBody, name, "revise");

        // The note reached the stored revision log and the author view, stripped.
        int revisionNumber;
        using (var authorView = await author.GetAsync(new Uri($"/api/press/releases/{release.Id}", UriKind.Relative)))
        {
            var authorViewBody = await authorView.Content.ReadAsStringAsync();
            authorView.StatusCode.Should().Be(HttpStatusCode.OK, authorViewBody);
            JsonBodyOf(authorViewBody).Should().Contain("Adds a shelter", "{0}: the revision note's prose is kept in the author view", name);
            AssertNoExecutable(authorViewBody, $"{name}: the author view after the revise (revision note)");

            // The visible update's number (the autosave before publishing also numbers a revision, so it is not always 1).
            using var json = JsonDocument.Parse(authorViewBody);
            revisionNumber = json.RootElement.GetProperty("revisions").EnumerateArray()
                .Where(r => r.GetProperty("kind").GetString() == "update")
                .Select(r => r.GetProperty("number").GetInt32())
                .Should().ContainSingle("{0}: the revise is one visible update", name).Subject;
        }

        // Gate-3 W-2: story 11's revisions read (#1004) — the earlier version the revise replaced, with its note.
        using (var version = await author.GetAsync(new Uri($"/api/press/releases/{release.Id}/revisions/{revisionNumber}", UriKind.Relative)))
        {
            var versionBody = await version.Content.ReadAsStringAsync();
            version.StatusCode.Should().Be(HttpStatusCode.OK, "{0}: the author reads revision {1} — {2}", name, revisionNumber, versionBody);
            JsonBodyOf(versionBody).Should().Contain("Shelters are open", "{0}: the earlier version's prose survives", name);
            JsonBodyOf(versionBody).Should().Contain("Adds a shelter", "{0}: the revision's note survives", name);
            AssertNoExecutable(versionBody, $"{name}: the revisions read (revision {revisionNumber})");
        }

        using var citizen = await world.ClientAsync(PressCaller.Citizen);
        var (outlet, slug) = PressIsolationConformanceTests.Slugs(published);
        using var page = await citizen.GetAsync(new Uri($"/api/channels/press/content/{outlet}/{slug}", UriKind.Relative));
        var pageBody = await page.Content.ReadAsStringAsync();
        page.StatusCode.Should().Be(HttpStatusCode.OK);
        JsonBodyOf(pageBody).Should().Contain("Shelters are open", "{0}: the prose survives on the release page", name);
        JsonBodyOf(pageBody).Should().Contain("Adds a shelter", "{0}: the revision note is on the release page (and scanned)", name);
        JsonBodyOf(pageBody).Should().Contain("of shelters", "{0}: the image's alt text is on the release page (and scanned)", name);
        AssertNoExecutable(pageBody, $"{name}: the citizen's release page");

        // Gate-1 W-003: every other surface that renders the release — the wire and newsroom rows (whose dek is derived
        // from the body, decoding entities), the in-sim link card, and the author's list.
        var reads = new (HttpClient Client, string Path, string What, string Marker)[]
        {
            (citizen, "/api/channels/press/content?limit=50", "the wire", release.Id),
            (citizen, $"/api/channels/press/content?outlet={outlet}&limit=50", "the newsroom", release.Id),
            (citizen, $"/api/link-previews?path={Uri.EscapeDataString($"/press/{outlet}/{slug}")}", "the link card", $"/press/{outlet}/{slug}"),
            (author, "/api/press/releases", "the author's list", release.Id),
        };
        foreach (var (client, path, what, marker) in reads)
        {
            using var read = await client.GetAsync(new Uri(path, UriKind.Relative));
            var readBody = await read.Content.ReadAsStringAsync();
            read.StatusCode.Should().Be(HttpStatusCode.OK, "{0}: {1} answers — {2}", name, what, readBody);
            readBody.Should().Contain(marker, "{0}: {1} carries the release", name, what);
            AssertNoExecutable(readBody, $"{name}: {what}");
        }
    }

    [Fact]
    public async Task TheAttachmentDownloadRoute_ServesTheReleasePdfAsAnAttachment_WithAPinnedPdfType()
    {
        var world = await PressConformanceWorld.SeedAsync(_host);
        using var author = await world.ClientAsync(PressCaller.PioGranted);
        var pdf = MediaTestFiles.BenignPdf();
        var (mediaId, published) = await PublishWithHostileNamedAttachmentAsync(world, author, pdf);
        published.State.Should().Be(PressVocabulary.StatePublished);

        // The document read route (story 02) hands its reader a signed URL; on the Development store that is the API's own
        // /dev-media mapping, so the headers asserted are this origin's.
        using var read = await author.GetAsync(new Uri($"/api/media/documents/{mediaId}", UriKind.Relative));
        var readBody = await read.Content.ReadAsStringAsync();
        read.StatusCode.Should().Be(HttpStatusCode.OK, readBody);
        string url;
        using (var json = JsonDocument.Parse(readBody))
        {
            url = json.RootElement.GetProperty("url").GetString()!;
            AssertNoExecutable(json.RootElement.GetProperty("fileName").GetString()!, "the download name");
        }

        await AssertDownloadsAsAttachmentAsync(author, url, pdf);
    }

    /// <summary>
    /// D-15-1 (found 12/23, fixed by #1032 on 12/24): the funnel derives the release's PDF attachment row from
    /// <c>payload.document</c>, so the citizen's release page carries a signed document URL in <c>media[]</c> and it downloads
    /// as an attachment. Run in-memory here and on real SQL by <see cref="PressConformanceSqlTests"/>.
    /// </summary>
    /// <returns>A task.</returns>
    [Fact]
    public Task ACitizenReadingThePublishedRelease_GetsASignedAttachmentUrl_ThatDownloadsAsAnAttachment() =>
        ACitizenReadingThePublishedRelease_GetsASignedAttachmentUrl_ThatDownloadsAsAnAttachmentCore(_host);

    /// <summary>The body of <see cref="ACitizenReadingThePublishedRelease_GetsASignedAttachmentUrl_ThatDownloadsAsAnAttachment"/>.</summary>
    /// <param name="host">The host (in-memory or SQL).</param>
    /// <returns>A task.</returns>
    internal static async Task ACitizenReadingThePublishedRelease_GetsASignedAttachmentUrl_ThatDownloadsAsAnAttachmentCore(PressConformanceHost host)
    {
        var world = await PressConformanceWorld.SeedAsync(host);
        using var author = await world.ClientAsync(PressCaller.PioGranted);
        var pdf = MediaTestFiles.BenignPdf();
        var (mediaId, published) = await PublishWithHostileNamedAttachmentAsync(world, author, pdf);

        using var citizen = await world.ClientAsync(PressCaller.Citizen);
        var (outlet, slug) = PressIsolationConformanceTests.Slugs(published);
        using var page = await citizen.GetAsync(new Uri($"/api/channels/press/content/{outlet}/{slug}", UriKind.Relative));
        page.StatusCode.Should().Be(HttpStatusCode.OK);
        string url;
        using (var json = JsonDocument.Parse(await page.Content.ReadAsStringAsync()))
        {
            var document = json.RootElement.GetProperty("media").EnumerateArray()
                .SingleOrDefault(m => m.GetProperty("kind").GetString() == MediaKinds.Document);
            document.ValueKind.Should().Be(JsonValueKind.Object, "the release page reads the attachment's signed URL from media[] (AttachmentBlock)");
            document.GetProperty("id").GetString().Should().Be(mediaId);
            url = document.GetProperty("url").GetString()!;
        }

        await AssertDownloadsAsAttachmentAsync(citizen, url, pdf);
    }

    /// <summary>
    /// Uploads a PDF under a hostile download name (markup, a bidi override, an .html extension, a text/html type),
    /// attaches it to a release and publishes it.
    /// </summary>
    private static async Task<(string MediaId, ReleaseAuthorDto Published)> PublishWithHostileNamedAttachmentAsync(
        PressConformanceWorld world, HttpClient author, byte[] pdf)
    {
        using var upload = await author.PostAsync(
            new Uri("/api/press/documents", UriKind.Relative),
            MediaTestFiles.Form(pdf, "<script>alert(1)</script>\u202Efdp.html", "text/html"));
        var uploadBody = await upload.Content.ReadAsStringAsync();
        upload.StatusCode.Should().Be(HttpStatusCode.Created, uploadBody);
        string mediaId;
        using (var json = JsonDocument.Parse(uploadBody))
        {
            mediaId = json.RootElement.GetProperty("mediaId").GetString()!;
            AssertNoExecutable(json.RootElement.GetProperty("fileName").GetString()!, "the stored download name");
        }

        var draft = await world.CreateDraftAsync(author, world.Write() with { DocumentMediaId = mediaId });
        return (mediaId, await PressConformanceWorld.PublishAsync(author, draft));
    }

    private static async Task AssertDownloadsAsAttachmentAsync(HttpClient client, string url, byte[] pdf)
    {
        using var download = await client.GetAsync(new Uri(new Uri(url).PathAndQuery, UriKind.Relative));
        download.StatusCode.Should().Be(HttpStatusCode.OK);
        download.Content.Headers.ContentType!.MediaType.Should().Be(DocumentDownload.ContentType, "pinned, never the client's text/html");
        download.Content.Headers.ContentDisposition!.DispositionType.Should().Be("attachment", "a release PDF never renders or navigates the page");
        (download.Content.Headers.ContentDisposition.FileNameStar ?? download.Content.Headers.ContentDisposition.FileName)
            .Should().EndWith(".pdf", "the download name always ends .pdf, whatever the client called it");
        download.Headers.GetValues("X-Content-Type-Options").Should().Equal("nosniff");
        download.Headers.GetValues("Content-Security-Policy").Should().Equal("sandbox");
        (await download.Content.ReadAsByteArrayAsync()).Should().Equal(pdf);
    }

    private static async Task AssertStrippedAsync(PressConformanceWorld world, string releaseId, string responseBody, string name, string step)
    {
        var row = await world.RawRowAsync(releaseId);
        AssertNoExecutable(row.BodyHtml, $"{name} ({step}): the stored body");
        AssertNoExecutable(row.Headline, $"{name} ({step}): the stored headline");
        AssertNoExecutable(row.PayloadJson, $"{name} ({step}): the stored payload (dateline, contact)");
        row.Dek.Should().NotBeNullOrWhiteSpace("{0} ({1}): the derived dek is stored", name, step);
        AssertNoExecutable(row.Dek!, $"{name} ({step}): the stored dek");
        row.Headline.Should().Contain("Fulton", "{0} ({1}): the hostile headline's prose is kept", name, step);
        row.PayloadJson.Should().Contain("COUNTY, Ga.", "{0} ({1}): the hostile dateline's prose is kept", name, step);
        var alts = await world.RawMediaAltsAsync(releaseId);
        alts.Should().ContainSingle("{0} ({1}): the image is attached", name, step)
            .Which.Should().Contain("of shelters", "{0} ({1}): the alt's prose is kept", name, step);
        AssertNoExecutable(alts[0]!, $"{name} ({step}): the stored image alt");
        AssertNoExecutable(responseBody, $"{name} ({step}): the author view");
        row.BodyHtml.Should().Contain("Shelters are open", "{0} ({1}): the prose is kept, only the markup is stripped", name, step);
    }

    private static void AssertNoExecutable(string text, string what)
    {
        var decoded = JsonBodyOf(text);
        var match = Executable.Match(decoded);
        match.Success.Should().BeFalse("{0} must carry no executable markup, but has '{1}'", what, match.Success ? Around(decoded, match.Index) : string.Empty);
    }

    /// <summary>JSON-unescapes a response (so <c>\u003Cscript</c> is seen as <c>&lt;script</c>); non-JSON is returned as is.</summary>
    private static string JsonBodyOf(string text)
    {
        try
        {
            using var json = JsonDocument.Parse(text);
            return json.RootElement.ValueKind switch
            {
                JsonValueKind.Object or JsonValueKind.Array => Flatten(json.RootElement),
                JsonValueKind.String => json.RootElement.GetString() ?? string.Empty,
                _ => text,
            };
        }
        catch (JsonException)
        {
            return text;
        }
    }

    private static string Flatten(JsonElement element) => element.ValueKind switch
    {
        JsonValueKind.Object => string.Join("\n", element.EnumerateObject().Select(p => p.Name + "=" + Flatten(p.Value))),
        JsonValueKind.Array => string.Join("\n", element.EnumerateArray().Select(Flatten)),
        JsonValueKind.String => element.GetString() ?? string.Empty,
        _ => element.ToString(),
    };

    private static string Around(string text, int index) => text.Substring(Math.Max(0, index - 30), Math.Min(text.Length - Math.Max(0, index - 30), 90));

    private static async Task AssertNothingStoredAsync(PressConformanceHost host, PressConformanceWorld world)
    {
        await using var read = host.Db();
        (await read.MediaAssets.IgnoreQueryFilters().CountAsync(m => m.ExerciseId == world.ExerciseId))
            .Should().Be(0, "a refused upload leaves no media row");
        var exerciseBlobs = Path.Combine(host.LocalMediaRoot, world.ExerciseId.ToString("D"));
        var blobs = Directory.Exists(exerciseBlobs)
            ? Directory.EnumerateFiles(exerciseBlobs, "*", SearchOption.AllDirectories).ToList()
            : [];
        blobs.Should().BeEmpty("and no stored bytes under the exercise's blob prefix");
    }
}
