namespace Pulse.WebApi.Features.Press;

using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Enablement;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Media.Documents;
using Pulse.WebApi.Features.Press.Approval;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Evaluation;
using Pulse.WebApi.Features.Press.Kind;
using Pulse.WebApi.Features.Press.Outlets;
using Pulse.WebApi.Features.Press.Publishing;

/// <summary>
/// The press room's one DI entry point (E5), called once from the orchestrator-owned <c>Program.cs</c>. Each backend
/// press story adds its registrations here, guarded by <c>PressCompositionRootWiringTests</c>.
/// </summary>
public static class PressServiceCollectionExtensions
{
    /// <summary>Registers the press room's services.</summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection, for chaining.</returns>
    public static IServiceCollection AddPress(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        // --- Story 06 (#742): the approval gate. FIRST, so the story 01/05 seam defaults below (TryAdd) become no-ops. ---
        services.AddPressApproval();

        // Story 01: the `release` kind (FC-7). Scoped, so validation reads the exercise's own personas and media; TryAdd
        // keeps a second call from registering it twice.
        services.TryAddEnumerable(ServiceDescriptor.Scoped<IContentKindDescriptor, ReleaseKindDescriptor>());

        // Story 01: the PC-4 seam defaults. Story 06 replaces the approval gate, story 12 the reaction hook
        // (RemoveAll + add, or register before AddPress()).
        services.TryAddScoped<IReleaseApprovalGate, PassThroughReleaseApprovalGate>();
        services.TryAddScoped<IReleaseReactionHook, NoOpReleaseReactionHook>();

        // Story 01: org newsrooms under The Wire Room (PRS-012), for exercise setup and story 04's grant path.
        services.TryAddScoped<IOrgNewsroomProvisioner, OrgNewsroomProvisioner>();

        // Story 04: who may release as which org (the ONLY place it is decided), the author service, the participant
        // document gate (REPLACES story 02's default deny whatever order the slices register in), and the routes'
        // dependencies (the exercise-facts read, the paused-world write gate).
        services.TryAddScoped<IReleaseOrgResolver, ReleaseOrgResolver>();
        services.TryAddScoped<ExerciseFactsReader>();
        services.TryAddSingleton(TimeProvider.System);
        services.TryAddParticipantWriteGate();
        services.AddChannelEnablement();
        services.Replace(ServiceDescriptor.Scoped<IDocumentUploadAuthorizer, PressDocumentUploadAuthorizer>());

        // AddRateLimiter's AddPolicy throws on a duplicate name, so the policy (and the author service that marks it) is
        // registered once however often AddPress() runs; enforcement is the single app.UseRateLimiter() in Program.cs.
        if (!services.Any(descriptor => descriptor.ServiceType == typeof(ReleaseAuthorService)))
        {
            services.AddScoped<ReleaseAuthorService>();
            services.AddRateLimiter(options =>
            {
                options.AddPolicy<string, PressWriteRateLimiterPolicy>(PressWriteRateLimiterPolicy.PolicyName);

                // Story 05: the confirm verbs have their own bucket, so autosave traffic can never 429 a publish.
                options.AddPolicy<string, PressConfirmRateLimiterPolicy>(PressConfirmRateLimiterPolicy.PolicyName);
            });
        }

        // Story 05: the publish verbs, and the story 06 seams they call (approval settings, approver notices, the audit
        // trail). TryAdd: story 06 replaces each by registering its own first (or RemoveAll + add).
        services.TryAddScoped<IPressApprovalSettings, ApprovalOffPressApprovalSettings>();
        services.TryAddScoped<IApprovalNotifier, NoOpApprovalNotifier>();
        services.TryAddScoped<IPressAuditTrail, NoOpPressAuditTrail>();
        services.TryAddScoped<ReleasePublishService>();

        // ---- Story 12 (#748) BEGIN: release telemetry, evaluation and the reaction hook (Features/Press/Evaluation). ----
        // The PressReleaseObserver (F04 observer -> every IReleaseReactionHook), the IReleaseAuditReader default (story 06
        // replaces it with its PressReleaseEvent-backed reader), the disclosure source and the evaluator read model.
        services.AddPressEvaluation();
        // ---- Story 12 END. ----

        return services;
    }
}
