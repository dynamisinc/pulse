namespace Pulse.WebApi.Tests.Features.Press.Conformance;

using System.Threading.Tasks;
using Pulse.WebApi.Tests.Data;

/// <summary>
/// Press-room story 15 (#751): the standing isolation, authorization, leak and portal-row suites re-run on the REAL SQL
/// Server provider (the migrated <see cref="MsSqlContainerFixture"/> database: global query filters, unique indexes,
/// transactions and collation as deployed). Each test is the same body its in-memory twin runs as a plain <c>[Fact]</c>;
/// here they are <c>[RequiresDockerFact]</c> — Testcontainers in CI, <c>PULSE_TEST_SQL_CONNECTION</c> (e.g. LocalDB)
/// locally, an honest Skipped otherwise.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class PressConformanceSqlTests
{
    private readonly MsSqlContainerFixture _fixture;

    public PressConformanceSqlTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public Task Isolation_EveryRegisteredRoute_FromAnotherExercise_IsTheBare404ForIds_AndNamesNothingOfThisExercise() =>
        RunAsync(PressIsolationConformanceTests.EveryRegisteredRoute_FromAnotherExercise_IsTheBare404ForIds_AndNamesNothingOfThisExerciseCore);

    [RequiresDockerFact]
    public Task Isolation_AnExerciseIdInTheQueryOrBody_IsIgnored_TheScopeIsTheSessions() =>
        RunAsync(PressIsolationConformanceTests.AnExerciseIdInTheQueryOrBody_IsIgnored_TheScopeIsTheSessionsCore);

    [RequiresDockerFact]
    public Task Isolation_APressDisabledExercise_AnswersEveryParticipantRoute_WithTheSame404_AsAnUnknownId() =>
        RunAsync(PressIsolationConformanceTests.APressDisabledExercise_AnswersEveryParticipantRoute_WithTheSame404_AsAnUnknownIdCore);

    [RequiresDockerFact]
    public Task Authorization_EveryRegisteredRoute_AnswersEveryCaller_AsItsAudienceAllows() =>
        RunAsync(PressAuthorizationConformanceTests.EveryRegisteredRoute_AnswersEveryCaller_AsItsAudienceAllowsCore);

    [RequiresDockerFact]
    public Task Authorization_AnotherOrgsPio_NeverSeesThisOrgsDrafts_EvenWhenAskingForTheOrgByName() =>
        RunAsync(PressAuthorizationConformanceTests.AnotherOrgsPio_NeverSeesThisOrgsDrafts_EvenWhenAskingForTheOrgByNameCore);

    [RequiresDockerFact]
    public Task Authorization_NoParticipant_RetractsCorrectsOrSilentlyRewritesARelease_TheirOwnIncluded() =>
        RunAsync(PressAuthorizationConformanceTests.NoParticipant_RetractsCorrectsOrSilentlyRewritesARelease_TheirOwnIncludedCore);

    [RequiresDockerFact]
    public Task Leak_EveryReleaseState_SerializesNoStaffFieldWallClockApprovalInternalOrAbsoluteUrl() =>
        RunAsync(PressLeakConformanceTests.EveryReleaseState_SerializesNoStaffFieldWallClockApprovalInternalOrAbsoluteUrlCore);

    [RequiresDockerFact]
    public Task PortalRow_EveryPortalRowSource_ListsOnlyLivePublishedReleases_WithANonEmptyDekAndThePublishingOrgAsOutlet() =>
        RunAsync(PressPortalRowInvariantTests.EveryPortalRowSource_ListsOnlyLivePublishedReleases_WithANonEmptyDekAndThePublishingOrgAsOutletCore);

    [RequiresDockerFact]
    public Task PortalRow_EveryRelease_IsFiledUnderItsOrgsNewsroom_UnderTheWireRoom_NeverTheWireRoomItself() =>
        RunAsync(PressPortalRowInvariantTests.EveryRelease_IsFiledUnderItsOrgsNewsroom_UnderTheWireRoom_NeverTheWireRoomItselfCore);

    [RequiresDockerFact]
    public Task Isolation_TheApproverInbox_RoutedByRole_ListsNoOtherExercisesApprovals() =>
        RunAsync(PressIsolationConformanceTests.TheApproverInbox_RoutedByRole_ListsNoOtherExercisesApprovalsCore);

    [RequiresDockerFact]
    public Task Isolation_TheEvaluatorReadModel_EveryTelemetryRead_ReadsOnlyItsOwnExercise_EvenForRowsNamingItsRelease() =>
        RunAsync(PressIsolationConformanceTests.TheEvaluatorReadModel_EveryTelemetryRead_ReadsOnlyItsOwnExercise_EvenForRowsNamingItsReleaseCore);

    [RequiresDockerFact]
    public Task Hostile_ACitizenReadingThePublishedRelease_GetsASignedAttachmentUrl_ThatDownloadsAsAnAttachment() =>
        RunAsync(PressHostileContentConformanceTests.ACitizenReadingThePublishedRelease_GetsASignedAttachmentUrl_ThatDownloadsAsAnAttachmentCore);

    [RequiresDockerFact]
    public Task Authorization_APendingReleasesPdf_IsSignedForItsRoutedApprover_AndNamedToNoOneElse() =>
        RunAsync(PressApprovalDocumentConformanceTests.APendingReleasesPdf_IsSignedForItsRoutedApprover_AndNamedToNoOneElseCore);

    [RequiresDockerFact]
    public Task Authoring_ARefusedEmbargo_ReadsBackToItsAuthor_WithTheDueTimeOnly_AndRetiresOnTheNextAttempt() =>
        RunAsync(PressScheduleRefusedConformanceTests.ARefusedEmbargo_ReadsBackToItsAuthor_WithTheDueTimeOnly_AndRetiresOnTheNextAttemptCore);

    private async Task RunAsync(System.Func<PressConformanceHost, Task> body)
    {
        using var host = new PressConformanceHost(_fixture.ConnectionString!);
        await body(host);
    }
}
