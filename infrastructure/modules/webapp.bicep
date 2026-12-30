param location string
param webAppName string
param appServicePlanId string
param appInsightsConnectionString string
param sqlConnectionString string
@secure()
@description('Azure SignalR connection string for the Web-API-hosted real-time hub (social-api/03). Empty when SignalR is not deployed.')
param signalRConnectionString string = ''
param frontendUrl string = ''
param aspnetcoreEnvironment string = 'Production'

@description('Authentication:ExerciseSites (#938): comma-separated <exercise id>=<https site address> pairs. Empty = every participant link uses frontendUrl.')
param exerciseSites string = ''

@description('#322: true empties the App Service CORS list and sets Cors:AppOwned, so the API answers CORS itself and allows every provisioned exercise site. While that list is not empty it overrides the app.')
param appOwnsCors bool = false

@description('ExerciseAddresses:BaseDomain (#322, #679): the domain bare stored labels sit under. Empty = only full stored names match.')
param exerciseBaseDomain string = ''

@description('Authentication:EasyLogin:GroupLinkEnabled (easy-login 15): lets staff create a group join link, by which a guest makes their own participant account. An exception to COR-011, approved by Tom on 2026-12-26 for the 12 Jan demo. False by default. True alone opens nothing: no link exists until staff create one in an exercise.')
param groupLinkEnabled bool = false

@description('Lifecycle:EndLockedExerciseIds (#941): comma-separated exercise ids whose End is turned off. Empty = none.')
param endLockedExerciseIds string = ''

@description('CadenceLink:Enabled (#529): whether controllers can make a Cadence key and Cadence can use it. False by default: every key is refused.')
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

// Post media (demo-polish/01, story I1). KEYLESS: the API reaches the private container with its
// system-assigned identity (below) through DefaultAzureCredential, which holds Storage Blob Data
// Contributor on the account (modules/storage.bicep). No connection string or account key exists.
@description('Azure:BlobStorage:Provider — Azure | None for an App Service (Local is Development-only; docs/features/demo-polish/implementation.md §1.7). Defaults to None (uploads answer 503; fail closed); main.bicep passes Azure only when storage is deployed.')
@allowed([
  'Azure'
  'None'
])
param blobStorageProvider string = 'None'
@description('Azure:BlobStorage:ServiceUri — the blob service endpoint, e.g. https://stpulseuat.blob.core.windows.net. No key, no SAS. Supplied by main.bicep as a plain local (not a storage-module output, which would be a module cycle); empty when storage is not deployed.')
param blobServiceUri string
@description('Azure:BlobStorage:ContainerName — the private post-media container (the same local main.bicep passes to modules/storage.bicep).')
param blobStorageContainerName string = 'post-media'
// Email (easy-login story 13). KEYLESS: the API sends through Azure Communication Services with its
// system-assigned identity (below), which holds "Communication and Email Service Owner" on the
// Communication Service (modules/communication-sender-role.bicep). No connection string or access key
// exists for these settings to carry. Both empty = the feature is dark (the endpoint answers 503 and the
// roster reports capabilities.emailLinks: false).
@description('Email:Endpoint — the Communication Services data-plane endpoint, https://{acs host} (communication.bicep output emailEndpoint). Empty -> email is off (fail closed).')
param emailEndpoint string = ''
@description('Email:SenderAddress — the verified MailFrom address; in UAT the Azure-managed DoNotReply@<guid>.azurecomm.net (communication.bicep output managedDomainSenderAddress).')
param emailSenderAddress string = ''
param emailProvider string = 'AzureCommunicationServices'
param emailSupportAddress string = 'pulse-support@cobrasoftware.com'
@secure()
param jwtSecretKey string = ''
param jwtAccessTokenMinutes int = 15
param jwtRefreshTokenHours int = 4
param jwtRememberMeDays int = 30
@secure()
@description('Bootstrap secret for the one-time UAT seed endpoint (Authentication:Bootstrap:Secret, story login/05-06). Empty by default -> the endpoint is disabled entirely (fail closed). Threaded exactly like jwtSecretKey; never committed to appsettings.')
param bootstrapSecret string = ''
@secure()
@description('Phase-1 staff allowlist as a JSON array of {Username,Secret,ExternalSubject,DisplayName} objects, bound to Authentication:StaffIdentity:Accounts (story login/06). Empty by default -> no staff can sign in (fail closed). Expanded below into the indexed env-var keys the .NET options binder reads. Threaded like jwtSecretKey; never committed.')
param staffIdentityAccountsJson string = ''

