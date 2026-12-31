namespace Pulse.WebApi.Data;

using System.Reflection;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// The first durable state in Pulse (COR-001, XC-004) — EF Core on Azure SQL. Beyond the original
/// walking-skeleton entities, the Phase-B2 identity tier now lives here too: <c>Account</c> and
/// <c>SharedCredential</c> (exercise-scoped) alongside the cross-exercise <c>StaffUser</c>,
/// <c>StaffAssignment</c>, and <c>Session</c> records (deliberately NOT <see cref="IExerciseScoped"/> —
/// each carries a plain <c>ExerciseId</c> and documents its exemption in its own remarks).
/// <c>Organization</c> — the CUSTOMER tenant tier above the exercise (exercise-isolation/11, COR-010) — now
/// lives here too, as a SECOND, independent scoping axis over <see cref="IOrganizationScoped"/>.
/// </summary>
/// <remarks>
/// <para>
/// <b>Create-then-extend seam.</b> This class is CREATED here; <c>exercise-isolation/01</c> (#44) EXTENDS
/// it next by adding the read-side global query filter (<c>HasQueryFilter</c>) in
/// <see cref="OnModelCreating"/>. A future builder must not stand up a second <see cref="DbContext"/>.
/// </para>
/// <para>
/// <b>Isolation is only half-done here.</b> This story delivers the SCHEMA half (non-nullable
/// <c>ExerciseId</c> enforced <c>NOT NULL</c> by the migration) and the WRITE-TIME half (the
/// <see cref="SaveChanges()"/> / <see cref="SaveChangesAsync(CancellationToken)"/> guard below). The
/// READ-side global query filter is <c>exercise-isolation/01</c>'s job — do not describe this as
/// "isolation is done".
/// </para>
/// <para>
/// <b>TWO independent scoping axes (exercise-isolation/11).</b> The always-Critical EXERCISE axis
/// (<see cref="IExerciseScoped"/>) is unchanged and untouched by the tenant work. A second, additive
/// ORGANIZATION axis (<see cref="IOrganizationScoped"/>) covers the org-owned shared-library assets the
/// exercise axis deliberately does not cover. The two are separately-keyed EF global filters that AND
/// together on any entity carrying both markers, and they fail closed independently — an unresolved tenant
/// can never widen an exercise scope, because the axes cover disjoint entity sets. Read
/// <see cref="IOrganizationScoped"/> for the full mechanism decision.
/// </para>
/// </remarks>
public class PulseDbContext : DbContext
{
    /// <summary>
    /// The EF Core filter KEY the organization (customer tenant) global query filter is registered under.
    /// Distinct from the exercise axis's anonymous (null) key so the two axes coexist and AND together
    /// instead of one silently replacing the other — see <see cref="ApplyOrganizationScopeFilter{TEntity}"/>.
    /// Public so the isolation tests can assert each axis by name.
    /// </summary>
    public const string OrganizationScopeFilterKey = "OrganizationScope";

    /// <summary>
    /// Open generic handle to <see cref="ApplyExerciseScopeAndSoftDeleteFilter{TEntity}"/>, resolved once and closed
    /// per <see cref="ISoftDeletable"/> CLR type in <see cref="OnModelCreating"/>.
    /// </summary>
    private static readonly MethodInfo ApplyExerciseScopeAndSoftDeleteFilterMethod =
        typeof(PulseDbContext).GetMethod(
            nameof(ApplyExerciseScopeAndSoftDeleteFilter),
            BindingFlags.Instance | BindingFlags.NonPublic)
        ?? throw new InvalidOperationException(
            $"Could not reflect {nameof(ApplyExerciseScopeAndSoftDeleteFilter)} — the soft-delete filter is unwired.");

    /// <summary>
    /// Open generic handle to <see cref="ApplyExerciseScopeFilter{TEntity}"/>, resolved once and closed
    /// per <see cref="IExerciseScoped"/> CLR type in <see cref="OnModelCreating"/>.
    /// </summary>
    private static readonly MethodInfo ApplyExerciseScopeFilterMethod =
        typeof(PulseDbContext).GetMethod(
            nameof(ApplyExerciseScopeFilter),
            BindingFlags.Instance | BindingFlags.NonPublic)
        ?? throw new InvalidOperationException(
            $"Could not reflect {nameof(ApplyExerciseScopeFilter)} — the read-side exercise scope filter is unwired.");

    /// <summary>
    /// Open generic handle to <see cref="ApplyOrganizationScopeFilter{TEntity}"/>, resolved once and closed
    /// per <see cref="IOrganizationScoped"/> CLR type in <see cref="OnModelCreating"/>.
    /// </summary>
    private static readonly MethodInfo ApplyOrganizationScopeFilterMethod =
        typeof(PulseDbContext).GetMethod(
            nameof(ApplyOrganizationScopeFilter),
            BindingFlags.Instance | BindingFlags.NonPublic)
        ?? throw new InvalidOperationException(
            $"Could not reflect {nameof(ApplyOrganizationScopeFilter)} — the read-side organization scope filter is unwired.");

    /// <summary>
    /// The exercise scope for the read-side global query filter, captured ONCE at construction. Fails
    /// closed to <see cref="Guid.Empty"/> when no scope is resolved (see the constructor).
    /// </summary>
    private readonly Guid _currentExerciseId;

    /// <summary>
    /// The CUSTOMER tenant scope for the second read-side global query filter, captured ONCE at
    /// construction. Fails closed to <see cref="Guid.Empty"/> when no organization is resolved.
    /// </summary>
    private readonly Guid _currentOrganizationId;

    /// <summary>Creates the context with externally-supplied options (DI / design-time / tests).</summary>
    /// <param name="options">The EF Core options (provider, connection string).</param>
    /// <param name="exerciseContext">
    /// The current exercise scope for the read-side global query filter. OPTIONAL/nullable so the
    /// design-time <see cref="PulseDbContextFactory"/> (which calls <c>new PulseDbContext(options)</c>) and
    /// tests that don't care about scoping still compile and work; at runtime <c>AddDbContext</c> injects
    /// the registered <see cref="IExerciseContext"/>. A <c>null</c> accessor — or a null
    /// <see cref="IExerciseContext.CurrentExerciseId"/> — means "no scope resolved" and fails closed.
    /// </param>
    /// <param name="organizationContext">
    /// The current CUSTOMER tenant for the second read-side global query filter (exercise-isolation/11).
    /// OPTIONAL/nullable for the same reasons, and with the same fail-closed collapse: a null accessor — or
    /// a null <see cref="IOrganizationContext.CurrentOrganizationId"/> — matches ZERO
    /// <see cref="IOrganizationScoped"/> rows, never all tenants. It CANNOT affect the exercise axis: the
    /// two axes cover disjoint entity sets.
    /// </param>
    public PulseDbContext(
        DbContextOptions<PulseDbContext> options,
        IExerciseContext? exerciseContext = null,
        IOrganizationContext? organizationContext = null)
        : base(options)
    {
        // Fail-closed capture (the always-Critical property): an unset scope collapses to Guid.Empty,
        // which the write-guard guarantees no scoped row ever carries — so the query filter matches zero
        // rows, never all exercises. Read the reasoning in full in OnModelCreating.
        _currentExerciseId = exerciseContext?.CurrentExerciseId ?? Guid.Empty;

        // The same fail-closed capture, one tier out (COR-010). Independent of the line above by design.
        _currentOrganizationId = organizationContext?.CurrentOrganizationId ?? Guid.Empty;
    }

    /// <summary>The customer tenants (COR-010) — the aggregate root of the OUTER isolation tier.</summary>
    public DbSet<Organization> Organizations => Set<Organization>();

    /// <summary>The exercise runs — the aggregate root / isolation scope.</summary>
    public DbSet<Exercise> Exercises => Set<Exercise>();

    /// <summary>The persona authoring library, shared across an ORGANIZATION's runs (XC-005 within the tenant).</summary>
    public DbSet<PersonaTemplate> PersonaTemplates => Set<PersonaTemplate>();

    /// <summary>
    /// Named sets of an organization's persona templates (persona-management 02, #54). Org-scoped
    /// (<see cref="IOrganizationScoped"/>), shared across the organization's runs like the templates.
    /// </summary>
    public DbSet<PersonaCast> PersonaCasts => Set<PersonaCast>();

    /// <summary>
    /// The templates of each <see cref="PersonaCast"/>, ordered (#54). Reached only through an org-filtered cast.
    /// </summary>
    public DbSet<PersonaCastMember> PersonaCastMembers => Set<PersonaCastMember>();

    /// <summary>Personas instantiated within a single exercise run.</summary>
    public DbSet<Persona> Personas => Set<Persona>();

    /// <summary>Posts authored within a single exercise run.</summary>
    public DbSet<Post> Posts => Set<Post>();

    /// <summary>The REAL follow graph — directed persona→persona edges within a single exercise run (SOC-051).</summary>
    public DbSet<Follow> Follows => Set<Follow>();

    /// <summary>Uploaded media files (images / videos) within a single exercise run (demo-polish B1). Exercise-scoped (<see cref="IExerciseScoped"/>).</summary>
    public DbSet<MediaAsset> MediaAssets => Set<MediaAsset>();

    /// <summary>Ordered media attachments on posts, with their alt text (demo-polish B1, DP-2). Exercise-scoped (<see cref="IExerciseScoped"/>).</summary>
    public DbSet<PostMediaItem> PostMediaItems => Set<PostMediaItem>();

    /// <summary>REAL like / repost reactions by personas on posts (SOC-030, demo-polish B1). Exercise-scoped (<see cref="IExerciseScoped"/>).</summary>
    public DbSet<PostReaction> PostReactions => Set<PostReaction>();

    /// <summary>The durable telemetry event store (XC-004).</summary>
    public DbSet<TelemetryEvent> TelemetryEvents => Set<TelemetryEvent>();

    /// <summary>The engine review-queue store — one row per generated burst awaiting/resolved review (E8 §8).</summary>
    public DbSet<EngineReviewItemEntity> EngineReviewItems => Set<EngineReviewItemEntity>();

    /// <summary>Provisioned, named participant accounts (COR-011). Exercise-scoped (<see cref="IExerciseScoped"/>).</summary>
    public DbSet<Account> Accounts => Set<Account>();

    /// <summary>Per-exercise shared view-only credentials (COR-015/COR-016). Exercise-scoped (<see cref="IExerciseScoped"/>).</summary>
    public DbSet<SharedCredential> SharedCredentials => Set<SharedCredential>();

    /// <summary>Staff human identities (COR-005/COR-014). NOT exercise-scoped — a staff human spans exercises.</summary>
    public DbSet<StaffUser> StaffUsers => Set<StaffUser>();

    /// <summary>
    /// The humans (identity-auth-roles/16, ADMIN-IDENTITY-MODEL §1.1). <see cref="IOrganizationOwned"/> resolution
    /// root — NOT centrally filtered; every read is <c>InOrganization</c>-bounded or carries a sweep exemption.
    /// </summary>
    public DbSet<Person> People => Set<Person>();

    /// <summary>
    /// Every role a person holds in an exercise (identity-auth-roles/16) — replaces <c>StaffAssignment</c>.
    /// Exercise-scoped (<see cref="IExerciseScoped"/>); cross-exercise org reads are explicit and TenantChecked.
    /// </summary>
    public DbSet<Enrollment> Enrollments => Set<Enrollment>();

    /// <summary>Organization-tier audit records (ADMIN-IDENTITY-MODEL §7.5). Org-scoped (<see cref="IOrganizationScoped"/>).</summary>
    public DbSet<OrgAuditEvent> OrgAuditEvents => Set<OrgAuditEvent>();

    /// <summary>Deleted exercises whose files are still to be removed (#581). Unscoped: the exercise is gone; no route reads it.</summary>
    public DbSet<DeletedExercise> DeletedExercises => Set<DeletedExercise>();

    /// <summary>
    /// Organization-owned images: persona template avatars (persona-management 05, #57). Org-scoped
    /// (<see cref="IOrganizationScoped"/>); never read by a participant surface.
    /// </summary>
    public DbSet<OrganizationMediaAsset> OrganizationMediaAssets => Set<OrganizationMediaAsset>();

    /// <summary>Single-use slugless sign-in org choices (ADMIN-IDENTITY-MODEL §1.2). Unscoped resolution root, looked up by token hash.</summary>
    public DbSet<LoginChoice> LoginChoices => Set<LoginChoice>();

    /// <summary>The password-verified candidates of a <see cref="LoginChoice"/>. Unscoped, read only through its choice.</summary>
    public DbSet<LoginChoiceCandidate> LoginChoiceCandidates => Set<LoginChoiceCandidate>();

    /// <summary>The work accounts staff sign in with. Unscoped: read before any organization is known.</summary>
    public DbSet<StaffWorkAccount> StaffWorkAccounts => Set<StaffWorkAccount>();

    /// <summary>
    /// Single-use invite / reset tokens (identity-auth-roles/21, ADMIN-IDENTITY-MODEL §3.3). <see cref="IOrganizationOwned"/>
    /// resolution root looked up by token hash — NOT centrally filtered; every other read is <c>InOrganization</c>-bounded.
    /// </summary>
    public DbSet<CredentialToken> CredentialTokens => Set<CredentialToken>();

    /// <summary>Persisted server-side sessions (COR-012). NOT exercise-scoped — looked up by opaque token pre-scope-resolution.</summary>
    public DbSet<Session> Sessions => Set<Session>();

    /// <summary>The scripted-post queue items (inject-queue/06). Exercise-scoped (<see cref="IExerciseScoped"/>).</summary>
    public DbSet<InjectItem> InjectItems => Set<InjectItem>();

    /// <summary>The scripted posts inside each queue item (inject-queue/06). Exercise-scoped (<see cref="IExerciseScoped"/>).</summary>
    public DbSet<InjectItemPost> InjectItemPosts => Set<InjectItemPost>();

    /// <summary>The per-exercise queue-membership token row (inject-queue/06). Exercise-scoped (<see cref="IExerciseScoped"/>).</summary>
    public DbSet<InjectQueueState> InjectQueueStates => Set<InjectQueueState>();

    /// <summary>Participants' personal sign-in links, one per account (easy-login/01, EL-5). Exercise-scoped (<see cref="IExerciseScoped"/>).</summary>
    public DbSet<ParticipantLink> ParticipantLinks => Set<ParticipantLink>();

    /// <summary>The hashed "word for the day", one per exercise per local date (easy-login/01, EL-9). Exercise-scoped (<see cref="IExerciseScoped"/>).</summary>
    public DbSet<ExerciseDayWord> ExerciseDayWords => Set<ExerciseDayWord>();

    /// <summary>The link guests join with, one per exercise (easy-login/15). Exercise-scoped (<see cref="IExerciseScoped"/>).</summary>
    public DbSet<ExerciseGroupLink> ExerciseGroupLinks => Set<ExerciseGroupLink>();

