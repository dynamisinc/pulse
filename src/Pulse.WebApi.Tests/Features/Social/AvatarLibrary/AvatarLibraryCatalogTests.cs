namespace Pulse.WebApi.Tests.Features.Social.AvatarLibrary;

using System;
using System.IO;
using System.Linq;
using System.Text;
using FluentAssertions;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Features.Social.AvatarLibrary;
using Pulse.WebApi.Tests.Features.Social;
using Xunit;

/// <summary>
/// persona-management 05 (#57): the startup scan of the bundled avatar library, on a temp folder. Docker-free.
/// </summary>
public sealed class AvatarLibraryCatalogTests : IDisposable
{
    private const long Ceiling = 4096;

    private readonly string _root = Path.Combine(Path.GetTempPath(), "pulse-avatar-library-" + Guid.NewGuid().ToString("N"));
    private readonly CapturingLogger<AvatarLibraryCatalog> _logger = new();

    public AvatarLibraryCatalogTests() => Directory.CreateDirectory(_root);

    public void Dispose()
    {
        if (Directory.Exists(_root))
        {
            Directory.Delete(_root, recursive: true);
        }
    }

    [Fact]
    public void PngJpegAndWebP_AreAdmitted_WithTheirIdKindAndSniffedType()
    {
        Write("citizen", "citizen-01.png", AvatarImageBytes.Png());
        Write("agency", "county-seal.jpg", AvatarImageBytes.Jpeg());
        Write("influencer", "creator-two.webp", AvatarImageBytes.WebP());

        var catalog = Load();

        catalog.Items.Select(item => (item.Id, item.Kind, item.ContentType)).Should().Equal(
            [
                ("agency/county-seal", AvatarLibraryCatalog.MarkKind, "image/jpeg"),
                ("citizen/citizen-01", AvatarLibraryCatalog.PortraitKind, "image/png"),
                ("influencer/creator-two", AvatarLibraryCatalog.PortraitKind, "image/webp"),
            ],
            "ordered by type; an org type folder holds marks, a human one portraits; the type is sniffed, not taken from the extension");
        catalog.TryGet("citizen/citizen-01", out var item).Should().BeTrue();
        File.Exists(item!.FilePath).Should().BeTrue();
    }

    [Fact]
    public void TheExtensionIsNotTrusted_APngNamedJpgIsServedAsPng()
    {
        Write("citizen", "named-wrong.jpg", AvatarImageBytes.Png());

        Load().Items.Should().ContainSingle().Which.ContentType.Should().Be("image/png");
    }

    [Theory]
    [InlineData("not-an-image.png", "plain text")]
    [InlineData("svg-sneaking-in.png", "<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>")]
    public void BytesThatAreNotAnImage_AreSkippedWithAWarning(string fileName, string content)
    {
        Write("citizen", fileName, Encoding.UTF8.GetBytes(content));
        Write("citizen", "good.png", AvatarImageBytes.Png());

        var catalog = Load();

        catalog.Items.Select(item => item.Id).Should().Equal(["citizen/good"], "a file whose bytes are not PNG/JPEG/WebP is never served");
        Warnings().Should().Contain(message => message.Contains(fileName, StringComparison.Ordinal));
    }

    [Fact]
    public void AGif_IsSkipped_TheLibraryIsPngJpegAndWebPOnly()
    {
        Write("citizen", "animated.webp", Encoding.ASCII.GetBytes("GIF89a").Concat(new byte[32]).ToArray());

        Load().Items.Should().BeEmpty();
    }

