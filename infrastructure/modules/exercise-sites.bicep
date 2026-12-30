// ============================================================================
// A web address for every exercise: https://<name>.<domain>, with one DNS record and one certificate for all of them (#679).
//
// A Static Web App cannot answer a wildcard address, so a small second App Service on the plan the API already uses serves the
// same built site (src/Pulse.SiteHost). It is its own app so that publishing the site never restarts the API, which holds the
// live engine in memory.
//
// The certificate comes from Let's Encrypt. .github/workflows/exercise-site-certificate.yml renews it into the vault below, and
// App Service takes the new one from there by itself within 24 hours. Let's Encrypt asks for a DNS record each time, so the one
// name it looks at (_acme-challenge.<domain>) is handed to the Azure DNS zone below; the rest of the domain stays at the registrar.
//
// Two steps, because Azure refuses a host name or certificate that is not there yet:
//   prepare  the app, the vault, the DNS zone and the account that renews the certificate. Nothing is reachable by name.
//   serve    also the certificate and the wildcard host name. Needs the DNS records and a first certificate.
// Steps and checks: docs/features/exercise-isolation/EXERCISE-SITES-RUNBOOK.md
// ============================================================================

param location string

@description('The domain exercise addresses sit under, e.g. pulse-uat.cobrasoftware.com.')
param domain string

@description('Site app name; globally unique.')
param siteAppName string

@description('The plan the API runs on.')
param appServicePlanId string

@description('Key Vault name; globally unique, at most 24 characters.')
param keyVaultName string

@description('Account the renewal workflow signs in with.')
param certificateIdentityName string

@description('GitHub environment the renewal workflow runs in. Only main may use it (scripts/exercise-sites.sh sets that).')
param githubEnvironment string

@description('The repository as GitHub names it when it signs in: plain, and with ids. It uses one or the other, depending on the repository\'s settings.')
param githubRepositories array = [
  'dynamisinc/pulse'
  'dynamisinc@16882272/pulse@1297683758'
]

@description('Also bind the wildcard host name and its certificate. False until both the DNS records and the first certificate exist.')
param bindHostName bool = false

param tags object = {}

resource siteApp 'Microsoft.Web/sites@2023-12-01' = {
  name: siteAppName
  location: location
  kind: 'app,linux'
  properties: {
    serverFarmId: appServicePlanId
    reserved: true
    httpsOnly: true
    clientAffinityEnabled: false
    siteConfig: {
      linuxFxVersion: 'DOTNETCORE|10.0'
      appCommandLine: 'dotnet Pulse.SiteHost.dll'
      alwaysOn: true
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      http20Enabled: true
    }
  }
  tags: tags
}

// Publishing needs an Azure sign-in, never a password.
resource noPasswordPublishing 'Microsoft.Web/sites/basicPublishingCredentialsPolicies@2023-12-01' = {
  parent: siteApp
  name: 'scm'
  properties: {
    allow: false
  }
}

resource noPasswordFtp 'Microsoft.Web/sites/basicPublishingCredentialsPolicies@2023-12-01' = {
  parent: siteApp
  name: 'ftp'
  properties: {
    allow: false
  }
}

resource challengeZone 'Microsoft.Network/dnsZones@2018-05-01' = {
  name: '_acme-challenge.${domain}'
  location: 'global'
  tags: tags
}

resource keyVault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: keyVaultName
  location: location
  properties: {
    tenantId: subscription().tenantId
    sku: {
      family: 'A'
      name: 'standard'
    }
    enableRbacAuthorization: true
    enableSoftDelete: true
  }
  tags: tags
}

resource certificateIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: certificateIdentityName
  location: location
  tags: tags
}

// One at a time: Azure refuses two at once on the same identity.
@batchSize(1)
resource githubTrust 'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials@2023-01-31' = [
  for (repository, i) in githubRepositories: {
    parent: certificateIdentity
    name: 'github-${i}'
    properties: {
      issuer: 'https://token.actions.githubusercontent.com'
      subject: 'repo:${repository}:environment:${githubEnvironment}'
      audiences: ['api://AzureADTokenExchange']
    }
  }
]

// The renewal account can do two things: answer the DNS question, and store the certificate. It cannot touch either app.
var dnsZoneContributorRoleId = 'befefa01-2a29-4197-83a8-272ff33ce314'
var keyVaultCertificatesOfficerRoleId = 'a4417e6f-fecd-4de8-b567-7b0420556985'

resource dnsAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(challengeZone.id, certificateIdentity.id, dnsZoneContributorRoleId)
  scope: challengeZone
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', dnsZoneContributorRoleId)
    principalId: certificateIdentity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

resource vaultAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(keyVault.id, certificateIdentity.id, keyVaultCertificatesOfficerRoleId)
  scope: keyVault
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', keyVaultCertificatesOfficerRoleId)
    principalId: certificateIdentity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

// App Service reads the vault as its own Microsoft account, whose id differs per tenant and cannot be looked up here.
// scripts/exercise-sites.sh gives it the role Key Vault Certificate User.
resource certificate 'Microsoft.Web/certificates@2023-12-01' = if (bindHostName) {
  name: 'exercise-sites'
  location: location
  properties: {
    serverFarmId: appServicePlanId
    keyVaultId: keyVault.id
    keyVaultSecretName: 'exercise-sites'
  }
  tags: tags
}

resource wildcardHostName 'Microsoft.Web/sites/hostNameBindings@2023-12-01' = if (bindHostName) {
  parent: siteApp
  name: '*.${domain}'
  properties: {
    siteName: siteApp.name
    hostNameType: 'Verified'
    customHostNameDnsRecordType: 'CName'
    sslState: 'SniEnabled'
    #disable-next-line BCP318
    thumbprint: certificate.properties.thumbprint
  }
}

output siteAppName string = siteApp.name
output siteAppHostname string = siteApp.properties.defaultHostName
