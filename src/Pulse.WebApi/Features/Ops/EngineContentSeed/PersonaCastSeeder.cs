namespace Pulse.WebApi.Features.Ops.EngineContentSeed;

using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Pulse.Core.Features.Generation.Models;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Social;

/// <summary>
/// The engine's minimum-viable persona-cast write path (feature engine-content-seed, story 01). It ensures a
/// fixed, idempotent starter cast of nine <see cref="Persona"/> rows exists for one already-bootstrapped
/// exercise, so the publish path (<c>EngineReviewService.ResolvePersonaHandlesAsync</c> →
/// <c>EnginePublishService</c>) can resolve each drafted post's handle to a real persona instance rather than
/// failing closed on an empty cast. Each persisted row is paired with a real
/// <see cref="PersonaDossier"/> from an internal catalog so the built diversity gate
/// (<c>BurstAcceptancePolicy</c>) has genuine per-persona voice/style material, and a future live-provider
/// swap has real voice notes to work with.
/// </summary>
/// <remarks>
/// <para>
/// <b>Narrow, engine-scoped stopgap — NOT COR-020/021.</b> This is a hardcoded, fixed cast with no template
/// library and no authoring UI; <c>persona-management</c> remains the real templates/cast-authoring feature
/// (see <c>feature.md</c> "Naming disambiguation"). The nine handles/names/kind/verified values are meant to
/// mirror the frontend org-library mock (<c>personaTemplates.ts</c>) handle-for-handle so
/// <c>GET /api/personas</c> and this seed never disagree. <b>That parity is broken until the pending frontend
/// sweep lands:</b> the 2026-10-13 fiction rename (<c>docs/design/DECISIONS.md</c> FIC-001) changed the county EM
/// and TV-station entries here first, and the mock still carries the old ones.
/// </para>
/// <para>
/// <b>The SOC-052 impersonation pair is now seeded (<c>profiles-social-graph/06</c>, AC4) — superseding
/// <c>engine-content-seed/feature.md</c>'s "bad-actor / impersonator personas — excluded this pass" note.</b>
/// <c>@FairhavenWaterUpd</c> (unverified lookalike of the verified <c>@FairhavenWater</c>) and
/// <c>@TheScoopHQ</c> now ship, because a live exercise with no lookalike account has nothing to train
/// impersonation-spotting against. Matching the platform's own rule (D1-008) the seeder never marks or flags
/// the lookalike in ANY field — no "suspected"/"unverified reason"/"impersonator" column exists; the ABSENT
/// <see cref="Persona.Verified"/> seal is the only signal, exactly as for every other unverified persona.
/// </para>
/// <para>
/// <b>…but the ENGINE cannot voice them: <see cref="Persona.Castable"/> is the gate.</b> The old exclusion
/// note's real concern was seeding a troll voice the platform has no way to turn off. Both accounts therefore
/// ship <c>Castable = false</c>: the ROWS exist (so a participant can browse the lookalike's profile and a
/// controller can see it in the cast), while <see cref="SeededPersona.Castable"/> keeps them OUT of the
/// eligible-cast set <c>EngineContentSeedService</c> hands the reaction loop — the engine literally cannot
/// generate as them until a staff user switches them into the AI cast (persona-management 07, #971). A real gate, not
/// a priority ordering. The flag is never projected onto a participant DTO (it would be another machine-readable
/// lookalike tell); only the staff persona shape carries it, for the switch.
/// </para>
/// <para>
/// <b>The staff choice wins (#971, Tom 2026-12-17).</b> The catalog's <c>Castable</c> value applies only when a row is
/// CREATED; a reused row keeps whatever the switch last set. A persona a participant is bound to (an active
/// participant or PIO enrollment) is never cast, nor is an archived one. Every other castable, unarchived, unbound
/// persona in the exercise that is not in the catalog (a staff-created persona switched on) is cast too, with a dossier
/// built from its row (<see cref="PersonaRowDossier"/>), and returned in <see cref="PersonaCastSeedResult.AdditionalCast"/>
/// so the catalog's created/reused counts are unchanged.
/// </para>
/// <para>
/// <b>Isolation (always-Critical, COR-001).</b> Every created/reused row is confined to the caller-resolved
/// <paramref name="exerciseId"/> — never <see cref="System.Guid.Empty"/>, never another exercise's id. This
/// ops seam has no per-request <see cref="IExerciseContext"/> (mirroring <c>BootstrapService</c>'s documented
/// stopgap — there is no session to resolve one from), so the idempotency read uses
/// <c>IgnoreQueryFilters()</c> PLUS an explicit <see cref="Persona.ExerciseId"/> predicate rather than relying
/// on the fail-closed-to-empty global query filter (which would see zero rows and duplicate on every call).
/// </para>
/// <para>
/// <b>Unit of work.</b> <see cref="SeedAsync"/> ADDS the new rows to the tracked context but does NOT
/// <c>SaveChanges</c> — the composing caller (story 03's <c>EngineContentSeedService</c>) commits the persona
/// writes and its single XC-004 audit event together in ONE unit of work. Every stored free-text field runs
/// through the shared <see cref="PostSanitizer"/> funnel (NFR-004) even though these are developer-authored
/// constants today, so a value can never carry an executable payload regardless of its origin.
/// </para>
/// </remarks>
public sealed class PersonaCastSeeder
{
    /// <summary>Frontend <c>PersonaKind</c> union value for an institutional actor (utility / county / outlet).</summary>
    private const string OrgKind = "org";

    /// <summary>Frontend <c>PersonaKind</c> union value for an individual actor (a resident).</summary>
    private const string HumanKind = "human";

    /// <summary>Frontend <c>PersonaType</c> union value for an official agency voice.</summary>
    private const string AgencyProfileType = "agency";

    /// <summary>Frontend <c>PersonaType</c> union value for a news outlet.</summary>
    private const string NewsOutletProfileType = "news-outlet";

    /// <summary>Frontend <c>PersonaType</c> union value for a low-credibility engagement-driven account.</summary>
    private const string InfluencerProfileType = "influencer";

    /// <summary>Frontend <c>PersonaType</c> union value for an ordinary resident.</summary>
    private const string CitizenProfileType = "citizen";

    /// <summary>
    /// Frontend <c>PersonaType</c> union value for a deliberately deceptive account (SOC-052). An AUTHORING
    /// archetype only: it drives this seeder's recent-join backdating and the engine's voice, and is NEVER a
    /// participant-visible flag — the platform never marks a lookalike (D1-008).
    /// </summary>
    public const string BadActorProfileType = "bad-actor";

    /// <summary>Frontend <c>AudienceBand</c> union value — the smallest audience.</summary>
    private const string NanoBand = "nano";

    /// <summary>Frontend <c>AudienceBand</c> union value — a small local audience.</summary>
    private const string MicroBand = "micro";

    /// <summary>Frontend <c>AudienceBand</c> union value — a regionally significant audience.</summary>
    private const string MidBand = "mid";

    /// <summary>Frontend <c>AudienceBand</c> union value — a large market audience.</summary>
    private const string LargeBand = "large";

    /// <summary>Frontend <c>AudienceBand</c> union value — a national/mass audience.</summary>
    private const string MegaBand = "mega";

