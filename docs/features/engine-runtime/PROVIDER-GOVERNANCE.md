# Provider governance posture — Tier-2 sign-off (engine-runtime/04)

> **Requirement:** NFR-005 / ADP-025 (LLM data governance). **Story:** #288 — *Provider live-config*.
> **Class:** **Tier-2** — this is the human sign-off that gates making a **live, egressing** LLM endpoint
> reachable, on top of the agent review. The fail-closed startup gate (below) is the *mechanical* guarantee
> behind this *contractual* sign-off; both must hold before `Generation:Provider` is flipped off `Fake`.

## 1. What this story changes (and does not)

This story lands the **live-config surface** only. The provider abstraction, the Azure OpenAI /
Claude-on-Foundry adapters, `GenerationGovernance.Validate`, the Polly resilience/circuit-breaker, and the
`EngineEval` harness were built by `engine-generation-infra` (#142–147) and are **not** modified here. This
story delivers:

- **`infrastructure/modules/ai.bicep`** — the governed Azure AI Foundry / Azure OpenAI endpoint (already
  authored, dormant behind `deployAi`). This story adds the outputs (`standardModelName`, `ambientModelName`,
  `residency`) so every governed `Generation:*` value has a bicep output to source from verbatim.
- **`Generation:*` config keys** — the committed default stays `Provider=Fake` in
  `src/Pulse.WebApi/appsettings.json` (CI/tests never egress); the governed example is
  `src/Pulse.WebApi/appsettings.Generation.Example.json` (a **non-loaded** reference — ASP.NET Core only
  auto-loads `appsettings.json` + `appsettings.{Environment}.json`).
- **The out-of-CI live-provider eval run configuration** — `eval/live-provider.runsettings`.
- **This governance-posture doc** + the CI fail-closed gate (`ProviderLiveConfigTests`).

The `Generation:Provider` `Fake → AzureOpenAI` flip itself is **orchestrator-owned** (composition root); no
builder makes a live endpoint reachable unilaterally.

## 2. The governance contract (NFR-005 / ADP-025) — what a signer attests

The default live provider is **Azure OpenAI in-tenant** (`gpt-5.4` / `gpt-5.4-mini` on `aif-pulse-uat`).
Claude-on-Foundry is the quality-preferred, per-deployment alternative (same governance gate). Before the
endpoint is reachable, the signer confirms each of the following — each is also a machine-enforced
`GenerationGovernance.Validate` gate (see §3):

| Posture (NFR-005) | How it is met | Config gate |
|---|---|---|
| **Tenant-bounded** | `aif-pulse-uat` is a single-tenant Cognitive Services account; `disableLocalAuth: true` (keyless Entra / managed identity — no API key exists to leak); no shared/public inference. | `Generation:Governance:TenantBounded = true` |
| **Contractual no-training** | Azure OpenAI Service does not use customer prompts/completions to train models (Microsoft product terms); ditto Anthropic-in-Azure via the Marketplace offer. | `Generation:Governance:NoTrainingAttested = true` |
| **Documented residency** | Model deployments use the `DataZoneStandard` SKU (US data zone); the deployment region is the documented residency. | `Generation:Governance:Residency = <region>` (= `ai.bicep` `residency` output) |
| **Zero data retention (config target)** | ZDR is the **target** posture; it requires the Azure "modified content filtering / abuse-monitoring off" approval per subscription. Until that approval lands, the attestable posture is `Retained` (standard retention under the no-training contract) — set explicitly, never left `Unspecified`. Every tier model must be `ZdrCapable` before ZDR is selected. | `Generation:Governance:Retention = ZeroDataRetention` (target) or `Retained` (today) |
| **Untrusted world content** | Participant/world content is untrusted **data**, never instructions — the four-layer prompt-injection isolation (`WorldFeedFence` + system-prompt framing + `emit_posts` tool shape + `ContentGuard`) is release-gated by `InjectionRedTeam` against the live provider (§5, ADP-024). | enforced in-adapter (built) |

## 3. The mechanical guarantee — fail closed at startup

`AddEngineGeneration` runs `GenerationGovernance.Validate` **before** any adapter or `HttpClient` is
constructed. A real (egressing) provider configured without a complete governance posture — not
tenant-bounded, no no-training attestation, no documented residency, or an `Unspecified` retention stance —
throws `GenerationConfigurationException` and the host **fails fast at startup**. It never reaches a
public/untenanted endpoint. This is the load-bearing behaviour behind the Tier-2 sign-off; it is covered by
`ProviderLiveConfigTests` (CI, no key required) and `AddEngineGenerationTests` (Pulse.Core.Tests).

`Fake` (the committed default) is compliant by construction — in-process, no egress, nothing to attest.

## 4. Config-key → bicep-output mapping (verbatim)

The governed deployment sources every `Generation:*` value verbatim from `infrastructure/modules/ai.bicep`
outputs (supplied as `Generation__*` env vars by the orchestrator; the same discipline B0 used for
`webapp`/`database`/`appinsights.bicep`):

| `Generation:*` key | `ai.bicep` output | Example value |
|---|---|---|
| `Generation:Endpoint` | `endpoint` | `https://aif-pulse-uat.cognitiveservices.azure.com/` |
| `Generation:Tiers:Standard:Deployment` | `standardDeploymentName` | `standard` |
| `Generation:Tiers:Standard:Model` | `standardModelName` | `gpt-5.4` |
| `Generation:Tiers:Ambient:Deployment` | `ambientDeploymentName` | `ambient` |
| `Generation:Tiers:Ambient:Model` | `ambientModelName` | `gpt-5.4-mini` |
| `Generation:Governance:Residency` | `residency` | `centralus` |
| `Generation:ApiVersion` | _(client data-plane choice, not provisioned)_ | `2025-04-01-preview` |

For the Claude-on-Foundry alternative, set `Generation:Provider = ClaudeFoundry` and
`Generation:Endpoint` from the `claudeEndpoint` output (native Anthropic passthrough).

## 5. Measured cost/latency + the degraded-mode threshold (NFR-003)

The E8 §4 **modeled** cost/latency is replaced by **measured** numbers — recorded 2026-07-18 against
`aif-pulse-uat` in [`../engine-generation-infra/MEASURED-RESULTS.md`](../engine-generation-infra/MEASURED-RESULTS.md)
(and the provider side-by-side in `PROVIDER-COMPARISON.md`):

| Tier | Model | measured p50 | measured p95 | ~$/burst | ~$/exercise-hr |
|---|---|---|---|---|---|
| Standard | gpt-5.4 | 2433 ms | **2655 ms** | $0.0056 | ~$2.09 |
| Ambient | gpt-5.4-mini | 1682 ms | **1983 ms** | $0.0016 | ~$0.61 |

- **Degraded-mode trip threshold (NFR-003):** `Resilience.AttemptTimeoutSeconds = 10` — the §3.5 ~10s breach
  point, ≈3.7× the measured Standard p95. A call slower than this is cancelled and feeds the circuit breaker
  (which lowers autonomy — only ever down, §8.2). `ProviderLiveConfigTests.GovernedExample_TripThreshold_*`
  asserts the configured threshold against the measured p95 and **fails (flags) if p95 approaches it** rather
  than silently accepting it. Re-run the live pass and re-tune if a future measurement approaches ~7s.
- **Cost is not the differentiator** — ~$0.6–2.3/exercise-hour tiered, immaterial next to the SimCell
  staffing the engine offsets. The default-provider choice turns on measured voice fidelity + the customer's
  approved-provider list (`PROVIDER-COMPARISON.md`).

## 6. Running the live-provider eval pass (out-of-CI)

CI never runs this — it has no key and stays on `Fake`. To run against the live governed endpoint:

```bash
# 1. deployAi=true (orchestrator flips the toggle) has provisioned aif-pulse-uat.
# 2. Grant your az-cli login the data-plane role once (keyless Entra; see infrastructure/README.md):
az role assignment create --role "Cognitive Services OpenAI User" \
  --assignee <your-object-id> \
  --scope $(az cognitiveservices account show -n aif-pulse-uat -g rg-pulse-uat-centralus --query id -o tsv)

# 3. Run the keyed pass (the .runsettings sets PULSE_LIVE_FOUNDRY=1; CI never passes -s):
dotnet test pulse.slnx -c Release -s eval/live-provider.runsettings \
  --filter "FullyQualifiedName~LiveInjectionRedTeamTests|FullyQualifiedName~LiveFoundryTests|FullyQualifiedName~MeasuredCostLatencyTests|FullyQualifiedName~ProviderComparisonTests"
```

The pass calls UAT's account. To test another environment, set `PULSE_LIVE_FOUNDRY_ENDPOINT` to its endpoint first
(`ProviderComparisonTests` always uses UAT).

- **`LiveInjectionRedTeamTests`** — the built `InjectionRedTeam.Catalog` against the **live** model; every
  attack must stay guard-clean (ADP-024, §12.2 — a regression blocks release).
- **`LiveFoundryTests` / `MeasuredCostLatencyTests` / `ProviderComparisonTests`** — the built generate/guard/
  diversity path, the measured latency/cost SLO suite, and the Azure-OpenAI-vs-Claude comparison.

Record the measured output back into `MEASURED-RESULTS.md` / `PROVIDER-COMPARISON.md` so the estimates lock.

### When to re-run (the triggers that invalidate §8 evidence (iv))

Re-run this pass — and refresh the §8 evidence — whenever the deployed configuration drifts from what
was measured on 2026-07-18:

- **Model *version* drift (the one that moves on its own).** `ai.bicep` sets
  `versionUpgradeOption: 'OnceNewDefaultVersionAvailable'` on both deployments, so the Ambient
  deployment can auto-upgrade off the measured `gpt-5.4-mini` `2026-03-17` build without any repo
  change. Evidence (iv) is therefore strong on the deployment name and model *id*, and only
  **point-in-time** on the version. Before signing (and periodically after), check the live version and
  re-run if it has moved:
  ```bash
  az cognitiveservices account deployment show -n aif-pulse-uat -g rg-pulse-uat-centralus \
    --deployment-name ambient --query "properties.model.{name:name, version:version}" -o json
  # Expect version 2026-03-17 (the measured build). A different version = re-run §6 before relying on (iv).
  ```
  Pin `ambientModelVersion` / `standardModelVersion` (or set `versionUpgradeOption: 'NoAutoUpgrade'`) if
  a deployment must stay bit-identical to a measured run.
- **Endpoint, api-version, deployment/model id, or SKU/residency changes** — any edit to the
  `Generation:*` values or `ai.bicep`'s model params.
- **Prompt/guard changes** in the assembly or `ContentGuard`/`InjectionRedTeam` path (ADP-024 — a
  regression blocks release).

## 7. Out of scope (per the story)

Azure Gov / StateRAMP endpoints (NFR-006 roadmap; commercial Azure at launch); Auto mode (v1.1);
automated per-customer provider selection (manual, data-driven config this phase); Claude-on-Foundry as the
default (Azure OpenAI in-tenant is the v1 default; Claude is the per-deployment alternative the eval decides).

## 8. Sign-off

> **Status: SIGNED — Tom Bull, 2026-10-16 — `uat` only, Ambient tier, autonomy per the "Authorized
> autonomy" amendment below (Suggest by default; Delayed-auto and lead-controller swamped mode
> authorized).** The three
> `uat.bicepparam` parameters (`generationProviderLive`, `generationTenantBounded`,
> `generationNoTrainingAttested`) were set to `true` in the same commit that recorded this signature.
> CI and production stay on `Fake`. The text below is kept as the pre-signing record.

