namespace Pulse.WebApi.Tests.Features.Channels.Social;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Social;
using Pulse.WebApi.Features.Social;
using Pulse.WebApi.Tests.Features.Channels.Publish;

/// <summary>
/// Story 18's Docker-free world: the publish funnel exactly as <c>AddChannels()</c> wires it, with the REAL paired poster
/// and the REAL post ingest funnel behind it (<see cref="FunnelHarness"/> with <c>realPairedPoster</c>), plus helpers to
/// pair an outlet with a persona and to read posts and events back.
/// </summary>
internal static class PairedPostWorld
{
    /// <summary>The persona handle the news outlet posts as.</summary>
    public const string PersonaHandle = "@newsline7";

    /// <summary>A harness with the real poster; <paramref name="configure"/> runs after <c>AddChannels()</c>.</summary>
    public static FunnelHarness Create(Action<IServiceCollection>? configure = null) =>
        FunnelHarness.Create(configure, realPairedPoster: true);

    /// <summary>A harness whose post funnel call always refuses (the "funnel refusal" path).</summary>
    public static FunnelHarness CreateRefusing(RefusingPairedPostPublisher refusing) =>
        Create(services =>
        {
            services.RemoveAll<IPairedPostPublisher>();
            services.AddScoped<IPairedPostPublisher>(_ => refusing);
        });

    /// <summary>Adds a persona in <paramref name="personaExercise"/> and pairs it with <paramref name="outletId"/> (in A).</summary>
    public static async Task<Guid> PairAsync(FunnelHarness harness, Guid outletId, Guid? personaExercise = null, string handle = PersonaHandle)
    {
        var personaId = await AddPersonaAsync(harness, personaExercise ?? harness.ExerciseId, handle);
        await SetPairedPersonaAsync(harness, outletId, personaId);
        return personaId;
    }

    /// <summary>Adds a persona to <paramref name="exerciseId"/> and returns its id.</summary>
    public static async Task<Guid> AddPersonaAsync(FunnelHarness harness, Guid exerciseId, string handle = PersonaHandle)
    {
        using var scope = harness.In(exerciseId);
        var persona = new Persona
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            Handle = handle,
            DisplayName = "Newsline 7",
            Kind = "organization",
            CreatedByStaffUserId = Guid.NewGuid(), // the persona's owner: never the acting human of a post
        };
        scope.Db.Personas.Add(persona);
        await scope.Db.SaveChangesAsync();
        return persona.Id;
    }

    /// <summary>Points an outlet of A at a persona id (any id: the poster must resolve it in scope).</summary>
    public static async Task SetPairedPersonaAsync(FunnelHarness harness, Guid outletId, Guid? personaId)
    {
        using var scope = harness.InA();
        var outlet = await scope.Db.Outlets.SingleAsync(candidate => candidate.Id == outletId);
        outlet.PairedPersonaId = personaId;
        await scope.Db.SaveChangesAsync();
    }

    /// <summary>Enables the content channels for exercise A (the link-preview resolver checks the target channel).</summary>
    public static async Task EnableChannelsAsync(FunnelHarness harness)
    {
        using var scope = harness.InA();
        var exercise = await scope.Db.Exercises.SingleAsync(candidate => candidate.Id == harness.ExerciseId);
        exercise.EnabledChannels = "social,news,press,weather";
        await scope.Db.SaveChangesAsync();
    }

    /// <summary>Publishes an item in A with a paired post request.</summary>
    public static async Task<ContentPublishResult> PublishPairedAsync(
        FunnelHarness harness, string itemId, string? text = null, ContentCaller? caller = null)
    {
        using var scope = harness.InA();
        return await scope.Funnel.PublishAsync(
            Guid.Parse(itemId),
            new PublishOptions { PairedPost = new PairedPostOptions { Text = text } },
            caller ?? FunnelHarness.Controller);
    }

    /// <summary>Every post of <paramref name="exerciseId"/>, through the central filter.</summary>
    public static async Task<List<Post>> PostsAsync(FunnelHarness harness, Guid exerciseId)
    {
        using var scope = harness.In(exerciseId);
        return await scope.Db.Posts.AsNoTracking().ToListAsync();
    }

    /// <summary>Every post row in the store, bypassing the filter (proves a zero is the door, not an empty table).</summary>
    public static async Task<List<Post>> AllPostsAsync(FunnelHarness harness)
    {
        using var scope = harness.InA();
        return await scope.Db.Posts.IgnoreQueryFilters().AsNoTracking().ToListAsync();
    }

    /// <summary>Every telemetry event in the store, bypassing the filter.</summary>
    public static async Task<List<TelemetryEvent>> AllEventsAsync(FunnelHarness harness)
    {
        using var scope = harness.InA();
        return await scope.Db.TelemetryEvents.IgnoreQueryFilters().AsNoTracking().ToListAsync();
    }
}

/// <summary>A post funnel call that refuses every post, counting its calls (the funnel-refusal path; never retried).</summary>
internal sealed class RefusingPairedPostPublisher : IPairedPostPublisher
{
    public int Calls { get; private set; }

    public Task<PostIngestResult> PublishAsync(
        CreatePostRequest request,
        PostAttribution attribution,
        SharedContentReference share,
        CancellationToken cancellationToken = default)
    {
        Calls++;
        return Task.FromResult(PostIngestResult.Invalid("text is required."));
    }
}
