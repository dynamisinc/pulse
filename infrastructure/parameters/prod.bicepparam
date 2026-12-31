using '../main.bicep'

// ============================================================================
// Production Environment Parameters
// Resource Group: rg-pulse-prod-centralus
// ============================================================================
// First launch, in order: docs/PRODUCTION-LAUNCH.md. Secrets come from the GitHub environment "production".
// Production starts the way UAT runs today: one exercise, stored under the API's own host name.
// ============================================================================

param environment = 'prod'
param location = 'centralus'

// sql-pulse-prod, stpulseprod and aif-pulse-prod belong to other Azure customers (checked 2026-12-25).
param globalNameSuffix = '-dynamis'

// --- What gets deployed ---------------------------------------------------------
param deployMonitoring = true
param deployStorage = true
param deployDatabase = true
param deployBackend = true
param deployCommunication = true
param deploySignalR = false // the hub runs inside the API, as on UAT
param deployAi = true // creates the endpoint only; see generationProviderLive
param deployAiStandardModel = false // gpt-5.4: the engine does not use it, and the subscription has no quota for it
// Stay on the model versions the sign-off was tested with. gpt-5.4-mini 2026-03-17 retires on 2027-09-21.
param aiModelVersionUpgradeOption = 'NoAutoUpgrade'

// --- Size -----------------------------------------------------------------------
// P1v3 passed the 60-user test of 29 December at 11% CPU (docs/demo/LOAD-TEST-REPORT.md section 7). It needs App
// Service quota in the production subscription, which starts without any (docs/PRODUCTION-LAUNCH.md step 1). One instance only: the engine keeps its state in memory.
param appServicePlanSkuName = 'P1v3'
param appServicePlanSkuTier = 'PremiumV3'
// S3, fixed size: it never pauses and costs about a third less than serverless that never pauses. It has about 1 vCore. With 60 to
// 100 users the database peaked at 14% of 2 vCores, and with 200 at 26% (docs/demo/LOAD-TEST-REPORT.md).
param sqlDtus = 100
param sqlBackupStorageRedundancy = 'Geo'

// --- AI generation: live, signed for production ------------------------------------
// PROVIDER-GOVERNANCE.md amendment 3, signed by Tom Bull on 2026-12-30: a controller approves every draft. The first three go
// together. To turn live AI off, set generationProviderLive to false and deploy. The last two stay false: amendment 3 does not
// cover them.
param generationProviderLive = true
param generationTenantBounded = true
param generationNoTrainingAttested = true
param generationAmbientAutonomyAuthorized = false
param generationTimeoutAutoSendAuthorized = false
// Goes with generationProviderLive. The deployment fails without the PULSE_ALERT_OWNER_EMAIL secret.
param deployProviderAlerts = true
param alertOwnerEmail = readEnvironmentVariable('PULSE_ALERT_OWNER_EMAIL', '')

// --- Addresses --------------------------------------------------------------------
param repositoryUrl = 'https://github.com/dynamisinc/pulse'
param hostingModel = 'webapi'
param frontendUrl = 'https://pulse.cobrasoftware.com'
// Bound since 2026-12-29. In a new environment leave this empty for the first deployment: the site must exist before DNS can
// point at it, and a bind without DNS fails the whole deployment.
param staticWebAppCustomDomain = 'pulse.cobrasoftware.com'
// Each exercise has its own site address (docs/PRODUCTION-LAUNCH.md step 5), so the API itself decides which sites may call it.
param appOwnsCors = true
param additionalSiteOrigins = [
  'https://rehearsal.pulse.cobrasoftware.com'
  'https://rehearsal2.pulse.cobrasoftware.com'
]
param staticWebAppSku = 'Standard' // three site addresses; Free allows two

// --- Exercises --------------------------------------------------------------------
// The demo exercise, so a stray End cannot close it (#941). Changing this restarts the API.
param endLockedExerciseIds = '93de0105-d41e-45d5-be1a-027bab195e21'
// Each rehearsal's join links must open its own address: '<exercise id>=https://rehearsal.pulse.cobrasoftware.com', separated by
// commas. Exercises that are not listed use frontendUrl. Changing this restarts the API.
param exerciseSites = 'c9e94ed6-b745-4225-9588-b650db27ef0c=https://rehearsal.pulse.cobrasoftware.com,ba0d125d-e80a-4885-9ed1-bce4e3e5bfec=https://rehearsal2.pulse.cobrasoftware.com'
// #529: production Cadence sends its social media injects here.
param cadenceLinkEnabled = true
// #529: Open in Pulse, from Cadence. On when the GitHub environment has a CADENCE_SIGN_ON_PUBLIC_KEY variable, which
// scripts/open-in-pulse.sh makes, together with the private half in the Cadence repository. See docs/OPERATE.md.
param cadenceSignOnEnabled = !empty(readEnvironmentVariable('CADENCE_SIGN_ON_PUBLIC_KEY', ''))
param cadenceSignOnPublicKey = readEnvironmentVariable('CADENCE_SIGN_ON_PUBLIC_KEY', '')

// Signing in with a work account. Off until the GitHub environment has these three secrets. See docs/OPERATE.md.
param ssoMicrosoftClientId = readEnvironmentVariable('SSO_MICROSOFT_CLIENT_ID', '')
param ssoMicrosoftClientSecret = readEnvironmentVariable('SSO_MICROSOFT_CLIENT_SECRET', '')
param ssoMicrosoftTrusted = readEnvironmentVariable('SSO_MICROSOFT_TRUSTED', '')

// --- SQL --------------------------------------------------------------------------
param sqlAdminLogin = 'sqladmin'
param sqlAdminPassword = readEnvironmentVariable('SQL_ADMIN_PASSWORD', '')
// The person who can open the database with their own Azure sign-in, which the demo reset does. The account must be in the
// production subscription's tenant, which is not UAT's, so UAT's values do not work here.
param sqlEntraAdminLogin = readEnvironmentVariable('SQL_ENTRA_ADMIN_LOGIN', '')
param sqlEntraAdminObjectId = readEnvironmentVariable('SQL_ENTRA_ADMIN_OBJECT_ID', '')

// --- Secrets ----------------------------------------------------------------------
param jwtSecretKey = readEnvironmentVariable('JWT_SECRET_KEY', '')
// The setup routes and the demo reset need this secret. Delete it from the GitHub environment and redeploy to turn those
// routes off (#911).
param bootstrapSecret = readEnvironmentVariable('BOOTSTRAP_SECRET', '')
param staffIdentityAccountsJson = readEnvironmentVariable('STAFF_IDENTITY_ACCOUNTS_JSON', '')

// Group join link (easy-login 15), approved by Tom on 2026-12-26 for the 12 Jan demo. Staff still have to create a link.
// Changing this restarts the API: deploy it at a quiet time.
param groupLinkEnabled = true

// #679: an address for every exercise, <name>.pulse.cobrasoftware.com. Off: UAT first, then the owner's separate yes for production.
// The stages and their steps: docs/features/exercise-isolation/EXERCISE-SITES-RUNBOOK.md.
param exerciseBaseDomain = 'pulse.cobrasoftware.com'
param exerciseSitesStage = 'off'
