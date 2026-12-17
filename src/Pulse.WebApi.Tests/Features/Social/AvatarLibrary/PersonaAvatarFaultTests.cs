namespace Pulse.WebApi.Tests.Features.Social.AvatarLibrary;

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Features.Social.AvatarLibrary;
using Pulse.WebApi.Features.Social.PersonaLibrary;
using Pulse.WebApi.Tests.Features.Social;
using Xunit;

/// <summary>
/// persona-management 05 (#57) review folds: a storage outage degrades template avatars to "no avatar" instead of a 500.
/// The org signer failing during projection, and the Blob read / store failing during both best-effort copies (template
/// to exercise, persona to organization). Cancellation and scope violations still surface. Docker-free (EF in-memory).
/// </summary>
public sealed class PersonaAvatarFaultTests : IDisposable
{
    private readonly string _databaseName = $"avatar-faults-{Guid.NewGuid():N}";
    private readonly Guid _organizationId = Guid.NewGuid();
    private readonly Guid _exerciseId = Guid.NewGuid();
    private readonly PulseDbContext _db;
    private readonly InMemoryMediaStore _store = new();
    private readonly CapturingLogger<PersonaAvatarCopyService> _copyLogger = new();
    private readonly AvatarLibraryCatalog _catalog = AvatarLibraryCatalog.Load(
        Path.Combine(Path.GetTempPath(), "pulse-no-library-" + Guid.NewGuid().ToString("N")),
        MediaUploadOptions.DefaultImageMaxBytes,
        NullLogger.Instance);

    public PersonaAvatarFaultTests()
    {
        _db = new PulseDbContext(
            new DbContextOptionsBuilder<PulseDbContext>().UseInMemoryDatabase(_databaseName).Options,
            new ExerciseContext { CurrentExerciseId = _exerciseId },
            new OrganizationContext { CurrentOrganizationId = _organizationId });
    }

    public void Dispose() => _db.Dispose();

    [Fact]
    public async Task Project_WhenTheSignerFails_LeavesUploadAvatarsOut_KeepsLibraryAvatars_AndWarns()
    {
        var asset = await SeedOrganizationImageAsync();
        var logger = new CapturingLogger<PersonaTemplateAvatarService>();
        var service = AvatarService(new ThrowingOrganizationSigner(() => new InvalidOperationException("SAS outage")), logger);
        var upload = Template(mediaId: asset.Id);
        var library = Template(libraryId: "citizen/anyone");

        var avatars = await service.ProjectAsync(_organizationId, [upload, library]);

        avatars.Should().NotContainKey(upload.Id, "an unsigned upload reads as no avatar (the DTO's avatar is null)");
        avatars[library.Id].Source.Should().Be(PersonaTemplateAvatarDto.LibrarySource);
        logger.Entries.Should().Contain(entry => entry.Level == LogLevel.Warning && entry.Exception is InvalidOperationException);
    }

    [Fact]
    public async Task Project_AScopeViolationOrCancellation_StillThrows()
    {
        var asset = await SeedOrganizationImageAsync();
        var templates = new[] { Template(mediaId: asset.Id) };

        var scope = AvatarService(new ThrowingOrganizationSigner(() => new OrganizationScopeViolationException("outside")));
        await FluentActions.Awaiting(() => scope.ProjectAsync(_organizationId, templates))
            .Should().ThrowAsync<OrganizationScopeViolationException>("a scope violation is a bug, never 'no avatar'");

        var exerciseScope = AvatarService(new ThrowingOrganizationSigner(() => new ExerciseScopeViolationException("outside")));
        await FluentActions.Awaiting(() => exerciseScope.ProjectAsync(_organizationId, templates))
            .Should().ThrowAsync<ExerciseScopeViolationException>("the signer catch shares the copies' fault predicate");

        var cancelled = AvatarService(new ThrowingOrganizationSigner(() => new OperationCanceledException()));
        await FluentActions.Awaiting(() => cancelled.ProjectAsync(_organizationId, templates))
            .Should().ThrowAsync<OperationCanceledException>();
    }

