targetScope = 'resourceGroup'

// ============================================================================
// Core Parameters
// ============================================================================

@description('Deployment environment (uat, prod)')
param environment string

@description('Azure region for all resources')
param location string = resourceGroup().location

@description('Application name used in resource naming')
param appName string = 'pulse'

// ============================================================================
// Cost / Feature Toggles
// ----------------------------------------------------------------------------
// Pulse is frontend-only today (no .NET backend exists yet), so the Shared
// SandBox deploys ONLY the Free-tier Static Web App. The heavier resources are
// fully authored below but gated off by default — flip the relevant toggle in
// the environment .bicepparam when the backend lands. The Static Web App always
// deploys.
// ============================================================================

@description('Deploy Log Analytics + Application Insights. Off until the backend needs telemetry.')
param deployMonitoring bool = false

@description('Deploy the Storage account (blob media). Off until the backend needs it.')
param deployStorage bool = false

@description('Deploy Azure SQL server + database. Off until the backend needs it.')
param deployDatabase bool = false

@description('Deploy the backend host (App Service / Function App per hostingModel). Off until backend code exists.')
param deployBackend bool = false

@description('Deploy Azure SignalR Service for real-time feed fan-out (social-api/03). Web-API-hosted hub (ServiceMode Default), independent of the Functions host. Off until the real-time story lands.')
param deploySignalR bool = false

@description('Azure SignalR SKU name. Free_F1 caps at 20 concurrent connections / 20k messages/day — fine for a smoke test; use Standard_S1 for real exercise load (burst legibility, SOC-071).')
param signalRSkuName string = 'Free_F1'

@description('Deploy ACS + Email Service (keyless: disableLocalAuth, Azure-managed sender) and grant the App Service identity the email-sending role (easy-login story 13). Off by default: the API stays dark (Email:Endpoint empty -> 503, capabilities.emailLinks false).')
param deployCommunication bool = false

@description('Deploy the Azure AI Foundry (Cognitive Services) account + E8 model deployments. Off until the engine needs a live endpoint.')
param deployAi bool = false

@description('Also create the gpt-5.4 (Standard) deployment. Nothing uses it today: both tiers are served by gpt-5.4-mini (see generationStandardTierDeployment). Set false where the subscription has no gpt-5.4 quota.')
param deployAiStandardModel bool = true

@description('How the Azure OpenAI deployments follow new model versions. NoAutoUpgrade keeps the version the PROVIDER-GOVERNANCE.md §8 evidence was measured on.')
@allowed(['OnceNewDefaultVersionAvailable', 'OnceCurrentVersionExpired', 'NoAutoUpgrade'])
param aiModelVersionUpgradeOption string = 'OnceNewDefaultVersionAvailable'

@description('Also deploy the Claude-on-Foundry (serverless MaaS) model tiers alongside the Azure OpenAI ones (for the E8 provider comparison). Requires deployAi and a Claude-eligible subscription.')
param deployClaude bool = false

@description('Legal organization name for the Anthropic Marketplace attestation (modelProviderData), used only when deployClaude = true.')
param claudeOrganizationName string = 'Dynamis'

@description('ROUTE ENGINE GENERATION TRAFFIC TO THE LIVE GOVERNED MODEL. Deliberately SEPARATE from deployAi: deployAi provisions the endpoint, this decides whether application code is pointed at it. OFF by default — flipping it makes the App Service resolve Generation:Provider = AzureOpenAI instead of Fake, i.e. real LLM egress. TIER-2 (NFR-005 / ADP-025): requires the signed sign-off in docs/features/engine-runtime/PROVIDER-GOVERNANCE.md §8 before it is set true in any environment.')
param generationProviderLive bool = false

@description('TIER-2 HUMAN ASSERTION (NFR-005 §2), NOT a derived value: the signer attests that the generation endpoint is bounded to this tenant — a single-tenant Cognitive Services account, keyless (disableLocalAuth), no shared/public inference. Typed by the §8 signer in the environment parameter file, in the same reviewed commit as generationProviderLive. Deliberately NOT derived from deployAi: derived, it would make GenerationGovernance.Validate a restatement of deployAi instead of an independent gate. False by default, so a parameter file that omits it cannot accidentally assert a posture — and with a live provider a false assertion throws GenerationConfigurationException at startup (fail closed) rather than egressing.')
param generationTenantBounded bool = false

@description('TIER-2 HUMAN ASSERTION (NFR-005 §2 / ADP-025), NOT a derived value: the signer attests the contractual no-training terms covering this endpoint (Microsoft product terms for Azure OpenAI; the Anthropic Marketplace offer for Claude). Typed by the §8 signer in the environment parameter file alongside generationProviderLive; deliberately NOT derived from deployAi, for the same reason as generationTenantBounded. False by default (fail closed); a false assertion under a live provider throws at startup rather than egressing.')
param generationNoTrainingAttested bool = false

@description('TIER-2 GOVERNANCE FLAG (ambient-chatter story 01, AC0): authorises autonomous ambient posting (engine posts that publish with no controller click, inside a controller-set tier policy). Maps to Generation__Governance__AmbientAutonomyAuthorized. False by default and must stay false until PROVIDER-GOVERNANCE.md §8 carries a second signed amendment naming autonomous ambient posting; the signer sets it in the same reviewed commit as that amendment. While false the settings API rejects ambient mode \'autonomous\' with 400 (\'off\' and \'review\' stay allowed).')
param generationAmbientAutonomyAuthorized bool = false