// ----------------------------------------------------------------------------
// E8 engine generation provider (Generation:*) — engine-runtime/05, NFR-005 / ADP-025.
//
// Every value below is supplied by main.bicep from the SAME deterministic locals it passes to
// modules/ai.bicep, so each Generation:* app setting matches its ai.bicep output / §2 attestation
// VERBATIM (docs/features/engine-runtime/PROVIDER-GOVERNANCE.md §4). Nothing here reads module ai's
// outputs — that would create a module cycle (ai already depends on this module's principalId).
//
// Every default is FAIL CLOSED: Provider = Fake (in-process, no egress), no endpoint, no attestation.
// Routing traffic to a live model requires an explicit, separately-reviewed parameter change, gated on
// the Tier-2 sign-off in PROVIDER-GOVERNANCE.md §8. Auth is keyless (DefaultAzureCredential via the
// system-assigned identity below) — no API key exists for these settings to carry.
// ----------------------------------------------------------------------------

@description('Generation:Provider discriminator. Fake = in-process, no egress (the fail-closed default CI/prod keep). AzureOpenAI/ClaudeFoundry = a live, EGRESSING endpoint — only ever set from main.bicep\'s generationProviderLive toggle, which is gated on the PROVIDER-GOVERNANCE.md §8 Tier-2 sign-off.')
@allowed(['Fake', 'AzureOpenAI', 'ClaudeFoundry'])
param generationProvider string = 'Fake'

@description('Generation:Endpoint — the tenant-bounded endpoint URI (= ai.bicep output "endpoint"). Empty when no governed endpoint is provisioned.')
param generationEndpoint string = ''

@description('Generation:ApiVersion — the Azure OpenAI data-plane api-version. A client-side choice, NOT a provisioned resource property (PROVIDER-GOVERNANCE.md §4).')
param generationApiVersion string = '2025-04-01-preview'

@description('Generation:Tiers:Standard:Deployment (= an ai.bicep deployment name). NOTE: main.bicep currently aliases this to the AMBIENT deployment — a TEMPORARY shim, see its generationStandardTier* locals.')
param generationStandardDeployment string = ''

@description('Generation:Tiers:Standard:Model (= an ai.bicep model name). NOTE: TEMPORARILY aliased to the Ambient model by main.bicep — see its generationStandardTier* locals.')
param generationStandardModel string = ''

@description('Generation:Tiers:Ambient:Deployment (= ai.bicep output "ambientDeploymentName").')
param generationAmbientDeployment string = ''

@description('Generation:Tiers:Ambient:Model (= ai.bicep output "ambientModelName").')
param generationAmbientModel string = ''

@description('Generation:Governance:Residency — documented data residency (= ai.bicep output "residency", the deployment region). NFR-005.')
param generationResidency string = ''

@description('Generation:Governance:TenantBounded — attests the endpoint is bounded to this tenant (single-tenant Cognitive Services account, disableLocalAuth, no shared/public inference). False by default: an unattested posture makes AddEngineGeneration throw at startup for a real provider (fail closed).')
param generationTenantBounded bool = false

@description('Generation:Governance:NoTrainingAttested — attests customer prompts/completions are not used to train the model (Microsoft product terms for Azure OpenAI; the Anthropic Marketplace offer for Claude). False by default (fail closed).')
param generationNoTrainingAttested bool = false

@description('Generation:Governance:AmbientAutonomyAuthorized (ambient-chatter story 01, AC0) — whether ANY exercise may select ambient \'autonomous\' mode (engine posts that publish with no controller click). False by default: PROVIDER-GOVERNANCE.md §8 does not authorise it until a second signed amendment; while false the settings API rejects \'autonomous\' with 400.')
param generationAmbientAutonomyAuthorized bool = false