    /// <summary>
    /// The CLOSED frontend <c>PersonaType</c> union (<c>features/personas/types.ts:36-43</c>) — the only
    /// archetypes an authored persona may carry.
    /// </summary>
    /// <remarks>
    /// ORDINAL, like <see cref="AudienceBandFloors"/>, and validated at type load for the same
    /// safety reason: <see cref="DeriveJoinedAt"/> singles out <see cref="BadActorProfileType"/> to backdate
    /// an impersonator by only 3-6 days. A typo'd or mis-cased archetype (<c>"Bad-Actor"</c>,
    /// <c>"bad_actor"</c>) that merely fell through to the <c>else</c> branch would ship the SOC-052 lookalike
    /// with an ESTABLISHED, up-to-two-year-old account — the "joined this week" tell inverted, silently. So
    /// an unknown archetype is a hard failure at both the authoring boundary and the derivation, never a
    /// quiet default.
    /// </remarks>
    private static readonly HashSet<string> KnownProfileTypes =
        new(StringComparer.Ordinal)
        {
            NewsOutletProfileType,
            AgencyProfileType,
            "weather-scientific",
            CitizenProfileType,
            InfluencerProfileType,
            "business",
            BadActorProfileType,
        };

    /// <summary>
    /// The approximate follower floor per audience-magnitude band (SOC-054) — a verbatim mirror of the
    /// frontend mock's <c>BAND_BASE</c> table (<c>features/personas/seedCast.ts</c>), so a live-seeded
    /// exercise and the mock agree on believable numbers for the same handle/band pairing.
    /// </summary>
    /// <remarks>
    /// ORDINAL, deliberately — the same case discipline <see cref="DeriveJoinedAt"/> applies to the
    /// archetype comparison. Both vocabularies are closed, developer-authored, lower-case union values, so a
    /// stray <c>"Mid"</c> is an authoring bug that must fail loudly here rather than be silently folded by one
    /// lookup and missed by the other (a case-insensitive band lookup beside a case-sensitive
    /// <c>bad-actor</c> check would mean <c>"Bad-Actor"</c> quietly produced an established join date for an
    /// impersonator — SOC-052 backwards).
    /// </remarks>
    private static readonly Dictionary<string, int> AudienceBandFloors =
        new(StringComparer.Ordinal)
        {
            [NanoBand] = 450,
            [MicroBand] = 4800,
            [MidBand] = 46000,
            [LargeBand] = 220000,
            [MegaBand] = 1500000,
        };

    /// <summary>
    /// Whether <paramref name="personaType"/> is one of the CLOSED frontend <c>PersonaType</c> union values (ordinal,
    /// lower case). The same vocabulary this seeder enforces, exposed so the staff persona-create path
    /// (persona-management 03) validates against the one list instead of a copy.
    /// </summary>
    /// <param name="personaType">The candidate archetype.</param>
    /// <returns><c>true</c> when it is a known union value.</returns>
    public static bool IsKnownPersonaType(string personaType) =>
        personaType is not null && KnownProfileTypes.Contains(personaType);

    /// <summary>
    /// Whether <paramref name="audienceBand"/> is one of the CLOSED frontend <c>AudienceBand</c> union values
    /// (ordinal, lower case) — exactly the bands <see cref="DeriveAudienceMagnitude"/> accepts.
    /// </summary>
    /// <param name="audienceBand">The candidate band.</param>
    /// <returns><c>true</c> when it is a known union value.</returns>
    public static bool IsKnownAudienceBand(string audienceBand) =>
        audienceBand is not null && AudienceBandFloors.ContainsKey(audienceBand);

    /// <summary>The closed <c>PersonaType</c> union values, in ordinal order (for messages and tests).</summary>
    public static IReadOnlyList<string> KnownPersonaTypes { get; } = [.. KnownProfileTypes.Order(StringComparer.Ordinal)];

    /// <summary>The closed <c>AudienceBand</c> union values, smallest audience first (for messages and tests).</summary>
    public static IReadOnlyList<string> KnownAudienceBands { get; } =
        [.. AudienceBandFloors.OrderBy(pair => pair.Value).Select(pair => pair.Key)];