@description('TIER-2 GOVERNANCE FLAG (PROVIDER-GOVERNANCE §8): authorises timeout auto-send — swamped mode, the only path by which a Delayed-auto draft publishes on countdown expiry with no controller click. Maps to Generation__Governance__TimeoutAutoSendAuthorized. False by default (fail closed); an environment authorises it in its own parameter file, in a reviewed commit (uat: Phase 2, after the A1c lead gate). While false the swamped-mode API refuses ON with 400 (OFF stays allowed) and an expired countdown always holds for a human.')
param generationTimeoutAutoSendAuthorized bool = false

@description('Deploy the provider alert rules (engine-telemetry-tuning/04): an email action group + scheduled log-query rules over App Insights for generation errors/breaker, latency (5 s p95 warning / share of attempts timing out at the 10 s trip) and a call-volume spend proxy. Read-only over existing telemetry. OFF by default; requires deployMonitoring AND deployAi (the deploy fails otherwise) and a non-empty alertOwnerEmail.')
param deployProviderAlerts bool = false

@secure()
@description('Email address of the provider owner who receives the provider alerts. Empty default so parameter sets that omit it still deploy with alerts off; deployProviderAlerts = true with an empty value FAILS the deploy. Sourced from the PULSE_ALERT_OWNER_EMAIL secret in CI (masked in the workflow log); never a literal in this repo and not in any template output. @secure keeps it out of the deployment parameters/history, but it is readable on the deployed action group (an email receiver is not a secret property).')
param alertOwnerEmail string = ''

// Provider-alert thresholds, exposed at the root so an environment (or a temporary forced test fire) can
// override them in its .bicepparam without editing this template. Defaults and their sources are documented
// in modules/provider-alerts.bicep (MEASURED-RESULTS.md; AttemptTimeoutSeconds / ProviderLiveConfigTests).
@description('Provider alerts: spend-proxy threshold, Foundry-host model calls per hour (Sev-3). Default 750 ≈ 2x a nominal active-storyline hour.')
@minValue(1)
param providerAlertCallsPerHourThreshold int = 750

@description('Provider alerts: latency warning, 15-minute p95 attempt duration in ms (Sev-3). Default 5000 ≈ 2x the measured Standard p95.')
@minValue(1)
param providerAlertLatencyWarningMs int = 5000

@description('Provider alerts: the per-attempt timeout in ms the Sev-2 timeout-ratio rule measures against. Default 10000 = Generation:Resilience:AttemptTimeoutSeconds; move with it.')
@minValue(1)
param providerAlertLatencyAlertMs int = 10000

@description('Provider alerts: percentage of attempts at >= 95 % of providerAlertLatencyAlertMs (timed out) above which the Sev-2 alert fires. Default 5.')
@minValue(1)
@maxValue(100)
param providerAlertTimeoutRatioPercentThreshold int = 5

// ============================================================================
// SQL Parameters (only consumed when deployDatabase = true)
// ============================================================================

@description('SQL Server admin login')
param sqlAdminLogin string = ''

@secure()
@description('SQL Server admin password')
param sqlAdminPassword string = ''

@description('Override database name (defaults to sqldb-{appName}-{env})')
param sqlDatabaseName string = 'sqldb-${appName}-${environment}'

@description('Entra ID admin login email for SQL Server')
param sqlEntraAdminLogin string = ''

@description('Entra ID admin object ID for SQL Server')
param sqlEntraAdminObjectId string = ''

// ============================================================================
// Hosting Parameters
// ============================================================================

@allowed(['functions', 'webapi', 'both'])
@description('Which backend hosting model to deploy (only when deployBackend = true)')
param hostingModel string = 'webapi'

@description('Frontend URL for CORS and auth redirect (e.g., https://uat-pulse.cobrasoftware.com)')
param frontendUrl string = ''

@description('Authentication:ExerciseSites (#938): comma-separated <exercise id>=<https site address> pairs for exercises whose participants open their own site address. Shapes participant links only; CORS and host names are separate. Empty by default: every link uses frontendUrl.')
param exerciseSites string = ''

@description('Extra site origins (#938) that may read post media from blob storage cross-origin, beside frontendUrl: one https origin per exercise with its own site address, no trailing slash. Storage only; for API calls see appOwnsCors. Empty by default.')
param additionalSiteOrigins array = []

@description('#322: the API answers CORS itself and allows every provisioned exercise site. Empties the App Service CORS list, which otherwise overrides the app, and sets Cors:AppOwned. False by default: the App Service list allows frontendUrl only. Turn on only after the API build that reads Cors:AppOwned is deployed (SECOND-EXERCISE-ADDRESS-RUNBOOK.md).')
param appOwnsCors bool = false

@description('The domain exercise addresses sit under (#322, #679): <name>.<domain> opens the exercise stored under that name. Bare host name, one per environment. exerciseSitesStage decides how much of it is in use.')
param exerciseBaseDomain string = ''

@allowed(['off', 'prepare', 'serve', 'live'])
@description('How far the automatic exercise addresses are switched on (#679). off: nothing. prepare: create the site app, key vault and DNS zone (about $1 a month). serve: also answer *.<exerciseBaseDomain>; needs the DNS records and a first certificate. live: new exercises get such an address, and join links use it (sets ExerciseAddresses:BaseDomain, restarts the API). One step at a time: docs/features/exercise-isolation/EXERCISE-SITES-RUNBOOK.md.')
param exerciseSitesStage string = 'off'