    /// <summary>The key that lets Cadence send and fire injects, one per exercise (#529). Exercise-scoped (<see cref="IExerciseScoped"/>).</summary>
    public DbSet<CadenceLinkKey> CadenceLinkKeys => Set<CadenceLinkKey>();

    /// <summary>One-time codes that sign staff in from Cadence. Unscoped: looked up by code hash before any exercise is known.</summary>
    public DbSet<CadenceSignOnCode> CadenceSignOnCodes => Set<CadenceSignOnCode>();

    /// <summary>The white-noise post pool (demo-feedback/01, DF-12). Exercise-scoped (<see cref="IExerciseScoped"/>).</summary>
    public DbSet<NoisePost> NoisePosts => Set<NoisePost>();

    /// <summary>Per-exercise steering runtime state that survives a restart (demo-feedback/17, DF-24). Exercise-scoped (<see cref="IExerciseScoped"/>).</summary>
    public DbSet<ExerciseRuntimeState> ExerciseRuntimeStates => Set<ExerciseRuntimeState>();

    /// <summary>The story live AI plays, one row per exercise (engine-content-seed/04). Exercise-scoped.</summary>
    public DbSet<ExerciseScenario> ExerciseScenarios => Set<ExerciseScenario>();

    /// <summary>The engine's lowering safety controls, one row per exercise (engine-runtime/07). Exercise-scoped.</summary>
    public DbSet<EngineSafetyState> EngineSafetyStates => Set<EngineSafetyState>();

    /// <summary>The edit history of participants' own posts (demo-feedback/17, DF-29..DF-31). Exercise-scoped (<see cref="IExerciseScoped"/>).</summary>
    public DbSet<PostEdit> PostEdits => Set<PostEdit>();

    /// <summary>Channel outlets — the in-fiction publishers (channels-foundation/01, FC-2). Exercise-scoped, soft-deleted.</summary>
    public DbSet<Outlet> Outlets => Set<Outlet>();

    /// <summary>Channel content — articles, releases, weather products (channels-foundation/01, FC-2). Exercise-scoped, soft-deleted.</summary>
    public DbSet<ContentItem> ContentItems => Set<ContentItem>();

    /// <summary>Content revision history (channels-foundation/01, FC-2). Exercise-scoped, soft-deleted.</summary>
    public DbSet<ContentItemRevision> ContentItemRevisions => Set<ContentItemRevision>();

    /// <summary>Content media attachments (channels-foundation/01, FC-2). Exercise-scoped, soft-deleted.</summary>
    public DbSet<ContentItemMedia> ContentItemMedia => Set<ContentItemMedia>();

    /// <summary>The persistent alert bar's alerts (channels-foundation/01, FC-2). Exercise-scoped, soft-deleted.</summary>
    public DbSet<ChannelAlert> ChannelAlerts => Set<ChannelAlert>();

    /// <summary>The portal's per-exercise settings row (exercise-portal PC-2, created by M1). Exercise-scoped.</summary>
    public DbSet<PortalConfig> PortalConfigs => Set<PortalConfig>();

    /// <summary>The portal's resources page entries (exercise-portal PC-2, created by M1). Exercise-scoped, soft-deleted.</summary>
    public DbSet<PortalResource> PortalResources => Set<PortalResource>();

    /// <summary>Named weather locations (weather-source zone model, created by M1). Exercise-scoped, soft-deleted.</summary>
    public DbSet<WeatherZone> WeatherZones => Set<WeatherZone>();

    /// <summary>
    /// The press release audit trail: approval requests, decisions, staff bypasses, embargo cancels (press-room story 06, M2).
    /// Exercise-scoped, soft-deleted, append-only.
    /// </summary>
    public DbSet<PressReleaseEvent> PressReleaseEvents => Set<PressReleaseEvent>();

    /// <summary>The press approval routing, at most one live row per exercise (press-room story 06, M2). Exercise-scoped, soft-deleted.</summary>
    public DbSet<PressApprovalSettings> PressApprovalSettings => Set<PressApprovalSettings>();

    /// <summary>1:1 direct-message conversations, one per persona pair (direct-messages story 01). Exercise-scoped.</summary>
    public DbSet<DmConversation> DmConversations => Set<DmConversation>();

    /// <summary>Direct messages (direct-messages story 01). Exercise-scoped, soft-deleted.</summary>
    public DbSet<DmMessage> DmMessages => Set<DmMessage>();

    /// <summary>Per-member read markers on a conversation (direct-messages story 01). Exercise-scoped.</summary>
    public DbSet<DmReadState> DmReadStates => Set<DmReadState>();

    /// <summary>
    /// Evaluator notes on the live timeline (evaluator-tools story 02). Exercise-scoped, soft-deleted (the demo reset
    /// archives them); staff world only, never on a participant path.
    /// </summary>
    public DbSet<EvaluatorNote> EvaluatorNotes => Set<EvaluatorNote>();

    /// <inheritdoc />
    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        ArgumentNullException.ThrowIfNull(modelBuilder);
        base.OnModelCreating(modelBuilder);

        // Azure SQL fidelity — match infrastructure/modules/database.bicep's collation so the migration
        // target and the provisioned database sort/compare identically (the MSSQL container default already matches).
        modelBuilder.UseCollation("SQL_Latin1_General_CP1_CI_AS");

        // ==========================================================================================
        // ORGANIZATION TENANT TIER (exercise-isolation/11, COR-010) — the customer boundary ABOVE the
        // exercise. Create-then-extend: a new DbSet + config + one migration, never a second DbContext.
        // ==========================================================================================
        modelBuilder.Entity<Organization>(entity =>
        {
            entity.HasKey(e => e.Id);

            // Bounded (index-key eligible) display name; unique so two tenants cannot share a name and be
            // confused for one another on a staff/platform surface.
            entity.Property(e => e.Name).IsRequired().HasMaxLength(200);
            entity.HasIndex(e => e.Name).IsUnique();

            // identity-auth-roles/16: the org slug in the staff console URL (ADMIN-IDENTITY-MODEL §1.2). Unique,
            // bounded, backfilled from Name by the AdminIdentityFoundation migration.
            entity.Property(e => e.Slug).IsRequired().HasMaxLength(Organization.MaxSlugLength);
            entity.HasIndex(e => e.Slug).IsUnique();

            entity.Property(e => e.LiveAiEnabled).IsRequired().HasDefaultValue(false);

            // NOT IOrganizationOwned / IOrganizationScoped: Organization IS the tenant scope, exactly as
            // Exercise is the exercise scope. It carries no filter of its own.
        });

        modelBuilder.Entity<Exercise>(entity =>
        {
            entity.HasKey(e => e.Id);

            // IOrganizationOwned (exercise-isolation/11): an exercise belongs to exactly one customer.
            // Required + indexed — the index serves the "list this organization's exercises" read that a
            // future POST/GET /api/staff/exercises performs through OrganizationScope.InOrganization(...).
            // NO global query filter here, deliberately: Exercise is the resolution root (see the property's
            // XML doc and IOrganizationScoped's remarks).
            entity.Property(e => e.OrganizationId).IsRequired();
            entity.HasIndex(e => e.OrganizationId);

            // B2 story 08: host → exercise map. Bounded lengths (index-key eligible) + FILTERED unique
            // indexes so many exercises may share a NULL host without colliding, yet a provisioned host is
            // unique. 253 = max DNS name length.
            entity.Property(e => e.Hostname).HasMaxLength(253);
            entity.HasIndex(e => e.Hostname).IsUnique().HasFilter("[Hostname] IS NOT NULL");
            entity.Property(e => e.BrandedDomain).HasMaxLength(253);
            entity.HasIndex(e => e.BrandedDomain).IsUnique().HasFilter("[BrandedDomain] IS NOT NULL");

            // Required-with-default so the migration adds them NOT NULL to the existing table and the frozen
            // ExerciseScope wire fields are never null.
            entity.Property(e => e.TimeZone).IsRequired().HasDefaultValue("UTC");

            // COR-032 vocabulary (Option B, Tier-2 signed off — exercise-configuration story 01a): the
            // authoritative literals are build | staged | live | paused | completed | archived. The default
            // moves scheduled → build ("created and never configured" is staff-only content development).
            // NO CHECK constraint: the legacy four (scheduled | active | complete | archived) stay VALID
            // through the transition on purpose — the frontend guard accepts the transitional superset, which
            // is what makes UAT's independent frontend/backend deploys safe (isExerciseStatus fails closed).
            entity.Property(e => e.Status).IsRequired().HasDefaultValue("build");
            // CurrentScenarioTime is nullable by its C# type (B2 placeholder) — no extra config.

            // ---------------------------------------------------------------------------------------
            // Exercise-configuration story 01a — the feature's ONE migration. COR-030 settings, the COR-031
            // chrome config, the NFR-008 watermark switch and the COR-033 practice flag are all authored
            // here so stories 01b/02/03/04 add behaviour only. Every free-text/color column is bounded
            // (nvarchar(n), not nvarchar(max)) — the schema half of the NFR-004 length bound story 01b
            // enforces on write; the opaque OutletNamesJson blob is the one deliberate exception.
            // NULLABLE by design: null = "not configured", so the projection keeps serving the shipped
            // Phase-1 constant and no existing row changes behaviour when the migration lands.
            //
            // ISOLATION WARNING (always-Critical, COR-001/XC-002). Exercise is the SCOPE, not an
            // IExerciseScoped entity, so the central read-side query filter applied at the bottom of this
            // method DOES NOT COVER THIS TABLE — a settings query here is unfiltered and can return another
            // exercise's row. Take the exercise from IExerciseContext (or the server-held staff
            // active-exercise selection), NEVER from a client-supplied id/body/route/query value.
            // ---------------------------------------------------------------------------------------
            entity.Property(e => e.WorldName).HasMaxLength(200);

            // exercise-build-golive/09 (§8.4): the participant-facing name. Nullable, NO fallback to Name.
            entity.Property(e => e.ParticipantName).HasMaxLength(Exercise.MaxParticipantNameLength);
            entity.Property(e => e.Locale).HasMaxLength(35);           // BCP-47 tags are far shorter in practice.
            entity.Property(e => e.EnabledChannels).HasMaxLength(256); // comma-separated channel-catalog ids.
            entity.Property(e => e.BrandName).HasMaxLength(200);
            entity.Property(e => e.BrandPrimary).HasMaxLength(32);
            entity.Property(e => e.BrandAccent).HasMaxLength(32);
            entity.Property(e => e.BrandSurface).HasMaxLength(32);
            entity.Property(e => e.BrandOnSurface).HasMaxLength(32);
            entity.Property(e => e.OutletNamesJson).HasColumnType("nvarchar(max)");

            entity.Property(e => e.ChromeTopText).HasMaxLength(512);
            entity.Property(e => e.ChromeTopFg).HasMaxLength(32);
            entity.Property(e => e.ChromeTopBg).HasMaxLength(32);
            entity.Property(e => e.ChromeBottomText).HasMaxLength(512);
            entity.Property(e => e.ChromeBottomFg).HasMaxLength(32);
            entity.Property(e => e.ChromeBottomBg).HasMaxLength(32);

            // Non-nullable switches with SAFE defaults: chrome + watermark ON (NFR-008 is never both-off,
            // and this matches the shipped chrome constant), practice OFF (never-flagged = real conduct).
            entity.Property(e => e.ComplianceChromeEnabled).IsRequired().HasDefaultValue(true);
            entity.Property(e => e.WatermarkEnabled).IsRequired().HasDefaultValue(true);
            entity.Property(e => e.IsPracticeMode).IsRequired().HasDefaultValue(false);
            entity.Property(e => e.LiveAiEnabled).IsRequired().HasDefaultValue(true);

            // demo-feedback/01 (DF-12): the white-noise level. Required-WITH-DEFAULT 'off' (the TimeZone/Status shape),
            // so the migration adds it NOT NULL to the existing table and every existing exercise reads 'off'. The CLR
            // initializer is also 'off', so EF always writes the value explicitly. No CHECK constraint; story 05 validates.
            entity.Property(e => e.NoiseLevel).IsRequired().HasMaxLength(Exercise.MaxNoiseLevelLength)
                .HasDefaultValue(Exercise.DefaultNoiseLevel);

            // identity-auth-roles/21 (ADMIN-IDENTITY-MODEL §3.4): the participant sign-in methods bit set, stored as int.
            // Required-WITH-DEFAULT All (7), so the migration backfills every existing exercise to today's behaviour.
            // HasSentinel(-1) is LOAD-BEARING (the Persona.Castable lesson): with a store default, EF omits a property
            // equal to its sentinel from the INSERT. The CLR default (None = 0) as sentinel would let the database turn a
            // deliberate None into All; -1 is unrepresentable here (the CHECK refuses it), so EF always writes the value.
            entity.Property(e => e.SignInMethods).IsRequired()
                .HasDefaultValue(ExerciseSignInMethods.All)
                .HasSentinel((ExerciseSignInMethods)(-1));
            entity.ToTable(table => table.HasCheckConstraint(
                "CK_Exercises_SignInMethods",
                "[SignInMethods] >= 0 AND [SignInMethods] <= 7"));
        });

        modelBuilder.Entity<PersonaTemplate>(entity =>
        {
            entity.HasKey(e => e.Id);
            // NOT IExerciseScoped: a shared library asset, no ExerciseId (XC-005) — a template is reusable
            // across an organization's runs, and binding it to one run would break the reuse it exists for.
            //
            // IS IOrganizationScoped (exercise-isolation/11): "shared across runs" means shared across ONE
            // CUSTOMER's runs. The central org filter applied at the bottom of this method covers it
            // automatically; this is story 11's "gap 2" — the latent cross-customer library leak — closed.
            entity.Property(e => e.OrganizationId).IsRequired();
            entity.HasIndex(e => e.OrganizationId);

            // persona-management 01 (#53): the authoring fields. Handle uniqueness is PER ORGANIZATION and
            // case-insensitive (the model-wide CI collation), archived templates included; the MaxLength narrows the
            // column from nvarchar(max) so it can be an index key (the Persona.Handle lesson).
            entity.Property(e => e.Handle).HasMaxLength(256);
            entity.HasIndex(e => new { e.OrganizationId, e.Handle }).IsUnique();

            // Required-WITH-DEFAULT, the Persona shape: the migration adds these NOT NULL to a table that may hold
            // rows, so the defaults backfill contract-valid values (citizen / human / nano / "(none yet)"). Every
            // writer sets them explicitly, and none of them can equal the CLR sentinel (null), so EF always writes them.
            entity.Property(e => e.Kind).IsRequired().HasMaxLength(16).HasDefaultValue(PersonaTemplate.DefaultKind);
            entity.Property(e => e.PersonaType).IsRequired().HasMaxLength(32).HasDefaultValue(Persona.DefaultPersonaType);
            entity.Property(e => e.AudienceBand).IsRequired().HasMaxLength(16).HasDefaultValue(Persona.DefaultAudienceBand);
            entity.Property(e => e.VoiceNotes).IsRequired().HasMaxLength(PersonaTemplate.MaxVoiceNotesLength)
                .HasDefaultValue(PersonaTemplate.DefaultVoiceNotes);
            entity.Property(e => e.Bio).HasMaxLength(Persona.MaxBioLength);
            entity.Property(e => e.Backstory).HasMaxLength(PersonaTemplate.MaxBackstoryLength);

            // The timestamps backfill pre-existing rows with the migration time. Every writer stamps both from the
            // server clock, so the store default only ever fills the backfill.
            entity.Property(e => e.CreatedAt).IsRequired().HasDefaultValueSql("SYSUTCDATETIME()");
            entity.Property(e => e.UpdatedAt).IsRequired().HasDefaultValueSql("SYSUTCDATETIME()");

            // A nullable LOGICAL reference with no foreign key (staff users can be deleted) and no index.
            entity.Property(e => e.CreatedByStaffUserId);

            // persona-management 05 (#57): the template avatar, from the bundled library (a logical id) OR an
            // organization upload (a real foreign key, Restrict: no cascade, no delete path, XC-010). Never both.
            entity.Property(e => e.AvatarLibraryId).HasMaxLength(PersonaTemplate.MaxAvatarLibraryIdLength);
            entity.HasOne<OrganizationMediaAsset>()
                .WithMany()
                .HasForeignKey(e => e.AvatarOrganizationMediaId)
                .OnDelete(DeleteBehavior.Restrict);
            entity.ToTable(table => table.HasCheckConstraint(
                "CK_PersonaTemplates_OneAvatarSource",
                "[AvatarLibraryId] IS NULL OR [AvatarOrganizationMediaId] IS NULL"));
        });