    [Fact]
    public async Task CopyTemplateAvatar_WhenTheBlobReadFaults_ReturnsNull_AndWarns()
    {
        var templateId = await SeedTemplateWithUploadAsync();
        _store.ReadFault = new IOException("blob service unavailable");
        using var harness = new Pulse.WebApi.Tests.Features.Media.UploadHarness(participantKind: null, staffUserId: Guid.NewGuid(), store: _store);

        var copied = await CopyService(harness.Service).CopyTemplateAvatarToExerciseAsync(_organizationId, templateId);

        copied.Should().BeNull("the persona is created without an avatar");
        harness.AllAssets().Should().BeEmpty();
        _copyLogger.Entries.Should().Contain(entry =>
            entry.Level == LogLevel.Warning && entry.Message.Contains(templateId.ToString(), StringComparison.Ordinal));
    }

    [Fact]
    public async Task CopyTemplateAvatar_WhenTheImportStoreFaults_ReturnsNull()
    {
        var templateId = await SeedTemplateWithUploadAsync();
        _store.SaveFault = new IOException("blob service unavailable");
        using var harness = new Pulse.WebApi.Tests.Features.Media.UploadHarness(participantKind: null, staffUserId: Guid.NewGuid(), store: _store);

        var copied = await CopyService(harness.Service).CopyTemplateAvatarToExerciseAsync(_organizationId, templateId);

        copied.Should().BeNull();
        harness.AllAssets().Should().BeEmpty();
    }

    [Fact]
    public async Task CopyTemplateAvatar_WhenTheImportSaveFails_ThePersonaCreateStillSucceeds_WithoutAvatarOrMediaRow()
    {
        var templateId = await SeedTemplateWithUploadAsync();
        var saves = new Pulse.WebApi.Tests.Features.Channels.Publish.FailingSaveInterceptor();
        using var harness = new Pulse.WebApi.Tests.Features.Media.UploadHarness(
            participantKind: null, staffUserId: Guid.NewGuid(), store: _store, serviceInterceptor: saves);
        var blobsBefore = _store.Blobs.Keys.ToList();
        saves.FailNext = true;

        var copied = await CopyService(harness.Service).CopyTemplateAvatarToExerciseAsync(_organizationId, templateId);

        copied.Should().BeNull("a failed import commit is 'no avatar'");
        harness.Db.ChangeTracker.Entries<MediaAsset>().Should().BeEmpty("the failed row is detached, not left Added");

        // The persona create's own SaveChanges on the SAME scoped context must not resurrect the import's row.
        harness.Db.Personas.Add(new Persona
        {
            Id = Guid.NewGuid(),
            ExerciseId = harness.ExerciseId,
            DisplayName = "From template",
            Handle = "from_template",
            Kind = "citizen",
            PersonaTemplateId = templateId,
            AvatarMediaId = copied,
        });
        await FluentActions.Awaiting(() => harness.Db.SaveChangesAsync()).Should().NotThrowAsync();

        harness.AllAssets().Should().BeEmpty("no media row points at the deleted blob");
        _store.Blobs.Keys.Should().BeEquivalentTo(blobsBefore, "the imported blob was cleaned up");
    }

    [Fact]
    public async Task CopyTemplateAvatar_AScopeViolationOrCancellation_StillThrows()
    {
        var templateId = await SeedTemplateWithUploadAsync();
        using var harness = new Pulse.WebApi.Tests.Features.Media.UploadHarness(participantKind: null, staffUserId: Guid.NewGuid(), store: _store);
        var service = CopyService(harness.Service);

        _store.ReadFault = new ExerciseScopeViolationException("outside");
        await FluentActions.Awaiting(() => service.CopyTemplateAvatarToExerciseAsync(_organizationId, templateId))
            .Should().ThrowAsync<ExerciseScopeViolationException>();

        _store.ReadFault = new OrganizationScopeViolationException("outside");
        await FluentActions.Awaiting(() => service.CopyTemplateAvatarToExerciseAsync(_organizationId, templateId))
            .Should().ThrowAsync<OrganizationScopeViolationException>();

        _store.ReadFault = new OperationCanceledException();
        await FluentActions.Awaiting(() => service.CopyTemplateAvatarToExerciseAsync(_organizationId, templateId))
            .Should().ThrowAsync<OperationCanceledException>();
    }