@description('Authentication:EasyLogin:GroupLinkEnabled (easy-login 15): lets staff create a group join link, by which a guest makes their own participant account. An exception to COR-011, approved by Tom on 2026-12-26 for the 12 Jan demo. False by default. True alone opens nothing: no link exists until staff create one in an exercise.')
param groupLinkEnabled bool = false

@description('Lifecycle:EndLockedExerciseIds (#941): comma-separated exercise ids whose End (EndEx) is turned off, so a protected demo exercise can never be ended by mistake (an ended exercise cannot be reopened). Empty by default: every exercise can be ended.')
param endLockedExerciseIds string = ''

@description('CadenceLink:Enabled (#529): lets Cadence send its social media injects to an exercise and fire them, with a key a controller makes. False by default: every key is refused.')
param cadenceLinkEnabled bool = false

@description('CadenceSignOn:Enabled (#529): lets staff who are signed in to Cadence open their Pulse exercise without signing in again. Needs cadenceLinkEnabled and a public key. False by default.')
param cadenceSignOnEnabled bool = false

@description('CadenceSignOn:PublicKeys:0 (#529): the public half of the key Cadence signs with, as base64 or PEM. Not a secret, but whoever can change it can sign in as any staff member.')
param cadenceSignOnPublicKey string = ''

@description('CadenceSignOn:PublicKeys:1 (#529): a second public key, only while the key is being replaced.')
param cadenceSignOnSecondPublicKey string = ''

@secure()
@description('Sso:Providers:microsoft:ClientId. The registration that lets staff sign in with a Microsoft work account. Empty keeps that off.')
param ssoMicrosoftClientId string = ''

@secure()
@description('Sso:Providers:microsoft:ClientSecret. The secret of that registration.')
param ssoMicrosoftClientSecret string = ''

@secure()
@description('Sso:Providers:microsoft:Trusted. Whose accounts: tenant-id=agency.gov,sub.agency.gov; other-tenant-id=city.org. Whoever can change this can sign in as any staff member in those domains.')
param ssoMicrosoftTrusted string = ''

// ============================================================================
// Size and naming, per environment (defaults are UAT's)
// ============================================================================

@description('Appended to the names that must be unique across all of Azure (SQL server, storage, AI account, Communication Service). Empty by default, which keeps UAT\'s names. Production sets it: the plain sql-pulse-prod, stpulseprod and aif-pulse-prod are taken by other Azure customers. Cannot change after the first deployment without creating new resources.')
param globalNameSuffix string = ''

@description('App Service plan size, e.g. B1, P1v3. ONE instance only, whatever the size: the engine keeps its state in memory (docs/OPERATE.md).')
param appServicePlanSkuName string = 'B1'

@description('App Service plan tier matching appServicePlanSkuName, e.g. Basic, PremiumV3.')
param appServicePlanSkuTier string = 'Basic'

@description('Minutes of no activity before the serverless database pauses; -1 = never. The first request after a pause fails or waits while it resumes.')
param sqlAutoPauseDelay int = 60

@allowed([0, 50, 100, 200])
@description('Fixed-size Standard database with this many DTUs (50 = S2, 100 = S3) at a fixed monthly price. It never pauses, and the auto-pause and free-allowance settings do not apply. 0 = serverless.')
param sqlDtus int = 0

@description('Use the subscription\'s Azure SQL free monthly allowance for this database.')
param sqlUseFreeLimit bool = true

@allowed(['Local', 'Zone', 'Geo'])
@description('Where database backups are kept. Local = one datacenter; Geo = also the paired region.')
param sqlBackupStorageRedundancy string = 'Local'

// ============================================================================
// Communication / Email Parameters
// ============================================================================

@description('Custom email domain (e.g., cobrasoftware.com). Leave empty to use Azure managed domain only.')
param emailCustomDomain string = ''

@description('Email sender address when deployCommunication=false (e.g., DoNotReply@xxx.azurecomm.net from a shared ACS). Without deployCommunication no Email__Endpoint is set, so email stays dark regardless.')
param emailSenderAddress string = ''

// Note: Defender for Cloud's security-contact email is passed straight to the
// subscription-scoped defender.bicep at deploy time (from a CI secret), so this
// template intentionally does not carry a securityContactEmail parameter.

// ============================================================================
// Name Overrides (for resources that don't follow the standard pattern)
// ============================================================================

@description('Override Static Web App name (defaults to stapp-{appName}-{env})')
param staticWebAppName string = 'stapp-${appName}-${environment}'

@description('GitHub repository URL for Static Web App')
param repositoryUrl string = 'https://github.com/dynamisinc/pulse'

@description('Custom domain bound to the Static Web App (e.g. pulse-uat.cobrasoftware.com). Empty = none. Requires a registrar CNAME to the SWA default hostname (managed at the registrar, not here).')
param staticWebAppCustomDomain string = ''

@allowed(['Free', 'Standard'])
@description('Site plan. Free allows two custom domains, so a third site address needs Standard ($9 a month).')
param staticWebAppSku string = 'Free'

// ============================================================================
// Secrets (set via parameter file or --parameters on CLI)
// ============================================================================

@secure()
@description('JWT signing key (32+ characters)')
param jwtSecretKey string = ''