        modelBuilder.Entity<PersonaCast>(entity =>
        {
            entity.HasKey(e => e.Id);

            // persona-management 02 (#54): IOrganizationScoped, like the templates it groups. The org reflection loop
            // below gives it the central tenant filter; GuardOrganizationScope refuses an empty OrganizationId.
            entity.Property(e => e.OrganizationId).IsRequired();

            // Names are unique PER ORGANIZATION and case-insensitive (the model-wide CI collation), archived casts
            // included. The unique index leads with OrganizationId, so it also serves the tenant lookups.
            entity.Property(e => e.Name).IsRequired().HasMaxLength(PersonaCast.MaxNameLength);
            entity.HasIndex(e => new { e.OrganizationId, e.Name }).IsUnique();
            entity.Property(e => e.Description).HasMaxLength(PersonaCast.MaxDescriptionLength);
            entity.Property(e => e.CreatedAt).IsRequired();
            entity.Property(e => e.UpdatedAt).IsRequired();

            // A nullable LOGICAL reference with no foreign key (staff users can be deleted) and no index.
            entity.Property(e => e.CreatedByStaffUserId);

            // Restrict, not Cascade (house rule, XC-010; DemoPolishSchemaModelTests): a cast is only archived, never
            // deleted, and a membership replace deletes the member rows it drops explicitly.
            entity.HasMany(e => e.Members)
                .WithOne()
                .HasForeignKey(member => member.CastId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<PersonaCastMember>(entity =>
        {
            // NOT IOrganizationScoped (see the entity remarks): reached only through its org-filtered cast. The composite
            // key makes "a template belongs to a cast at most once" a schema fact.
            entity.HasKey(e => new { e.CastId, e.PersonaTemplateId });
            entity.Property(e => e.Order).IsRequired();

            // Restrict: templates are only archived, never deleted (XC-010).
            entity.HasOne<PersonaTemplate>()
                .WithMany()
                .HasForeignKey(e => e.PersonaTemplateId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<DeletedExercise>(entity =>
        {
            // The id the exercise had, never a generated one. No foreign key: that row is gone.
            entity.HasKey(e => e.Id);
            entity.Property(e => e.Id).ValueGeneratedNever();
        });

        modelBuilder.Entity<OrganizationMediaAsset>(entity =>
        {
            entity.HasKey(e => e.Id);

            // IOrganizationScoped (#57): required tenant + lookup index; the org reflection loop below gives it the
            // central filter, and GuardOrganizationScope refuses an empty OrganizationId.
            entity.Property(e => e.OrganizationId).IsRequired();
            entity.HasIndex(e => e.OrganizationId);

            entity.Property(e => e.Kind).IsRequired().HasMaxLength(OrganizationMediaAsset.MaxKindLength);
            entity.Property(e => e.ContentType).IsRequired().HasMaxLength(OrganizationMediaAsset.MaxContentTypeLength);
            entity.Property(e => e.BlobName).IsRequired().HasMaxLength(OrganizationMediaAsset.MaxBlobNameLength);
            entity.HasIndex(e => e.BlobName).IsUnique();
            entity.Property(e => e.OriginalFileName).IsRequired().HasMaxLength(OrganizationMediaAsset.MaxOriginalFileNameLength);

            // A LOGICAL reference with no foreign key (staff users can be deleted) and no index.
            entity.Property(e => e.UploadedByStaffUserId);
        });

        modelBuilder.Entity<Persona>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired();
            entity.HasIndex(e => e.ExerciseId);

            // Handle uniqueness PER EXERCISE, never globally (docs/01-platform-core-isolation.md §7 Q3,
            // resolved in favour of the recommended per-exercise scope; see backend-host/03). Two different
            // exercises may each run a "@KestrelCoEM" — that is the point of an isolated world — but within ONE
            // exercise a handle identifies exactly one persona, which PersonaCastSeeder's idempotency read and
            // every by-handle resolver already assume. Same shape as Account.Username above.
            //
            // Case-insensitivity comes from the model-wide SQL_Latin1_General_CP1_CI_AS collation set above:
            // the index key comparison uses the column's collation, so "mvega_fh" and "MVega_FH" COLLIDE
            // rather than coexisting — consistent with the OrdinalIgnoreCase matching the seeder does in
            // memory and with the CI `==`/`Contains` the resolvers do on the server.
            //
            // The MaxLength is load-bearing, not cosmetic: nvarchar(max) is not index-key eligible in SQL
            // Server, so the migration narrows this column to make the index possible at all.
            entity.Property(e => e.Handle).HasMaxLength(256);
            entity.HasIndex(e => new { e.ExerciseId, e.Handle }).IsUnique();

            // profiles-social-graph/06 presentation fields (COR-020/COR-021/SOC-054). Bounded lengths (the
            // two union-valued columns are short, closed vocabularies); Bio is optional free text.
            entity.Property(e => e.Bio).HasMaxLength(Persona.MaxBioLength);

            // Server-side engine-casting gate (never projected to a participant DTO — see the entity's doc).
            // Required-with-default TRUE so every pre-existing row stays castable exactly as it was.
            //
            // HasSentinel(true) is LOAD-BEARING, not decoration: with a store default configured, EF omits a
            // property from the INSERT when its value equals the sentinel and lets the database default win.
            // The sentinel would otherwise be the CLR default (false) — so seeding a deliberately
            // NON-castable persona (the SOC-052 lookalike) would silently insert Castable = TRUE and hand the
            // engine the very voice this gate exists to withhold. Pinning the sentinel to `true` inverts that:
            // `true` rides the database default, `false` is always written explicitly.
            entity.Property(e => e.Castable).IsRequired().HasDefaultValue(true).HasSentinel(true);

            // Required-WITH-DEFAULT, the same shape Exercise.TimeZone/Status use above: the migration adds
            // these NOT NULL to a table that already holds seeded rows, so the default backfills a
            // contract-VALID value ("citizen"/"nano"/the fixed pre-exercise scenario epoch) instead of an
            // empty string or a 0001-01-01 sentinel that would reach a participant surface.
            entity.Property(e => e.PersonaType).IsRequired().HasMaxLength(32)
                .HasDefaultValue(Persona.DefaultPersonaType);
            entity.Property(e => e.AudienceBand).IsRequired().HasMaxLength(16)
                .HasDefaultValue(Persona.DefaultAudienceBand);
            entity.Property(e => e.AudienceMagnitude).IsRequired().HasDefaultValue(0);
            entity.Property(e => e.JoinedAt).IsRequired().HasDefaultValue(Persona.DefaultJoinedAt);

            // demo-polish B1 (DP-4, COR-020): optional, bounded profile location, and the avatar/banner images.
            // Both media references are real foreign keys to MediaAssets with Restrict — no cascade path and no
            // hard-delete path (XC-010). All three are nullable, so every pre-existing persona reads NULL.
            entity.Property(e => e.Location).HasMaxLength(Persona.MaxLocationLength);
            entity.HasOne<MediaAsset>()
                .WithMany()
                .HasForeignKey(e => e.AvatarMediaId)
                .OnDelete(DeleteBehavior.Restrict);
            entity.HasOne<MediaAsset>()
                .WithMany()
                .HasForeignKey(e => e.BannerMediaId)
                .OnDelete(DeleteBehavior.Restrict);

            // demo-feedback story 33 (DF-49): the verified persona this lookalike imitates. A nullable LOGICAL
            // reference with no foreign key and no index (read only by the per-exercise report, which loads every
            // persona anyway). The PATCH resolves it through the scoped set, so it can never name another exercise.
            entity.Property(e => e.ImitatesPersonaId);

            // persona-management 03 (#55): the staff user who created the persona mid-exercise. A nullable LOGICAL
            // reference with no foreign key (staff users can be deleted) and no index (read per persona only). No
            // backfill: every pre-existing row reads NULL (not staff-created).
            entity.Property(e => e.CreatedByStaffUserId);

            // persona-management 01 (#53): the persona's own voice notes and backstory (snapshotted from a template,
            // editable), and the soft archive. All nullable: every pre-existing row reads NULL (no voice notes of its
            // own, not archived).
            entity.Property(e => e.VoiceNotes).HasMaxLength(Persona.MaxVoiceNotesLength);
            entity.Property(e => e.Backstory).HasMaxLength(Persona.MaxBackstoryLength);
            entity.Property(e => e.ArchivedAt);
        });

        modelBuilder.Entity<Post>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired();
            entity.HasIndex(e => e.ExerciseId);
            // RumorRef / MutationOf / DeletedAt are reserved nullable columns (E8 rumor model + XC-010
            // soft-delete); left nullable by their C# type — no extra config needed.
            // Provenance columns (Origin / ActingHumanId / CreatedWallClock — NOT NULL; InjectId — NULL)
            // likewise derive their nullability from their C# types (required / value type vs. string?), so
            // they need no explicit config either.

            // demo-polish B1 (SOC-010 replies, SOC-030 seeded engagement). The baselines are
            // required-WITH-DEFAULT so the migration adds them NOT NULL DEFAULT 0 to a table that already holds
            // rows; ParentPostId is a nullable self foreign key (Restrict — no cascade, no hard delete, XC-010)
            // with its own lookup index for the "direct replies of X" read.
            entity.Property(e => e.BaselineLikeCount).IsRequired().HasDefaultValue(0);
            entity.Property(e => e.BaselineRepostCount).IsRequired().HasDefaultValue(0);
            entity.Property(e => e.BaselineReplyCount).IsRequired().HasDefaultValue(0);
            entity.HasOne<Post>()
                .WithMany()
                .HasForeignKey(e => e.ParentPostId)
                .OnDelete(DeleteBehavior.Restrict);
            entity.HasIndex(e => e.ParentPostId);

            // demo-feedback/01 (DF-7): the exercise pin. Both columns nullable, so existing rows read "not pinned". The
            // index serves the Pinned tab's "this exercise's pins, newest first" read and is FILTERED to pinned rows, so
            // it stays tiny. EF emits the filtered CREATE INDEX inside EXEC(N'...') in the idempotent script (#413).
            entity.Property(e => e.PinnedForAllByHumanId).HasMaxLength(Post.MaxPinnedForAllByHumanIdLength);
            entity.HasIndex(e => new { e.ExerciseId, e.PinnedForAllAt })
                .HasFilter("[PinnedForAllAt] IS NOT NULL");

            // demo-feedback/17 (DF-29..DF-31): edit tracking. EditCount is required-WITH-DEFAULT so the migration adds it
            // NOT NULL DEFAULT 0 to a table that already holds rows; the two last-edit instants are nullable by type.
            entity.Property(e => e.EditCount).IsRequired().HasDefaultValue(0);

            // exercise-build-golive/09 (A3 migration, ADMIN-IDENTITY-MODEL §5.4): setup vs conduct. Required-WITH-DEFAULT
            // so the migration adds it NOT NULL DEFAULT 0 to a table that already holds rows (backfilled there).
            entity.Property(e => e.IsSetupContent).IsRequired().HasDefaultValue(false);
        });

        modelBuilder.Entity<Follow>(entity =>
        {
            entity.HasKey(e => e.Id);

            // IExerciseScoped: required scope + the standard scoped lookup index (house style — Persona/Post).
            entity.Property(e => e.ExerciseId).IsRequired();
            entity.HasIndex(e => e.ExerciseId);

            // ONE edge per (exercise, follower, followee) — the database is the last word on the idempotency
            // POST /api/personas/{id}/follow promises: a duplicate follow can only ever be the same row, even
            // under a concurrent double-submit that beats the service's existence check. Scope leads the key so
            // the same ordered persona pair in two exercises is two distinct, non-colliding edges (COR-001).
            entity.HasIndex(e => new { e.ExerciseId, e.FollowerPersonaId, e.FolloweePersonaId })
                .IsUnique();

            // The inbound direction ("who follows persona X", and the displayed-follower-count aggregate) is
            // the read the profile surface performs per persona; the unique index above only serves the
            // outbound (follower-leading) direction.
            entity.HasIndex(e => new { e.ExerciseId, e.FolloweePersonaId });

            // exercise-build-golive/09 (A3 migration, ADMIN-IDENTITY-MODEL §5.4): the same setup/conduct flag as Post.
            entity.Property(e => e.IsSetupContent).IsRequired().HasDefaultValue(false);
        });

        // ==========================================================================================
        // DEMO-POLISH B1 — media, replies, reactions (the push's ONE migration, implementation.md §1.2–§1.3).
        // All three entities are IExerciseScoped (PostMediaItem too — DP-2), so the central filter loop and
        // GuardExerciseScope below cover them with no per-entity code. EVERY foreign key is Restrict: no
        // cascade path exists (so SQL Server's multiple-cascade-path error cannot occur) and no stray delete
        // can remove history (XC-010). No navigation properties: readers join explicitly, which avoids
        // query-filter / relationship fix-up surprises.
        // ==========================================================================================
        modelBuilder.Entity<MediaAsset>(entity =>
        {
            entity.HasKey(e => e.Id);

            // IExerciseScoped: required scope + the standard scoped lookup index (house style — Follow).
            entity.Property(e => e.ExerciseId).IsRequired();
            entity.HasIndex(e => e.ExerciseId);

            // Bounded (index-key eligible where indexed). BlobName is GLOBALLY unique: it embeds the exercise
            // and the asset id, so two rows can never point at one blob. Case-insensitive under the model
            // collation, which is harmless — blob names are lower-case GUID paths.
            entity.Property(e => e.Kind).HasMaxLength(MediaAsset.MaxKindLength);
            entity.Property(e => e.ContentType).HasMaxLength(MediaAsset.MaxContentTypeLength);
            entity.Property(e => e.BlobName).HasMaxLength(MediaAsset.MaxBlobNameLength);
            entity.HasIndex(e => e.BlobName).IsUnique();
            entity.Property(e => e.OriginalFileName).HasMaxLength(MediaAsset.MaxOriginalFileNameLength);
            entity.Property(e => e.UploadedByHumanId).HasMaxLength(MediaAsset.MaxUploadedByHumanIdLength);

            // DP-3: a video's poster is another asset row (self foreign key).
            entity.HasOne<MediaAsset>()
                .WithMany()
                .HasForeignKey(e => e.PosterMediaAssetId)
                .OnDelete(DeleteBehavior.Restrict);

            // identity-auth-roles/21 (ADMIN-IDENTITY-MODEL §4.1): the uploading participant account, nullable (staff
            // uploads and every existing row read NULL). Restrict, no navigation (house style); schema only in A2.
            entity.HasOne<Account>()
                .WithMany()
                .HasForeignKey(e => e.UploadedByAccountId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<PostMediaItem>(entity =>
        {
            entity.HasKey(e => e.Id);

            // IExerciseScoped (DP-2): the item carries its own scope so the central filter covers this table
            // directly — an unscoped child table would be a "forgot the filter" hazard on an always-Critical axis.
            entity.Property(e => e.ExerciseId).IsRequired();
            entity.HasIndex(e => e.ExerciseId);

            entity.Property(e => e.Alt).HasMaxLength(PostMediaItem.MaxAltLength);

            // One item per display slot. `Order` is a SQL reserved word — EF brackets it; raw SQL must too.
            entity.HasIndex(e => new { e.PostId, e.Order }).IsUnique();

            entity.HasOne<Post>()
                .WithMany()
                .HasForeignKey(e => e.PostId)
                .OnDelete(DeleteBehavior.Restrict);
            entity.HasOne<MediaAsset>()
                .WithMany()
                .HasForeignKey(e => e.MediaAssetId)
                .OnDelete(DeleteBehavior.Restrict);
            entity.HasOne<MediaAsset>()
                .WithMany()
                .HasForeignKey(e => e.PosterMediaAssetId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<PostReaction>(entity =>
        {
            entity.HasKey(e => e.Id);

            // IExerciseScoped: required scope + the standard scoped lookup index (house style — Follow).
            entity.Property(e => e.ExerciseId).IsRequired();
            entity.HasIndex(e => e.ExerciseId);

            entity.Property(e => e.Kind).HasMaxLength(PostReaction.MaxKindLength);

            // At most ONE ACTIVE reaction per (post, persona, kind) — DP-15: soft delete, never hard delete
            // (XC-010). The unique index is FILTERED to active rows, so un-liked history rows (DeletedAt set)
            // accumulate while the database stays the last word on idempotency for the live state, even under a
            // concurrent double-submit that beats the service's existence check. A re-like inserts a new row.
            // PostId is a globally-unique GUID inside one exercise, so the key needs no scope prefix.
            entity.HasIndex(e => new { e.PostId, e.PersonaId, e.Kind })
                .IsUnique()
                .HasFilter("[DeletedAt] IS NULL");

            // PostId is a real foreign key; PersonaId is a LOGICAL reference with no FK (house style — Follow),
            // resolved through the exercise-scoped Personas set.
            entity.HasOne<Post>()
                .WithMany()
                .HasForeignKey(e => e.PostId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<TelemetryEvent>(entity =>
        {
            // eventId is the dedup/idempotency key (schema.ts) → primary key, which is a unique index.
            entity.HasKey(e => e.EventId);
            entity.Property(e => e.ExerciseId).IsRequired();
            entity.HasIndex(e => e.ExerciseId);

            // Evaluation-timeline story 07 (Gate 1 W-001): the timeline reads the server-owned post_taken_down records of
            // its exercise on most 10 s polls. This FILTERED index holds only those rows, keyed by exercise, so the read
            // seeks a handful of takedown records instead of every view and dwell event of the exercise. The literal must
            // match PostTakedownService.TakenDownEventType, and the query must inline it (not a parameter) for SQL Server
            // to use the index (pinned by TimelineTakedownIndexTests). Target_EntityId cannot be a key or included
            // column here: it is nvarchar(max) (no key) and an owned (table-split) property, which EF cannot name on the
            // owner's index; the few matching rows are looked up by primary key instead.
            entity.HasIndex(e => e.ExerciseId, "IX_TelemetryEvents_PostTakenDown")
                .HasFilter("[EventType] = N'post_taken_down'")
                .IncludeProperties(e => new { e.ScenarioTime, e.WallClockTime });

            // payload is the OPAQUE JSON extension point — stored as nvarchar(max), never parsed here.
            entity.Property(e => e.Payload).HasColumnType("nvarchar(max)");

            // actor is always present; every sub-field becomes a column (table-splitting, not JSON).
            entity.OwnsOne(e => e.Actor, actor =>
            {
                actor.Property(a => a.Kind).IsRequired();
            });
            entity.Navigation(e => e.Actor).IsRequired();

            // target is optional; every sub-field becomes a (nullable) column.
            entity.OwnsOne(e => e.Target);
        });

        modelBuilder.Entity<EngineReviewItemEntity>(entity =>
        {
            // DraftId is the stable burst identity → primary key (one burst = one review item, ADP-040).
            entity.HasKey(e => e.DraftId);
            entity.Property(e => e.ExerciseId).IsRequired();
            entity.HasIndex(e => e.ExerciseId);

            // The draft posts persist as an owned JSON collection — one nvarchar(max) column, no child table.
            entity.OwnsMany(e => e.Posts, posts => posts.ToJson());
        });

        // ==========================================================================================
        // B2 IDENTITY / AUTH SCHEMA (create-then-extend — new DbSets + config only; the central filter
        // loop and GuardExerciseScope below are untouched). Two of these entities are IExerciseScoped
        // (Account, SharedCredential) and inherit the read-filter + write-guard automatically via the loop;
        // three are deliberately UNSCOPED (StaffUser, StaffAssignment, Session — see each entity's XML doc
        // for the always-Critical safety rationale).
        // ==========================================================================================

        modelBuilder.Entity<Account>(entity =>
        {
            entity.HasKey(e => e.Id);

            // IExerciseScoped: required scope + the standard scoped lookup index (house style — Persona/Post).
            entity.Property(e => e.ExerciseId).IsRequired();
            entity.HasIndex(e => e.ExerciseId);

            // Login handle: bounded (index-key eligible) and unique PER EXERCISE, never globally (COR-004).
            entity.Property(e => e.Username).HasMaxLength(256);
            entity.HasIndex(e => new { e.ExerciseId, e.Username }).IsUnique();

            // easy-login/01 (EL-1, EL-4, EL-8) — additive roster columns. Bounded free text (NFR-004), all NULLABLE
            // so no existing row changes behaviour; PersonaAutoCreated is required-WITH-DEFAULT false, so the
            // migration backfills existing rows to "not auto-created" and a raw insert that omits it is still valid.
            // The default equals the CLR default, so EF's sentinel needs no override (contrast Persona.Castable).
            entity.Property(e => e.Agency).HasMaxLength(Account.MaxAgencyLength);
            entity.Property(e => e.JobRole).HasMaxLength(Account.MaxJobRoleLength);
            entity.Property(e => e.Email).HasMaxLength(Account.MaxEmailLength);
            entity.Property(e => e.PersonaAutoCreated).IsRequired().HasDefaultValue(false);
        });

        modelBuilder.Entity<SharedCredential>(entity =>
        {
            entity.HasKey(e => e.Id);

            // IExerciseScoped: required scope. Exactly ONE credential per exercise → unique scope index.
            entity.Property(e => e.ExerciseId).IsRequired();
            entity.HasIndex(e => e.ExerciseId).IsUnique();
        });

        modelBuilder.Entity<StaffUser>(entity =>
        {
            entity.HasKey(e => e.Id);

            // Provider-agnostic identity key: bounded (index-key eligible), unique across Pulse.
            entity.Property(e => e.ExternalSubject).HasMaxLength(256);
            entity.HasIndex(e => e.ExternalSubject).IsUnique();
            // NOT IExerciseScoped: staff-world access record, spans exercises (COR-005). No ExerciseId.

            // IOrganizationOwned (exercise-isolation/11): a staff human spans EXERCISES but never CUSTOMERS.
            // Required + indexed for the "this organization's staff" read. NO global query filter: like
            // Exercise, StaffUser is a resolution root (looked up by ExternalSubject pre-session).
            entity.Property(e => e.OrganizationId).IsRequired();
            entity.HasIndex(e => e.OrganizationId);
        });

        modelBuilder.Entity<Session>(entity =>
        {
            entity.HasKey(e => e.Id);

            // NOT IExerciseScoped: looked up by opaque token pre-scope-resolution (see Session XML doc).
            // Token/refresh hashes: bounded (index-key eligible), unique; refresh is filtered-unique (nullable).
            entity.Property(e => e.TokenHash).HasMaxLength(256);
            entity.HasIndex(e => e.TokenHash).IsUnique();
            entity.Property(e => e.RefreshTokenHash).HasMaxLength(256);
            entity.HasIndex(e => e.RefreshTokenHash)
                .IsUnique()
                .HasFilter("[RefreshTokenHash] IS NOT NULL");

            // Bound exercise is a plain column; indexed for the story-07 revoke-all-by-exercise query.
            // Nullable since identity-auth-roles/16: NULL = org scope (never Guid.Empty — see the property doc).
            entity.HasIndex(e => e.ExerciseId);

            // identity-auth-roles/16: the person the session was minted for (grant-revoke + cross-world revocation
            // key) and the minting origin (bounded). The lead flag is NOT stored here: it is read live from the
            // enrollment whenever the session is projected (a lead change revokes nothing).
            entity.HasIndex(e => e.PersonId);
            entity.Property(e => e.Origin).HasMaxLength(Session.MaxOriginLength);
            entity.Property(e => e.SignInMethod).HasMaxLength(Session.MaxSignInMethodLength);

            // M-6: no exercise (org scope) is an orgAdmin-only shape. One direction only — legacy revoked orgAdmin rows
            // keep their exercise; "orgAdmin => no exercise" is the session issuer's guard.
            entity.ToTable(table => table.HasCheckConstraint(
                "CK_Sessions_ExerciseId_OrgAdminOnly",
                "[ExerciseId] IS NOT NULL OR [Role] = 'orgAdmin'"));
        });

        // ==========================================================================================
        // identity-auth-roles/16 — ADMIN-IDENTITY-MODEL A1 (the AdminIdentityFoundation migration). Person (org-owned
        // resolution root) + the shared-key StaffUser facet; Enrollment (IExerciseScoped — the reflection loop below
        // gives it the central filter) replacing StaffAssignment, with Account re-homed onto it; OrgAuditEvent
        // (IOrganizationScoped — the org loop below filters it); LoginChoice(+Candidate), unscoped resolution roots.
        // Every foreign key is Restrict: no cascade path, no stray hard delete (XC-010).
        // ==========================================================================================
        modelBuilder.Entity<Person>(entity =>
        {
            entity.HasKey(e => e.Id);

            // IOrganizationOwned: required + indexed. NO global filter — a resolution root (see the entity doc).
            entity.Property(e => e.OrganizationId).IsRequired();
            entity.HasIndex(e => e.OrganizationId);

            // Email is unique PER ORGANIZATION (Tom, Q2). Filtered so the legacy NULL-email rows backfilled from
            // StaffUsers do not collide. Case-insensitive under the model collation; stored normalized anyway.
            entity.Property(e => e.Email).HasMaxLength(Person.MaxEmailLength);
            entity.HasIndex(e => new { e.OrganizationId, e.Email })
                .IsUnique()
                .HasFilter("[Email] IS NOT NULL");

            entity.Property(e => e.DisplayName).IsRequired().HasMaxLength(Person.MaxDisplayNameLength);
            entity.Property(e => e.PasswordHash).HasMaxLength(Person.MaxPasswordHashLength);
            entity.Property(e => e.FailedLoginCount).IsRequired().HasDefaultValue(0);
            entity.Property(e => e.OrgRole).HasMaxLength(Person.MaxOrgRoleLength);

            // identity-auth-roles/21 (ADMIN-IDENTITY-MODEL §4.2): the staff avatar blob (org prefix), nullable, bounded.
            entity.Property(e => e.AvatarBlobName).HasMaxLength(Person.MaxAvatarBlobNameLength);

            // The org-level grant vocabulary: orgAdmin or nothing.
            entity.ToTable(table => table.HasCheckConstraint(
                "CK_People_OrgRole",
                "[OrgRole] IS NULL OR [OrgRole] = 'orgAdmin'"));
        });

        // The staff facet shares the person's primary key (StaffUser.Id == Person.Id): a 1:1 FK on the PK.
        modelBuilder.Entity<StaffUser>()
            .HasOne(e => e.Person)
            .WithOne()
            .HasForeignKey<StaffUser>(e => e.Id)
            .OnDelete(DeleteBehavior.Restrict);

        modelBuilder.Entity<Enrollment>(entity =>
        {
            entity.HasKey(e => e.Id);

            // IExerciseScoped: required scope + the standard scoped lookup index (house style).
            entity.Property(e => e.ExerciseId).IsRequired();
            entity.HasIndex(e => e.ExerciseId);

            entity.Property(e => e.Role).IsRequired().HasMaxLength(Enrollment.MaxRoleLength);
            entity.Property(e => e.IsLead).IsRequired().HasDefaultValue(false);

            // One person, ONE role per exercise — enforced by the database itself, so being staff and a participant
            // in one exercise is impossible (ADMIN-IDENTITY-MODEL §1.1). Filtered: one-off participants have no person.
            // identity-auth-roles/21: LIVE rows only — a revoked (soft-deleted, XC-010) enrollment keeps its row, and the
            // same person can be enrolled again.
            entity.HasIndex(e => new { e.ExerciseId, e.PersonId })
                .IsUnique()
                .HasFilter("[PersonId] IS NOT NULL AND [DeletedAt] IS NULL");

            // At most one lead controller per exercise. A separately-named index on the same column as the plain
            // scope index above (EF keys index identity on the column set unless the name differs). Live rows only
            // (identity-auth-roles/21); CK_Enrollments_DeletedAt_NotLead already keeps a revoked row off the lead.
            entity.HasIndex(e => e.ExerciseId, "IX_Enrollments_ExerciseId_Lead")
                .IsUnique()
                .HasFilter("[IsLead] = 1 AND [DeletedAt] IS NULL");

            // The cross-exercise "this person's enrollments" read (switcher, staff sign-in).
            entity.HasIndex(e => e.PersonId);

            entity.HasOne<Person>()
                .WithMany()
                .HasForeignKey(e => e.PersonId)
                .OnDelete(DeleteBehavior.Restrict);

            entity.ToTable(table =>
            {
                // orgAdmin is NOT an exercise role any more (it is Person.OrgRole).
                table.HasCheckConstraint(
                    "CK_Enrollments_Role",
                    "[Role] IN ('planner', 'controller', 'evaluator', 'participant', 'pio')");

                // A persona belongs to a participant-world enrollment only.
                table.HasCheckConstraint(
                    "CK_Enrollments_PersonaId_ParticipantRolesOnly",
                    "[PersonaId] IS NULL OR [Role] IN ('participant', 'pio')");

                // The lead flag is valid only on a controller.
                table.HasCheckConstraint(
                    "CK_Enrollments_IsLead_ControllerOnly",
                    "[IsLead] = 0 OR [Role] = 'controller'");

                // identity-auth-roles/21 (XC-010 soft delete): only a STAFF enrollment is ever revoked by soft delete (a
                // participant enrollment is the parent of an account, whose navigation reads do not pass through
                // ActiveEnrollments), and a revoked row is never the lead (revoke releases it first).
                table.HasCheckConstraint(
                    "CK_Enrollments_DeletedAt_StaffOnly",
                    "[DeletedAt] IS NULL OR [Role] IN ('planner', 'controller', 'evaluator')");
                table.HasCheckConstraint(
                    "CK_Enrollments_DeletedAt_NotLead",
                    "[DeletedAt] IS NULL OR [IsLead] = 0");
            });
        });

        // Account is the participant sign-in facet of exactly one enrollment (unique, non-null).
        modelBuilder.Entity<Account>(entity =>
        {
            entity.HasOne(e => e.Enrollment)
                .WithOne()
                .HasForeignKey<Account>(e => e.EnrollmentId)
                .IsRequired()
                .OnDelete(DeleteBehavior.Restrict);
            entity.HasIndex(e => e.EnrollmentId).IsUnique();
        });

        modelBuilder.Entity<OrgAuditEvent>(entity =>
        {
            entity.HasKey(e => e.Id);

            // IOrganizationScoped: required tenant; the org reflection loop below gives it the central filter.
            entity.Property(e => e.OrganizationId).IsRequired();
            entity.HasIndex(e => new { e.OrganizationId, e.OccurredAt });

            entity.Property(e => e.Kind).IsRequired().HasMaxLength(OrgAuditEvent.MaxKindLength);
            entity.Property(e => e.Outcome).IsRequired().HasMaxLength(OrgAuditEvent.MaxOutcomeLength);
            entity.Property(e => e.Payload).IsRequired().HasColumnType("nvarchar(max)");
        });

        modelBuilder.Entity<LoginChoice>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.TokenHash).IsRequired().HasMaxLength(LoginChoice.MaxHashLength);
            entity.HasIndex(e => e.TokenHash).IsUnique();
            entity.Property(e => e.CreatedFromIpHash).IsRequired().HasMaxLength(LoginChoice.MaxHashLength);
            entity.Property(e => e.SignInMethod).HasMaxLength(Session.MaxSignInMethodLength);
        });

        modelBuilder.Entity<StaffWorkAccount>(entity =>
        {
            entity.HasKey(e => e.PersonId);
            entity.Property(e => e.PersonId).ValueGeneratedNever();

            // Case-sensitive: these are ids, and two that differ in case are two people.
            entity.Property(e => e.Issuer).IsRequired().HasMaxLength(StaffWorkAccount.MaxIdLength).IsUnicode(false)
                .UseCollation("Latin1_General_BIN2");
            entity.Property(e => e.Subject).IsRequired().HasMaxLength(StaffWorkAccount.MaxIdLength).IsUnicode(false)
                .UseCollation("Latin1_General_BIN2");
            entity.Property(e => e.Email).IsRequired().HasMaxLength(Person.MaxEmailLength);
            entity.HasIndex(e => new { e.Issuer, e.Subject });
            entity.HasOne<Person>()
                .WithOne()
                .HasForeignKey<StaffWorkAccount>(e => e.PersonId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<LoginChoiceCandidate>(entity =>
        {
            entity.HasKey(e => new { e.ChoiceId, e.PersonId });

            entity.HasOne<LoginChoice>()
                .WithMany()
                .HasForeignKey(e => e.ChoiceId)
                .OnDelete(DeleteBehavior.Restrict);
            entity.HasOne<Person>()
                .WithMany()
                .HasForeignKey(e => e.PersonId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        // ==========================================================================================
        // identity-auth-roles/21 — ADMIN-IDENTITY-MODEL A2 (the A2CredentialFoundation migration). CredentialToken is an
        // IOrganizationOwned RESOLUTION ROOT (looked up by token hash before any tenant is known), so it carries no
        // global filter; the write-guard refuses an empty OrganizationId. Every foreign key is Restrict (XC-010).
        // ==========================================================================================
        modelBuilder.Entity<CredentialToken>(entity =>
        {
            entity.HasKey(e => e.Id);

            entity.Property(e => e.TokenHash).IsRequired().HasMaxLength(CredentialToken.MaxTokenHashLength);
            entity.HasIndex(e => e.TokenHash).IsUnique();

            entity.Property(e => e.Purpose).IsRequired().HasMaxLength(CredentialToken.MaxPurposeLength);

            entity.Property(e => e.OrganizationId).IsRequired();
            entity.HasIndex(e => e.OrganizationId);

            // The "outstanding tokens of this identity" reads (voiding on issue, the credential-change invalidation).
            entity.HasIndex(e => e.PersonId);
            entity.HasIndex(e => e.AccountId);

            entity.HasOne<Organization>()
                .WithMany()
                .HasForeignKey(e => e.OrganizationId)
                .OnDelete(DeleteBehavior.Restrict);
            entity.HasOne<Person>()
                .WithMany()
                .HasForeignKey(e => e.PersonId)
                .OnDelete(DeleteBehavior.Restrict);
            entity.HasOne<Account>()
                .WithMany()
                .HasForeignKey(e => e.AccountId)
                .OnDelete(DeleteBehavior.Restrict);
            entity.HasOne<Person>()
                .WithMany()
                .HasForeignKey(e => e.IssuedByPersonId)
                .OnDelete(DeleteBehavior.Restrict);

            entity.ToTable(table =>
            {
                table.HasCheckConstraint("CK_CredentialTokens_Purpose", "[Purpose] IN ('invite', 'reset')");
                table.HasCheckConstraint(
                    "CK_CredentialTokens_OneSubject",
                    "([PersonId] IS NOT NULL AND [AccountId] IS NULL) OR ([PersonId] IS NULL AND [AccountId] IS NOT NULL)");
            });
        });

        // ==========================================================================================
        // inject-queue/06 — the server-side scripted-post queue. Both entities are IExerciseScoped, so the
        // reflection loop below gives them the central read filter and the write guard covers them; nothing
        // here scopes them by hand. Text columns are sized in UTF-16 code units: the code-point limits the
        // service validates (title 120, notes 500, text 280) fit with room for astral characters.
        // ==========================================================================================
        modelBuilder.Entity<InjectItem>(entity =>
        {
            entity.HasKey(e => e.Id);

            entity.Property(e => e.ExerciseId).IsRequired();
            entity.HasIndex(e => e.ExerciseId);

            // The runner's cross-exercise discovery sweep reads (ExerciseId, Id) of firing items only.
            entity.HasIndex(e => e.Status);

            entity.Property(e => e.Kind).IsRequired().HasMaxLength(16);
            entity.Property(e => e.Status).IsRequired().HasMaxLength(16);
            entity.Property(e => e.Title).IsRequired().HasMaxLength(256);
            entity.Property(e => e.Notes).HasMaxLength(1024);
            entity.Property(e => e.Error).HasMaxLength(1024);

            // PDF-13: existing rows are all on the timeline.
            entity.Property(e => e.IsReserve).HasDefaultValue(false);

            // demo-feedback/01 (DF-10): the MSEL `Inject #` an item was imported from — the import's idempotency key.
            // Unique per exercise among LIVE items only: a soft-deleted item (XC-010) frees its reference, and console
            // items (NULL) never collide. Scope leads the key (COR-001).
            entity.Property(e => e.ExternalRef).HasMaxLength(InjectItem.MaxExternalRefLength);
            entity.HasIndex(e => new { e.ExerciseId, e.ExternalRef })
                .IsUnique()
                .HasFilter("[ExternalRef] IS NOT NULL AND [DeletedAt] IS NULL");

            // IQ-9: the one optimistic-concurrency token for the whole item aggregate.
            entity.Property(e => e.Version).IsConcurrencyToken();

            // Restrict, not Cascade (house rule, XC-010): items are soft-deleted and never hard-deleted, so a cascade
            // could only ever erase the scripted-post history of a row someone removed by hand.
            entity.HasMany(e => e.Posts)
                .WithOne()
                .HasForeignKey(post => post.InjectItemId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<InjectItemPost>(entity =>
        {
            entity.HasKey(e => e.Id);

            entity.Property(e => e.ExerciseId).IsRequired();
            entity.HasIndex(e => e.ExerciseId);

            entity.Property(e => e.Text).IsRequired().HasMaxLength(1024);
            entity.Property(e => e.Status).IsRequired().HasMaxLength(16);
            entity.Property(e => e.Error).HasMaxLength(1024);
            entity.Property(e => e.ClaimEventId).HasMaxLength(64);
            entity.Property(e => e.ClaimAction).HasMaxLength(16);

            entity.OwnsMany(e => e.Media, media => media.ToJson());
        });

        modelBuilder.Entity<InjectQueueState>(entity =>
        {
            // One row per exercise: the exercise id IS the key (so it is also the required, indexed scope column).
            entity.HasKey(e => e.ExerciseId);
            entity.Property(e => e.ExerciseId).ValueGeneratedNever();
            entity.Property(e => e.Version).IsConcurrencyToken();
        });

        // ==========================================================================================
        // easy-login/01 — the feature's ONE migration (EL-17). Both entities are IExerciseScoped, so the
        // reflection loop below gives them the central read filter and GuardExerciseScope covers their writes;
        // nothing here scopes them by hand. In each, the exercise-leading UNIQUE composite index doubles as the
        // standard scoped lookup index, so no separate single-column ExerciseId index is added.
        // ==========================================================================================
        modelBuilder.Entity<ParticipantLink>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired();

            // ONE link per account per exercise (EL-5): a reissue rotates the row in place. Scope leads the key.
            entity.HasIndex(e => new { e.ExerciseId, e.AccountId }).IsUnique();

            // The join lookup key: the SHA-256 of a 128-bit random token is globally unique. Bounded so it is
            // index-key eligible; the hash is upper-case hex, so the case-insensitive collation changes nothing.
            entity.Property(e => e.TokenHash).IsRequired().HasMaxLength(ParticipantLink.MaxTokenHashLength);
            entity.HasIndex(e => e.TokenHash).IsUnique();

            entity.Property(e => e.ProtectedToken).HasMaxLength(ParticipantLink.MaxProtectedTokenLength);
        });

        // #529: one Cadence key per exercise, found by its hash. IExerciseScoped, so the loop below scopes it.
        modelBuilder.Entity<CadenceLinkKey>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired();
            entity.HasIndex(e => e.ExerciseId).IsUnique();
            entity.Property(e => e.KeyHash).IsRequired().HasMaxLength(CadenceLinkKey.KeyHashLength);
            entity.HasIndex(e => e.KeyHash).IsUnique();
        });

        modelBuilder.Entity<CadenceSignOnCode>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.CodeHash).IsRequired().HasMaxLength(CadenceSignOnCode.CodeHashLength);
            entity.HasIndex(e => e.CodeHash).IsUnique();
            entity.HasIndex(e => e.StatementId).IsUnique();
            entity.HasIndex(e => e.ExpiresAt);
            entity.Property(e => e.Email).IsRequired().HasMaxLength(Person.MaxEmailLength);
            entity.Property(e => e.CadenceUserId).IsRequired().HasMaxLength(CadenceSignOnCode.MaxCadenceUserIdLength);
        });

        modelBuilder.Entity<ExerciseDayWord>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired();

            // ONE word per exercise per local calendar date (EL-9); setting a date again replaces it in place.
            // DateOnly maps to SQL `date`.
            entity.HasIndex(e => new { e.ExerciseId, e.ForDate }).IsUnique();

            entity.Property(e => e.WordHash).IsRequired().HasMaxLength(ExerciseDayWord.MaxWordHashLength);

            // Concurrent writes to one date SERIALIZE (Copilot review on #486). Every rotation is ReplacedCount + 1
            // and nothing else writes the row in place, so the count doubles as its optimistic-concurrency token: a
            // rotation's UPDATE (and a clear's DELETE) carries `AND [ReplacedCount] = <the value read>`, so a writer
            // whose read went stale matches no row and gets DbUpdateConcurrencyException instead of silently
            // overwriting the other staff member's rotation and losing its increment. DayWordService re-reads and
            // re-applies (bounded). Model-only: the existing int column, no DDL.
            entity.Property(e => e.ReplacedCount).IsConcurrencyToken();
        });

        // easy-login/15: one group link per exercise, found by its hash. IExerciseScoped, so the loop below scopes it.
        modelBuilder.Entity<ExerciseGroupLink>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired();
            entity.HasIndex(e => e.ExerciseId).IsUnique();
            entity.Property(e => e.TokenHash).IsRequired().HasMaxLength(ExerciseGroupLink.MaxTokenHashLength);
            entity.HasIndex(e => e.TokenHash).IsUnique();
            entity.Property(e => e.ProtectedToken).IsRequired().HasMaxLength(ExerciseGroupLink.MaxProtectedTokenLength);
        });

        // easy-login/15: a guest's browser can create at most one account per exercise with one key.
        modelBuilder.Entity<Account>(entity =>
        {
            entity.Property(e => e.GuestJoinKeyHash).HasMaxLength(Account.MaxGuestJoinKeyHashLength);
            entity.HasIndex(e => new { e.ExerciseId, e.GuestJoinKeyHash })
                .IsUnique()
                .HasFilter("[GuestJoinKeyHash] IS NOT NULL");
        });

        // ==========================================================================================
        // demo-feedback/01 — the feature's ONE migration (DemoFeedbackPinsNoiseImport). NoisePost is IExerciseScoped,
        // so the reflection loop below gives it the central read filter and GuardExerciseScope covers its writes;
        // nothing here scopes it by hand. The exercise-leading composite index (the pacer's least-posted-first read,
        // DF-13) doubles as the scoped lookup index, so no separate single-column ExerciseId index is added.
        // PersonaId is a LOGICAL reference with no FK (house style — Follow, PostReaction).
        // ==========================================================================================
        modelBuilder.Entity<NoisePost>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired();

            // Sized in UTF-16 code units like InjectItemPost.Text: the 280-code-point content limit is validated in code.
            entity.Property(e => e.Text).IsRequired().HasMaxLength(NoisePost.MaxTextColumnLength);
            entity.Property(e => e.PostedCount).IsRequired().HasDefaultValue(0);

            // `Order` is a SQL reserved word — EF brackets it; raw SQL must too.
            entity.HasIndex(e => new { e.ExerciseId, e.PostedCount, e.Order });
        });

        // ==========================================================================================
        // demo-feedback/17 — Wave 4's ONE migration (DemoFeedbackWave4RuntimeAndEdits). Both entities are
        // IExerciseScoped, so the reflection loop below gives them the central read filter and GuardExerciseScope
        // covers their writes; nothing here scopes them by hand.
        // ==========================================================================================
        modelBuilder.Entity<ExerciseRuntimeState>(entity =>
        {
            // One row per exercise: the exercise id IS the key (so it is also the required, indexed scope column), and
            // a Restrict FK to Exercises (XC-010: every FK is Restrict; exercises are never hard-deleted). No navigation;
            // Exercise carries no exercise filter, so no required-end warning.
            entity.HasKey(e => e.ExerciseId);
            entity.Property(e => e.ExerciseId).ValueGeneratedNever();
            entity.HasOne<Exercise>()
                .WithOne()
                .HasForeignKey<ExerciseRuntimeState>(e => e.ExerciseId)
                .OnDelete(DeleteBehavior.Restrict);

            entity.Property(e => e.PauseTier).IsRequired().HasMaxLength(ExerciseRuntimeState.MaxPauseTierLength)
                .HasDefaultValue(ExerciseRuntimeState.DefaultPauseTier);
            entity.Property(e => e.CadenceHold).HasMaxLength(ExerciseRuntimeState.MaxPauseTierLength);
            entity.Property(e => e.ClockTimeZone).HasMaxLength(ExerciseRuntimeState.MaxClockTimeZoneLength);
            entity.Property(e => e.ClockFrozen).IsRequired().HasDefaultValue(false);
            entity.Property(e => e.OverlayState).IsRequired().HasMaxLength(ExerciseRuntimeState.MaxOverlayStateLength)
                .HasDefaultValue(ExerciseRuntimeState.DefaultOverlayState);
            entity.Property(e => e.OverlayRegister).HasMaxLength(ExerciseRuntimeState.MaxOverlayRegisterLength);
            entity.Property(e => e.OverlayMessage).HasMaxLength(ExerciseRuntimeState.MaxOverlayMessageLength);
            entity.Property(e => e.OverlaySequence).IsRequired().HasDefaultValue(0L);
        });

        modelBuilder.Entity<ExerciseScenario>(entity =>
        {
            entity.HasKey(e => e.ExerciseId);
            entity.Property(e => e.ExerciseId).ValueGeneratedNever();
            entity.HasOne<Exercise>()
                .WithOne()
                .HasForeignKey<ExerciseScenario>(e => e.ExerciseId)
                .OnDelete(DeleteBehavior.Restrict);

            entity.Property(e => e.Situation).IsRequired().HasMaxLength(ExerciseScenario.MaxSituationLength);
            entity.Property(e => e.Concern).IsRequired().HasMaxLength(ExerciseScenario.MaxConcernLength);
            entity.Property(e => e.Expectation).IsRequired().HasMaxLength(ExerciseScenario.MaxExpectationLength);
            entity.Property(e => e.Hashtag).HasMaxLength(ExerciseScenario.MaxHashtagLength);
            entity.Property(e => e.CurveName).IsRequired().HasMaxLength(ExerciseScenario.MaxCurveNameLength);
            entity.Property(e => e.StorylineStateJson).HasColumnType("nvarchar(max)");
        });

        modelBuilder.Entity<EngineSafetyState>(entity =>
        {
            entity.HasKey(e => e.ExerciseId);
            entity.Property(e => e.ExerciseId).ValueGeneratedNever();
            entity.HasOne<Exercise>()
                .WithOne()
                .HasForeignKey<EngineSafetyState>(e => e.ExerciseId)
                .OnDelete(DeleteBehavior.Restrict);

            entity.Property(e => e.DegradedReason).HasMaxLength(EngineSafetyState.MaxDegradedReasonLength);
        });

        modelBuilder.Entity<PostEdit>(entity =>
        {
            entity.HasKey(e => e.Id);

            // IExerciseScoped: required scope + the standard scoped lookup index (house style — PostMediaItem).
            entity.Property(e => e.ExerciseId).IsRequired();
            entity.HasIndex(e => e.ExerciseId);

            // PreviousBody and ActingHumanId are unbounded like Post.Body / Post.ActingHumanId (nvarchar(max)).
            entity.Property(e => e.PreviousBody).IsRequired();

            // One row per edit number per post: the database is the last word under a concurrent double-submit.
            entity.HasIndex(e => new { e.PostId, e.EditNumber }).IsUnique();

            entity.HasOne<Post>()
                .WithMany()
                .HasForeignKey(e => e.PostId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        ConfigureChannels(modelBuilder);
        ConfigurePress(modelBuilder);
        ConfigureDirectMessages(modelBuilder);
        ConfigureEvaluatorNotes(modelBuilder);

        // ------------------------------------------------------------------------------------------
        // READ-SIDE GLOBAL QUERY FILTER — exercise-isolation/01 (#44): the always-Critical read half of
        // the isolation guarantee (COR-001). Applied CENTRALLY to EVERY IExerciseScoped entity by
        // reflecting over the model — not entity-by-entity — so a newly-added scoped entity is covered
        // automatically and a new endpoint cannot accidentally omit the scope (the whole reason this lives
        // here, once, and not on each query).
        //
        // FAIL CLOSED (captured in the ctor): _currentExerciseId is
        //     accessor?.CurrentExerciseId ?? Guid.Empty
        // so an UNSET scope (no IExerciseContext, or CurrentExerciseId == null) is Guid.Empty. The
        // write-time guard below (GuardExerciseScope — deliberately untouched by this story) forbids
        // persisting any scoped row with ExerciseId == Guid.Empty, so the predicate
        // `e.ExerciseId == Guid.Empty` can match NOTHING. An unresolved scope therefore yields ZERO rows,
        // never all exercises — a closed door, not an open one. Do NOT invert this to a "null scope sees
        // everything" default: that would fail OPEN and leak across exercises.
        foreach (var entityType in modelBuilder.Model.GetEntityTypes())
        {
            if (typeof(IExerciseScoped).IsAssignableFrom(entityType.ClrType))
            {
                ApplyExerciseScopeFilterMethod
                    .MakeGenericMethod(entityType.ClrType)
                    .Invoke(this, [modelBuilder]);
            }
        }
        // ------------------------------------------------------------------------------------------

        // ------------------------------------------------------------------------------------------
        // READ-SIDE GLOBAL QUERY FILTER, SECOND AXIS — exercise-isolation/11 (COR-010): the CUSTOMER
        // tenant boundary above the exercise. Applied CENTRALLY over IOrganizationScoped by the same
        // reflect-over-the-model idiom, so a newly-added org-owned library entity is covered automatically.
        //
        // ADDITIVE, NEVER SUBSTITUTIVE. This loop runs AFTER the exercise loop above and uses a DISTINCT
        // filter key (OrganizationScopeFilterKey), so it cannot overwrite, relax or disable the always-Critical
        // exercise predicate — which is why the exercise loop above is left byte-for-byte unchanged. NOTE (found
        // by channels-foundation/01): EF Core 10 REFUSES an anonymous and a named filter on the same entity at
        // model build, so an entity carrying BOTH markers fails loudly rather than ANDing the two. Today the axes
        // cover disjoint entity sets; an entity that ever needs both must compose them into one predicate, the
        // way the soft-delete loop below composes DeletedAt with the exercise predicate.
        //
        // FAIL CLOSED (captured in the ctor): _currentOrganizationId is
        //     organizationContext?.CurrentOrganizationId ?? Guid.Empty
        // and GuardOrganizationScope below forbids persisting any org-owned row with an empty
        // OrganizationId — so an unresolved tenant matches NOTHING, never every customer's library.
        //
        // AND IT CANNOT WIDEN THE EXERCISE SCOPE. The two axes cover disjoint entity sets today
        // (IOrganizationScoped = PersonaTemplate; IExerciseScoped = the participant content entities), and
        // even where they overlap the predicates conjoin. There is no code path by which an unresolved —
        // or a wrongly-resolved — organization returns MORE IExerciseScoped rows than before this story.
        foreach (var entityType in modelBuilder.Model.GetEntityTypes())
        {
            if (typeof(IOrganizationScoped).IsAssignableFrom(entityType.ClrType))
            {
                ApplyOrganizationScopeFilterMethod
                    .MakeGenericMethod(entityType.ClrType)
                    .Invoke(this, [modelBuilder]);
            }
        }
        // ------------------------------------------------------------------------------------------

        // ------------------------------------------------------------------------------------------
        // SOFT-DELETE FILTER — channels-foundation/01 (XC-010). Opt-in over ISoftDeletable (only the channel
        // entities). EF Core 10 cannot put an anonymous and a named filter on one entity, and the exercise axis
        // IS the anonymous filter (the loop above stays byte-for-byte unchanged). So for these entities this loop
        // REPLACES that anonymous filter with a STRICT SUPERSET of it: the identical exercise predicate AND
        // DeletedAt IS NULL. It can only hide more rows, never fewer. Readers that need deleted rows use
        // IncludingSoftDeleted<T>(), which re-applies this context's exercise scope — never a bare
        // IgnoreQueryFilters(). An ISoftDeletable entity that is not IExerciseScoped is a model-build failure.
        foreach (var entityType in modelBuilder.Model.GetEntityTypes())
        {
            if (!typeof(ISoftDeletable).IsAssignableFrom(entityType.ClrType))
            {
                continue;
            }

            if (!typeof(IExerciseScoped).IsAssignableFrom(entityType.ClrType))
            {
                throw new InvalidOperationException(
                    $"{entityType.ClrType.Name} is ISoftDeletable but not IExerciseScoped; the soft-delete filter is " +
                    "composed with the exercise filter and has no shape for an unscoped entity.");
            }

            ApplyExerciseScopeAndSoftDeleteFilterMethod
                .MakeGenericMethod(entityType.ClrType)
                .Invoke(this, [modelBuilder]);
        }
        // ------------------------------------------------------------------------------------------
    }

    /// <summary>
    /// channels-foundation/01 — M1, the one schema migration of the December channels release (Q-28, Tom 10/29): the five
    /// FC-2 content entities plus the folded portal (PC-2, no <c>PortalDisplay</c>) and weather-zone tables and the nullable
    /// <see cref="InjectItem.ContentItemId"/>. Every entity is <see cref="IExerciseScoped"/>, so the reflection loop in
    /// <see cref="OnModelCreating"/> gives it the central filter and <see cref="GuardExerciseScope"/> covers its writes.
    /// </summary>
    /// <remarks>
    /// <para>
    /// <b>Same-exercise references.</b> Every reference from these tables to another table row — each other, the inject
    /// column, and <c>MediaAssets</c> — is a composite foreign key <c>(ExerciseId, XId)</c> onto an alternate key
    /// <c>(ExerciseId, Id)</c>, so the database itself refuses a row that points into another exercise: a cross-exercise
    /// write fails even if a service forgets to check. M1 adds that alternate key to <c>MediaAssets</c> (a unique constraint
    /// over the existing unique <c>Id</c>; no column change). Persona, post, inject and alert ids are logical references
    /// resolved through the scoped sets.
    /// </para>
    /// <para>
    /// <b>ExerciseId is a concurrency token</b> on every M1 entity, so every tracked UPDATE carries
    /// <c>AND [ExerciseId] = @original</c>: a stale or stub entity naming another exercise's id matches no row and throws
    /// <c>DbUpdateConcurrencyException</c> instead of writing across the boundary. Model-only, no DDL.
    /// </para>
    /// <para>
    /// <b>Every foreign key is Restrict</b> (XC-010: no cascade path, no hard delete). Slug indexes are unfiltered, so a
    /// soft-deleted outlet, item or zone keeps its slug reserved and a permalink is never reused (NWS-011). Scenario-time
    /// columns have no store default (COR-053). Opaque JSON and HTML columns are <c>nvarchar(max)</c>; their size caps are the
    /// owning services'.
    /// </para>
    /// </remarks>
    private static void ConfigureChannels(ModelBuilder modelBuilder)
    {
        // The principal side of the same-exercise media references below (see remarks).
        modelBuilder.Entity<MediaAsset>().HasAlternateKey(e => new { e.ExerciseId, e.Id });

        modelBuilder.Entity<Outlet>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired().IsConcurrencyToken()
                .Metadata.SetAfterSaveBehavior(PropertySaveBehavior.Throw);
            entity.HasAlternateKey(e => new { e.ExerciseId, e.Id });
            entity.HasAlternateKey(e => new { e.ExerciseId, e.Id, e.ChannelId });

            entity.Property(e => e.ChannelId).IsRequired().HasMaxLength(Outlet.MaxChannelIdLength);
            entity.Property(e => e.Slug).IsRequired().HasMaxLength(Outlet.MaxSlugLength);
            entity.Property(e => e.Name).IsRequired().HasMaxLength(Outlet.MaxNameLength);
            entity.Property(e => e.Tagline).HasMaxLength(Outlet.MaxTaglineLength);
            entity.Property(e => e.CategoriesJson).IsRequired().HasColumnType("nvarchar(max)");
            entity.Property(e => e.SkinKey).IsRequired().HasMaxLength(Outlet.MaxSkinKeyLength);
            entity.Property(e => e.SkinOverridesJson).HasColumnType("nvarchar(max)");
            entity.Property(e => e.Version).IsConcurrencyToken();

            // FC-1: outlet slugs are unique per (ExerciseId, ChannelId). Scope leads the key (COR-001); it doubles as the
            // scoped lookup index.
            entity.HasIndex(e => new { e.ExerciseId, e.ChannelId, e.Slug }).IsUnique();

            entity.HasOne<Outlet>()
                .WithMany()
                .HasForeignKey(e => new { e.ExerciseId, e.ParentOutletId })
                .HasPrincipalKey(e => new { e.ExerciseId, e.Id })
                .OnDelete(DeleteBehavior.Restrict);
            entity.HasOne<MediaAsset>()
                .WithMany()
                .HasForeignKey(e => new { e.ExerciseId, e.LogoMediaId })
                .HasPrincipalKey(e => new { e.ExerciseId, e.Id })
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<ContentItem>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired().IsConcurrencyToken()
                .Metadata.SetAfterSaveBehavior(PropertySaveBehavior.Throw);
            entity.HasAlternateKey(e => new { e.ExerciseId, e.Id });

            entity.Property(e => e.ChannelId).IsRequired().HasMaxLength(Outlet.MaxChannelIdLength);
            entity.Property(e => e.Kind).IsRequired().HasMaxLength(ContentItem.MaxKindLength);
            entity.Property(e => e.Slug).IsRequired().HasMaxLength(Outlet.MaxSlugLength);
            entity.Property(e => e.Status).IsRequired().HasMaxLength(ContentItem.MaxStatusLength);
            entity.Property(e => e.Headline).IsRequired().HasMaxLength(ContentItem.MaxHeadlineLength);
            entity.Property(e => e.Dek).HasMaxLength(ContentItem.MaxDekLength);
            entity.Property(e => e.Kicker).HasMaxLength(ContentItem.MaxLabelLength);
            entity.Property(e => e.Category).HasMaxLength(ContentItem.MaxLabelLength);
            entity.Property(e => e.BylineName).HasMaxLength(ContentItem.MaxBylineNameLength);
            entity.Property(e => e.BodyHtml).IsRequired().HasColumnType("nvarchar(max)");
            entity.Property(e => e.PayloadJson).IsRequired().HasColumnType("nvarchar(max)");
            entity.Property(e => e.Origin).IsRequired().HasMaxLength(ContentItem.MaxStatusLength);
            entity.Property(e => e.ActingHumanId).IsRequired().HasMaxLength(ContentItem.MaxActingHumanIdLength);
            entity.Property(e => e.ExternalSource).HasMaxLength(ContentItem.MaxExternalSourceLength);
            entity.Property(e => e.ExternalRef).HasMaxLength(ContentItem.MaxExternalRefLength);
            entity.Property(e => e.PublishOptionsJson).HasColumnType("nvarchar(max)");
            entity.Property(e => e.LastError).HasMaxLength(ContentItem.MaxLastErrorLength);
            entity.Property(e => e.Version).IsConcurrencyToken();

            // FC-1: content slugs are unique per (ExerciseId, OutletId); it also serves the outlet foreign key.
            entity.HasIndex(e => new { e.ExerciseId, e.OutletId, e.Slug }).IsUnique();

            // PDF-06 Cadence seam: a pushed item is idempotent by its external reference, unique per exercise only when
            // BOTH parts are set. EF emits the filtered CREATE INDEX inside EXEC(N'...') in the idempotent script (#413).
            entity.HasIndex(e => new { e.ExerciseId, e.ExternalSource, e.ExternalRef })
                .IsUnique()
                .HasFilter("[ExternalSource] IS NOT NULL AND [ExternalRef] IS NOT NULL");

            // The participant list read (newest-first per channel) and the scheduler's due-item sweep (story 05).
            entity.HasIndex(e => new { e.ExerciseId, e.ChannelId, e.Status, e.PublishedScenarioTime });
            entity.HasIndex(e => new { e.ExerciseId, e.ScheduledScenarioTime })
                .HasFilter("[Status] = N'scheduled' AND [DeletedAt] IS NULL");

            // The outlet reference also carries ChannelId, so an item can only be filed under an outlet of its OWN
            // channel (a news item under a press outlet would render in one channel with another's skin and permalink).
            entity.HasOne<Outlet>()
                .WithMany()
                .HasForeignKey(e => new { e.ExerciseId, e.OutletId, e.ChannelId })
                .HasPrincipalKey(e => new { e.ExerciseId, e.Id, e.ChannelId })
                .OnDelete(DeleteBehavior.Restrict);
            entity.HasOne<MediaAsset>()
                .WithMany()
                .HasForeignKey(e => new { e.ExerciseId, e.HeroMediaId })
                .HasPrincipalKey(e => new { e.ExerciseId, e.Id })
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<ContentItemRevision>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired().IsConcurrencyToken()
                .Metadata.SetAfterSaveBehavior(PropertySaveBehavior.Throw);

            entity.Property(e => e.Kind).IsRequired().HasMaxLength(ContentItemRevision.MaxKindLength);
            entity.Property(e => e.Note).HasMaxLength(ContentItemRevision.MaxNoteLength);
            entity.Property(e => e.SnapshotJson).IsRequired().HasColumnType("nvarchar(max)");
            entity.Property(e => e.ActingHumanId).IsRequired().HasMaxLength(ContentItem.MaxActingHumanIdLength);

            // One row per revision number per item: the database is the last word under a concurrent double-revise.
            entity.HasIndex(e => new { e.ExerciseId, e.ContentItemId, e.Number }).IsUnique();

            entity.HasOne<ContentItem>()
                .WithMany()
                .HasForeignKey(e => new { e.ExerciseId, e.ContentItemId })
                .HasPrincipalKey(e => new { e.ExerciseId, e.Id })
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<ContentItemMedia>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired().IsConcurrencyToken()
                .Metadata.SetAfterSaveBehavior(PropertySaveBehavior.Throw);

            entity.Property(e => e.Role).IsRequired().HasMaxLength(Entities.ContentItemMedia.MaxRoleLength);
            entity.Property(e => e.Alt).HasMaxLength(Entities.ContentItemMedia.MaxAltLength);

            entity.HasIndex(e => new { e.ExerciseId, e.ContentItemId, e.SortOrder });

            entity.HasOne<ContentItem>()
                .WithMany()
                .HasForeignKey(e => new { e.ExerciseId, e.ContentItemId })
                .HasPrincipalKey(e => new { e.ExerciseId, e.Id })
                .OnDelete(DeleteBehavior.Restrict);
            entity.HasOne<MediaAsset>()
                .WithMany()
                .HasForeignKey(e => new { e.ExerciseId, e.MediaAssetId })
                .HasPrincipalKey(e => new { e.ExerciseId, e.Id })
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<ChannelAlert>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired().IsConcurrencyToken()
                .Metadata.SetAfterSaveBehavior(PropertySaveBehavior.Throw);

            entity.Property(e => e.Severity).IsRequired().HasMaxLength(ChannelAlert.MaxLiteralLength);
            entity.Property(e => e.Headline).IsRequired().HasMaxLength(ChannelAlert.MaxHeadlineLength);
            entity.Property(e => e.SourceChannel).IsRequired().HasMaxLength(ChannelAlert.MaxLiteralLength);
            entity.Property(e => e.Href).HasMaxLength(ChannelAlert.MaxHrefLength);
            entity.Property(e => e.Origin).IsRequired().HasMaxLength(ChannelAlert.MaxLiteralLength);
            entity.Property(e => e.ActingHumanId).IsRequired().HasMaxLength(ContentItem.MaxActingHumanIdLength);
            entity.Property(e => e.Version).IsConcurrencyToken();

            // The active-set and reverse-chron history reads (story 10); doubles as the scoped lookup index.
            entity.HasIndex(e => new { e.ExerciseId, e.IssuedScenarioTime });
        });

        modelBuilder.Entity<PortalConfig>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired().IsConcurrencyToken()
                .Metadata.SetAfterSaveBehavior(PropertySaveBehavior.Throw);

            // PC-2: at most one row per exercise (absent row = defaults).
            entity.HasIndex(e => e.ExerciseId).IsUnique();

            entity.Property(e => e.PortalName).HasMaxLength(PortalConfig.MaxPortalNameLength);
            entity.Property(e => e.CityName).HasMaxLength(PortalConfig.MaxCityNameLength);
            entity.Property(e => e.Tagline).HasMaxLength(PortalConfig.MaxTaglineLength);
            entity.Property(e => e.LayoutKey).IsRequired().HasMaxLength(PortalConfig.MaxLayoutKeyLength);
            entity.Property(e => e.ModulesJson).IsRequired().HasColumnType("nvarchar(max)");
            entity.Property(e => e.SkinOverridesJson).HasColumnType("nvarchar(max)");
            entity.Property(e => e.Version).IsConcurrencyToken();

            entity.HasOne<MediaAsset>()
                .WithMany()
                .HasForeignKey(e => new { e.ExerciseId, e.LogoMediaId })
                .HasPrincipalKey(e => new { e.ExerciseId, e.Id })
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<PortalResource>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired().IsConcurrencyToken()
                .Metadata.SetAfterSaveBehavior(PropertySaveBehavior.Throw);

            entity.Property(e => e.Title).IsRequired().HasMaxLength(PortalResource.MaxTitleLength);
            entity.Property(e => e.Summary).HasMaxLength(PortalResource.MaxSummaryLength);
            entity.Property(e => e.BodyHtml).HasColumnType("nvarchar(max)");
            entity.Property(e => e.Version).IsConcurrencyToken();

            // PC-2: SortOrder indexed per exercise (the resources page order); doubles as the scoped lookup index.
            entity.HasIndex(e => new { e.ExerciseId, e.SortOrder });

            entity.HasOne<MediaAsset>()
                .WithMany()
                .HasForeignKey(e => new { e.ExerciseId, e.MediaAssetId })
                .HasPrincipalKey(e => new { e.ExerciseId, e.Id })
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<WeatherZone>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired().IsConcurrencyToken()
                .Metadata.SetAfterSaveBehavior(PropertySaveBehavior.Throw);

            entity.Property(e => e.Slug).IsRequired().HasMaxLength(WeatherZone.MaxSlugLength);
            entity.Property(e => e.Name).IsRequired().HasMaxLength(WeatherZone.MaxNameLength);
            entity.Property(e => e.Kind).IsRequired().HasMaxLength(WeatherZone.MaxKindLength);
            entity.Property(e => e.Description).HasMaxLength(WeatherZone.MaxDescriptionLength);
            entity.Property(e => e.Version).IsConcurrencyToken();

            // Slugs are unique per exercise, deleted zones included (historic products still name them).
            entity.HasIndex(e => new { e.ExerciseId, e.Slug }).IsUnique();
        });

        // The nullable inject column (F16's, folded into M1). A same-exercise composite FK; nullable ContentItemId makes
        // it optional, so every existing post/burst row (NULL) is untouched. EF names the FK's index.
        modelBuilder.Entity<InjectItem>()
            .HasOne<ContentItem>()
            .WithMany()
            .HasForeignKey(e => new { e.ExerciseId, e.ContentItemId })
            .HasPrincipalKey(e => new { e.ExerciseId, e.Id })
            .OnDelete(DeleteBehavior.Restrict);
    }

    /// <summary>
    /// press-room/06 — M2 (<c>Channels_M2_PressApproval</c>), the only migration after M1 in the channels ledger: the press
    /// release audit trail and the approval routing. Both are <see cref="IExerciseScoped"/> and <see cref="ISoftDeletable"/>, so
    /// the reflection loops in <see cref="OnModelCreating"/> give them the central exercise + soft-delete filter and
    /// <see cref="GuardExerciseScope"/> covers their writes. As in M1, <c>ExerciseId</c> is a concurrency token that never
    /// changes after insert, the release reference is a same-exercise composite foreign key (Restrict), and opaque JSON is
    /// <c>nvarchar(max)</c>.
    /// </summary>
    private static void ConfigurePress(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<PressReleaseEvent>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired().IsConcurrencyToken()
                .Metadata.SetAfterSaveBehavior(PropertySaveBehavior.Throw);

            entity.Property(e => e.Kind).IsRequired().HasMaxLength(PressReleaseEvent.MaxKindLength);
            entity.Property(e => e.ActingHumanId).IsRequired().HasMaxLength(ContentItem.MaxActingHumanIdLength);
            entity.Property(e => e.ActorKind).IsRequired().HasMaxLength(PressReleaseEvent.MaxActorKindLength);
            entity.Property(e => e.RequestedByHumanId).HasMaxLength(ContentItem.MaxActingHumanIdLength);
            entity.Property(e => e.Note).HasMaxLength(PressReleaseEvent.MaxNoteLength);
            entity.Property(e => e.IntentJson).HasColumnType("nvarchar(max)");
            entity.Property(e => e.RoutingJson).HasColumnType("nvarchar(max)");
            entity.Property(e => e.SnapshotJson).HasColumnType("nvarchar(max)");
            entity.Property(e => e.Fingerprint).HasMaxLength(PressReleaseEvent.FingerprintLength);

            // A release's trail in order (the approval phase is its latest lifecycle row); scope leads (COR-001). Unique, so two
            // concurrent decisions on one release cannot both take the next position: the database is the last word.
            entity.HasIndex(e => new { e.ExerciseId, e.ContentItemId, e.Sequence }).IsUnique();

            // The approver inbox and the embargo-cancel notices: rows of one kind, newest first.
            entity.HasIndex(e => new { e.ExerciseId, e.Kind, e.WallClock });

            entity.HasOne<ContentItem>()
                .WithMany()
                .HasForeignKey(e => new { e.ExerciseId, e.ContentItemId })
                .HasPrincipalKey(e => new { e.ExerciseId, e.Id })
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<PressApprovalSettings>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired().IsConcurrencyToken()
                .Metadata.SetAfterSaveBehavior(PropertySaveBehavior.Throw);

            entity.Property(e => e.DefaultApproverRole).HasMaxLength(Entities.PressApprovalSettings.MaxRoleLength);
            entity.Property(e => e.OrgOverridesJson).IsRequired().HasColumnType("nvarchar(max)");
            entity.Property(e => e.Version).IsConcurrencyToken();

            // At most one LIVE row per exercise (a soft-deleted row keeps its history). EF emits the filtered CREATE INDEX
            // inside EXEC(N'...') in the idempotent script (#413).
            entity.HasIndex(e => e.ExerciseId).IsUnique().HasFilter("[DeletedAt] IS NULL");
        });
    }

