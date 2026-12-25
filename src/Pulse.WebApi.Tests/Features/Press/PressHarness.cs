namespace Pulse.WebApi.Tests.Features.Press;

using System;
using System.Collections.Generic;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Press;
using Pulse.WebApi.Features.Press.Approval;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Identity.Staff;

/// <summary>
/// Press story 01 test host: the F04 funnel harness (two exercises over the EF in-memory provider; exercise A has The
/// Wire Room) with the REAL <c>AddPress()</c> registrations in place of the funnel's test <c>release</c> descriptor, plus
/// seeding helpers for org personas, PIO grants and media assets.
/// </summary>
internal sealed class PressHarness : IDisposable
{
    private readonly StaffHolder _staff = new();

    /// <summary>Builds the harness.</summary>
    /// <param name="realPairedPoster">Use the REAL F18 paired poster instead of the funnel harness's recording fake.</param>
    /// <param name="configure">Story 12: extra registrations applied after <c>AddPress()</c> (for example a reaction hook).</param>
    public PressHarness(bool realPairedPoster = false, Action<IServiceCollection>? configure = null)
    {
        Funnel = FunnelHarness.Create(
            services =>
            {
                services.RemoveAll<IContentKindDescriptor>();
                services.AddScoped<IContentKindDescriptor>(_ => new TestKindDescriptor(
                    ChannelVocabulary.KindArticle, ChannelVocabulary.News, ISanitizerProfileRegistry.RichBasic));
                services.AddPress();
                services.TryAddScoped<ExerciseFactsReader>();

                // Story 06: FunnelHarness pins the gate list to its own test gates; add the REAL publish-time approval gate
                // AddPress() registers, so every press test runs the funnel exactly as production does.
                services.TryAddScoped<ReleaseApprovalPublishGate>();
                services.RemoveAll<IEnumerable<IContentPublishGate>>();
                services.AddScoped<IEnumerable<IContentPublishGate>>(
                    sp => [.. Funnel!.Gates, sp.GetRequiredService<ReleaseApprovalPublishGate>()]);
                services.RemoveAll<ICurrentStaffSessionAccessor>();
                services.AddScoped<ICurrentStaffSessionAccessor>(_ => new StubCurrentStaffSessionAccessor(
                    _staff.StaffUserId is { } staff ? new CurrentStaffSession { SessionId = Guid.NewGuid(), StaffUserId = staff } : null));
                configure?.Invoke(services);
            },
            realPairedPoster: realPairedPoster);
    }

    public FunnelHarness Funnel { get; }

    public Guid ExerciseId => Funnel.ExerciseId;

    public Guid OtherExerciseId => Funnel.OtherExerciseId;

    /// <summary>The Wire Room of exercise A.</summary>
    public Guid WireRoomId => Funnel.PressOutletId;

    /// <summary>The staff user behind the next scope, or null for a participant-session call.</summary>
    public Guid? StaffUserId
    {
        get => _staff.StaffUserId;
        set => _staff.StaffUserId = value;
    }

    public FunnelHarness.Scope In(Guid? exerciseId) => Funnel.In(exerciseId);

    public FunnelHarness.Scope InA() => Funnel.InA();

    public IOrgNewsroomProvisioner Provisioner(FunnelHarness.Scope scope) =>
        scope.Services.GetRequiredService<IOrgNewsroomProvisioner>();

    /// <summary>Seeds an org persona in <paramref name="exerciseId"/>, optionally granted to a PIO enrollment.</summary>
    public async Task<Guid> AddOrgAsync(
        Guid exerciseId, string displayName, string handle, bool pio = true, Guid? avatarMediaId = null)
    {
        using var scope = In(exerciseId);
        var persona = new Persona
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            DisplayName = displayName,
            Handle = handle,
            Kind = "org",
            AvatarMediaId = avatarMediaId,
        };
        scope.Db.Personas.Add(persona);
        if (pio)
        {
            scope.Db.Enrollments.Add(new Enrollment
            {
                Id = Guid.NewGuid(),
                ExerciseId = exerciseId,
                Role = EnrollmentRoles.Pio,
                PersonaId = persona.Id,
                CreatedAt = FunnelHarness.WallStart,
            });
        }