@secure()
@description('Bootstrap secret for the one-time UAT seed endpoint (Authentication:Bootstrap:Secret, story login/06). Empty -> the endpoint is disabled (fail closed). Threaded like jwtSecretKey, sourced from the BOOTSTRAP_SECRET GitHub secret in deploy-infrastructure.yml.')
param bootstrapSecret string = ''

@secure()
@description('Phase-1 staff allowlist JSON array (Authentication:StaffIdentity:Accounts, story login/06). Empty -> no staff sign-in (fail closed). Threaded like jwtSecretKey, sourced from the STAFF_IDENTITY_ACCOUNTS_JSON GitHub secret; webapp.bicep expands it into the indexed app-setting keys the .NET options binder reads.')
param staffIdentityAccountsJson string = ''

// ============================================================================
// Resource Naming Convention (Azure CAF abbreviations, matches Cadence/C5)
// ============================================================================
//   stapp-pulse-{env}      (static web app)   <-- deployed today
//   app-pulse-api-{env}    (webapp)
//   asp-pulse-{env}        (app service plan)
//   sql-pulse-{env}        (sql server)
//   stpulse{env}           (storage - no hyphens)
//   appi-pulse-{env}       (app insights)
//   log-pulse-{env}        (log analytics)
//   sigr-pulse-{env}       (signalr)
//   func-pulse-{env}       (function app)
//   acs-pulse-{env}        (communication services)
//   email-pulse-{env}      (email service)
//   aif-pulse-{env}        (ai foundry / cognitive services)
//   app-pulse-sites-{env}  (web app for exercise addresses)
//   kv-pulse-{env}         (key vault for their certificate)
// ============================================================================

var resourceSuffix = '${appName}-${environment}'
var storageName = 'st${appName}${environment}${replace(globalNameSuffix, '-', '')}'
var logAnalyticsName = 'log-${resourceSuffix}'
var appInsightsName = 'appi-${resourceSuffix}'
var sqlServerName = 'sql-${resourceSuffix}${globalNameSuffix}'
var appServicePlanName = 'asp-${resourceSuffix}'
// App Service names are GLOBALLY unique (they become <name>.azurewebsites.net). The plain
// 'app-pulse-api-uat' is already registered in another Azure tenant, so a create in this RG 409s
// ("Website with given name app-pulse-api-uat already exists"). A tenant-specific suffix restores a
// free, predictable name (keeps deploy-backend.yml's WEBAPP_NAME + the frontend's VITE_API_URL static).
var webAppName = 'app-${appName}-api-${environment}-dynamis'
var signalRName = 'sigr-${resourceSuffix}'
var functionAppName = 'func-${resourceSuffix}'
var acsName = 'acs-${resourceSuffix}${globalNameSuffix}'
var emailServiceName = 'email-${resourceSuffix}'
var aiFoundryName = 'aif-${resourceSuffix}${globalNameSuffix}'

var tags = {
  Environment: environment
  Application: appName
  ManagedBy: 'Bicep'
}

// Derived hosting flags — backend sub-resources require deployBackend = true.
var deployWebApp = deployBackend && (hostingModel == 'webapi' || hostingModel == 'both')
var deployFunctions = deployBackend && (hostingModel == 'functions' || hostingModel == 'both')

// Automatic exercise addresses (#679). A half-made choice stops the deployment before it changes anything.
var exerciseSitesOn = exerciseSitesStage == 'off'
  ? false
  : empty(exerciseBaseDomain) || !deployWebApp || !appOwnsCors
      ? fail('exerciseSitesStage needs exerciseBaseDomain, the API on App Service, and appOwnsCors = true.')
      : true
var exerciseSitesServed = exerciseSitesOn && exerciseSitesStage != 'prepare'
var exerciseSitesLive = exerciseSitesOn && exerciseSitesStage == 'live'

// ============================================================================
// E8 engine generation (Generation:*) — engine-runtime/05, NFR-005 / ADP-025
// ----------------------------------------------------------------------------
// These are DELIBERATELY plain locals, not reads of module ai's outputs. modules/ai.bicep depends on
// modules/webapp.bicep (it needs the App Service's ARM-assigned principalId for the role assignment);
// if webapp were then to read ai's outputs for its Generation:* app settings, the two modules would form
// a cycle Bicep rejects. Every governed Generation:* value is deterministic from params both modules already
// take (the account-name pattern, location, the literal model ids), so it is computed ONCE here and
// passed as the SAME literal into both modules independently — which also keeps the config values
// verbatim-identical to what ai.bicep actually deploys (PROVIDER-GOVERNANCE.md §4 mapping table).
// ============================================================================

// = ai.bicep output 'endpoint'. The account's customSubDomainName IS the data-plane host and is pinned to
// the account name below (customSubDomain: aiFoundryName on the ai module call, passed explicitly so an
// override there can't silently desync this literal), so the host is deterministic from the name alone.
var generationEndpoint = 'https://${aiFoundryName}.cognitiveservices.azure.com/'

// The model ids ai.bicep deploys — passed into the ai module below so the deployed models and the app
// config can never drift apart. (The deployment NAMES are ai.bicep resource names: 'standard' /
// 'ambient'; only 'ambient' is referenced today because of the temporary alias immediately below.)
var generationStandardModelName = 'gpt-5.4'
var generationAmbientDeploymentName = 'ambient'
var generationAmbientModelName = 'gpt-5.4-mini'