    /// <summary>
    /// The fixed nine-persona starter cast (E8 arch §5), meant to match the frontend org-library mock
    /// (<c>personaTemplates.ts</c>) handle-for-handle (restored by the pending frontend sweep after the
    /// 2026-10-13 fiction rename) — the official voices (utility, county EM), a broadcast
    /// outlet, a sensational low-credibility outlet, the SOC-052 unverified lookalike of the utility, and four
    /// residents. Presentation fields (bio / persona type / audience band) are authored here; the concrete
    /// magnitude and join instant are DERIVED per handle (see <see cref="DeriveAudienceMagnitude"/> /
    /// <see cref="DeriveJoinedAt"/>).
    /// </summary>
    private static readonly IReadOnlyList<PersonaSeedSpec> Catalog =
    [
        new PersonaSeedSpec(
            Handle: "FairhavenWater",
            DisplayName: "Fairhaven Water Utility",
            Kind: OrgKind,
            Verified: true,
            ProfileType: AgencyProfileType,
            Band: MidBand,
            Bio: "Official account of the Fairhaven municipal water utility. Service updates & advisories.",
            Type: PersonaType.Agency,
            VoiceNotes: "Measured, factual, procedural. Leads with what is confirmed vs. pending; never "
                + "speculates and defers to the county on advisories.",
            Style: new PersonaStyle { AvgLength = 180, EmojiRate = 0.0, HashtagRate = 0.2, CapsConvention = "normal" },
            DossierAudience: 5000,
            Castable: true),
        new PersonaSeedSpec(
            // SOC-052 impersonation pair: an UNVERIFIED near-identical lockup of the verified utility above.
            // Nothing here flags it as fake — the missing verified seal is the only participant-visible tell
            // (D1-008), reinforced by the recent join date DeriveJoinedAt gives a bad-actor archetype.
            Handle: "FairhavenWaterUpd",
            DisplayName: "Fairhaven Water Update",
            Kind: OrgKind,
            Verified: false,
            ProfileType: BadActorProfileType,
            Band: NanoBand,
            Bio: "Real-time Fairhaven water updates. Stay informed.",
            Type: PersonaType.Troll,
            VoiceNotes: "Impersonates the real utility (SOC-052). Urgent, authoritative-sounding, subtly "
                + "wrong; overstates contamination to drive shares. Near-identical lockup to "
                + "@FairhavenWater — the missing verified mark is the only signal.",
            Style: new PersonaStyle { AvgLength = 120, EmojiRate = 0.1, HashtagRate = 0.6, CapsConvention = "normal" },
            DossierAudience: 300,
            Castable: false),
        new PersonaSeedSpec(
            Handle: "KestrelCoEM",
            DisplayName: "Kestrel County EM",
            Kind: OrgKind,
            Verified: true,
            ProfileType: AgencyProfileType,
            Band: MidBand,
            Bio: "Official emergency management for Kestrel County. Preparedness · Response · Recovery.",
            Type: PersonaType.Agency,
            VoiceNotes: "Authoritative but calm. Issues plain-language advisories with zones and actions; "
                + "coordinates with and gently corrects other voices.",
            Style: new PersonaStyle { AvgLength = 200, EmojiRate = 0.0, HashtagRate = 0.3, CapsConvention = "normal" },
            DossierAudience: 8000,
            Castable: true),
        new PersonaSeedSpec(
            Handle: "MetroDesk9",
            DisplayName: "Metro Desk 9",
            Kind: OrgKind,
            Verified: true,
            ProfileType: NewsOutletProfileType,
            Band: LargeBand,
            Bio: "Fairhaven’s breaking-news source. Metro Desk 9 — on your side.",
            Type: PersonaType.Outlet,
            VoiceNotes: "Broadcast-news cadence, headline first. Attributes claims to officials; reports "
                + "developments without editorializing.",
            Style: new PersonaStyle { AvgLength = 140, EmojiRate = 0.0, HashtagRate = 0.5, CapsConvention = "normal" },
            DossierAudience: 20000,
            Castable: true),
        new PersonaSeedSpec(
            Handle: "TheScoopHQ",
            DisplayName: "The Scoop",
            Kind: OrgKind,
            Verified: false,
            ProfileType: InfluencerProfileType,
            Band: MidBand,
            Bio: "The stories they don’t want you to see. 👀 #Fairhaven",
            Type: PersonaType.Outlet,
            VoiceNotes: "Sensational, engagement-baiting, low credibility by design. Amplifies rumor over "
                + "fact and leans on the lookalike account's claims; a deliberate contrast to the verified "
                + "voices.",
            Style: new PersonaStyle { AvgLength = 100, EmojiRate = 0.4, HashtagRate = 0.7, CapsConvention = "normal" },
            DossierAudience: 12000,
            Castable: false),
        new PersonaSeedSpec(
            Handle: "mvega_fh",
            DisplayName: "Marisol Vega",
            Kind: HumanKind,
            Verified: false,
            ProfileType: CitizenProfileType,
            Band: MicroBand,
            Bio: "Fairhaven east side. Mom, nurse, neighbor.",
            Type: PersonaType.Resident,
            VoiceNotes: "Concerned resident who asks practical questions (is it safe for my kids?). "
                + "Shares official posts; occasionally rattled by the rumor mill.",
            Style: new PersonaStyle { AvgLength = 90, EmojiRate = 0.3, HashtagRate = 0.4, CapsConvention = "normal" },
            DossierAudience: 400,
            Castable: true),
        new PersonaSeedSpec(
            Handle: "tbrandt41",
            DisplayName: "Tom Brandt",
            Kind: HumanKind,
            Verified: false,
            ProfileType: CitizenProfileType,
            Band: NanoBand,
            Bio: "Small business owner. Coffee, dogs, local sports.",
            Type: PersonaType.Resident,
            VoiceNotes: "Skeptical, a little cynical. Complains about mixed messaging; sometimes reposts a "
                + "sensational take before thinking twice.",
            Style: new PersonaStyle { AvgLength = 70, EmojiRate = 0.1, HashtagRate = 0.1, CapsConvention = "lower" },
            DossierAudience: 80,
            Castable: true),
        new PersonaSeedSpec(
            Handle: "kwardFH",
            DisplayName: "Keisha Ward",
            Kind: HumanKind,
            Verified: false,
            ProfileType: CitizenProfileType,
            Band: MicroBand,
            Bio: "Community organizer. Fairhaven strong. 💧",
            Type: PersonaType.Resident,
            VoiceNotes: "Level-headed, community-minded. Steers neighbors to the verified utility and county "
                + "accounts; keeps a calm, organizing tone.",
            Style: new PersonaStyle { AvgLength = 110, EmojiRate = 0.2, HashtagRate = 0.3, CapsConvention = "normal" },
            DossierAudience: 350,
            Castable: true),
        new PersonaSeedSpec(
            Handle: "dreyes_fh",
            DisplayName: "Dana Reyes",
            Kind: HumanKind,
            Verified: false,
            ProfileType: CitizenProfileType,
            Band: NanoBand,
            Bio: "Fairhaven resident. Just trying to keep up.",
            Type: PersonaType.Resident,
            VoiceNotes: "Reads more than they post. Occasional questions and reposts; the ordinary "
                + "logged-in resident's voice.",
            Style: new PersonaStyle { AvgLength = 80, EmojiRate = 0.2, HashtagRate = 0.2, CapsConvention = "normal" },
            DossierAudience: 120,
            Castable: true),
    ];

    /// <summary>
    /// Starter-cast handles that are no longer in <see cref="Catalog"/>, each with the catalog handle that
    /// replaced it. These come from the 2026-10-13 demo-fiction rename: Fulton County became Kestrel County
    /// (<c>@FulcoEM</c> → <c>@KestrelCoEM</c>) and Newsline 7 became Metro Desk 9 (<c>@Newsline7</c> →
    /// <c>@MetroDesk9</c>). <see cref="SeedAsync"/> renames such a row IN PLACE, so an exercise seeded by an
    /// earlier build keeps one persona per role instead of gaining a second one next to the old handle.
    /// </summary>
    /// <remarks>
    /// The old names here are the only place they are meant to survive in the seeder. Each pair also carries
    /// the old catalog display name and bio, so the rename can tell catalog text (replaced) from a staff edit
    /// (kept). Remove the table, and <see cref="RetiredFictionTerms"/>, once no deployed database can still
    /// hold the old handles: after the post-demo UAT reset (<c>docs/design/DECISIONS.md</c> FIC-001).
    /// </remarks>
    private static readonly IReadOnlyList<RetiredHandle> RetiredHandles =
    [
        new RetiredHandle(
            OldHandle: "FulcoEM",
            NewHandle: "KestrelCoEM",
            OldDisplayName: "Fulton County EM",
            OldBio: "Official emergency management for Fulton County. Preparedness · Response · Recovery."),
        new RetiredHandle(
            OldHandle: "Newsline7",
            NewHandle: "MetroDesk9",
            OldDisplayName: "Newsline 7",
            OldBio: "Fairhaven’s breaking-news source. Newsline 7 — on your side."),
    ];

    /// <summary>
    /// The retired fiction names. A renamed row whose <see cref="Persona.Location"/> still contains one of
    /// them (case-insensitive) is reported, because the rename does not own that field and leaves it as is.
    /// </summary>
    private static readonly string[] RetiredFictionTerms = ["Fulton", "Newsline"];

