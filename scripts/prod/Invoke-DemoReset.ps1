#Requires -Version 7.0
<#
.SYNOPSIS
    The demo reset, on PRODUCTION. Runs scripts/uat/Invoke-DemoReset.ps1 with production's addresses.

.DESCRIPTION
    Every other option goes straight through, e.g. -WhatIf, -ReloadFiredRunSheet, -AllowLiveProvider. Read that script's
    help before running this: it archives posts (and the rest Clear-DemoContent.ps1 archives: news, weather, direct
    messages, evaluator notes) and restarts the demo exercise.

    -ExerciseId is required, so that this can only ever touch the exercise you name.
    -Subscription is required too, and Shared SandBox is refused: that is UAT's, and the UAT script falls back to it.

.EXAMPLE
    pwsh scripts/prod/Invoke-DemoReset.ps1 -Subscription <production subscription id> -ExerciseId <guid> -WhatIf
#>
# Not [Parameter()]: that would make this an advanced script, which refuses the options it passes through in @args.
param([string] $ExerciseId, [string] $Subscription)

if (-not ($ExerciseId -as [guid])) { throw '-ExerciseId is required: the id of the production demo exercise. Nothing was changed.' }

if (-not ($Subscription -as [guid])) { throw '-Subscription is required: the id of the production subscription. Nothing was changed.' }
if ([guid] $Subscription -eq '2a127d53-c9bf-471a-8196-3155eae6cb1b') { throw 'That is Shared SandBox, the UAT subscription. Give the production one. Nothing was changed.' }

$production = @{
    Subscription  = $Subscription
    ApiHost       = 'app-pulse-api-prod-dynamis.azurewebsites.net'
    SiteUrl       = 'https://pulse.cobrasoftware.com'
    ResourceGroup = 'rg-pulse-prod-centralus'
    WebAppName    = 'app-pulse-api-prod-dynamis'
    SqlServer     = 'sql-pulse-prod-dynamis.database.windows.net'
    Database      = 'sqldb-pulse-prod'
}
& "$PSScriptRoot/../uat/Invoke-DemoReset.ps1" @production -ExerciseId $ExerciseId @args
exit $LASTEXITCODE