// TEMPORARY (engine-runtime/05 AC4) — Ambient tier for the first live UAT run, reached by ALIASING the
// Standard tier config key at the Ambient deployment/model. The reaction loop's generate stage has no
// runtime tier selector (IntentComposer.TierFor hardcodes Standard for everything but AmbientFloor), so
// this config-level alias is the only way to reach Ambient today. gpt-5.4-mini is ~3x cheaper than
// gpt-5.4 and cleared the same 10/10 InjectionRedTeam + voice-diversity gates (MEASURED-RESULTS.md).
// REMOVE THIS ALIAS in autonomy-safety/05 — "Engine settings API (autonomy default + tier policy,
// runtime-settable)", #353 — which adds the real per-exercise tier seam at IntentComposer.Compose. When
// it lands, point these two back at 'standard' / generationStandardModelName (the real Standard tier), and set
// deployAiStandardModel = true everywhere first: production does not have that deployment.
// Tracked as an open follow-up in docs/features/engine-runtime/feature.md.
var generationStandardTierDeployment = generationAmbientDeploymentName
var generationStandardTierModel = generationAmbientModelName

// The live-traffic decision. Requires BOTH toggles: generationProviderLive is the reviewed, Tier-2-gated
// intent, and deployAi is the precondition that the governed endpoint actually exists (routing at a
// non-existent endpoint would only produce a startup failure). deployAi alone NEVER routes traffic —
// that separation is the whole point of the two toggles.
var generationLive = deployAi && generationProviderLive
var generationProvider = generationLive ? 'AzureOpenAI' : 'Fake'

// The §2 governance attestations are PARAMETERS, not locals derived from deployAi (see their
// @description()s above): the §8 signer types them, so GenerationGovernance.Validate stays an
// independent gate that can actually fire. They are zeroed out at the webApp call site when
// deployAi = false — not to re-derive the assertion, but because with no endpoint provisioned there is
// nothing for it to describe, and every other Generation:* value is emptied the same way.

// = ai.bicep output 'residency' (the model deployments' region, DataZoneStandard SKU / US data zone).
var generationResidency = location

// ============================================================================
// Post-media Blob storage (Azure:BlobStorage:*) — demo-polish/01 (story I1), KEYLESS
// ----------------------------------------------------------------------------
// Plain locals, NOT reads of module storage's outputs — the same no-cycle reason as the Generation:*
// locals above: modules/storage.bicep depends on modules/webapp.bicep (it grants the App Service's
// principalId Storage Blob Data Contributor), so webApp reading storage's outputs would be a cycle.
// The service URI is deterministic from the account name. az.environment() is namespace-qualified
// because this template's `environment` PARAMETER shadows the bare environment() function (BCP265).
// One container-name local feeds BOTH the storage module (the container it creates) and the webApp
// module (Azure:BlobStorage:ContainerName), so the two cannot drift apart.
// ============================================================================

var blobServiceUri = 'https://${storageName}.blob.${az.environment().suffixes.storage}'
var blobStorageContainerName = 'post-media'

// ============================================================================
// Module Deployments
// ============================================================================

// Keyless post-media storage (demo-polish/01). backendPrincipalId grants the App Service's system-assigned
// identity Storage Blob Data Contributor at account scope (write + user-delegation SAS); skipped when
// there is no App Service. One-directional, like ai: storage reads webApp's principalId; webApp reads
// only the blob locals above, never storage's outputs.
module storage 'modules/storage.bicep' = if (deployStorage) {
  name: 'storageDeploy'
  params: {
    location: location
    storageAccountName: storageName
    postMediaContainerName: blobStorageContainerName
    #disable-next-line BCP318
    backendPrincipalId: deployWebApp ? webApp.outputs.principalId! : ''
    corsAllowedOrigins: concat(
      empty(frontendUrl) ? [] : [frontendUrl],
      additionalSiteOrigins,
      exerciseSitesServed ? ['https://*.${exerciseBaseDomain}'] : []
    )
    tags: tags
  }
}

module logAnalytics 'modules/loganalytics.bicep' = if (deployMonitoring) {
  name: 'logAnalyticsDeploy'
  params: {
    location: location
    workspaceName: logAnalyticsName
    tags: tags
  }
}

module appInsights 'modules/appinsights.bicep' = if (deployMonitoring) {
  name: 'appInsightsDeploy'
  params: {
    location: location
    appInsightsName: appInsightsName
    // Both this module and logAnalytics share the deployMonitoring guard, so the
    // reference is only reached when logAnalytics is actually deployed.
    #disable-next-line BCP318
    logAnalyticsWorkspaceId: logAnalytics.outputs.id
    tags: tags
  }
}

// Provider alert rules (engine-telemetry-tuning/04). Read-only over the appInsights component: an action
// group + scheduled log-query rules (errors/breaker, latency warning, timeout ratio, spend proxy) on the Foundry host's `dependencies` rows. Gated by deployProviderAlerts
// (default OFF). Turning it on without its prerequisites is a DEPLOY ERROR, not a silent no-op: no App
// Insights (deployMonitoring) means nothing to query, no Foundry account (deployAi) means nothing to watch,
// and an empty alertOwnerEmail means nobody is told. fail() sits in the untaken branch of if(), so with
// alerts off (or correctly configured) it is never evaluated.
var providerAlertsOwnerEmail = !deployProviderAlerts
  ? alertOwnerEmail
  : !(deployMonitoring && deployAi)
      ? fail('deployProviderAlerts = true requires deployMonitoring = true AND deployAi = true (an alert on a provider that is not deployed, or with no App Insights to read, is a deploy error).')
      : empty(trim(alertOwnerEmail))
          ? fail('deployProviderAlerts = true requires alertOwnerEmail (set the PULSE_ALERT_OWNER_EMAIL secret on the GitHub environment). An alert nobody receives is worse than none.')
          : alertOwnerEmail