@description('Generation:Governance:TimeoutAutoSendAuthorized (PROVIDER-GOVERNANCE §8) — whether timeout auto-send (swamped mode: a Delayed-auto draft publishing on countdown expiry with no controller click) is authorised. False by default: while false the swamped-mode API refuses ON with 400 and an expired countdown always holds for a human.')
param generationTimeoutAutoSendAuthorized bool = false

@description('Generation:Governance:Retention — the attestable retention posture. Retained is today\'s posture (standard retention under the no-training contract); switch to ZeroDataRetention only once the per-subscription abuse-monitoring/ZDR approval lands (PROVIDER-GOVERNANCE.md §2). Never left Unspecified.')
@allowed(['Retained', 'ZeroDataRetention'])
param generationRetention string = 'Retained'

param tags object = {}

// The staff allowlist is supplied as a single JSON-array secret (STAFF_IDENTITY_ACCOUNTS_JSON) and expanded
// here into the indexed environment-variable keys the .NET configuration binder reads
// (Authentication__StaffIdentity__Accounts__{i}__{Field} -> DynamisIdentityProviderOptions.Accounts[i]). A
// variable-length allowlist can't be an inline app-settings literal, so it is concat()'d onto the fixed
// settings below. Empty/unset JSON -> an empty array -> NO account settings emitted -> the provider
// authenticates no one (fail closed, matching DynamisIdentityProviderOptions' documented default).
// trim() first so a secret set to whitespace/newlines (common when pasting JSON into a GitHub secret) still
// reads as empty and fails closed, rather than making empty() false and json() throw on the padded string.
var trimmedStaffAccountsJson = trim(staffIdentityAccountsJson)
var staffAccounts = empty(trimmedStaffAccountsJson) ? [] : json(trimmedStaffAccountsJson)
var staffAccountSettings = flatten(map(staffAccounts, (account, i) => [
  {
    name: 'Authentication__StaffIdentity__Accounts__${i}__Username'
    value: account.Username
  }
  {
    name: 'Authentication__StaffIdentity__Accounts__${i}__Secret'
    value: account.Secret
  }
  {
    name: 'Authentication__StaffIdentity__Accounts__${i}__ExternalSubject'
    value: account.ExternalSubject
  }
  {
    name: 'Authentication__StaffIdentity__Accounts__${i}__DisplayName'
    value: account.DisplayName
  }
]))

// The E8 Generation:* block (engine-runtime/05). Emitted UNCONDITIONALLY and with a fixed shape, so a
// go-live is a SMALL, fully auditable ARM diff rather than a restructuring: flipping
// generationProviderLive alone moves exactly one value (Generation__Provider), and the real signing
// commit moves THREE — Provider plus the two Generation__Governance__* attestations, which the §8 signer
// sets in that same commit (they are human assertions, deliberately not derived from deployAi, so the
// startup gate stays an independent check). Provider alone would be rejected at startup by design.
// When no governed endpoint is provisioned
// (deployAi = false) the endpoint/tier values are empty and the attestations are false, which is the
// honest representation of "nothing to attest": Provider stays Fake (compliant by construction, no
// egress), and a real provider configured against this posture would be rejected at startup by
// GenerationGovernance.Validate rather than silently reaching an unattested endpoint (NFR-005).
var generationSettings = [
  {
    name: 'Generation__Provider'
    value: generationProvider
  }
  {
    name: 'Generation__Endpoint'
    value: generationEndpoint
  }
  {
    name: 'Generation__ApiVersion'
    value: generationApiVersion
  }
  // TEMPORARY (engine-runtime/05 AC4) — the Standard tier keys are aliased to the AMBIENT
  // deployment/model by main.bicep's generationStandardTier* locals, because the reaction loop's
  // generate stage has no runtime tier selector yet. Removed by autonomy-safety/05
  // (engine settings API — runtime autonomy + tier policy, #353), which adds the real tier seam at
  // IntentComposer; after that, point these back at ai.bicep's standardDeploymentName/standardModelName.
  {
    name: 'Generation__Tiers__Standard__Deployment'
    value: generationStandardDeployment
  }
  {
    name: 'Generation__Tiers__Standard__Model'
    value: generationStandardModel
  }
  {
    name: 'Generation__Tiers__Ambient__Deployment'
    value: generationAmbientDeployment
  }
  {
    name: 'Generation__Tiers__Ambient__Model'
    value: generationAmbientModel
  }
  // Explicit lowercase literals rather than string(bool): ARM's string() renders a bool as .NET's
  // "True"/"False", and while the .NET config binder parses that case-insensitively, 'true'/'false' is
  // what the equivalent appsettings JSON key holds — keep the two representations identical.
  {
    name: 'Generation__Governance__TenantBounded'
    value: generationTenantBounded ? 'true' : 'false'
  }
  {
    name: 'Generation__Governance__NoTrainingAttested'
    value: generationNoTrainingAttested ? 'true' : 'false'
  }
  {
    name: 'Generation__Governance__Residency'
    value: generationResidency
  }
  {
    name: 'Generation__Governance__Retention'
    value: generationRetention
  }
  // ambient-chatter story 01 (AC0): the governed autonomy flag. Same lowercase-literal rule as the attestations above.
  {
    name: 'Generation__Governance__AmbientAutonomyAuthorized'
    value: generationAmbientAutonomyAuthorized ? 'true' : 'false'
  }
  // PROVIDER-GOVERNANCE §8: the governed timeout-auto-send (swamped mode) flag. Same lowercase-literal rule.
  {
    name: 'Generation__Governance__TimeoutAutoSendAuthorized'
    value: generationTimeoutAutoSendAuthorized ? 'true' : 'false'
  }
]