    [Fact]
    public void AnOversizeFile_IsSkippedWithAWarning()
    {
        Write("citizen", "too-big.png", AvatarImageBytes.Png((int)Ceiling + 1));
        Write("citizen", "at-the-limit.png", AvatarImageBytes.Png((int)Ceiling));

        Load().Items.Select(item => item.Id).Should().Equal(["citizen/at-the-limit"]);
        Warnings().Should().Contain(message => message.Contains("too-big.png", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("Upper-Case.png")]
    [InlineData("under_score.png")]
    [InlineData("has space.png")]
    [InlineData("dotted.name.png")]
    public void ANameThatBreaksTheSlugRule_IsSkippedWithAWarning(string fileName)
    {
        Write("citizen", fileName, AvatarImageBytes.Png());

        Load().Items.Should().BeEmpty();
        Warnings().Should().Contain(message => message.Contains(fileName, StringComparison.Ordinal));
    }

    [Fact]
    public void ASlugLongerThan64_IsSkipped_And64IsAdmitted()
    {
        Write("citizen", new string('a', 65) + ".png", AvatarImageBytes.Png());
        Write("citizen", new string('b', 64) + ".png", AvatarImageBytes.Png());

        Load().Items.Should().ContainSingle().Which.Slug.Should().Be(new string('b', 64));
    }

    [Fact]
    public void AnUnknownTypeFolder_IsSkippedWithAWarning()
    {
        Write("celebrity", "star.png", AvatarImageBytes.Png());
        Write("citizen", "ok.png", AvatarImageBytes.Png());

        Load().Items.Select(item => item.Id).Should().Equal(["citizen/ok"]);
        Warnings().Should().Contain(message => message.Contains("celebrity", StringComparison.Ordinal));
    }

    [Fact]
    public void Labels_ComeFromLibraryJson_ElseFromTheFileName_AndAreSanitized()
    {
        Write("citizen", "flood-volunteer-02.png", AvatarImageBytes.Png());
        Write("citizen", "zz-named.png", AvatarImageBytes.Png());
        Write("citizen", "markup.png", AvatarImageBytes.Png());
        Write(
            "citizen",
            AvatarLibraryCatalog.LabelFileName,
            Encoding.UTF8.GetBytes("""
                [
                  { "file": "zz-named.png", "label": "Aardvark keeper" },
                  { "file": "markup.png", "label": "<b>Bold</b> neighbour<script>x</script>" }
                ]
                """));

        var items = Load().Items;

        items.Single(item => item.Slug == "flood-volunteer-02").Label.Should().Be("Flood Volunteer 02");
        items.Single(item => item.Slug == "zz-named").Label.Should().Be("Aardvark keeper");
        items.Single(item => item.Slug == "markup").Label.Should().NotContain("<").And.Contain("neighbour");
        items.Select(item => item.Label).Should().BeInAscendingOrder(StringComparer.OrdinalIgnoreCase, "within a type, by label");
    }

    [Fact]
    public void AMalformedLibraryJson_IsIgnored_LabelsComeFromFileNames()
    {
        Write("citizen", "first-one.png", AvatarImageBytes.Png());
        Write("citizen", AvatarLibraryCatalog.LabelFileName, Encoding.UTF8.GetBytes("{ not json"));

        Load().Items.Should().ContainSingle().Which.Label.Should().Be("First One");
        Warnings().Should().Contain(message => message.Contains(AvatarLibraryCatalog.LabelFileName, StringComparison.Ordinal));
    }

    [Fact]
    public void TwoFilesWithOneSlug_OnlyTheFirstIsAdmitted()
    {
        Write("citizen", "same.jpg", AvatarImageBytes.Jpeg());
        Write("citizen", "same.png", AvatarImageBytes.Png());

        Load().Items.Should().ContainSingle().Which.ContentType.Should().Be("image/jpeg", "files are read in ordinal name order");
    }

    [Fact]
    public void AMissingFolder_IsAnEmptyLibraryWithAWarning()
    {
        var catalog = AvatarLibraryCatalog.Load(Path.Combine(_root, "absent"), Ceiling, _logger);

        catalog.Items.Should().BeEmpty();
        catalog.TryGet("citizen/anything", out _).Should().BeFalse();
        Warnings().Should().ContainSingle();
    }

    [Fact]
    public void TryGet_IsExact_AndRefusesTraversalShapes()
    {
        Write("citizen", "one.png", AvatarImageBytes.Png());
        var catalog = Load();

        catalog.TryGet("citizen/one", out _).Should().BeTrue();
        catalog.TryGet("Citizen/one", out _).Should().BeFalse();
        catalog.TryGet("citizen/../citizen/one", out _).Should().BeFalse();
        catalog.TryGet(null, out _).Should().BeFalse();
    }

    [RequiresSymlinkFact]
    public void SymbolicLinks_ToAFileOrAFolder_AreSkipped_WithAWarning()
    {
        var outside = Path.Combine(_root, "outside");
        Directory.CreateDirectory(outside);
        var target = Path.Combine(outside, "secret.png");
        File.WriteAllBytes(target, AvatarImageBytes.Png());
        Write("citizen", "real.png", AvatarImageBytes.Png());
        File.CreateSymbolicLink(Path.Combine(_root, "citizen", "linked.png"), target);
        Directory.CreateSymbolicLink(Path.Combine(_root, "influencer"), outside);

        var catalog = Load();

        catalog.Items.Select(item => item.Id).Should().Equal(
            ["citizen/real"], "a link could pull in a file from anywhere on the host, so only real files are served");
        Warnings().Should().Contain(message => message.Contains("linked.png", StringComparison.Ordinal)
            && message.Contains("symbolic links", StringComparison.Ordinal));
        Warnings().Should().Contain(message => message.Contains("influencer", StringComparison.Ordinal)
            && message.Contains("symbolic links", StringComparison.Ordinal));
    }

    private AvatarLibraryCatalog Load() => AvatarLibraryCatalog.Load(_root, Ceiling, _logger);

    [Fact]
    public void Dotfiles_AreNotAdmitted_AndNotWarnedAbout_EvenAValidPng()
    {
        Write("citizen", ".generated.json", Encoding.UTF8.GetBytes("{ \"generator\": \"generate.mjs\" }"));
        Write("citizen", ".hidden.png", AvatarImageBytes.Png());
        Write("citizen", "visible.png", AvatarImageBytes.Png());

        Load().Items.Select(item => item.Id).Should().Equal(["citizen/visible"], "a dotfile is generator bookkeeping, never an avatar");
        Warnings().Should().BeEmpty("a dotfile is skipped silently, not as a malformed avatar");
    }

    private string[] Warnings() =>
        _logger.Entries.Where(entry => entry.Level == LogLevel.Warning).Select(entry => entry.Message).ToArray();

    private void Write(string folder, string fileName, byte[] bytes)
    {
        var directory = Path.Combine(_root, folder);
        Directory.CreateDirectory(directory);
        File.WriteAllBytes(Path.Combine(directory, fileName), bytes);
    }
}

/// <summary>Minimal byte fixtures that sniff as each image type.</summary>
internal static class AvatarImageBytes
{
    public static byte[] Png(int length = 64)
    {
        var bytes = new byte[length];
        new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A }.CopyTo(bytes, 0);
        return bytes;
    }

    public static byte[] Jpeg(int length = 64)
    {
        var bytes = new byte[length];
        new byte[] { 0xFF, 0xD8, 0xFF, 0xE0 }.CopyTo(bytes, 0);
        return bytes;
    }

    public static byte[] WebP(int length = 64)
    {
        var bytes = new byte[length];
        Encoding.ASCII.GetBytes("RIFF").CopyTo(bytes, 0);
        BitConverter.GetBytes(length - 8).CopyTo(bytes, 4);
        Encoding.ASCII.GetBytes("WEBPVP8 ").CopyTo(bytes, 8);
        return bytes;
    }
}

/// <summary>
/// A fact that needs to create symbolic links. On Windows that takes Developer Mode or an elevated process; without it the
/// test is reported Skipped (never a silent pass).
/// </summary>
public sealed class RequiresSymlinkFactAttribute : FactAttribute
{
    private static readonly Lazy<bool> CanCreate = new(Probe);

    public RequiresSymlinkFactAttribute()
    {
        if (!CanCreate.Value)
        {
            Skip = "This machine cannot create symbolic links (on Windows: enable Developer Mode or run elevated).";
        }
    }

    private static bool Probe()
    {
        var folder = Path.Combine(Path.GetTempPath(), "pulse-symlink-probe-" + Guid.NewGuid().ToString("N"));
        try
        {
            Directory.CreateDirectory(folder);
            var target = Path.Combine(folder, "target.txt");
            File.WriteAllText(target, "x");
            File.CreateSymbolicLink(Path.Combine(folder, "link.txt"), target);
            return true;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or PlatformNotSupportedException)
        {
            return false;
        }
        finally
        {
            try
            {
                Directory.Delete(folder, recursive: true);
            }
            catch (IOException)
            {
            }
        }
    }
}