module providerAlerts 'modules/provider-alerts.bicep' = if (deployProviderAlerts) {
  name: 'providerAlertsDeploy'
  params: {
    location: location
    // Ternary-guarded so a missing App Insights surfaces as the clear fail() message above, never as a
    // null-reference deploy error.
    #disable-next-line BCP318
    appInsightsId: deployMonitoring ? appInsights.outputs.id! : ''
    aiFoundryName: aiFoundryName
    resourceSuffix: resourceSuffix
    alertOwnerEmail: providerAlertsOwnerEmail
    callsPerHourThreshold: providerAlertCallsPerHourThreshold
    latencyWarningMs: providerAlertLatencyWarningMs
    latencyAlertMs: providerAlertLatencyAlertMs
    timeoutRatioPercentThreshold: providerAlertTimeoutRatioPercentThreshold
    tags: tags
  }
}

module database 'modules/database.bicep' = if (deployDatabase) {
  name: 'databaseDeploy'
  params: {
    location: location
    serverName: sqlServerName
    databaseName: sqlDatabaseName
    adminLogin: sqlAdminLogin
    adminPassword: sqlAdminPassword
    entraAdminLogin: sqlEntraAdminLogin
    entraAdminObjectId: sqlEntraAdminObjectId
    autoPauseDelay: sqlAutoPauseDelay
    dtus: sqlDtus
    useFreeLimit: sqlUseFreeLimit
    backupStorageRedundancy: sqlBackupStorageRedundancy
    tags: tags
  }
}

module appServicePlan 'modules/appserviceplan.bicep' = if (deployWebApp) {
  name: 'appServicePlanDeploy'
  params: {
    location: location
    planName: appServicePlanName
    skuName: appServicePlanSkuName
    skuTier: appServicePlanSkuTier
    tags: tags
  }
}

// https://<name>.<exerciseBaseDomain> for every exercise (#679). Names carry the tenant suffix because they are unique across Azure.
module exerciseSiteHosting 'modules/exercise-sites.bicep' = if (exerciseSitesOn) {
  name: 'exerciseSitesDeploy'
  params: {
    location: location
    domain: exerciseBaseDomain
    siteAppName: 'app-${appName}-sites-${environment}-dynamis'
    #disable-next-line BCP318
    appServicePlanId: appServicePlan.outputs.id!
    keyVaultName: 'kv-${resourceSuffix}-dynamis'
    certificateIdentityName: 'id-${appName}-certificates-${environment}'
    githubEnvironment: 'exercise-sites-${environment}'
    bindHostName: exerciseSitesServed
    tags: tags
  }
}

module signalR 'modules/signalr.bicep' = if (deploySignalR) {
  name: 'signalRDeploy'
  params: {
    location: location
    signalRName: signalRName
    skuName: signalRSkuName
    // Web-API-hosted hub (webapi) needs Default; the Azure Functions SignalR bindings (functions/both)
    // need Serverless. Derive from the hosting model so enabling Functions + SignalR stays coherent.
    serviceMode: deployFunctions ? 'Serverless' : 'Default'
    allowedOrigins: frontendUrl != '' ? [frontendUrl] : []
    tags: tags
  }
}