resource webApp 'Microsoft.Web/sites@2023-12-01' = {
  name: webAppName
  location: location
  kind: 'app,linux'
  // System-assigned managed identity (engine-runtime/05). The App Service's own principal is what
  // DefaultAzureCredential presents to the AI Foundry data plane (aif-pulse-*, disableLocalAuth: true —
  // there is no key), so the runtime path needs NO API key and NO developer az-login credential. Its
  // principalId is exported below and consumed by main.bicep to grant the Cognitive Services OpenAI
  // User role in modules/ai.bicep, Storage Blob Data Contributor in modules/storage.bicep
  // (demo-polish/01) and Communication and Email Service Owner in modules/communication-sender-role.bicep
  // (easy-login/13). One-directional for ai and storage: this module never reads their outputs. It DOES
  // read module communication's endpoint + sender, which is why that grant is its own module.
  identity: {
    type: 'SystemAssigned'
  }
  properties: {
    serverFarmId: appServicePlanId
    reserved: true
    httpsOnly: true
    clientAffinityEnabled: false
    siteConfig: {
      linuxFxVersion: 'DOTNETCORE|10.0'
      // Keep the worker warm: without this, the Basic-tier app idle-unloads and cold-starts (~1 min of
      // 5xx, incl. a transient BadImageFormatException JIT window on the .NET 10 runtime) on the next
      // request — a poor pilot experience and the reason the deploy smoke test intermittently reds (#330).
      alwaysOn: true
      // Honest value: this is a LINUX App Service (linuxFxVersion above), where the worker is ALWAYS
      // 64-bit and use32BitWorkerProcess is ignored by the platform. Set false to reflect reality and
      // avoid the misleading Windows-ism (flipping it is a no-op here; the real cold-start fix is alwaysOn).
      use32BitWorkerProcess: false
      minTlsVersion: '1.2'
      ftpsState: 'FtpsOnly'
      http20Enabled: false
      // Required for the in-process SignalR hub (/hubs/exercise) — Azure App Service blocks the WebSocket
      // upgrade unless this is on, so with it false the controller review queue and the participant feed
      // both silently fall back to "refresh to see" (no live pushes). The negotiate + CORS already work
      // (platform CORS below sets supportCredentials); the WS transport was the missing piece. Only relevant
      // while the hub is self-hosted (signalRConnectionString empty); Azure SignalR Service would offload it.
      webSocketsEnabled: true
      // appOwnsCors (#322) sends an EMPTY list rather than null: null could leave the previous list in place.
      cors: appOwnsCors ? {
        allowedOrigins: []
        supportCredentials: false
      } : frontendUrl != '' ? {
        allowedOrigins: [frontendUrl]
        supportCredentials: true
      } : null
      appSettings: concat([
        // Application Insights
        {
          name: 'APPLICATIONINSIGHTS_CONNECTION_STRING'
          value: appInsightsConnectionString
        }
        // ASP.NET Core
        {
          name: 'ASPNETCORE_ENVIRONMENT'
          value: aspnetcoreEnvironment
        }
        // Database (via connection string format for EF Core)
        {
          name: 'ConnectionStrings__DefaultConnection'
          value: sqlConnectionString
        }
        // Blob Storage (post media) — keyless: endpoint + container only; auth is the managed identity.
        {
          name: 'Azure__BlobStorage__Provider'
          value: blobStorageProvider
        }
        {
          name: 'Azure__BlobStorage__ServiceUri'
          value: blobServiceUri
        }
        {
          name: 'Azure__BlobStorage__ContainerName'
          value: blobStorageContainerName
        }
        // Azure SignalR (real-time feed fan-out; social-api/03). Read by AddSignalR().AddAzureSignalR()
        // via config key Azure:SignalR:ConnectionString. Empty until deploySignalR = true.
        {
          name: 'Azure__SignalR__ConnectionString'
          value: signalRConnectionString
        }
        // Email (easy-login story 13) — keyless: endpoint + sender only; auth is the managed identity.
        {
          name: 'Email__Endpoint'
          value: emailEndpoint
        }
        {
          name: 'Email__SenderAddress'
          value: emailSenderAddress
        }
        {
          name: 'Email__Provider'
          value: emailProvider
        }
        {
          name: 'Email__SupportAddress'
          value: emailSupportAddress
        }
        // Trusted proxies (identity-auth-roles/18, #480): the App Service front end forwards from private ranges
        // (Microsoft: "add private IP address ranges to the known networks"). The framework switch is pinned OFF here:
        // when true it trusts forwarded headers from any client. The app also neutralises it if the platform sets it
        // (2026-10-17 UAT outage), and app settings here replace the whole set, so a portal-only value would be lost.
        {
          name: 'ASPNETCORE_FORWARDEDHEADERS_ENABLED'
          value: 'false'
        }
        {
          name: 'ForwardedHeaders__KnownNetworks__0'
          value: '10.0.0.0/8'
        }
        {
          name: 'ForwardedHeaders__KnownNetworks__1'
          value: '172.16.0.0/12'
        }
        {
          name: 'ForwardedHeaders__KnownNetworks__2'
          value: '192.168.0.0/16'
        }
        // Per-IP sign-in limits, per minute, sized for 100 people behind one venue address (#934). Everyone behind one
        // NAT shares each bucket. Code defaults are unchanged; only the non-default values are set here. Every environment
        // gets the same values, because the 12 Jan demo runs on production. The arithmetic, and why the
        // three guessable secrets (word, password, view-only code) get no more than 100, is in docs/OPERATE.md (trusted
        // proxy). StaffLoginPerMinute is deliberately NOT set: it stays at the default of 10.
        {
          name: 'Authentication__RateLimits__SessionPerMinute'
          value: '600'
        }
        {
          name: 'Authentication__EasyLogin__JoinPermitPerMinute'
          value: '200'
        }
        {
          name: 'Authentication__EasyLogin__WordPermitPerMinute'
          value: '100'
        }
        {
          // easy-login 15: allows the group join link. No link exists until staff create one.
          name: 'Authentication__EasyLogin__GroupLinkEnabled'
          value: groupLinkEnabled ? 'true' : 'false'
        }
        {
          name: 'Authentication__RateLimits__ParticipantLoginPerMinute'
          value: '100'
        }
        {
          name: 'Authentication__RateLimits__SharedLoginPerMinute'
          value: '100'
        }
        // Authentication
        {
          name: 'Authentication__FrontendBaseUrl'
          value: frontendUrl
        }
        // Participant links for an exercise with its own site address (#938). Kept here, not set by hand only, because a
        // deployment replaces the whole app-settings list. Changing it restarts the app.
        {
          name: 'Authentication__ExerciseSites'
          value: exerciseSites
        }
        {
          name: 'Cors__AppOwned'
          value: appOwnsCors ? 'true' : 'false'
        }
        {
          name: 'ExerciseAddresses__BaseDomain'
          value: exerciseBaseDomain
        }
        // Exercise lifecycle (#941): exercises whose End is turned off. Kept here, not set by hand only, because a
        // deployment replaces the whole app-settings list. Changing it restarts the app.
        {
          name: 'Lifecycle__EndLockedExerciseIds'
          value: endLockedExerciseIds
        }
        // Cadence connection (#529). Kept here, not set by hand only, because a deployment replaces the whole
        // app-settings list. Changing it restarts the app.
        {
          name: 'CadenceLink__Enabled'
          value: cadenceLinkEnabled ? 'true' : 'false'
        }
        {
          name: 'CadenceSignOn__Enabled'
          value: cadenceSignOnEnabled ? 'true' : 'false'
        }
        {
          name: 'CadenceSignOn__PublicKeys__0'
          value: cadenceSignOnPublicKey
        }
        {
          name: 'CadenceSignOn__PublicKeys__1'
          value: cadenceSignOnSecondPublicKey
        }
        // Signing in with a work account. On when there is a registration for it.
        {
          name: 'Sso__Enabled'
          value: empty(ssoMicrosoftClientId) ? 'false' : 'true'
        }
        {
          name: 'Sso__CallbackUrl'
          value: 'https://${webAppName}.azurewebsites.net/api/auth/sso/callback'
        }
        {
          name: 'Sso__Providers__microsoft__ClientId'
          value: ssoMicrosoftClientId
        }
        {
          name: 'Sso__Providers__microsoft__ClientSecret'
          value: ssoMicrosoftClientSecret
        }
        {
          name: 'Sso__Providers__microsoft__Trusted'
          value: ssoMicrosoftTrusted
        }
        {
          name: 'Authentication__Jwt__AccessTokenMinutes'
          value: string(jwtAccessTokenMinutes)
        }
        {
          name: 'Authentication__Jwt__RefreshTokenHours'
          value: string(jwtRefreshTokenHours)
        }
        {
          name: 'Authentication__Jwt__RememberMeDays'
          value: string(jwtRememberMeDays)
        }
        // NOTE: the backend does NOT use Serilog — logging is the ASP.NET Core ILogger
        // pipeline with the Application Insights logger provider (AddApplicationInsightsTelemetry
        // in Program.cs), whose captured level is set to Information via appsettings.json
        // (Logging:ApplicationInsights:LogLevel). The former Serilog__WriteTo__* settings here
        // were dead config (no Serilog package / UseSerilog) and have been removed.
        // JWT Secret Key (set via --parameters, not stored in repo)
        {
          name: 'Authentication__Jwt__SecretKey'
          value: jwtSecretKey
        }
        // Bootstrap secret for the one-time UAT seed endpoint (Authentication:Bootstrap:Secret, story
        // login/05-06). Empty by default -> the endpoint is disabled entirely (fail closed). Set via
        // --parameters from the BOOTSTRAP_SECRET GitHub secret, never stored in repo — mirrors jwtSecretKey.
        {
          name: 'Authentication__Bootstrap__Secret'
          value: bootstrapSecret
        }
        // Cookie config for cross-origin SPA
        {
          name: 'Authentication__Cookie__SameSite'
          value: 'None'
        }
        // NOTE: the Phase-1 staff allowlist (Authentication:StaffIdentity:Accounts) is appended after this
        // fixed array via concat(..., staffAccountSettings) — see the staffAccountSettings var above. It's a
        // variable-length array expanded from STAFF_IDENTITY_ACCOUNTS_JSON, so it can't be an inline literal.
        // The E8 Generation:* block (generationSettings) is appended the same way.
      ], staffAccountSettings, generationSettings)
    }
  }
  tags: tags
}

output name string = webApp.name
output defaultHostname string = webApp.properties.defaultHostName

// Object (principal) id of the App Service's system-assigned identity. main.bicep passes this to
// modules/ai.bicep as backendPrincipalId so the role assignment (Cognitive Services OpenAI User) targets
// the app itself — closing the keyless-auth gap that previously forced the measured spike to run as a
// developer az login (engine-runtime/05; infrastructure/README.md follow-up). main.bicep passes the same
// id to modules/storage.bicep for the Storage Blob Data Contributor grant (demo-polish/01) and to
// modules/communication-sender-role.bicep for the email-sending grant (easy-login/13).
output principalId string = webApp.identity.principalId