    [Fact]
    public async Task CopyPersonaAvatar_WhenTheBlobReadFaults_ReturnsNull_AndWarns()
    {
        var mediaId = await SeedExerciseImageAsync();
        _store.ReadFault = new IOException("blob service unavailable");
        using var harness = new Pulse.WebApi.Tests.Features.Media.UploadHarness(participantKind: null, staffUserId: Guid.NewGuid(), store: _store);

        var copied = await CopyService(harness.Service).CopyExerciseImageToOrganizationAsync(_exerciseId, mediaId, Caller());

        copied.Should().BeNull("the template is saved without an avatar");
        (await _db.OrganizationMediaAssets.IgnoreQueryFilters().CountAsync()).Should().Be(0);
        _copyLogger.Entries.Should().Contain(entry =>
            entry.Level == LogLevel.Warning && entry.Message.Contains(mediaId.ToString(), StringComparison.Ordinal));
    }

    [Fact]
    public async Task CopyPersonaAvatar_WhenTheImportStoreFaults_ReturnsNull_AndWritesNoRow()
    {
        var mediaId = await SeedExerciseImageAsync();
        _store.SaveFault = new IOException("blob service unavailable");
        using var harness = new Pulse.WebApi.Tests.Features.Media.UploadHarness(participantKind: null, staffUserId: Guid.NewGuid(), store: _store);

        var copied = await CopyService(harness.Service).CopyExerciseImageToOrganizationAsync(_exerciseId, mediaId, Caller());

        copied.Should().BeNull();
        (await _db.OrganizationMediaAssets.IgnoreQueryFilters().CountAsync()).Should().Be(0);
    }

    [Fact]
    public async Task CopyPersonaAvatar_WhenTheImportSaveFails_TheTemplateSaveStillSucceeds_WithoutAvatarOrMediaRow()
    {
        var mediaId = await SeedExerciseImageAsync();
        var saves = new Pulse.WebApi.Tests.Features.Channels.Publish.FailingSaveInterceptor();
        using var db = new PulseDbContext(
            new DbContextOptionsBuilder<PulseDbContext>().UseInMemoryDatabase(_databaseName).AddInterceptors(saves).Options,
            new ExerciseContext { CurrentExerciseId = _exerciseId },
            new OrganizationContext { CurrentOrganizationId = _organizationId });
        using var harness = new Pulse.WebApi.Tests.Features.Media.UploadHarness(participantKind: null, staffUserId: Guid.NewGuid(), store: _store);
        var blobsBefore = _store.Blobs.Keys.ToList();
        saves.FailNext = true;

        var copied = await CopyService(harness.Service, db).CopyExerciseImageToOrganizationAsync(_exerciseId, mediaId, Caller());

        copied.Should().BeNull("a failed import commit is 'no avatar'");
        db.ChangeTracker.Entries<OrganizationMediaAsset>().Should().BeEmpty("the failed row is detached, not left Added");

        // The save-to-library's own SaveChanges on the SAME scoped context must not resurrect the import's row.
        var template = Template(mediaId: copied);
        db.PersonaTemplates.Add(template);
        await FluentActions.Awaiting(() => db.SaveChangesAsync()).Should().NotThrowAsync();

        (await _db.OrganizationMediaAssets.IgnoreQueryFilters().CountAsync()).Should().Be(0, "no media row points at the deleted blob");
        (await _db.PersonaTemplates.IgnoreQueryFilters().SingleAsync(row => row.Id == template.Id))
            .AvatarOrganizationMediaId.Should().BeNull();
        _store.Blobs.Keys.Should().BeEquivalentTo(blobsBefore, "the imported blob was cleaned up");
    }

    [Fact]
    public async Task CopyPersonaAvatar_AScopeViolationOrCancellation_StillThrows()
    {
        var mediaId = await SeedExerciseImageAsync();
        using var harness = new Pulse.WebApi.Tests.Features.Media.UploadHarness(participantKind: null, staffUserId: Guid.NewGuid(), store: _store);
        var service = CopyService(harness.Service);

        _store.ReadFault = new ExerciseScopeViolationException("outside");
        await FluentActions.Awaiting(() => service.CopyExerciseImageToOrganizationAsync(_exerciseId, mediaId, Caller()))
            .Should().ThrowAsync<ExerciseScopeViolationException>();

        _store.ReadFault = null;
        _store.SaveFault = new OrganizationScopeViolationException("outside");
        await FluentActions.Awaiting(() => service.CopyExerciseImageToOrganizationAsync(_exerciseId, mediaId, Caller()))
            .Should().ThrowAsync<OrganizationScopeViolationException>();

        _store.SaveFault = new OperationCanceledException();
        await FluentActions.Awaiting(() => service.CopyExerciseImageToOrganizationAsync(_exerciseId, mediaId, Caller()))
            .Should().ThrowAsync<OperationCanceledException>();
    }