// Cross-module output accesses below are guarded by the same toggles that create
// the referenced modules (deployWebApp implies appServicePlan; the ternaries gate
// the optional ones), so the null-access BCP318 warnings are not reachable.
module webApp 'modules/webapp.bicep' = if (deployWebApp) {
  name: 'webAppDeploy'
  params: {
    location: location
    webAppName: webAppName
    #disable-next-line BCP318
    appServicePlanId: appServicePlan.outputs.id!
    #disable-next-line BCP318
    appInsightsConnectionString: deployMonitoring ? appInsights.outputs.connectionString! : ''
    #disable-next-line BCP318
    sqlConnectionString: deployDatabase ? database.outputs.connectionString! : ''
    // Keyless post media (demo-polish/01): endpoint + container only, from the plain locals above —
    // no connection string or account key exists (storage.bicep sets allowSharedKeyAccess: false).
    // FAIL CLOSED without storage: Provider = None (uploads answer 503, the rest of the API is
    // unaffected — implementation.md §1.7) and no service URI, rather than pointing the app at an
    // account that was never deployed.
    blobStorageProvider: deployStorage ? 'Azure' : 'None'
    blobServiceUri: deployStorage ? blobServiceUri : ''
    blobStorageContainerName: blobStorageContainerName
    // The SignalR hub is hosted IN this Web API (ServiceMode Default), so the host — not the Function
    // App — reads this connection string. Empty when SignalR isn't deployed.
    #disable-next-line BCP318
    signalRConnectionString: deploySignalR ? signalR.outputs.connectionString! : ''
    frontendUrl: frontendUrl
    exerciseSites: exerciseSites
    appOwnsCors: appOwnsCors
    exerciseBaseDomain: exerciseSitesLive ? exerciseBaseDomain : ''
    endLockedExerciseIds: endLockedExerciseIds
    groupLinkEnabled: groupLinkEnabled
    cadenceLinkEnabled: cadenceLinkEnabled
    cadenceSignOnEnabled: cadenceSignOnEnabled
    cadenceSignOnPublicKey: cadenceSignOnPublicKey
    cadenceSignOnSecondPublicKey: cadenceSignOnSecondPublicKey
    ssoMicrosoftClientId: ssoMicrosoftClientId
    ssoMicrosoftClientSecret: ssoMicrosoftClientSecret
    ssoMicrosoftTrusted: ssoMicrosoftTrusted
    // Email (easy-login/13) — KEYLESS: endpoint + sender only, read from module communication's outputs
    // (the managed sender's domain is service-generated, so it cannot be a local). No connection string
    // exists anywhere. The send right is granted by module communicationSenderRole below, which is what
    // keeps this edge one-directional (webApp reads communication; the grant reads both).
    #disable-next-line BCP318
    emailEndpoint: deployCommunication ? communication.outputs.emailEndpoint! : ''
    #disable-next-line BCP318
    emailSenderAddress: deployCommunication ? communication.outputs.managedDomainSenderAddress! : emailSenderAddress
    jwtSecretKey: jwtSecretKey
    bootstrapSecret: bootstrapSecret
    staffIdentityAccountsJson: staffIdentityAccountsJson
    // E8 generation provider (engine-runtime/05). Plain locals — NOT module ai's outputs; see the
    // no-cycle note above the locals. Provider is Fake unless BOTH deployAi and the Tier-2-gated
    // generationProviderLive are set, so standing the endpoint up never routes traffic by itself.
    generationProvider: generationProvider
    generationEndpoint: deployAi ? generationEndpoint : ''
    generationStandardDeployment: deployAi ? generationStandardTierDeployment : ''
    generationStandardModel: deployAi ? generationStandardTierModel : ''
    generationAmbientDeployment: deployAi ? generationAmbientDeploymentName : ''
    generationAmbientModel: deployAi ? generationAmbientModelName : ''
    generationResidency: deployAi ? generationResidency : ''
    // The signer's §2 assertions, emptied along with the rest of the block when no endpoint exists.
    generationTenantBounded: deployAi && generationTenantBounded
    generationNoTrainingAttested: deployAi && generationNoTrainingAttested
    // Not gated on deployAi: it authorises a POSTURE (autonomous ambient), whatever provider serves it, and it is
    // false unless the §8 signer sets it.
    generationAmbientAutonomyAuthorized: generationAmbientAutonomyAuthorized
    // Not gated on deployAi either: it authorises a POSTURE (unreviewed timeout publishes), whatever provider serves it.
    generationTimeoutAutoSendAuthorized: generationTimeoutAutoSendAuthorized
    tags: tags
  }
}

module functionApp 'modules/functionapp.bicep' = if (deployFunctions) {
  name: 'functionAppDeploy'
  params: {
    location: location
    functionAppName: functionAppName
    #disable-next-line BCP318
    storageAccountName: deployStorage ? storage.outputs.name! : storageName
    #disable-next-line BCP318
    appInsightsConnectionString: deployMonitoring ? appInsights.outputs.connectionString! : ''
    #disable-next-line BCP318
    signalRConnectionString: deploySignalR ? signalR.outputs.connectionString! : ''
    #disable-next-line BCP318
    sqlConnectionString: deployDatabase ? database.outputs.connectionString! : ''
    tags: tags
  }
}

module staticWebApp 'modules/staticwebapp.bicep' = {
  name: 'staticWebAppDeploy'
  params: {
    location: location
    staticWebAppName: staticWebAppName
    repositoryUrl: repositoryUrl
    customDomainName: staticWebAppCustomDomain
    sku: staticWebAppSku
    tags: tags
  }
}

module communication 'modules/communication.bicep' = if (deployCommunication) {
  name: 'communicationDeploy'
  params: {
    acsName: acsName
    emailServiceName: emailServiceName
    emailCustomDomain: emailCustomDomain
    tags: tags
  }
}

// Keyless email sending (easy-login/13): grants the App Service's system-assigned identity
// "Communication and Email Service Owner" (09976791-48a7-449e-bb21-39d1a415f350) on the Communication
// Service — the storage.bicep role-assignment pattern, in its own module because webApp reads
// communication's outputs (a grant inside communication.bicep would be a webApp <-> communication cycle).
// Skipped when there is no App Service. RBAC takes minutes to propagate: sends fail with 401/403
// ("credential"/"401" in the API log) until it has.
module communicationSenderRole 'modules/communication-sender-role.bicep' = if (deployCommunication && deployWebApp) {
  name: 'communicationSenderRoleDeploy'
  params: {
    #disable-next-line BCP318
    acsName: communication.outputs.acsName!
    #disable-next-line BCP318
    backendPrincipalId: webApp.outputs.principalId!
  }
}