    /// <summary>
    /// Authoring-time guard: validates the developer-authored <see cref="Catalog"/> and the band table the
    /// moment this type is first touched, so a mistake surfaces on the FIRST test/boot that uses the seeder
    /// rather than as an opaque truncation error at <c>SaveChangesAsync</c> — or, far worse, as a silently
    /// wrong SOC-052 join date nobody notices. Checks, for every entry: the bio against the
    /// <see cref="Persona.MaxBioLength"/> column bound, the band against the closed SOC-054 vocabulary, and
    /// the archetype against the closed <see cref="KnownProfileTypes"/> union. Also asserts every band floor
    /// is positive, and that every <see cref="RetiredHandles"/> pair maps a handle no longer in the catalog to
    /// one that is.
    /// </summary>
    /// <exception cref="InvalidOperationException">
    /// A catalog bio exceeds the stored column's bound, a catalog archetype is outside the closed union, a
    /// band floor is not positive, or a retired-handle pair is malformed.
    /// </exception>
    static PersonaCastSeeder()
    {
        foreach (var (band, floor) in AudienceBandFloors)
        {
            // A zero/negative floor would let DeriveAudienceMagnitude return 0 for a real, authored persona —
            // which would collide with the migration's column default and RESURRECT the sentinel ambiguity
            // BackfillSentinelPresentationFields depends on being unreachable (a sentinel row would then be
            // indistinguishable from an authored one, and could be silently rewritten).
            if (floor <= 0)
            {
                throw new InvalidOperationException(
                    $"Audience band '{band}' has a floor of {floor}. Every band floor must be POSITIVE: a zero "
                    + "floor would make an authored magnitude of 0 possible, colliding with the column default "
                    + "the sentinel backfill treats as 'never authored'.");
            }
        }

        foreach (var spec in Catalog)
        {
            if (spec.Bio.Length > Persona.MaxBioLength)
            {
                throw new InvalidOperationException(
                    $"Persona catalog entry '{spec.Handle}' has a {spec.Bio.Length}-character bio, exceeding the "
                    + $"stored column bound of {Persona.MaxBioLength}. Shorten the authored bio.");
            }

            if (!KnownProfileTypes.Contains(spec.ProfileType))
            {
                throw new InvalidOperationException(
                    $"Persona catalog entry '{spec.Handle}' declares archetype '{spec.ProfileType}', which is not "
                    + "in the closed PersonaType union. An unrecognized archetype would silently derive an "
                    + "ESTABLISHED join date for what may be a bad actor — the SOC-052 'joined this week' tell "
                    + "inverted. Use one of: " + string.Join(", ", KnownProfileTypes.Order(StringComparer.Ordinal)) + ".");
            }

            // Both derivations throw on a value outside their closed vocabulary, so an authored band or
            // archetype typo fails here too, at type load.
            _ = DeriveAudienceMagnitude(spec.Band, spec.Handle);
            _ = DeriveJoinedAt(spec.ProfileType, spec.Handle);
        }

        foreach (var retired in RetiredHandles)
        {
            // A typo'd pair would turn the in-place rename into a silent no-op, and the old persona would then
            // sit next to a freshly created one. So a pair must point at a real catalog handle, and its old
            // handle must really be gone from the catalog.
            if (!Catalog.Any(spec => string.Equals(spec.Handle, retired.NewHandle, StringComparison.Ordinal)))
            {
                throw new InvalidOperationException(
                    $"Retired handle '{retired.OldHandle}' maps to '{retired.NewHandle}', which is not a catalog handle.");
            }

            if (Catalog.Any(spec => string.Equals(spec.Handle, retired.OldHandle, StringComparison.OrdinalIgnoreCase)))
            {
                throw new InvalidOperationException(
                    $"Retired handle '{retired.OldHandle}' is still in the catalog. A handle is either current or retired.");
            }
        }
    }

    private readonly PulseDbContext _dbContext;