    private PersonaTemplateAvatarService AvatarService(
        IOrganizationMediaUrlSigner signer, ILogger<PersonaTemplateAvatarService>? logger = null) =>
        new(_db, _catalog, signer, logger ?? NullLogger<PersonaTemplateAvatarService>.Instance);

    private PersonaAvatarCopyService CopyService(MediaUploadService uploadService, PulseDbContext? db = null) =>
        new(
            db ?? _db,
            _catalog,
            uploadService,
            new OrganizationMediaService(
                db ?? _db,
                _store,
                new FakeOrganizationMediaUrlSigner(new OrganizationContext { CurrentOrganizationId = _organizationId }),
                TimeProvider.System,
                Microsoft.Extensions.Options.Options.Create(new MediaUploadOptions()),
                NullLogger<OrganizationMediaService>.Instance),
            _store,
            _copyLogger);

    private PersonaLibraryCaller Caller() => new(_organizationId, Guid.NewGuid());

    private PersonaTemplate Template(string? libraryId = null, Guid? mediaId = null) => new()
    {
        Id = Guid.NewGuid(),
        OrganizationId = _organizationId,
        DisplayName = "Template",
        Handle = $"t_{Guid.NewGuid():N}"[..20],
        AvatarLibraryId = libraryId,
        AvatarOrganizationMediaId = mediaId,
    };

    private async Task<OrganizationMediaAsset> SeedOrganizationImageAsync()
    {
        var id = Guid.NewGuid();
        var asset = new OrganizationMediaAsset
        {
            Id = id,
            OrganizationId = _organizationId,
            Kind = MediaKinds.Image,
            ContentType = "image/png",
            BlobName = MediaBlobNames.BuildOrganization(_organizationId, id, "png"),
            Bytes = 64,
            OriginalFileName = "seeded.png",
            UploadedByStaffUserId = Guid.NewGuid(),
            CreatedAt = DateTimeOffset.UtcNow,
        };
        _store.Blobs[asset.BlobName] = (asset.ContentType, AvatarImageBytes.Png());
        _db.OrganizationMediaAssets.Add(asset);
        await _db.SaveChangesAsync();
        _db.ChangeTracker.Clear();
        return asset;
    }

    private async Task<Guid> SeedTemplateWithUploadAsync()
    {
        var asset = await SeedOrganizationImageAsync();
        var template = Template(mediaId: asset.Id);
        _db.PersonaTemplates.Add(template);
        await _db.SaveChangesAsync();
        _db.ChangeTracker.Clear();
        return template.Id;
    }

    private async Task<Guid> SeedExerciseImageAsync()
    {
        var id = Guid.NewGuid();
        var blobName = MediaBlobNames.Build(_exerciseId, id, "png");
        _store.Blobs[blobName] = ("image/png", AvatarImageBytes.Png());
        _db.MediaAssets.Add(new MediaAsset
        {
            Id = id,
            ExerciseId = _exerciseId,
            Kind = MediaKinds.Image,
            ContentType = "image/png",
            BlobName = blobName,
            Bytes = 64,
            OriginalFileName = "persona-avatar.png",
            UploadedByHumanId = "avatar-test",
            CreatedScenarioTime = DateTimeOffset.UtcNow,
            CreatedWallClock = DateTimeOffset.UtcNow,
        });
        await _db.SaveChangesAsync();
        _db.ChangeTracker.Clear();
        return id;
    }

    /// <summary>An organization signer that always throws the given exception.</summary>
    private sealed class ThrowingOrganizationSigner(Func<Exception> fault) : IOrganizationMediaUrlSigner
    {
        public Task<IReadOnlyDictionary<Guid, string>> GetReadUrlsAsync(
            IReadOnlyCollection<OrganizationMediaAsset> assets, CancellationToken cancellationToken) =>
            Task.FromException<IReadOnlyDictionary<Guid, string>>(fault());
    }
}