// Azure AI Foundry for the E8 Adaptive Content Engine. Independent of deployBackend — the engine's
// generation endpoint can stand up before the app host exists (e.g. for the 2026-07-18 measured spike).
// Standing this account up does NOT route generation traffic to it: that is generationProviderLive's
// job (see the locals above), so provisioning and going live stay two separately-flippable decisions
// (NFR-005 Tier-2, engine-runtime/05).
//
// backendPrincipalId closes the keyless-auth gap (engine-runtime/05): the App Service's own
// system-assigned identity gets "Cognitive Services OpenAI User" on this account, so the runtime path
// uses DefaultAzureCredential with no API key (the account sets disableLocalAuth) and no developer
// az-login credential. The dependency is one-directional — ai reads webApp's principalId; webApp reads
// only main.bicep locals, never ai's outputs (a cycle Bicep would reject). When deployWebApp is false the
// role assignment is skipped as before; grant your az-login identity the role manually for a local pass.
module ai 'modules/ai.bicep' = if (deployAi) {
  name: 'aiDeploy'
  params: {
    location: location
    aiFoundryName: aiFoundryName
    // Passed EXPLICITLY (rather than relying on ai.bicep's default of the account name) because the
    // custom subdomain IS the data-plane host, and generationEndpoint above reconstructs that host as a
    // literal. Tying them together here means an override can't silently desync the app's
    // Generation:Endpoint from the endpoint the account actually serves.
    customSubDomain: aiFoundryName
    #disable-next-line BCP318
    backendPrincipalId: deployWebApp ? webApp.outputs.principalId! : ''
    // The same literals fed to webApp's Generation:* settings, so the deployed models and the app config
    // are provably identical (PROVIDER-GOVERNANCE.md §4 "verbatim").
    deployStandard: deployAiStandardModel
    standardModel: generationStandardModelName
    ambientModel: generationAmbientModelName
    modelVersionUpgradeOption: aiModelVersionUpgradeOption
    deployClaude: deployClaude
    claudeOrganizationName: claudeOrganizationName
    tags: tags
  }
}

// ============================================================================
// Defender for Cloud (subscription-scoped) — deploy separately:
//   az deployment sub create --location <location> \
//     --template-file modules/defender.bicep \
//     --parameters logAnalyticsWorkspaceId='<logAnalytics.outputs.id>' \
//                  securityContactEmail='security@dynamis.com'
// ============================================================================

// ============================================================================
// Outputs
// ============================================================================

// Conditional outputs — each ternary is guarded by the toggle that creates the
// referenced module, so the BCP318 null-access warnings are not reachable.
#disable-next-line BCP318
output webAppName string = deployWebApp ? webApp.outputs.name! : ''
#disable-next-line BCP318
output webAppHostname string = deployWebApp ? webApp.outputs.defaultHostname! : ''
#disable-next-line BCP318
output functionAppName string = deployFunctions ? functionApp.outputs.name! : ''
output staticWebAppName string = staticWebApp.outputs.name
output staticWebAppHostname string = staticWebApp.outputs.defaultHostname
output staticWebAppCustomDomain string = staticWebApp.outputs.customDomain
// The site's deployment token is not an output: the deployment prints its outputs in the log. finish-setup.sh reads it from Azure.
#disable-next-line BCP318
output sqlServerFqdn string = deployDatabase ? database.outputs.serverFqdn! : ''
#disable-next-line BCP318
output logAnalyticsWorkspaceId string = deployMonitoring ? logAnalytics.outputs.id! : ''
#disable-next-line BCP318
output acsHostName string = deployCommunication ? communication.outputs.acsHostName! : ''
#disable-next-line BCP318
output emailSenderAddress string = deployCommunication ? communication.outputs.managedDomainSenderAddress! : emailSenderAddress
// Email__Endpoint as deployed (empty = email dark). Not a secret: auth is the managed identity.
#disable-next-line BCP318
output emailEndpoint string = deployCommunication ? communication.outputs.emailEndpoint! : ''
#disable-next-line BCP318
output aiFoundryEndpoint string = deployAi ? ai.outputs.endpoint! : ''
#disable-next-line BCP318
output aiFoundryAccountName string = deployAi ? ai.outputs.name! : ''
// Base host for the Claude/Anthropic passthrough (Generation:Endpoint for the ClaudeFoundry provider).
#disable-next-line BCP318
output aiClaudeEndpoint string = (deployAi && deployClaude) ? ai.outputs.claudeEndpoint! : ''
// Which generation provider the deployed App Service resolves. 'Fake' = in-process, NO LLM egress;
// 'AzureOpenAI' = live, egressing traffic (only when the Tier-2-gated generationProviderLive is set).
// Surfaced as an output so every Deploy Infrastructure run states it in the job summary (NFR-005 audit).
output generationProvider string = generationProvider
// The two HUMAN-ASSERTED governance clauses (§2 / NFR-005) plus residency, exactly as emitted to the
// Generation__Governance__* app settings. Surfaced so a post-deploy audit can read what the deployed app
// asserts from the Deploy Infrastructure job summary, without diffing the parameter file. Both booleans
// are false until the §8 signer sets the attestation params (they are human assertions, deliberately not
// derived from deployAi).
// DELIBERATELY NOT a full mirror: Generation__Governance__Retention is omitted because 'Retained' lives
// only as a webapp.bicep param default. Restating that literal here would create a second source of truth
// that can silently drift from the module — the same hazard the customSubDomain fix closed. Read retention
// from the deployed app settings (or webapp.bicep) rather than from this output (Copilot review, PR #387).
output generationAttestedPosture object = {
  tenantBounded: deployAi && generationTenantBounded
  noTraining: deployAi && generationNoTrainingAttested
  residency: deployAi ? generationResidency : ''
}
// Object id of the App Service identity that holds the Foundry data-plane role (engine-runtime/05).
#disable-next-line BCP318
output webAppPrincipalId string = deployWebApp ? webApp.outputs.principalId! : ''