        await scope.Db.SaveChangesAsync();
        return persona.Id;
    }

    /// <summary>
    /// Story 04: seeds a participant account for <paramref name="humanId"/> in <paramref name="exerciseId"/>, linked to a
    /// fresh enrollment of <paramref name="role"/> playing <paramref name="personaId"/> (the grant chain the resolver reads).
    /// </summary>
    public async Task<Guid> AddAuthorAsync(
        Guid exerciseId,
        Guid? personaId,
        string? humanId,
        string displayName = "Jordan Alvarez",
        string role = EnrollmentRoles.Pio,
        bool disabled = false,
        bool enrollmentDeleted = false)
    {
        using var scope = In(exerciseId);
        var enrollment = new Enrollment
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            Role = role,
            PersonaId = personaId,
            CreatedAt = FunnelHarness.WallStart,
            DeletedAt = enrollmentDeleted ? FunnelHarness.WallStart : null,
        };
        var account = new Account
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            Username = "user-" + Guid.NewGuid().ToString("N")[..8],
            DisplayName = displayName,
            EnrollmentId = enrollment.Id,
            ActingHumanId = humanId,
            CreatedAt = FunnelHarness.WallStart,
            DisabledAt = disabled ? FunnelHarness.WallStart : null,
        };
        scope.Db.Enrollments.Add(enrollment);
        scope.Db.Accounts.Add(account);
        await scope.Db.SaveChangesAsync();
        return account.Id;
    }

    /// <summary>Seeds a media asset of <paramref name="kind"/> uploaded by <paramref name="uploadedBy"/>.</summary>
    public async Task<Guid> AddUploadAsync(Guid exerciseId, string kind, string uploadedBy, string fileName = "statement.pdf")
    {
        using var scope = In(exerciseId);
        var asset = ChannelRows.MediaAsset(exerciseId);
        asset.Kind = kind;
        asset.ContentType = kind == MediaKinds.Document ? "application/pdf" : "image/jpeg";
        asset.OriginalFileName = fileName;
        asset.UploadedByHumanId = uploadedBy;
        scope.Db.MediaAssets.Add(asset);
        await scope.Db.SaveChangesAsync();
        return asset.Id;
    }

    /// <summary>Seeds a media asset of <paramref name="kind"/> in <paramref name="exerciseId"/>.</summary>
    public async Task<Guid> AddMediaAsync(Guid exerciseId, string kind, string fileName = "statement.pdf", long bytes = 48_213)
    {
        using var scope = In(exerciseId);
        var asset = ChannelRows.MediaAsset(exerciseId);
        asset.Kind = kind;
        asset.ContentType = kind == MediaKinds.Document ? "application/pdf" : "image/jpeg";
        asset.OriginalFileName = fileName;
        asset.Bytes = bytes;
        scope.Db.MediaAssets.Add(asset);
        await scope.Db.SaveChangesAsync();
        return asset.Id;
    }

    /// <summary>The validation context the funnel builds for a write in <paramref name="scope"/>.</summary>
    public static PayloadValidationContext Context(FunnelHarness.Scope scope, Guid exerciseId) => new()
    {
        ExerciseId = exerciseId,
        Db = scope.Db,
        Services = scope.Services,
        TargetStatus = ChannelVocabulary.StatusDraft,
    };

    /// <summary>A valid PC-1 payload for <paramref name="orgPersonaId"/>.</summary>
    public static JsonObject Payload(Guid orgPersonaId) => new()
    {
        ["orgPersonaId"] = orgPersonaId.ToString(),
        ["inputPath"] = "rich",
        ["contact"] = new JsonObject
        {
            ["name"] = "Jordan Alvarez",
            ["title"] = "Public Information Officer",
            ["phone"] = "404-555-0142",
            ["email"] = "pio@fulton-em.example",
        },
        ["dateline"] = "FULTON COUNTY, Ga. —",
        ["boilerplate"] = "Fulton County Emergency Management coordinates the county's response.",
        ["crossPost"] = new JsonObject { ["text"] = "Shelters are open." },
        ["approval"] = new JsonObject { ["required"] = false },
    };

    public void Dispose() => Funnel.Dispose();

    private sealed class StaffHolder
    {
        public Guid? StaffUserId { get; set; }
    }
}