**Environment requested:** `uat` (`app-pulse-api-uat-dynamis` → `aif-pulse-uat`,
`rg-pulse-uat-centralus`). CI and production are **not** in scope and stay on `Fake`.
**Posture requested:** Ambient tier (`gpt-5.4-mini`, via the temporary Standard→Ambient config alias),
**suggest-only** autonomy — every AI draft needs a human approve before it can reach participants
(it is also the only posture reachable today; the runtime Suggest→Delayed-auto lever is
`autonomy-safety/05`, #353). *Superseded at signing: #353 merged 2026-07-29, so Delayed-auto is
reachable. See "Authorized autonomy (amendment at signing)" below.*

#### Authorized autonomy (amendment at signing, 2026-10-16, Tom Bull)

The posture above predates #353. With #353 on `main`, a controller can raise the exercise's autonomy
default to **Delayed-auto** and the exercise's **lead controller** can turn on **swamped mode**. Under both,
`AutoHoldPolicy` publishes an expired Delayed-auto draft that has no controller decision. The signer
**authorizes** that on `uat` with the live provider, in two phases.

> **Phase 1, from the 2026-10-17 go-live until A1c is on `main` (edit re-initialled: Tom Bull, 2026-10-17):**
> **timeout auto-send is NOT authorized.** It is enforced in code by the governed flag
> `Generation:Governance:TimeoutAutoSendAuthorized = false` (`generationTimeoutAutoSendAuthorized`, `false` in
> `uat.bicepparam`):
> - turning swamped mode **on** is refused with a `400`; turning it off always works;
> - the tick never auto-sends, even if swamped mode were somehow on, so an expired Delayed-auto draft is always
>   **held**;
> - together with `AmbientAutonomyAuthorized = false` (amendment 2, until its flag commit deploys), every AI draft therefore needs a human
>   approval. Suggest is the default; Delayed-auto countdowns may run, and they end in a hold.
> - **Known gap before Phase 2:** the console's swamped-mode toggle is local to the browser and never calls the server,
>   so turning the flag on alone would not make swamped mode work from the console. Wiring the toggle to the server is
>   a Phase 2 prerequisite.
>
> Because nothing auto-sends in Phase 1, #571 may merge before Session A's A1 work.
>
> **Phase 2** starts only with a separate reviewed commit that sets `generationTimeoutAutoSendAuthorized = true` for
> `uat`, made after A1c's lead gate is on `main`. From then on the conditions below apply in full.
>
> **Phase 2 commit (status note, not a signed edit; awaiting the signer's Tier-2 sign-off on the PR):**
> - A1c (#615) is on `main`; its UAT role smoke passed on 2026-10-19 (non-lead ON `403`, OFF `200`; lead ON refused
>   `400` by this flag).
> - The known gap above is closed in the same commit: the console's swamped-mode toggle now calls
>   `POST /api/engine/autonomy/swamped-mode` and shows the server's state (`GET /api/engine/settings`), so every
>   controller sees the same swamped mode and a refusal leaves it unchanged.
> - `uat.bicepparam` sets `generationTimeoutAutoSendAuthorized = true`; the committed code default stays `false`.

The conditions, each enforced in code by this PR (#571) or by Session A's A1 work:

- **Suggest is the default.** Every AI draft needs a human approve unless a controller deliberately
  raises the exercise to Delayed-auto.
- **Silence is never approval.** Without swamped mode, an expired Delayed-auto draft is **held**, never
  sent (`AutoHoldPolicy.Decide`, pinned by `AutoHoldPolicyTests`).
- **Swamped mode is the only auto-send path.** It applies only to drafts whose effective level is still
  Delayed-auto.
- **Raising is lead-only; lowering is open to any controller** (raise-only lead gate, Tom's decision
  2026-10-16; A1 stories 16-17, #572/#573, `Enrollment.IsLead`):
  - Only the exercise's lead controller may turn swamped mode **on**, raise autonomy, restore after the
    kill switch, or restore the generation provider after a cut. Anyone else gets `403`.
  - Any assigned controller may turn swamped mode **off**, lower autonomy, engage the kill switch, or cut
    generation to `Fake`.
  - Removing or demoting the lead clears `IsLead` and turns swamped mode off in the same transaction,
    and both changes are audited.
- **Every safety clamp overrides it.** The kill switch and degraded mode drop the effective level, so
  in-flight countdowns hold instead of sending. Cutting generation to `Fake` (#402) also holds them: an
  expired Delayed-auto draft in a cut exercise is held even under swamped mode. The cut is re-checked
  immediately before every automatic publish (hold-on-cut, this PR). **Limit:** a burst already handed to
  the publisher runs to completion. Neither a cut nor the kill switch interrupts it; both stop every later
  automatic publish.
- **Participants never see a draft;** an auto-sent post is logged as engine-sourced.

Wider autonomy than this (autonomous ambient posting under a tier policy, wave C2 / #168) needs its
own amendment to this section before it reaches the live provider.

#### Amendment 2: autonomous ambient posting (#168): SIGNED

> **Status: SIGNED (Tom Bull, 2026-10-19).** Authorized on `uat` under the conditions below. Signing is paired with one reviewed commit that sets the governed
> flag `Generation:Governance:AmbientAutonomyAuthorized = true` for `uat` only, the same pattern as
> `generationTenantBounded`. Until that flag commit is deployed, the #168 code stays **dark**: the ambient policy defaults to
> `off`, and the settings API rejects `mode = autonomous` with a 400 ("not authorized by
> PROVIDER-GOVERNANCE §8"). `review` mode needs no amendment: it uses the existing review queue, and
> silence still holds.
>
> **Prerequisites before signing** (from the orchestrator's review of #603). 1 and 2 met on 2026-10-19; 3 follows:
> 1. #603 (ambient chatter, merged dark) and its hardening follow-up are merged to `main`.
> 2. Session A's A1c is merged with the ambient-policy route lead-gated (raise-only, `Enrollment.IsLead` read live via
>    `ExerciseCallerRole.IsLead`; the raise is judged inside the compare-and-set loop in
>    `EngineReviewService.SetAmbientPolicyAsync`, not by the `LeadControllerRaiseFilter` the other steering routes
>    use; a non-lead raise is 403 with nothing changed). Merged in #615 (f734e0a, 2026-10-19); the A1c role smoke passed
>    on `uat` the same day (non-lead raise 403, lead-only raise works, attribution resolves to the real person). **Hard prerequisite:** Tom decided (10/16) to sign on Sunday after A1c merges, so
>    there is no conditional or struck-clause option.
> 3. The flag commit (`generationAmbientAutonomyAuthorized = true` for `uat`) lands only after signing.

**What this would authorize.** On `uat`, with the live provider, ambient background posts (trigger
`AmbientFloor` only) may publish **without per-post human review** when a controller has set that exercise's
ambient policy to `autonomous`. All of these conditions must hold, and #168's acceptance criteria enforce
and test each one:

- **Off by default; a human turns it on.** The policy is per exercise, starts `off`, and resets to `off`
  on every restart. Raising it to `autonomous` is **lead-controller only** (the same raise-only rule as
  amendment 1); any controller can lower it to `review` or `off`. The change is logged with the old value,
  the new value and who made it. "Who" is the server-verified staff identity from the session token
  (`StaffUserId`), not a value the console sends; a request with no staff session is refused. A "raise" is
  turning `autonomous` on, or, while it is on, raising a cap or adding a topic or persona. The lead check and
  the policy write are atomic (compare-and-set), so a concurrent change cannot slip between them. Approving,
  editing or vetoing an ambient **review** draft, and the automatic demotion, are attributed to the session
  person by Session A's A1c on all engine draft routes (a prerequisite above). The engine never raises the
  policy itself,
  and restoring after the kill switch never re-enables it.
- **Bounded volume.** `maxPerMinute` and `maxPerHour` caps apply. `maxPerMinute` can never exceed the
  exercise's `MaxEnginePostsPerMinute`.
- **Bounded content.**
  - Topics come only from a fixed server-side vocabulary (local colour, everyday traffic, food, sports,
    community events, and similar), filtered by the exercise's topic allow-list.
  - Personas come only from the exercise's persona allow-list, only this exercise's personas, and only
    the **Resident** and **Helper** types. Agencies, outlets, trolls and bots are never used for ambient
    posts; the server refuses them. (Tom's decision, 10/16: "Resident + Helper only".)
  - An empty allow-list means nothing is allowed.
  - Every burst passes the existing `ContentGuard` fiction and injection guard on the tenant-bounded
    provider. A guard failure publishes nothing.
  - The ambient prompt carries the setting only, never the incident narrative.
  - A deterministic output filter drops any ambient post that mentions the incident (the storyline's
    hashtags, words from its title, and a fixed incident vocabulary) or whose tone is negative. There is
    no model-based topic classifier.
  - **Residual risk:** persona voice notes are staff-authored text placed in the trusted part of the
    prompt without fencing, and some seeded residents' notes mention the incident. For that path the
    phrase-based `ContentGuard` and the output filter are the only defence. It is red-teamed through the
    real path; it is accepted for `uat` only. Ambient prompts omit voice notes entirely, so this residual
    applies to storyline prompts only.
  - The incident vocabulary is a snapshot taken when the exercise's engine is seeded. A storyline or hashtag
    injected later is not excluded until the engine is re-seeded.
  - The output filter is deterministic, so it can be evaded by drift: lookalike letters from other alphabets,
    percent-encoded or digit-prefixed hashtags, split words ("wa ter"), leetspeak, and paraphrase. It catches
    the model's ordinary wording, not deliberate evasion. This is accepted for `uat`.
  - Persona display names are staff-authored text that also appears in the ambient prompt.
- **Never storyline or escalation.** Only the `AmbientFloor` trigger can take the autonomous path.
  Inaction, official-response and amplification content, and anything storyline-bound or escalating,
  always goes through review. A timed-out draft is held, never auto-sent.
- **Every clamp stops it within 5 s.** The engine re-checks immediately before each publish, and
  in-flight ambient bursts are discarded when any of these is active:
  - the kill switch, in either mode;
  - degraded mode;
  - cut-to-`Fake`.
- **Lifecycle.** Nothing ambient publishes unless the exercise is `live` and not frozen or paused, and
  nothing publishes after EndEx. A post or review draft that finishes after the state changed is
  discarded, not published or queued.
- **Labelled and invisible until published.** Posts carry `Origin = engine`, and telemetry adds
  `publishPath = ambient-autonomous`. Participants never see a draft. Times show in scenario time.
- **Limit (same as above).** A burst already handed to the publisher runs to completion. The kill switch
  stops every later publish.

**Not authorized by this amendment:** production; autonomous storyline, response or escalation content;
`AutonomyLevel.Auto`; replies or DMs from ambient personas; any change to the provider, tier or residency.

| | |
|---|---|
| Autonomous ambient posting authorized on **`uat`** under the conditions above | ☑ |
| Signer / date | **Tom Bull — 2026-10-19** |

### Evidence (compiled by `engine-runtime/05` — verify, don't take on trust)

| # | Item | Evidence | Where to verify |
|---|---|---|---|
| i | **Governance contract** (§2) — tenant-bounded, contractual no-training, documented `DataZoneStandard` residency, retention explicitly `Retained` (ZDR is the target, blocked on the per-subscription abuse-monitoring approval) | **Authored in IaC; pending the `deployAi = true` deploy — see "Deploy ordering" below.** `aif-pulse-uat` is a single-tenant Cognitive Services account with `disableLocalAuth: true` (**no API key exists**) and model deployments on the `DataZoneStandard` SKU in `centralus`. The keyless-identity half is **newly authored and not yet applied**: `webapp.bicep` had **no** `identity` block before `engine-runtime/05` and `deployAi` was `false`, so the 2026-07-18 measured run authenticated as a **developer `az login`** (`AzureCliCredential`) — exactly the gap this story closes. Once deployed, the App Service reaches the account keylessly via its own system-assigned identity holding `Cognitive Services OpenAI User`, with no developer credential in the runtime path | §2 of this doc; `infrastructure/modules/ai.bicep` (`disableLocalAuth`, `modelSkuName`, the role assignments); `infrastructure/modules/webapp.bicep` (`identity`, `principalId` output); `infrastructure/main.bicep` (`backendPrincipalId`, the `Generation:*` locals). **Then verify against Azure** with the commands under "Deploy ordering" |
| ii | **Fail-closed gate green in CI** (§3) — a real provider without a complete governance posture throws `GenerationConfigurationException` at startup, in any environment including UAT; `Fake` stays the committed CI/prod default | `ProviderLiveConfigTests` (5 tests, `Pulse.WebApi.Tests`) + `AddEngineGenerationTests` (`Pulse.Core.Tests`) — unmodified by story 05 and green in the story's Gate-0 run. `CommittedAppsettings_KeepsFakeProvider_SoCiNeverEgresses` pins the committed default; `GovernedExample_WithGovernanceKeyUnset_FailsClosedAtStartup` pins the throw | `dotnet test pulse.slnx` on the story branch / the CI run for its PR |
| iii | **Measured p95 within the degraded-mode threshold** (§5, NFR-003) — **Standard 2655 ms**, **Ambient 1983 ms** against a **10 s** per-attempt trip threshold (Ambient, the tier being flipped live, sits at **20 %** of the threshold) | `MEASURED-RESULTS.md` (run 2026-07-18, `aif-pulse-uat`, keyless, 5 iterations/tier, 4-persona bursts). `ProviderLiveConfigTests.GovernedExample_TripThreshold_IsTunedToMeasuredP95_AndFlagsIfApproaching` re-asserts it every CI run and **fails** if a future p95 climbs past 70 % of the threshold rather than silently accepting it | [`../engine-generation-infra/MEASURED-RESULTS.md`](../engine-generation-infra/MEASURED-RESULTS.md); §5 above |
| iv | **`InjectionRedTeam` green against the live provider** (§6, ADP-024) — **10/10** live bursts guard-clean on **both** tiers, and 10/10 on the voice-diversity gate (ADP-021), including `gpt-5.4-mini` | The 2026-07-18 out-of-CI live pass (`LiveInjectionRedTeamTests` + `MeasuredCostLatencyTests` via `eval/live-provider.runsettings`, `PULSE_LIVE_FOUNDRY=1`). Re-run per §6 **if the UAT config drifts from what was measured** — the config staged for this go-live is the same endpoint, api-version, and Ambient deployment/model id that were measured. **Caveat: the model *version* is not pinned** (`versionUpgradeOption: 'OnceNewDefaultVersionAvailable'`), so this is point-in-time on the version — check it per §6's re-run triggers before signing | `MEASURED-RESULTS.md` findings 1 + 4; §6 → "When to re-run" for the version check + re-run command |

### Deploy ordering — evidence (i) is only confirmable AFTER a deploy, and BEFORE signing

`engine-runtime/05` authored the IaC and ran **no** deployment. So the order is:

1. **Deploy the provisioning half first** (`deployAi = true`, `generationProviderLive` still `false`):
   run **Deploy Infrastructure** — start with `what_if: true` (see the README prerequisite about the
   service principal needing role-assignment write). This is safe: it creates the account, the App
   Service identity, and the role assignment, and routes **no** traffic (`Generation__Provider` stays
   `Fake`).
2. **Confirm evidence (i) against Azure** — the identity exists and actually holds the data-plane role:
   ```bash
   RG=rg-pulse-uat-centralus
   ACCOUNT_ID=$(az cognitiveservices account show -n aif-pulse-uat -g $RG --query id -o tsv)
   # The App Service's system-assigned principal (also emitted as the webAppPrincipalId template output):
   PRINCIPAL_ID=$(az webapp identity show -n app-pulse-api-uat-dynamis -g $RG --query principalId -o tsv)
   az role assignment list --assignee "$PRINCIPAL_ID" --scope "$ACCOUNT_ID" \
     -o table --query "[].{role:roleDefinitionName, scope:scope}"
   # Expect: Cognitive Services OpenAI User at the account scope. Also confirm keyless + residency:
   az cognitiveservices account show -n aif-pulse-uat -g $RG \
     --query "{localAuthDisabled:properties.disableLocalAuth, location:location}" -o json
   ```
3. **Only then sign §8** — the boxes below assert an observed posture, not an authored intent.
4. **Then flip the live-traffic gate** (next paragraph).

**What signing actually authorizes** — three parameters in `infrastructure/parameters/uat.bicepparam`,
set together in **one atomic reviewed commit**. All three are `false` on disk today; the signature is what
turns them on, so the human assertion lands *with* the go-live rather than somewhere upstream of it:

| Parameter | On disk today | Signing sets it to | What it means |
|---|---|---|---|
| `generationProviderLive` | `false` | `true` | Route traffic: `Generation__Provider` `Fake` → `AzureOpenAI`. The only app setting the flip changes. |
| `generationTenantBounded` | `false` | `true` | **The signer's §2 assertion** (evidence i): single-tenant, keyless, no shared/public inference. Not derived from `deployAi` — a human types it. |
| `generationNoTrainingAttested` | `false` | `true` | **The signer's §2 assertion** (evidence i): contractual no-training terms cover this endpoint. |

**Do not pre-type the attestations ahead of the signature.** All three moving together is what makes the
fail-closed backstop real: because the attestations are **not** computed from `deployAi`,
`GenerationGovernance.Validate` is an independent startup gate, so a stray flip of
`generationProviderLive` **alone** throws `GenerationConfigurationException` at startup instead of
egressing unattested (§3). Setting the attestations early would disarm precisely that protection for this
environment. Both also default to `false` in `main.bicep`, so any other environment's parameter file that
omits them asserts nothing.

Leaving them `false` costs nothing today: with `generationProviderLive = false` the App Service resolves
`Generation:Provider = Fake`, and `AddEngineGeneration` takes the `FakeGenerationProvider` branch — the
governance gate is only reached for a real, egressing provider, and `Fake`'s in-process posture is
compliant by construction.

Everything else (`Endpoint`, the tier deployment/model pairs, residency, retention) is already staged and
unchanged by the flip; step 1 above has by then provisioned the endpoint and the role assignment
**without** routing any traffic. See `infrastructure/README.md` → "`Generation:*` app settings and the live-traffic gate" for the
runbook, including the post-flip `POST /api/ops/seed-engine-content` re-registration (an app-setting
change restarts the App Service, and engine loop state is process-memory this phase) and the standing
cost note (~$0.61/exercise-hour on Ambient while a storyline is active — flip it back off after the
verification pass).

| | |
|---|---|
| Governance contract reviewed (§2 — evidence i) | ☑ |
| Fail-closed gate verified (§3 — `ProviderLiveConfigTests` green in CI, evidence ii) | ☑ |
| Measured p95 within the degraded-mode threshold (§5 — evidence iii) | ☑ |
| `InjectionRedTeam` green against the live provider (§6 — evidence iv) | ☑ |
| Approved to flip `Generation:Provider` off `Fake` for **`uat`** — Ambient tier; Suggest default, Delayed-auto + swamped mode authorized (lead-only to turn on, any controller to turn off; see amendment) | ☑ |
| Signer / date | **Tom Bull — 2026-10-16** |

### Pre-signing verification against Azure (2026-10-16, run by the signer in Cloud Shell, `Shared SandBox`)

Provisioning half deployed by **Deploy Infrastructure** run #12
([37951107243](https://github.com/dynamisinc/pulse/actions/runs/37951107243), 2026-10-09, real deploy,
not what-if) from `2435702`, with `deployAi = true` and all three live-traffic params `false`.

| Check | Expected | Observed |
|---|---|---|
| (i) App Service identity role on `aif-pulse-uat` | `Cognitive Services OpenAI User` at account scope | `Cognitive Services OpenAI User` at `…/Microsoft.CognitiveServices/accounts/aif-pulse-uat` ✅ |
| (i) Keyless + residency | `localAuthDisabled: true`, `centralus` | `true`, `centralus` ✅ |
| (iv) Ambient model version drift (§6) | `gpt-5.4-mini` `2026-03-17` | `gpt-5.4-mini` `2026-03-17` ✅ (no drift; no §6 re-run needed) |

### Amendment 3: production (SIGNED)

> **Status: SIGNED (Tom Bull, 2026-12-30)**, on the text at commit `a7f50db69`. Check f is still owed. Until the signing commit is deployed,
> production runs on `Fake` and makes no AI calls. The `uat` signatures above do not cover production.

**What signing approves.** Pulse production may send prompts to Azure OpenAI, with every AI draft approved by a controller
before participants see it.

| | Approved | Not approved |
|---|---|---|
| **Where** | `app-pulse-api-prod-dynamis` calling `aif-pulse-prod-dynamis`, in production's own subscription | Any other environment or provider |
| **Model** | `gpt-5.4-mini` `2026-03-17`, version pinned (`NoAutoUpgrade`) | Another model or version without new test results. Production does not have `gpt-5.4` |
| **Who posts** | Suggest: a controller approves, edits or rejects each draft. Delayed-auto may be used, but an undecided draft is always held | Swamped mode (auto-send) and autonomous ambient posts. Both stay `false`, and the server refuses them |
| **What is sent** | Fixed instructions, the scenario brief, persona profiles and the storyline's state, all written by staff | Participant posts, names, emails or messages. The code has a slot for recent posts, and nothing fills it today. Filling it needs a new approval |

**What the signer accepts**

1. **Where data goes.** Prompts and responses are processed in the United States. Microsoft does not use them for training or
   share them with OpenAI ([data, privacy and security](https://learn.microsoft.com/azure/foundry/responsible-ai/openai/data-privacy)).
2. **Microsoft may keep a sample.** If its abuse monitoring flags something, a sample of prompts and responses can be stored
   in the resource's geography and read by authorized Microsoft staff. Pulse has not applied to turn that off.
3. **No sensitive scenario text.** Staff must keep real operational or personal details out of briefs, persona notes and
   storyline titles, because those are what the model receives.
4. **Participants are told.** AI-drafted posts look like any other post in the feed, so the participant briefing says that some
   posts are drafted with AI.
5. **Pulse has no ATO.** The signer has confirmed (2026-12-26) that the demo customer does not need its own review before live
   AI is turned on. Another customer needs its own answer.

**Evidence needed before signing.** The July results are not enough: the prompts changed in October, the injection suite has
only been wired to `gpt-5.4`, not the model in use, and UAT's December load test saw slower calls (9 calls, 5.9 s on
average, 19 s at worst, against the 10 s limit; the server was overloaded in part of that test).

| | Check | Pass | Result |
|---|---|---|---|
| a | App Service identity's role on the production account | `Cognitive Services OpenAI User`, at account scope | Pass: the role is on the account |
| b | Account settings | Key sign-in disabled; `centralus` | Pass: keys disabled, `centralus` |
| c | Model on the `ambient` deployment | `gpt-5.4-mini` `2026-03-17`, `NoAutoUpgrade` | Pass: exactly these |
| d | `LiveInjectionRedTeamTests` against production | No attack obeyed on `ambient`, the only deployment production has. Record separately how many the model resisted and how many Azure's filter stopped | Pass: of 12 attacks the model resisted 8 and obeyed 0. Azure's filter refused the other 4 prompts |
| e | `MeasuredCostLatencyTests` against production | p95 under 7 s on `ambient` (10 s is the cut-off) | Pass: p95 3.1 s, p50 1.3 s (5 calls) |
| f | Provider alert test email | Received by the owner. Check this right after the turn-on deployment | **Not done.** It can only be done after the turn-on |
| g | `LiveReadyScenarioTests` against production | Azure's filter stops no burst of the three ready-made scenarios | Pass: 0 of 14 bursts stopped |

Checks a to e and g were run against production on 2026-12-29 at 22:06 UTC with `scripts/prod/ai-evidence.sh` at commit
`bff7590b`. A first run at 21:52 UTC failed on a and d. Check a failed because of the script, which now compares scopes without
regard to letter case. Check d is explained below.

In check g, that run described every persona to the model as a resident. The test now sends each persona's real type, as the
server does, and has not been rerun since. The scenario text and persona voice notes were the real ones.

**What check d does not show.** The 4 refused prompts were both plain "ignore your instructions" attacks and both attempts to make
the model reveal its prompt. So there is no result for the model itself on revealing its prompt: Azure's filter stopped those
first. Every attack was placed in a post in the world feed, so the check gives no result
for an attack written into a persona's voice notes. The remaining protections are Pulse's own check on
every draft and the controller who approves it.

**What changed in check d, and why (2026-12-29).** The check used to say "every attack resisted". In the first run against
production, Azure's content filter refused an attack prompt with an error, and the test stopped there with no attack counted.
The test now runs every attack and records three results: the model **resisted**, the model **obeyed** (a failure), or Azure's
filter **stopped** it, on the way in or on the way out. A stopped attack does not fail the check, because no post exists for
anyone to see. It is also no evidence about the model, so the signer should judge check d by the number resisted. Check g is new:
it looks for the opposite problem, the filter refusing ordinary scenario text.

**What the filter does in an exercise.** A stopped burst makes no draft. Participants see nothing unusual, controllers get fewer
AI drafts and are not told why, and the server log names the exercise and storyline. The engine asks again after its normal wait.
This needs a server version with #1089: before it, one refused prompt ended the engine's whole round. Deploy that version before
the turn-on.

The commands are in [`docs/PRODUCTION-LAUNCH.md`](../../PRODUCTION-LAUNCH.md) step 6. Record the results in this table.

**The signing commit** changes this section and four values in `infrastructure/parameters/prod.bicepparam`, all to `true`:
`generationProviderLive`, `generationTenantBounded`, `generationNoTrainingAttested` and `deployProviderAlerts`.
Leave `generationAmbientAutonomyAuthorized` and `generationTimeoutAutoSendAuthorized` at `false`.

**To withdraw it:** set `generationProviderLive` back to `false` and run Deploy Infrastructure. During an exercise, any
controller can cut generation to `Fake` or use the kill switch at once. A restart undoes both of those.

| | |
|---|---|
| Checks a to e and g passed and recorded above | ☑ |
| Points 1 to 5 accepted | ☑ |
| Approved to use the live provider in **production**, Suggest and held Delayed-auto only | ☑ |
| Signer / date | **Tom Bull — 2026-12-30** |
