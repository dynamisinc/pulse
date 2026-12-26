#Requires -Version 7.0
<#
.SYNOPSIS
    The demo reset, on PRODUCTION. Runs scripts/uat/Invoke-DemoReset.ps1 with production's addresses.

.DESCRIPTION
    Every other option goes straight through, e.g. -WhatIf, -ReloadFiredRunSheet, -AllowLiveProvider. Read that script's
    help before running this: it archives posts and restarts the demo exercise.

    -ExerciseId is required, so that this can only ever touch the exercise you name.

.EXAMPLE
    pwsh scripts/prod/Invoke-DemoReset.ps1 -ExerciseId <guid> -WhatIf
#>
# Not [Parameter()]: that would make this an advanced script, which refuses the options it passes through in @args.
param([string] $ExerciseId)

if (-not ($ExerciseId -as [guid])) { throw '-ExerciseId is required: the id of the production demo exercise. Nothing was changed.' }

$production = @{
    ApiHost       = 'app-pulse-api-prod-dynamis.azurewebsites.net'
    SiteUrl       = 'https://pulse.cobrasoftware.com'
    ResourceGroup = 'rg-pulse-prod-centralus'
    WebAppName    = 'app-pulse-api-prod-dynamis'
    SqlServer     = 'sql-pulse-prod-dynamis.database.windows.net'
    Database      = 'sqldb-pulse-prod'
}
& "$PSScriptRoot/../uat/Invoke-DemoReset.ps1" @production -ExerciseId $ExerciseId @args
exit $LASTEXITCODE