    /// <summary>
    /// direct-messages/01 — the <c>DirectMessages</c> migration: conversations, messages and read markers. All three are
    /// <see cref="IExerciseScoped"/> (and <see cref="DmMessage"/> is <see cref="ISoftDeletable"/>), so the reflection loops in
    /// <see cref="OnModelCreating"/> give them the central filter and <see cref="GuardExerciseScope"/> covers their writes.
    /// As in M1, <c>ExerciseId</c> is a concurrency token that never changes after insert, and every reference to a
    /// conversation is a same-exercise composite foreign key (Restrict), so the database itself refuses a message or read
    /// marker pointing into another exercise's conversation. Persona ids are logical references (house style, Follow).
    /// </summary>
    private static void ConfigureDirectMessages(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<DmConversation>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired().IsConcurrencyToken()
                .Metadata.SetAfterSaveBehavior(PropertySaveBehavior.Throw);
            entity.HasAlternateKey(e => new { e.ExerciseId, e.Id });

            // The writer takes the next sequence with an atomic in-place increment under the row lock (DmMessageWriter);
            // the token is a backstop should any tracked update ever write this row.
            entity.Property(e => e.LastSequence).IsConcurrencyToken();

            // One conversation per persona pair per exercise (stored ordered, low then high); scope leads (COR-001).
            entity.HasIndex(e => new { e.ExerciseId, e.PersonaLowId, e.PersonaHighId }).IsUnique();

            // The other member's side of the list read (the unique index above serves the low side).
            entity.HasIndex(e => new { e.ExerciseId, e.PersonaHighId });
        });

        modelBuilder.Entity<DmMessage>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired().IsConcurrencyToken()
                .Metadata.SetAfterSaveBehavior(PropertySaveBehavior.Throw);

            entity.Property(e => e.Body).IsRequired().HasMaxLength(DmMessage.MaxBodyStorageLength);
            entity.Property(e => e.ClientMessageId).IsRequired().HasMaxLength(DmMessage.MaxClientMessageIdLength);
            entity.Property(e => e.Origin).IsRequired().HasMaxLength(DmMessage.MaxOriginLength);
            entity.Property(e => e.ActingHumanId).IsRequired().HasMaxLength(ContentItem.MaxActingHumanIdLength);

            // A conversation's messages in order; unique, so the database is the last word on the sequence. It also serves
            // the polled conversation list (DmReadService): the latest live message is a backward seek here and unread is
            // a range seek above the read marker. The included columns are exactly what those two filter on (the scope,
            // the sender, the soft delete), so both stay inside this index with no lookup per message.
            entity.HasIndex(e => new { e.ConversationId, e.Sequence })
                .IsUnique()
                .IncludeProperties(e => new { e.ExerciseId, e.SenderPersonaId, e.DeletedAt });

            // A client retry of the same send is the same row (soft-deleted rows included).
            entity.HasIndex(e => new { e.ConversationId, e.SenderPersonaId, e.ClientMessageId }).IsUnique();

            entity.HasOne<DmConversation>()
                .WithMany()
                .HasForeignKey(e => new { e.ExerciseId, e.ConversationId })
                .HasPrincipalKey(e => new { e.ExerciseId, e.Id })
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<DmReadState>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired().IsConcurrencyToken()
                .Metadata.SetAfterSaveBehavior(PropertySaveBehavior.Throw);

            // One marker per member per conversation.
            entity.HasIndex(e => new { e.ConversationId, e.PersonaId }).IsUnique();

            entity.HasOne<DmConversation>()
                .WithMany()
                .HasForeignKey(e => new { e.ExerciseId, e.ConversationId })
                .HasPrincipalKey(e => new { e.ExerciseId, e.Id })
                .OnDelete(DeleteBehavior.Restrict);
        });
    }

    /// <summary>
    /// evaluator-tools/02 — the <c>Evaluation_EvaluatorNotes</c> migration: one table, <c>EvaluatorNotes</c>.
    /// <see cref="IExerciseScoped"/> and <see cref="ISoftDeletable"/>, so the reflection loops in <see cref="OnModelCreating"/>
    /// give it the central exercise-and-soft-delete filter and <see cref="GuardExerciseScope"/> covers its writes. As in M1,
    /// <c>ExerciseId</c> is a concurrency token that never changes after insert, with a Restrict foreign key to
    /// <c>Exercises</c> (XC-010). The author and the anchor post are logical references (no foreign key). The one index is
    /// the timeline's keyset order over live rows, <c>IX_EvaluatorNotes_Timeline</c>; it leads with <c>ExerciseId</c>, so
    /// EF adds no separate foreign-key index.
    /// </summary>
    private static void ConfigureEvaluatorNotes(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<EvaluatorNote>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.Property(e => e.ExerciseId).IsRequired().IsConcurrencyToken()
                .Metadata.SetAfterSaveBehavior(PropertySaveBehavior.Throw);

            // No database default: the app stores "observation" when a request omits the category (EvaluatorNotePolicy).
            entity.Property(e => e.Category).IsRequired().HasMaxLength(EvaluatorNote.MaxCategoryLength);
            entity.Property(e => e.Body).IsRequired().HasMaxLength(EvaluatorNote.MaxBodyLength);
            entity.Property(e => e.AnchorKind).IsRequired().HasMaxLength(EvaluatorNote.MaxAnchorKindLength);

            // The timeline's keyset order (scenario, wall, id) over live notes; scope leads (COR-001). EF emits the filtered
            // CREATE INDEX inside EXEC(N'...') in the idempotent script (#413).
            entity.HasIndex(e => new { e.ExerciseId, e.CreatedScenarioTime, e.CreatedWallClock, e.Id })
                .HasDatabaseName("IX_EvaluatorNotes_Timeline")
                .HasFilter("[DeletedAt] IS NULL");

            entity.HasOne<Exercise>()
                .WithMany()
                .HasForeignKey(e => e.ExerciseId)
                .OnDelete(DeleteBehavior.Restrict);
        });
    }

    /// <summary>
    /// Replaces one <see cref="ISoftDeletable"/> entity's anonymous exercise filter with the same exercise predicate AND
    /// <c>DeletedAt == null</c> (see the soft-delete loop in <see cref="OnModelCreating"/> for why it is one filter).
    /// Closes over <see cref="_currentExerciseId"/> exactly as <see cref="ApplyExerciseScopeFilter{TEntity}"/> does.
    /// </summary>
    private void ApplyExerciseScopeAndSoftDeleteFilter<TEntity>(ModelBuilder modelBuilder)
        where TEntity : class, IExerciseScoped, ISoftDeletable
    {
        modelBuilder.Entity<TEntity>().HasQueryFilter(e => e.ExerciseId == _currentExerciseId && e.DeletedAt == null);
    }

    /// <summary>
    /// The one sanctioned way to read soft-deleted <see cref="ISoftDeletable"/> rows (a deleted zone's name on a historic
    /// forecast, an audit export): every row of <typeparamref name="TEntity"/> in THIS context's exercise scope, deleted or
    /// not. It drops the combined filter and re-applies the identical fail-closed exercise predicate, so an unresolved
    /// scope still sees zero rows. Never write <c>IgnoreQueryFilters()</c> on these sets by hand.
    /// </summary>
    /// <typeparam name="TEntity">A soft-deletable, exercise-scoped entity.</typeparam>
    /// <returns>A query over the scope's rows including deleted ones.</returns>
    public IQueryable<TEntity> IncludingSoftDeleted<TEntity>()
        where TEntity : class, IExerciseScoped, ISoftDeletable
    {
        var exerciseId = _currentExerciseId;
        return Set<TEntity>().IgnoreQueryFilters().Where(e => e.ExerciseId == exerciseId);
    }

    /// <summary>
    /// Adds the read-side global query filter to one <see cref="IExerciseScoped"/> entity. Kept as a
    /// strongly-typed generic (rather than a hand-built <see cref="System.Linq.Expressions.Expression"/>)
    /// so the predicate closes over THIS context instance's <see cref="_currentExerciseId"/> field the way
    /// EF Core recognises: it is re-read as a query parameter on every query, so the single cached model
    /// serves every context instance / scope correctly. Invoked via reflection from
    /// <see cref="OnModelCreating"/> for each scoped entity type.
    /// </summary>
    private void ApplyExerciseScopeFilter<TEntity>(ModelBuilder modelBuilder)
        where TEntity : class, IExerciseScoped
    {
        modelBuilder.Entity<TEntity>().HasQueryFilter(e => e.ExerciseId == _currentExerciseId);
    }

    /// <summary>
    /// Adds the read-side global query filter to one <see cref="IOrganizationScoped"/> entity — the second
    /// (CUSTOMER tenant) axis. Same strongly-typed-generic idiom as
    /// <see cref="ApplyExerciseScopeFilter{TEntity}"/>, invoked by reflection from
    /// <see cref="OnModelCreating"/> for each org-scoped entity type.
    /// </summary>
    /// <remarks>
    /// Registered under the explicit <see cref="OrganizationScopeFilterKey"/> rather than as the anonymous
    /// (null-keyed) filter the exercise axis uses. That key is LOAD-BEARING, not cosmetic: EF Core keys
    /// global filters, and re-using the anonymous key would REPLACE the exercise predicate on any entity
    /// that ever carries both markers — silently deleting the always-Critical per-exercise guarantee while
    /// still looking filtered. A distinct key makes the two axes conjoin instead of compete, and lets the
    /// model tests assert each axis independently.
    /// </remarks>
    private void ApplyOrganizationScopeFilter<TEntity>(ModelBuilder modelBuilder)
        where TEntity : class, IOrganizationScoped
    {
        modelBuilder.Entity<TEntity>()
            .HasQueryFilter(OrganizationScopeFilterKey, e => e.OrganizationId == _currentOrganizationId);
    }

    /// <inheritdoc />
    public override int SaveChanges(bool acceptAllChangesOnSuccess)
    {
        ConvertDeletesToSoftDeletes();
        GuardExerciseScope();
        GuardOrganizationScope();
        GuardTelemetryEnvelope();
        return base.SaveChanges(acceptAllChangesOnSuccess);
    }

    /// <inheritdoc />
    public override Task<int> SaveChangesAsync(bool acceptAllChangesOnSuccess, CancellationToken cancellationToken = default)
    {
        ConvertDeletesToSoftDeletes();
        GuardExerciseScope();
        GuardOrganizationScope();
        GuardTelemetryEnvelope();
        return base.SaveChangesAsync(acceptAllChangesOnSuccess, cancellationToken);
    }

    /// <summary>
    /// XC-010 for <see cref="ISoftDeletable"/> entities (channels-foundation/01): a tracked row marked <c>Deleted</c> is
    /// turned into an UPDATE that stamps <see cref="ISoftDeletable.DeletedAt"/> (wall clock — a staff-only column), so
    /// nothing is hard-deleted through the context. Runs BEFORE <see cref="GuardExerciseScope"/>, which then sees the row
    /// as <c>Modified</c> and checks its scope like any other write. Bulk <c>ExecuteDelete</c> bypasses the change tracker
    /// and is not converted; no channel code may use it on these sets.
    /// </summary>
    private void ConvertDeletesToSoftDeletes()
    {
        foreach (var entry in ChangeTracker.Entries<ISoftDeletable>())
        {
            if (entry.State != EntityState.Deleted)
            {
                continue;
            }

            // Unchanged + only the properties that were ACTUALLY modified, plus DeletedAt — never State = Modified, which
            // would write every column, so a delete-by-stub (`Remove(new X { Id = id, ... })`) would blank the row it
            // meant to retain. Edits made to a tracked row before Remove (a Version bump, a retraction stamp) are kept.
            // ExerciseId and Version (concurrency tokens here) keep the UPDATE confined to the row as it was read.
            var modified = entry.Properties.Where(p => p.IsModified).Select(p => p.Metadata.Name).ToList();
            entry.State = EntityState.Unchanged;
            foreach (var name in modified)
            {
                entry.Property(name).IsModified = true;
            }

            entry.Entity.DeletedAt ??= DateTimeOffset.UtcNow;
            entry.Property(nameof(ISoftDeletable.DeletedAt)).IsModified = true;
        }
    }

    /// <summary>
    /// Fail-closed write-time isolation guard (COR-001 / XC-001, Tier-2). Scans every tracked
    /// <see cref="IExerciseScoped"/> entity being added or modified and THROWS
    /// <see cref="ExerciseScopeViolationException"/> — before <c>base.SaveChanges</c> runs, so nothing
    /// reaches the database — if any carries a default (<see cref="Guid.Empty"/>) <c>ExerciseId</c>. This is
    /// the write half of the isolation guarantee only; the read-side global query filter is
    /// <c>exercise-isolation/01</c>.
    /// </summary>
    private void GuardExerciseScope()
    {
        foreach (var entry in ChangeTracker.Entries<IExerciseScoped>())
        {
            if (entry.State is not (EntityState.Added or EntityState.Modified))
            {
                continue;
            }

            if (entry.Entity.ExerciseId == Guid.Empty)
            {
                throw new ExerciseScopeViolationException(
                    $"Refusing to persist {entry.Entity.GetType().Name} with a default (empty) ExerciseId " +
                    "(COR-001/XC-001 write-time isolation guard).");
            }
        }
    }

    /// <summary>
    /// Fail-closed write-time CUSTOMER-tenant guard (COR-010, exercise-isolation/11, Tier-2). Scans every
    /// tracked <see cref="IOrganizationOwned"/> entity being added or modified and THROWS
    /// <see cref="OrganizationScopeViolationException"/> — before <c>base.SaveChanges</c> runs, so nothing
    /// reaches the database — if any carries a default (<see cref="Guid.Empty"/>) <c>OrganizationId</c>.
    /// </summary>
    /// <remarks>
    /// <para>
    /// This is the twin of <see cref="GuardExerciseScope"/> one tier out, and it is what makes the empty
    /// GUID a usable fail-closed sentinel on BOTH the read filter
    /// (<see cref="ApplyOrganizationScopeFilter{TEntity}"/>) and the resolution constraint
    /// (<see cref="OrganizationScope.InOrganization{TEntity}"/>): if no row can carry it, neither can match.
    /// </para>
    /// <para>
    /// It covers <see cref="IOrganizationOwned"/> — the WIDER marker — not just
    /// <see cref="IOrganizationScoped"/>. That is deliberate: <c>Exercise</c> and <c>StaffUser</c> are not
    /// read-filtered, so this guard is the ONLY structural thing standing between a future creation
    /// endpoint and an orphan exercise that belongs to no customer and that no org-bounded staff surface
    /// could ever reach or administer.
    /// </para>
    /// </remarks>
    private void GuardOrganizationScope()
    {
        foreach (var entry in ChangeTracker.Entries<IOrganizationOwned>())
        {
            if (entry.State is not (EntityState.Added or EntityState.Modified))
            {
                continue;
            }

            if (entry.Entity.OrganizationId == Guid.Empty)
            {
                throw new OrganizationScopeViolationException(
                    $"Refusing to persist {entry.Entity.GetType().Name} with a default (empty) OrganizationId " +
                    "(COR-010 write-time customer-tenant guard, exercise-isolation/11).");
            }
        }
    }

    /// <summary>
    /// Fail-closed write-time telemetry-envelope guard (XC-004, #356). Scans every tracked
    /// <see cref="TelemetryEvent"/> being added or modified against the LOCKED v0 envelope's
    /// conditional-requiredness rules (<see cref="TelemetryEnvelopeRules"/>) and THROWS
    /// <see cref="TelemetryEnvelopeViolationException"/> — before <c>base.SaveChanges</c> runs, so nothing
    /// reaches the database.
    /// </summary>
    /// <remarks>
    /// Applied CENTRALLY here, for the same reason the exercise-scope guard and the read-side query filter
    /// are: <c>POST /api/telemetry</c> already re-enforces every conditional rule server-side, but the
    /// identity/engine services add <see cref="TelemetryEvent"/> rows DIRECTLY to the context, and were on
    /// the honour system for those rules. One of them wasn't honouring them (#356 — a failed participant
    /// login persisted <c>actor.kind: 'participant'</c> with no <c>participantId</c>, a shape the ingest
    /// endpoint rejects with a 400). A guard here makes the class of bug unrepresentable instead of fixing
    /// one instance of it, and a newly-added emitter is covered automatically.
    /// </remarks>
    private void GuardTelemetryEnvelope()
    {
        foreach (var entry in ChangeTracker.Entries<TelemetryEvent>())
        {
            if (entry.State is not (EntityState.Added or EntityState.Modified))
            {
                continue;
            }

            var violations = TelemetryEnvelopeRules.Validate(
                TelemetryAttributionFacts.FromEntity(entry.Entity));

            if (violations.Count > 0)
            {
                throw new TelemetryEnvelopeViolationException(
                    $"Refusing to persist telemetry event '{entry.Entity.EventType}' " +
                    $"(eventId {entry.Entity.EventId}): {string.Join(" ", violations)} " +
                    "(XC-004 write-time envelope guard).");
            }
        }
    }
}
