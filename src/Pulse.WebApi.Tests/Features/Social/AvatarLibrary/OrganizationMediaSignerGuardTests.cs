namespace Pulse.WebApi.Tests.Features.Social.AvatarLibrary;

using System;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Http;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Media;
using Xunit;

/// <summary>
/// persona-management 05 (#57): the organization media signers refuse, BEFORE minting anything, an image that is not the
/// caller's organization's: another organization's row, a row whose blob sits under another organization's prefix, an
/// exercise-shaped blob name, or an unresolved organization (fail closed). Docker-free.
/// </summary>
public sealed class OrganizationMediaSignerGuardTests
{
    private static readonly Guid OwnOrganization = Guid.NewGuid();
    private static readonly Guid OtherOrganization = Guid.NewGuid();

    [Fact]
    public async Task TheLocalSigner_SignsTheCallersOwnImage()
    {
        var asset = Asset(OwnOrganization, OwnOrganization);

        var urls = await LocalSigner(OwnOrganization).GetReadUrlsAsync([asset], CancellationToken.None);

        urls[asset.Id].Should().EndWith("/dev-media/" + asset.BlobName);
    }

    [Fact]
    public async Task AnotherOrganizationsImage_IsRefused_ByEverySigner()
    {
        var foreign = Asset(OtherOrganization, OtherOrganization);

        await FluentActions.Awaiting(() => LocalSigner(OwnOrganization).GetReadUrlsAsync([foreign], CancellationToken.None))
            .Should().ThrowAsync<OrganizationScopeViolationException>();
        await FluentActions.Awaiting(() => new UnconfiguredOrganizationMediaUrlSigner(Context(OwnOrganization))
                .GetReadUrlsAsync([foreign], CancellationToken.None))
            .Should().ThrowAsync<OrganizationScopeViolationException>("the guard runs before the store-unavailable answer");
    }

    [Fact]
    public void ARowOfThisOrganization_WhoseBlobIsUnderAnotherOrganizationsPrefix_IsRefused()
    {
        var forged = Asset(OwnOrganization, OtherOrganization);

        FluentActions.Invoking(() => OrganizationMediaScopeGuard.EnsureInScope(Context(OwnOrganization), [forged]))
            .Should().Throw<OrganizationScopeViolationException>();
    }

    [Fact]
    public void AnExerciseBlobName_IsRefused()
    {
        var asset = Asset(OwnOrganization, OwnOrganization);
        asset.BlobName = MediaBlobNames.Build(Guid.NewGuid(), asset.Id, "png");

        FluentActions.Invoking(() => OrganizationMediaScopeGuard.EnsureInScope(Context(OwnOrganization), [asset]))
            .Should().Throw<OrganizationScopeViolationException>();
    }

    [Fact]
    public void AnUnresolvedOrganization_FailsClosed()
    {
        var asset = Asset(OwnOrganization, OwnOrganization);

        FluentActions.Invoking(() => OrganizationMediaScopeGuard.EnsureInScope(new OrganizationContext(), [asset]))
            .Should().Throw<OrganizationScopeViolationException>();
    }

    [Fact]
    public void OrganizationBlobNames_AreStorable_ButNeverValidExerciseMedia()
    {
        var name = MediaBlobNames.BuildOrganization(OwnOrganization, Guid.NewGuid(), "png");

        MediaBlobNames.IsValidOrganization(name).Should().BeTrue();
        MediaBlobNames.IsStorable(name).Should().BeTrue();
        MediaBlobNames.IsValid(name).Should().BeFalse("an organization blob is never accepted where exercise media is expected");
        MediaBlobNames.IsValidOrganization("org/" + OwnOrganization.ToString("D") + "/templates/../x.png").Should().BeFalse();
    }

    private static OrganizationContext Context(Guid organizationId) => new() { CurrentOrganizationId = organizationId };

    private static LocalOrganizationMediaUrlSigner LocalSigner(Guid organizationId)
    {
        var http = new DefaultHttpContext();
        http.Request.Scheme = "http";
        http.Request.Host = new HostString("localhost", 5000);
        return new LocalOrganizationMediaUrlSigner(Context(organizationId), new HttpContextAccessor { HttpContext = http });
    }

    private static OrganizationMediaAsset Asset(Guid rowOrganization, Guid blobOrganization)
    {
        var id = Guid.NewGuid();
        return new OrganizationMediaAsset
        {
            Id = id,
            OrganizationId = rowOrganization,
            Kind = MediaKinds.Image,
            ContentType = "image/png",
            BlobName = MediaBlobNames.BuildOrganization(blobOrganization, id, "png"),
            Bytes = 10,
            OriginalFileName = "a.png",
            UploadedByStaffUserId = Guid.NewGuid(),
            CreatedAt = DateTimeOffset.UtcNow,
        };
    }
}