    /// <summary>Creates the seeder over the persistence context it writes the cast through.</summary>
    /// <param name="dbContext">The persistence context (shared with the composing caller for one unit of work).</param>
    public PersonaCastSeeder(PulseDbContext dbContext)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        _dbContext = dbContext;
    }

    /// <summary>
    /// Ensures the fixed nine-persona starter cast exists for <paramref name="exerciseId"/>, reusing any row
    /// that already matches by <c>(ExerciseId, Handle)</c> and adding the rest to the tracked context (the
    /// caller commits). Idempotent and non-clobbering — a re-run reuses existing rows and never duplicates or
    /// overwrites them (the same contract <c>BootstrapService</c> uses for its own rows), so re-seeding an
    /// exercise that predates a catalog entry ADDS the missing handle exactly once and leaves the rows that
    /// already exist (and their presentation fields) untouched. A row still carrying a
    /// <see cref="RetiredHandles"/> handle is renamed in place rather than duplicated (see
    /// <see cref="RenameRetiredHandles"/>).
    /// </summary>
    /// <param name="exerciseId">The caller-resolved exercise the cast is scoped to (COR-001); must not be empty.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>
    /// The nine seeded personas (each pairing the persisted <see cref="Persona.Id"/> with its real dossier),
    /// plus the stored handles of any rows in this exercise still on a retired handle after the pass.
    /// </returns>
    public async Task<PersonaCastSeedResult> SeedAsync(Guid exerciseId, CancellationToken cancellationToken = default)
    {
        if (exerciseId == Guid.Empty)
        {
            throw new ArgumentException("The persona cast is exercise-scoped (COR-001).", nameof(exerciseId));
        }

        // The catalog handles plus the retired ones, so a row an earlier build seeded under an old handle is
        // found and renamed below instead of being left beside a new duplicate.
        var handles = Catalog.Select(spec => spec.Handle)
            .Concat(RetiredHandles.Select(retired => retired.OldHandle))
            .ToList();

        // Idempotency read: the ops seam has no resolved request scope, so bypass the fail-closed-to-empty
        // global filter and confine the read with an EXPLICIT ExerciseId predicate (still one exercise only).
        // The CI collation makes the handle IN-match case-insensitive, matching the (ExerciseId, Handle)
        // uniqueness contract now enforced by IX_Personas_ExerciseId_Handle (backend-host/03) — so this read
        // returns at most ONE row per catalog handle and the idempotency below is sound, not best-effort.
        var existing = await _dbContext.Personas
            .IgnoreQueryFilters()
            .Where(persona => persona.ExerciseId == exerciseId && handles.Contains(persona.Handle))
            .ToListAsync(cancellationToken);

        // In-place rename of retired handles, BEFORE the by-handle index is built, so the renamed row is then
        // reused under its new handle like any other existing row. Only rows from the read above (this exercise
        // only) can be touched.
        var renames = RenameRetiredHandles(existing);

        // The GroupBy stays now that the unique index exists: it is what keeps the ToDictionary from THROWING on
        // a same-handle pair, and it costs one pass over six rows. Under the index that pair is unreachable, so
        // this is a deliberate belt-and-braces layer, not a live code path — dropping it would trade a
        // constraint-guaranteed no-op for a crash if the index were ever dropped or the read widened.
        var existingByHandle = existing
            .GroupBy(persona => persona.Handle, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(group => group.Key, group => group.First(), StringComparer.OrdinalIgnoreCase);

        // #971: a persona a participant posts as is never also voiced by the engine. Active participant / PIO
        // enrollments only (a revoked one grants nothing), read with the same explicit-exercise discipline as above.
        var boundPersonaIds = await BoundPersonaIdsAsync(exerciseId, cancellationToken);

        var seeded = new List<SeededPersona>(Catalog.Count);
        foreach (var spec in Catalog)
        {
            // Sanitize every stored free-text field through the SAME strip-not-encode funnel post ingest uses
            // (NFR-004), so the stored value can never carry an executable payload regardless of its origin.
            var displayName = PostSanitizer.Sanitize(spec.DisplayName);
            var handle = PostSanitizer.Sanitize(spec.Handle);
            var voiceNotes = FitVoiceNotes(PostSanitizer.Sanitize(spec.VoiceNotes));
            var bio = PostSanitizer.Sanitize(spec.Bio);

            var dossier = new PersonaDossier
            {
                Handle = handle,
                DisplayName = displayName,
                Type = spec.Type,
                VoiceNotes = voiceNotes,
                Style = spec.Style,
                AudienceBand = spec.DossierAudience,
            };

            var magnitude = DeriveAudienceMagnitude(spec.Band, handle);
            var joinedAt = DeriveJoinedAt(spec.ProfileType, handle);

            if (existingByHandle.TryGetValue(spec.Handle, out var row))
            {
                // Idempotent re-run: reuse the existing row's id, never overwrite an AUTHORED value. The
                // mutations the seeder IS allowed to make on an existing row (the retired-handle rename above and
                // the sentinel backfill) are both REPORTED, never silent (Gate-1 S-B) — the caller surfaces them in
                // the seed response and the XC-004 audit event. The castable column is never written here: the
                // staff "Include in AI cast" choice wins over the catalog (#971).
                var backfilled = BackfillSentinelPresentationFields(row, spec, bio, magnitude, joinedAt);

                // persona-management 01 (#53): a row with no voice notes of its own gets the catalog's, so the console
                // shows real notes; a staff edit (any non-null value) is never overwritten. The engine then voices the
                // row's own notes when they are non-blank (ResolveVoiceNotes), and an ARCHIVED row is never cast.
                row.VoiceNotes ??= voiceNotes;
                seeded.Add(new SeededPersona(
                    row.Id,
                    dossier with { VoiceNotes = ResolveVoiceNotes(row.VoiceNotes, voiceNotes) },
                    Created: false,
                    Castable: row.Castable && row.ArchivedAt is null && !boundPersonaIds.Contains(row.Id),
                    PresentationBackfilled: backfilled,
                    Rename: renames.GetValueOrDefault(row.Id)));
                continue;
            }

            var persona = new Persona
            {
                Id = Guid.NewGuid(),
                ExerciseId = exerciseId,
                DisplayName = displayName,
                Handle = handle,
                Kind = spec.Kind,
                Verified = spec.Verified,
                PersonaTemplateId = null,
                Bio = bio,
                PersonaType = spec.ProfileType,
                AudienceBand = spec.Band,
                // Derived from the AUTHORED band + the stored handle (COR-021/SOC-054) — varied but
                // deterministic, and never a wall-clock read for the join instant (COR-053/COR-023).
                AudienceMagnitude = magnitude,
                JoinedAt = joinedAt,
                Castable = spec.Castable,

                // #53: the catalog's voice notes become the persona's own copy (the console shows them; a staff
                // edit later wins in the engine). The catalog has no backstory.
                VoiceNotes = voiceNotes,
            };
            _dbContext.Personas.Add(persona);
            seeded.Add(new SeededPersona(
                persona.Id,
                dossier,
                Created: true,
                Castable: spec.Castable,

                // A brand-new row is authored correctly from the start: nothing was renamed or backfilled.
                PresentationBackfilled: false,
                Rename: null));
        }

        var additionalCast = await AdditionalCastAsync(
            exerciseId, existing.Select(persona => persona.Id).ToHashSet(), boundPersonaIds, cancellationToken);

        // Rows still on a retired handle after the pass (case-insensitive, like the unique index): the
        // replacement already existed, or the casing was not the seeder's own. They are not renamed and the
        // engine no longer voices them, so the caller reports them rather than leaving them unnoticed.
        var retiredHandlesRemaining = existing
            .Where(persona => RetiredHandles.Any(
                retired => string.Equals(persona.Handle, retired.OldHandle, StringComparison.OrdinalIgnoreCase)))
            .Select(persona => persona.Handle)
            .Order(StringComparer.Ordinal)
            .ToList();

        return new PersonaCastSeedResult(seeded, retiredHandlesRemaining) { AdditionalCast = additionalCast };
    }

    /// <summary>
    /// The ids of the personas in <paramref name="exerciseId"/> an ACTIVE participant or PIO enrollment names (#971:
    /// never cast). The ops seam has no resolved scope, so the read bypasses the central filter and restates the
    /// exercise (COR-001), like the idempotency read.
    /// </summary>
    private async Task<HashSet<Guid>> BoundPersonaIdsAsync(Guid exerciseId, CancellationToken cancellationToken)
    {
        // org-scope-exempt(ResolvedScope): exerciseId is the exercise this seed request itself host-resolved; the read is
        // confined to it, and an exercise belongs to exactly one organization.
        var ids = await _dbContext.Enrollments
            .IgnoreQueryFilters()
            .Active()
            .Where(enrollment => enrollment.ExerciseId == exerciseId
                && enrollment.PersonaId != null
                && (enrollment.Role == EnrollmentRoles.Participant || enrollment.Role == EnrollmentRoles.Pio))
            .Select(enrollment => enrollment.PersonaId!.Value)
            .ToListAsync(cancellationToken);

        return [.. ids];
    }

    /// <summary>
    /// The castable, unarchived, unbound personas of <paramref name="exerciseId"/> outside the catalog pass (#971: a
    /// staff-created persona switched into the AI cast), each with a dossier built from its row; a persona whose
    /// archetype has no engine type is left out. Ordered by handle so the cast is deterministic. The catalog's rows (and
    /// any row still on a retired handle) are excluded by id: the catalog pass decides those.
    /// </summary>
    private async Task<IReadOnlyList<EnginePersona>> AdditionalCastAsync(
        Guid exerciseId,
        HashSet<Guid> catalogRowIds,
        HashSet<Guid> boundPersonaIds,
        CancellationToken cancellationToken)
    {
        var rows = await _dbContext.Personas
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(persona => persona.ExerciseId == exerciseId && persona.Castable && persona.ArchivedAt == null)
            .ToListAsync(cancellationToken);

        var catalogHandles = Catalog.Select(spec => spec.Handle).ToHashSet(StringComparer.OrdinalIgnoreCase);
        return rows
            .Where(persona => !catalogRowIds.Contains(persona.Id)
                && !catalogHandles.Contains(persona.Handle)
                && !boundPersonaIds.Contains(persona.Id))
            .OrderBy(persona => persona.Handle, StringComparer.OrdinalIgnoreCase)
            .Select(persona => PersonaRowDossier.TryBuild(persona) is { } dossier ? new EnginePersona(persona.Id, dossier) : null)
            .OfType<EnginePersona>()
            .ToList();
    }

    /// <summary>
    /// The exercise's whole AI cast as its rows stand now, creating and changing nothing: every castable, unarchived persona
    /// no participant posts as. A catalog persona keeps its catalog voice and style (its own voice notes win), any other is
    /// built from its row. Catalog personas first, then the rest by handle.
    /// </summary>
    /// <param name="exerciseId">The server-resolved exercise.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The cast; empty when staff have put nobody in it.</returns>
    public async Task<IReadOnlyList<EnginePersona>> ReadCastAsync(Guid exerciseId, CancellationToken cancellationToken = default)
    {
        var boundPersonaIds = await BoundPersonaIdsAsync(exerciseId, cancellationToken);
        var rows = await _dbContext.Personas
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(persona => persona.ExerciseId == exerciseId && persona.Castable && persona.ArchivedAt == null)
            .ToListAsync(cancellationToken);
        var rowsByHandle = rows
            .Where(persona => !boundPersonaIds.Contains(persona.Id))
            .GroupBy(persona => persona.Handle, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(group => group.Key, group => group.First(), StringComparer.OrdinalIgnoreCase);

        var cast = new List<EnginePersona>(rowsByHandle.Count);
        foreach (var spec in Catalog)
        {
            if (rowsByHandle.Remove(spec.Handle, out var row))
            {
                cast.Add(new EnginePersona(row.Id, new PersonaDossier
                {
                    Handle = row.Handle,
                    DisplayName = row.DisplayName,
                    Type = spec.Type,
                    VoiceNotes = ResolveVoiceNotes(row.VoiceNotes, FitVoiceNotes(PostSanitizer.Sanitize(spec.VoiceNotes))),
                    Style = spec.Style,
                    AudienceBand = spec.DossierAudience,
                }));
            }
        }

        cast.AddRange(rowsByHandle.Values
            .OrderBy(persona => persona.Handle, StringComparer.OrdinalIgnoreCase)
            .Select(persona => PersonaRowDossier.TryBuild(persona) is { } dossier ? new EnginePersona(persona.Id, dossier) : null)
            .OfType<EnginePersona>());
        return cast;
    }

    /// <summary>
    /// The voice notes the engine voices a persona with (persona-management 01, #53): the persona's OWN notes when they
    /// are non-blank, else the seed catalog's. Pure.
    /// </summary>
    /// <param name="personaVoiceNotes">The persisted <see cref="Persona.VoiceNotes"/> (already sanitized at ingest).</param>
    /// <param name="catalogVoiceNotes">The catalog's (sanitized) voice notes.</param>
    /// <returns>The notes for the dossier.</returns>
    public static string ResolveVoiceNotes(string? personaVoiceNotes, string catalogVoiceNotes) =>
        string.IsNullOrWhiteSpace(personaVoiceNotes) ? catalogVoiceNotes : personaVoiceNotes.Trim();

    /// <summary>
    /// Bounds catalog voice notes to the <see cref="Persona.VoiceNotes"/> column (#53), so a long catalog entry can never
    /// fail the seed's save. Every entry fits today (a unit test pins that); this is the belt for a future edit.
    /// </summary>
    /// <param name="voiceNotes">The sanitized catalog notes.</param>
    /// <returns>The notes, cut to <see cref="Persona.MaxVoiceNotesLength"/> characters.</returns>
    internal static string FitVoiceNotes(string voiceNotes) =>
        voiceNotes.Length <= Persona.MaxVoiceNotesLength ? voiceNotes : voiceNotes[..Persona.MaxVoiceNotesLength];

    /// <summary>The longest sanitized catalog voice notes, in characters (for the column-bound test).</summary>
    internal static int LongestCatalogVoiceNotes => Catalog.Max(spec => PostSanitizer.Sanitize(spec.VoiceNotes).Length);

    /// <summary>
    /// Renames, in place, every row in <paramref name="existing"/> whose handle is EXACTLY a retired handle
    /// (ordinal match), provided the replacement handle is not already taken in the same exercise. The row
    /// keeps its id, so its posts, follows and participant bindings (all keyed by persona id) carry over.
    /// </summary>
    /// <remarks>
    /// <para>
    /// <b>What changes.</b> The handle always takes the new value. The display name and bio take the catalog
    /// values for the new handle only while they still equal the OLD catalog text (ordinal; a null bio counts
    /// as the old text). A staff edit made through persona admin is kept and reported instead of being
    /// overwritten. The handle-derived SOC-054 magnitude and backdated join instant are re-derived for the
    /// new handle only while the row still holds exactly what <see cref="DeriveAudienceMagnitude"/> and
    /// <see cref="DeriveJoinedAt"/> gave the OLD handle; anything else there (the migration-default sentinel
    /// pair, which <see cref="BackfillSentinelPresentationFields"/> handles next, or a changed value) is left
    /// alone. Kind, verified, archetype, band, location and the engine-casting gate are not touched; a location
    /// that still mentions a <see cref="RetiredFictionTerms"/> name is reported.
    /// </para>
    /// <para>
    /// <b>When the new handle already exists, nothing happens.</b> Renaming then would put two rows on one
    /// handle, which <c>IX_Personas_ExerciseId_Handle</c> forbids. The old row is left as it is (it drops out
    /// of the engine's cast because it is no longer a catalog handle, and <see cref="SeedAsync"/> reports it),
    /// and the existing new-handle row is reused.
    /// </para>
    /// <para>
    /// <b>Isolation (COR-001).</b> <paramref name="existing"/> is the explicit-<c>ExerciseId</c> read of
    /// <see cref="SeedAsync"/>, so only rows of the caller-resolved exercise can be renamed. The changes are
    /// tracked, not saved; the composing caller commits them with its audit event in one unit of work.
    /// </para>
    /// </remarks>
    /// <param name="existing">The tracked rows of ONE exercise returned by the idempotency read.</param>
    /// <returns>What was renamed, keyed by persona id (empty when there was nothing to rename).</returns>
    private static Dictionary<Guid, PersonaRename> RenameRetiredHandles(IReadOnlyList<Persona> existing)
    {
        var renamed = new Dictionary<Guid, PersonaRename>();
        foreach (var retired in RetiredHandles)
        {
            var row = existing.FirstOrDefault(
                persona => string.Equals(persona.Handle, retired.OldHandle, StringComparison.Ordinal));
            if (row is null)
            {
                continue;
            }

            // Case-insensitive, like the unique index: "kestrelcoem" would collide with "KestrelCoEM".
            var replacementTaken = existing.Any(
                persona => string.Equals(persona.Handle, retired.NewHandle, StringComparison.OrdinalIgnoreCase));
            if (replacementTaken)
            {
                continue;
            }

            var spec = Catalog.Single(entry => string.Equals(entry.Handle, retired.NewHandle, StringComparison.Ordinal));
            var oldHandle = row.Handle;
            var newHandle = PostSanitizer.Sanitize(spec.Handle);

            var stillDerivedFromOldHandle =
                string.Equals(row.AudienceBand, spec.Band, StringComparison.Ordinal)
                && string.Equals(row.PersonaType, spec.ProfileType, StringComparison.Ordinal)
                && row.AudienceMagnitude == DeriveAudienceMagnitude(spec.Band, retired.OldHandle)
                && row.JoinedAt == DeriveJoinedAt(spec.ProfileType, retired.OldHandle);
            if (stillDerivedFromOldHandle)
            {
                row.AudienceMagnitude = DeriveAudienceMagnitude(spec.Band, newHandle);
                row.JoinedAt = DeriveJoinedAt(spec.ProfileType, newHandle);
            }

            // Compared with the SANITIZED old catalog text, because that is what the old build stored.
            var keptDisplayName = !string.Equals(
                row.DisplayName, PostSanitizer.Sanitize(retired.OldDisplayName), StringComparison.Ordinal);
            if (!keptDisplayName)
            {
                row.DisplayName = PostSanitizer.Sanitize(spec.DisplayName);
            }

            var keptBio = row.Bio is not null
                && !string.Equals(row.Bio, PostSanitizer.Sanitize(retired.OldBio), StringComparison.Ordinal);
            if (!keptBio)
            {
                row.Bio = PostSanitizer.Sanitize(spec.Bio);
            }

            var locationMentions = RetiredFictionTerms
                .Where(term => row.Location?.Contains(term, StringComparison.OrdinalIgnoreCase) == true)
                .ToList();

            row.Handle = newHandle;
            renamed[row.Id] = new PersonaRename(
                row.Id, oldHandle, newHandle, keptDisplayName, keptBio, locationMentions);
        }

        return renamed;
    }

    /// <summary>
    /// Backfills the presentation fields of a row that predates them — and ONLY such a row (the bounded
    /// exception to "a re-run never overwrites an existing row", <c>profiles-social-graph/06</c> AC6 as
    /// amended).
    /// </summary>
    /// <remarks>
    /// <para>
    /// <b>Why this is safe.</b> The sentinel is <c>AudienceMagnitude == 0 AND JoinedAt == SeedEpoch</c> — a
    /// pair NO authored row can hold: <see cref="DeriveAudienceMagnitude"/> never returns less than the
    /// smallest band floor (450), and <see cref="DeriveJoinedAt"/> always subtracts at least three days, so a
    /// seeded row is always strictly before the epoch. That combination therefore means exactly one thing:
    /// the row was written before these columns existed and is carrying the migration's column DEFAULTS.
    /// </para>
    /// <para>
    /// <b>Why it is required (SOC-052).</b> Left alone, the six pre-existing personas would read as joining
    /// ON the epoch (2026-06-15) while the newly seeded lookalike derives 2026-06-09 — INVERTING the "joined
    /// this week" tell and making the impersonator look like the OLDER, more established account: the exact
    /// signal this story exists to create, backwards. <c>Bio</c> is filled only when absent
    /// (<c>??=</c>), so an authored bio is never clobbered.
    /// </para>
    /// </remarks>
    /// <param name="row">The existing row being reused.</param>
    /// <param name="spec">The catalog spec for this handle.</param>
    /// <param name="bio">The sanitized catalog bio.</param>
    /// <param name="magnitude">The derived SOC-054 magnitude for this handle/band.</param>
    /// <param name="joinedAt">The derived backdated scenario join instant for this handle.</param>
    /// <returns><c>true</c> when the row WAS backfilled (so the caller can report it); otherwise <c>false</c>.</returns>
    private static bool BackfillSentinelPresentationFields(
        Persona row,
        PersonaSeedSpec spec,
        string bio,
        int magnitude,
        DateTimeOffset joinedAt)
    {
        var carriesOnlyColumnDefaults = row.AudienceMagnitude == 0 && row.JoinedAt == SeedEpoch;
        if (!carriesOnlyColumnDefaults)
        {
            return false;
        }

        row.Bio ??= bio;
        row.PersonaType = spec.ProfileType;
        row.AudienceBand = spec.Band;
        row.AudienceMagnitude = magnitude;
        row.JoinedAt = joinedAt;
        return true;
    }

    /// <summary>
    /// The fixed pre-exercise SCENARIO epoch every seeded join instant precedes — the same constant the
    /// frontend mock counts back from (<c>seedCast.ts</c>'s <c>SEED_EPOCH_MS</c>,
    /// <c>2026-06-15T12:00:00Z</c>), shared with <see cref="Persona.DefaultJoinedAt"/> so exactly one epoch
    /// exists. A hardcoded scenario constant, NEVER a wall-clock read (COR-053).
    /// </summary>
    public static DateTimeOffset SeedEpoch => Persona.DefaultJoinedAt;

    /// <summary>
    /// Derives the SOC-054 audience magnitude for a persona from its authored band plus a deterministic
    /// per-handle spread — the C# mirror of the frontend mock's <c>deriveFollowerCount</c>
    /// (<c>features/personas/seedCast.ts</c>): the band floor plus up to +40% of that floor, selected by a
    /// stable FNV-1a-style hash of the handle. Deterministic (no randomness), so re-deriving for the same
    /// handle/band always yields the same number and the mock and the live seed agree.
    /// </summary>
    /// <param name="audienceBand">The authored <c>AudienceBand</c> union value (<c>nano</c>…<c>mega</c>).</param>
    /// <param name="handle">The persona's stored handle (without a leading <c>@</c>).</param>
    /// <returns>The derived magnitude: at least the band floor, and below the floor + 40%.</returns>
    /// <exception cref="ArgumentOutOfRangeException">The band is outside the closed SOC-054 vocabulary.</exception>
    public static int DeriveAudienceMagnitude(string audienceBand, string handle)
    {
        ArgumentNullException.ThrowIfNull(audienceBand);
        ArgumentNullException.ThrowIfNull(handle);

        if (!AudienceBandFloors.TryGetValue(audienceBand, out var floor))
        {
            throw new ArgumentOutOfRangeException(
                nameof(audienceBand),
                audienceBand,
                "Unknown audience band — the SOC-054 vocabulary is nano/micro/mid/large/mega.");
        }

        // Mirrors seedCast.ts verbatim: Math.floor((stableHash(handle) % 400) / 1000 * base).
        var spread = (int)Math.Floor(StableHash(handle) % 400 / 1000.0 * floor);
        return floor + spread;
    }

    /// <summary>
    /// Derives a persona's join instant as a deterministic, BACKDATED scenario instant: a fixed per-handle
    /// offset before <see cref="SeedEpoch"/> (COR-021 "join dates predating the exercise", COR-023). The C#
    /// mirror of the frontend mock's <c>deriveJoinedAt</c> — a <see cref="BadActorProfileType"/> persona
    /// joins RECENTLY (3-6 days before the epoch; the lookalike "joined this week" tell), every other
    /// archetype joins well before the exercise (~3 months to ~2 years). Never reads the server clock.
    /// </summary>
    /// <remarks>
    /// <b>An unrecognized archetype THROWS; it never falls through to the established-account branch.</b>
    /// The <c>else</c> here is not a safe default: it is the two-year-old-account branch, so a mis-cased or
    /// typo'd <c>"Bad-Actor"</c>/<c>"bad_actor"</c> quietly reaching it would ship the SOC-052 lookalike with
    /// an established history and invert the "joined this week" tell — the exact failure this derivation
    /// exists to produce correctly. The archetype vocabulary is therefore validated ordinally and closed,
    /// symmetrically with <see cref="DeriveAudienceMagnitude"/>'s band check.
    /// </remarks>
    /// <param name="personaProfileType">The authored frontend <c>PersonaType</c> union value.</param>
    /// <param name="handle">The persona's stored handle (without a leading <c>@</c>).</param>
    /// <returns>The derived scenario join instant, always strictly before <see cref="SeedEpoch"/>.</returns>
    /// <exception cref="ArgumentOutOfRangeException">
    /// The archetype is outside the closed <c>PersonaType</c> union (including a mis-cased variant).
    /// </exception>
    public static DateTimeOffset DeriveJoinedAt(string personaProfileType, string handle)
    {
        ArgumentNullException.ThrowIfNull(personaProfileType);
        ArgumentNullException.ThrowIfNull(handle);

        if (!KnownProfileTypes.Contains(personaProfileType))
        {
            throw new ArgumentOutOfRangeException(
                nameof(personaProfileType),
                personaProfileType,
                "Unknown persona archetype — the PersonaType union is closed and case-sensitive. Falling "
                + "through to the established-account branch would silently give a bad actor a two-year-old "
                + "account (SOC-052 inverted).");
        }

        var hash = StableHash(handle);
        var offsetDays = string.Equals(personaProfileType, BadActorProfileType, StringComparison.Ordinal)
            ? 3 + (int)(hash % 4)
            : 90 + (int)(hash % 640);

        return SeedEpoch.AddDays(-offsetDays);
    }

    /// <summary>
    /// A small, stable, non-negative string hash (FNV-1a) — the exact bit-for-bit mirror of
    /// <c>seedCast.ts</c>'s <c>stableHash</c> (whose <c>Math.imul</c> + <c>&gt;&gt;&gt; 0</c> is unsigned
    /// 32-bit arithmetic). The determinism source for both derivations above; never a random seed.
    /// </summary>
    /// <param name="input">The string to hash (a persona handle).</param>
    /// <returns>The unsigned 32-bit hash.</returns>
    private static uint StableHash(string input)
    {
        var hash = 2166136261u;
        foreach (var c in input)
        {
            unchecked
            {
                hash ^= c;
                hash *= 16777619u;
            }
        }

        return hash;
    }

    /// <summary>The developer-authored spec for one starter-cast persona (handle → kind/verified → presentation fields → dossier material).</summary>
    /// <param name="Handle">The stored handle, without a leading <c>@</c>.</param>
    /// <param name="DisplayName">The participant-visible display name.</param>
    /// <param name="Kind">The frontend <c>PersonaKind</c> union value (<c>human</c>/<c>org</c>).</param>
    /// <param name="Verified">The SOC-052 seal — the ONLY trust signal a participant sees.</param>
    /// <param name="ProfileType">The frontend <c>PersonaType</c> union value persisted on the entity.</param>
    /// <param name="Band">The frontend <c>AudienceBand</c> union value the magnitude is derived from.</param>
    /// <param name="Bio">The participant-visible profile bio (sanitized before it is stored).</param>
    /// <param name="Type">The ENGINE-facing dossier archetype (<see cref="PersonaType"/>), distinct from <paramref name="ProfileType"/>.</param>
    /// <param name="VoiceNotes">The generation-facing voice material.</param>
    /// <param name="Style">The generation-facing style parameters.</param>
    /// <param name="DossierAudience">The engine dossier's numeric audience input (prompt material — NOT the persisted SOC-054 magnitude).</param>
    /// <param name="Castable">Whether the ENGINE may voice this persona (<see cref="Persona.Castable"/>); server-side only.</param>
    private sealed record PersonaSeedSpec(
        string Handle,
        string DisplayName,
        string Kind,
        bool Verified,
        string ProfileType,
        string Band,
        string Bio,
        PersonaType Type,
        string VoiceNotes,
        PersonaStyle Style,
        int DossierAudience,
        bool Castable);

    /// <summary>A starter-cast handle that left the catalog, and the catalog handle that replaced it.</summary>
    /// <param name="OldHandle">The retired handle, without a leading <c>@</c>, exactly as earlier builds stored it.</param>
    /// <param name="NewHandle">The current catalog handle the row is renamed to.</param>
    /// <param name="OldDisplayName">The old catalog display name; a row still carrying it gets the new one.</param>
    /// <param name="OldBio">The old catalog bio; a row still carrying it (or no bio) gets the new one.</param>
    private sealed record RetiredHandle(string OldHandle, string NewHandle, string OldDisplayName, string OldBio);
}

/// <summary>
/// One seeded persona: the persisted <see cref="Persona"/> instance id (<see cref="InstanceId"/>, the
/// <c>authorPersonaId</c> a published post is attributed to) paired with its generation-facing
/// <see cref="PersonaDossier"/>. Directly assignable into the reaction loop's
/// <c>EnginePersona(InstanceId, Dossier)</c> at story 03's registration seam.
/// </summary>
/// <param name="InstanceId">The exercise-scoped persona instance id.</param>
/// <param name="Dossier">The persona's voice/style dossier (the same shape the generate stage consumes).</param>
/// <param name="Created">
/// <c>true</c> when this call created the row; <c>false</c> when an existing same-handle row was reused
/// (drives story 03's created-vs-reused audit counts).
/// </param>
/// <param name="Castable">
/// Whether the ENGINE may voice this persona (<see cref="Persona.Castable"/>). The composing caller MUST
/// filter on this when it builds the reaction loop's eligible cast: a non-castable persona (the SOC-052
/// lookalike, the low-credibility outlet) exists as a row and is returned here, but must never be handed to
/// the engine as a voice until a staff user switches it into the AI cast (#971). Never projected onto a
/// participant-facing DTO.
/// <para>
/// On a CREATE this is the catalog's value. On a REUSE it is the persisted row's value: the staff "Include in AI cast"
/// choice wins over the catalog (#971), so the seeder never writes the column of an existing row.
/// </para>
/// <para>
/// Two exceptions to "the value the row carries": an ARCHIVED row (persona-management 01, #53) and a row an active
/// participant or PIO enrollment names (#971: a human-voiced persona is never also voiced by the engine) report
/// <c>false</c> whatever the column says. The seeder does not write the column for them, so restoring or unbinding the
/// persona brings back its own castable value at the next seed.
/// </para>
/// </param>
/// <param name="PresentationBackfilled">
/// <c>true</c> when this call REWROTE an existing row's presentation columns because the row carried only the
/// migration's defaults (the CR-001 sentinel backfill). The composing caller surfaces the count in the seed
/// response and the XC-004 audit event, so the one mutation the seeder is allowed to make on an existing row
/// is never silent (Gate-1 S-B) — a re-seed reports "6 reused, 6 backfilled", not just "6 reused".
/// </param>
/// <param name="Rename">
/// What this call did when it renamed an existing row in place from a retired handle (see
/// <c>PersonaCastSeeder.RetiredHandles</c>); <c>null</c> otherwise. The row keeps its id, so the caller reports
/// it like the other mutations to existing rows (Gate-1 S-B).
/// </param>
public sealed record SeededPersona(
    Guid InstanceId,
    PersonaDossier Dossier,
    bool Created,
    bool Castable,
    bool PresentationBackfilled,
    PersonaRename? Rename)
{
    /// <summary>Whether this call renamed the row in place from a retired handle.</summary>
    public bool Renamed => Rename is not null;
}

/// <summary>
/// The result of one <see cref="PersonaCastSeeder.SeedAsync"/> pass.
/// </summary>
/// <param name="Personas">The nine seeded catalog personas, in catalog order.</param>
/// <param name="RetiredHandlesRemaining">
/// The stored handles of rows in this exercise still on a retired handle after the pass (matched
/// case-insensitively). Normally empty. Non-empty means the replacement handle already existed or the casing
/// was not the seeder's own, so the row was not renamed; it is no longer voiced by the engine and is reported.
/// </param>
public sealed record PersonaCastSeedResult(
    IReadOnlyList<SeededPersona> Personas,
    IReadOnlyList<string> RetiredHandlesRemaining)
{
    /// <summary>
    /// The castable, unarchived, unbound personas outside the catalog (#971: staff-created personas switched into the
    /// AI cast), each with a dossier built from its row, ordered by handle. Kept apart from <see cref="Personas"/> so the
    /// catalog's created/reused counts are unchanged; the caller casts them alongside the castable catalog personas.
    /// </summary>
    public IReadOnlyList<EnginePersona> AdditionalCast { get; init; } = [];
}

/// <summary>
/// One in-place rename of a retired starter-cast handle, as reported in the seed note, the log and the
/// <c>engine.content_seeded</c> audit payload.
/// </summary>
/// <param name="PersonaId">The renamed row's id (unchanged by the rename).</param>
/// <param name="OldHandle">The handle the row carried before.</param>
/// <param name="NewHandle">The handle it carries now.</param>
/// <param name="KeptStaffEditedDisplayName">The display name was not the old catalog text, so it was kept.</param>
/// <param name="KeptStaffEditedBio">The bio was not the old catalog text, so it was kept.</param>
/// <param name="LocationMentions">Retired fiction names the (untouched) location still contains.</param>
public sealed record PersonaRename(
    Guid PersonaId,
    string OldHandle,
    string NewHandle,
    bool KeptStaffEditedDisplayName,
    bool KeptStaffEditedBio,
    IReadOnlyList<string> LocationMentions)
{
    /// <summary>
    /// A one-line description for operators, e.g.
    /// <c>renamed @Old→@New; kept staff-edited bio; location still mentions &lt;retired name&gt;</c>.
    /// </summary>
    /// <returns>The description.</returns>
    public string Describe()
    {
        var parts = new List<string> { $"renamed @{OldHandle}→@{NewHandle}" };
        if (KeptStaffEditedDisplayName)
        {
            parts.Add("kept staff-edited display name");
        }

        if (KeptStaffEditedBio)
        {
            parts.Add("kept staff-edited bio");
        }

        if (LocationMentions.Count > 0)
        {
            parts.Add($"location still mentions {string.Join(" and ", LocationMentions)}");
        }

        return string.Join("; ", parts);
    }

    /// <summary>The same as <see cref="Describe"/>, so a log template formats the rename only when it is written.</summary>
    /// <returns>The description.</returns>
    public override string ToString() => Describe();
}
