#Requires -Version 7.4

<#
.SYNOPSIS
    One step of the unattended 60-user load test (#1022). Run by .github/workflows/load-test-uat.yml.

.DESCRIPTION
    Does what docs/demo/LOAD-TEST-60-PLAN.md asks a person to do, with the same scripts and the same load tool. The
    size (60 users), the server (UAT) and the demo exercise id are fixed here on purpose.

      Check          read-only: server size and count, health, the demo exercise, DNS, live AI, the staff logins, and the
                     minute of the 5-minute CPU rise. Changes nothing, sends no load
      AddAddress     host name + free managed certificate on the App Service
      Setup          New-LoadTestExercise.ps1 (once more with -Resume if it stops before the roster)
      DryRun         the load tool's own checks, no load
      Run            waits for the start moment, then runs the load (about 62 minutes)
      Teardown       Remove-LoadTestExercise.ps1. Nothing to do when no exercise was made
      RemoveAddress  takes the certificate and host name off again, unless a load-test exercise is still live on it
      Results        Get-LoadTestMetrics.ps1 and Test-LoadTestResult.ps1

    SECRETS. Needs an az login with Contributor on the UAT resource group. The two staff secrets and the bootstrap secret
    are read from the App Service's own settings, like Copy-StaffSecret.ps1 does, only in the steps that use them. They are
    masked in the log, live in this process only, and are never written to a file or handed to another step.
    The repository's logs and artifacts are PUBLIC: never print or upload the join-URL file.

.EXAMPLE
    pwsh scripts/uat/Invoke-LoadTestAutomation.ps1 -Step Check
#>
[CmdletBinding()]
param(
    # Checked in the run (not Mandatory), so the Pester tests can dot-source the script.
    [string] $Step,
    [string] $ExerciseHost = 'pulse-loadtest3-api.cobrasoftware.com',
    # The real minute (0 to 4) of the CPU rise. Below 0: work it out from the last three hours.
    [ValidateRange(-1, 4)] [int] $Rise = -1
)

$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/Common.ps1"
. "$PSScriptRoot/LoadTest.Common.ps1"

$script:Subscription = '2a127d53-c9bf-471a-8196-3155eae6cb1b'
$script:ResourceGroup = 'rg-pulse-uat-centralus'
$script:WebApp = 'app-pulse-api-uat-dynamis'
$script:Plan = 'asp-pulse-uat'
$script:DemoHost = 'app-pulse-api-uat-dynamis.azurewebsites.net'
$script:DemoExerciseId = 'a72df119-81f2-48e3-acf6-c5d07a7682eb'
$script:WebProvider = "/subscriptions/$($script:Subscription)/resourceGroups/$($script:ResourceGroup)/providers/Microsoft.Web"
$script:ArmVersion = '2023-12-01'
$script:ToolProject = 'tools/Pulse.LoadTest'
$script:DefaultRise = 3
# The burst starts 3 minutes into the run; 210 s before the rise minute puts it 30 s ahead of the rise.
$script:LeadSeconds = 210

function Assert-LoadTestHost {
    <# Every step that changes Azure goes through this: only a numbered load-test address is ever added or removed. #>
    param([AllowEmptyString()] [string] $HostName)
    if ($HostName -cnotmatch '\Apulse-loadtest\d{1,3}-api\.cobrasoftware\.com\z') { throw "'$HostName' is not a load-test address (pulse-loadtest<number>-api.cobrasoftware.com). Nothing was changed." }
}

function Get-StartDelay {
    <# Seconds to wait so that each burst covers the CPU rise (the plan's formula). #>
    param([Parameter(Mandatory)] [ValidateRange(0, 4)] [int] $Rise, [Parameter(Mandatory)] [datetime] $Now)
    return ((($Rise * 60 - $script:LeadSeconds) - (($Now.Minute % 5) * 60 + $Now.Second)) % 300 + 300) % 300
}

function Find-CpuRise {
    <#
    .SYNOPSIS
        The real minute (0 to 4) of the CPU rise from 1-minute points @{ At; Cpu }, or $null when no minute stands out.
        Azure's label runs one minute late. Medians, so that one busy moment doesn't decide it.
    #>
    param([AllowEmptyCollection()] [object[]] $Points = @())
    $medians = foreach ($slot in 0..4) {
        $values = @($Points | Where-Object { $_.At.Minute % 5 -eq $slot } | ForEach-Object { [double] $_.Cpu } | Sort-Object)
        if ($values.Count -lt 6) { return $null }
        [pscustomobject]@{ Slot = $slot; Median = $values[[Math]::Floor($values.Count / 2)] }
    }
    $ranked = @($medians | Sort-Object Median -Descending)
    if ($ranked[0].Median -lt 1.5 * $ranked[1].Median) { return $null }
    return ($ranked[0].Slot + 4) % 5
}

function Invoke-Arm {
    <# One Azure Resource Manager call. Returns the parsed answer, or $null for an empty one. -AllowMissing: $null for a 404. #>
    param([Parameter(Mandatory)] [string] $Method, [Parameter(Mandatory)] [string] $Path, [System.Collections.IDictionary] $Body, [switch] $AllowMissing)
    $arguments = @('rest', '--method', $Method, '--url', "https://management.azure.com$($Path)?api-version=$($script:ArmVersion)")
    $file = $null
    try {
        if ($Body) {
            $file = Join-Path ([IO.Path]::GetTempPath()) "loadtest-arm-$([guid]::NewGuid().ToString('N')).json"
            $Body | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $file -Encoding utf8
            $arguments += '--body', "@$file"
        }
        $json = Invoke-Az @arguments
    }
    catch {
        if ($AllowMissing -and $_.Exception.Message -match 'Not ?Found|\b404\b') { return $null }
        throw
    }
    finally { if ($file) { Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue } }
    if ([string]::IsNullOrWhiteSpace($json)) { return $null }
    return $json | ConvertFrom-Json -AsHashtable
}

function Get-AppSetting {
    <# One app setting's value by exact name, or $null. The value may be a secret: never print it. #>
    param([Parameter(Mandatory)] [ValidatePattern('^[A-Za-z0-9_]+$')] [string] $Name)
    $json = Invoke-Az webapp config appsettings list --subscription $script:Subscription --resource-group $script:ResourceGroup --name $script:WebApp --query "[?name == '$Name'] | [0].value" -o json
    if ([string]::IsNullOrWhiteSpace($json)) { return $null }
    return [string] ($json | ConvertFrom-Json)
}

function Hide-Secret {
    <# Tells GitHub to replace the value with *** in the log. Does nothing anywhere else, where it would print the value. #>
    param([Parameter(Mandatory)] [string] $Value)
    if ($env:GITHUB_ACTIONS -eq 'true') { Write-Host "::add-mask::$Value" }
}

function Import-RunSecrets {
    <# Puts the secrets the UAT scripts look for in this process's environment. Prints none of them. #>
    param([switch] $Bootstrap)
    $names = Invoke-Az webapp config appsettings list --subscription $script:Subscription --resource-group $script:ResourceGroup --name $script:WebApp `
        --query "[?starts_with(name, 'Authentication__StaffIdentity__Accounts__') && ends_with(name, '__Username')].{name: name, value: value}" -o json
    $accounts = @($names | ConvertFrom-Json)
    $wanted = [ordered]@{}
    foreach ($login in @(@('controller1', 'PULSE_STAFF_SECRET'), @('planner1', 'PULSE_PLANNER_SECRET'))) {
        $entry = $accounts | Where-Object { $_.value -ieq $login[0] } | Select-Object -First 1
        if (-not $entry) { throw "No staff login '$($login[0])' is configured on $($script:WebApp)." }
        $wanted[$login[1]] = $entry.name -replace '__Username$', '__Secret'
    }
    if ($Bootstrap) { $wanted['PULSE_BOOTSTRAP_SECRET'] = 'Authentication__Bootstrap__Secret' }
    foreach ($variable in $wanted.Keys) {
        $value = Get-AppSetting -Name $wanted[$variable]
        if ([string]::IsNullOrWhiteSpace($value)) { throw "$($wanted[$variable]) is empty on $($script:WebApp)." }
        if ($value.StartsWith('@Microsoft.KeyVault', [StringComparison]::OrdinalIgnoreCase)) { throw "$($wanted[$variable]) is a Key Vault reference, which this script can't read." }
        Hide-Secret $value
        [Environment]::SetEnvironmentVariable($variable, $value)
        $value = $null
    }
}

function Clear-RunSecrets { foreach ($name in 'PULSE_STAFF_SECRET', 'PULSE_PLANNER_SECRET', 'PULSE_BOOTSTRAP_SECRET') { [Environment]::SetEnvironmentVariable($name, $null) } }

function Get-JoinFile {
    <# The newest join-URL file of this checkout, or $null. #>
    Get-ChildItem (Join-Path $PSScriptRoot 'out') -Filter $script:LoadTestJoinFilePattern -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1 -ExpandProperty FullName
}

function Get-RunFolder { Get-ChildItem 'loadtest-results' -Filter 'run-*' -Directory -ErrorAction SilentlyContinue | Sort-Object Name | Select-Object -Last 1 -ExpandProperty FullName }

function Write-Report {
    <# A line on the run's summary page (public), and in the log. #>
    param([Parameter(Mandatory)] [AllowEmptyString()] [string] $Text)
    Write-Host $Text
    if ($env:GITHUB_STEP_SUMMARY) { Add-Content -LiteralPath $env:GITHUB_STEP_SUMMARY -Value $Text -Encoding utf8 }
}

function Resolve-Rise {
    param([int] $Rise)
    if ($Rise -ge 0) { return $Rise }
    $found = $null
    try {
        $now = [DateTime]::UtcNow
        $json = Invoke-Az monitor metrics list --resource "$($script:WebProvider)/serverfarms/$($script:Plan)" --metrics CpuPercentage --interval PT1M --aggregation Average `
            --start-time $now.AddHours(-3).ToString('yyyy-MM-ddTHH:mm:ssZ') --end-time $now.ToString('yyyy-MM-ddTHH:mm:ssZ') -o json
        $points = foreach ($point in @(($json | ConvertFrom-Json -AsHashtable)['value'][0]['timeseries'][0]['data'])) {
            if ($null -ne $point['average']) { [pscustomobject]@{ At = ([datetime] $point['timeStamp']).ToUniversalTime(); Cpu = $point['average'] } }
        }
        $found = Find-CpuRise -Points @($points)
    }
    catch { Write-LoadLine WARN "Could not read the server's CPU history: $($_.Exception.Message)" }
    if ($null -eq $found) {
        Write-LoadLine WARN "No minute of the server's CPU stands out, so the start uses minute $($script:DefaultRise), as measured on 24 December."
        return $script:DefaultRise
    }
    Write-LoadLine PASS "The CPU rise is in minute $found of each 5-minute block."
    return $found
}

function Invoke-Check {
    param([string] $HostName, [int] $Rise)
    $script:CheckFailures = 0
    $check = {
        param([bool] $Ok, [string] $Good, [string] $Bad)
        if ($Ok) { Write-LoadLine PASS $Good } else { Write-LoadLine FAIL $Bad; $script:CheckFailures++ }
    }

    $size = Invoke-Az appservice plan show --subscription $script:Subscription --resource-group $script:ResourceGroup --name $script:Plan --query '{name: sku.name, count: sku.capacity}' -o json | ConvertFrom-Json
    & $check ($size.name -eq 'P1v3' -and $size.count -eq 1) 'Server: P1v3, one instance.' "Server is $($size.name) with $($size.count) instance(s); the plan is P1v3 with one."

    $health = Invoke-PulseApi -BaseUrl "https://$($script:DemoHost)" -Method GET -Path '/health'
    & $check ($health.Status -eq 200) 'The API is healthy.' "GET /health answered $($health.Status)."
    $demo = Get-ExerciseContext -BaseUrl "https://$($script:DemoHost)"
    & $check ($demo.Id -eq $script:DemoExerciseId) 'The shared address names the demo exercise.' "The shared address names exercise '$($demo.Id)', not the demo exercise."

    $app = Invoke-Arm GET "$($script:WebProvider)/sites/$($script:WebApp)"
    $cname = ((dig +short CNAME $HostName) -join ' ').TrimEnd('.')
    $txt = (dig +short TXT "asuid.$HostName") -join ' '
    & $check ($cname -ieq $script:DemoHost) "DNS: $HostName points at the App Service." "DNS: $HostName points at '$cname', not $($script:DemoHost)."
    & $check ($txt.Trim('"') -ieq [string] $app['properties']['customDomainVerificationId']) 'DNS: the ownership record matches.' "DNS: the TXT record asuid.$HostName does not match the App Service."
    $binding = Invoke-Arm GET "$($script:WebProvider)/sites/$($script:WebApp)/hostNameBindings/$HostName" -AllowMissing
    Write-LoadLine INFO $(if ($binding) { "$HostName is already on the App Service." } else { "$HostName is not on the App Service yet." })
    if ($binding -and $binding['properties']['sslState'] -eq 'SniEnabled') {
        $used = Get-ExerciseContext -BaseUrl "https://$HostName"
        # Only a 404 says there is no exercise: any other answer without one is an error.
        & $check ($used.HttpStatus -eq 404) "$HostName is free." $(if ($used.Id) { "$HostName already belongs to exercise $($used.Id). A new run needs a new address." } else { "$HostName answered $($used.HttpStatus), so it is not known to be free." })
    }

    $provider = Get-AppSetting -Name 'Generation__Provider'
    & $check ($provider -in 'AzureOpenAI', 'ClaudeFoundry') "Live AI provider: $provider." "The AI provider is '$provider', which is not a live one."
    try { Import-RunSecrets -Bootstrap; & $check $true 'The staff logins and the setup secret can be read.' '' }
    catch { & $check $false '' $_.Exception.Message }
    finally { Clear-RunSecrets }

    $minute = Resolve-Rise -Rise $Rise
    if ($env:GITHUB_OUTPUT) { Add-Content -LiteralPath $env:GITHUB_OUTPUT -Value "rise=$minute" -Encoding utf8 }
    Write-Report $(if ($script:CheckFailures) { "**Checks: $($script:CheckFailures) failed.** Nothing was changed and no load was sent." } else { 'Checks: all passed.' })
    return [int] ($script:CheckFailures -gt 0)
}

function Add-LoadAddress {
    param([string] $HostName)
    Assert-LoadTestHost $HostName
    $site = "$($script:WebProvider)/sites/$($script:WebApp)"
    $bindingPath = "$site/hostNameBindings/$HostName"
    $certificatePath = "$($script:WebProvider)/certificates/$HostName"
    if (-not (Invoke-Arm GET $bindingPath -AllowMissing)) {
        Invoke-Arm PUT $bindingPath @{ properties = @{ siteName = $script:WebApp; hostNameType = 'Verified' } } | Out-Null
    }
    Write-LoadLine PASS "Host name $HostName added."

    $certificate = Invoke-Arm GET $certificatePath -AllowMissing
    if (-not $certificate) {
        $app = Invoke-Arm GET $site
        # Answers 202 and finishes on its own; the loop below waits for it.
        Invoke-Arm PUT $certificatePath @{ location = $app['location']; properties = @{ canonicalName = $HostName; serverFarmId = $app['properties']['serverFarmId'] } } | Out-Null
    }
    $deadline = [DateTime]::UtcNow.AddMinutes(20)
    while (-not ($certificate -and $certificate['properties']['thumbprint'])) {
        if ([DateTime]::UtcNow -gt $deadline) { throw "Azure did not issue the certificate for $HostName within 20 minutes." }
        Start-Sleep -Seconds 15
        $certificate = Invoke-Arm GET $certificatePath -AllowMissing
    }
    Write-LoadLine PASS 'Certificate issued.'
    # A PUT rather than `az webapp config ssl bind`, which crashes in some az versions (tools/Pulse.LoadTest/README.md).
    Invoke-Arm PUT $bindingPath @{ properties = @{ siteName = $script:WebApp; sslState = 'SniEnabled'; thumbprint = $certificate['properties']['thumbprint'] } } | Out-Null

    $deadline = [DateTime]::UtcNow.AddMinutes(15)
    $good = 0
    while ($good -lt 3) { # three in a row: the front ends pick the certificate up one by one
        if ([DateTime]::UtcNow -gt $deadline) { throw "https://$HostName/health did not answer within 15 minutes of adding the certificate." }
        $status = try { (Invoke-PulseApi -BaseUrl "https://$HostName" -Method GET -Path '/health').Status } catch { 0 }
        $good = if ($status -eq 200) { $good + 1 } else { 0 }
        Start-Sleep -Seconds 5
    }
    Write-LoadLine PASS "https://$HostName answers."
    return 0
}

function Remove-LoadAddress {
    param([string] $HostName)
    Assert-LoadTestHost $HostName
    $bindingPath = "$($script:WebProvider)/sites/$($script:WebApp)/hostNameBindings/$HostName"
    $certificatePath = "$($script:WebProvider)/certificates/$HostName"
    $binding = Invoke-Arm GET $bindingPath -AllowMissing
    if ($binding -and $binding['properties']['sslState'] -eq 'SniEnabled') {
        # Teardown needs the address, so it stays while the exercise is still running.
        $left = Get-ExerciseContext -BaseUrl "https://$HostName"
        $over = $left.HttpStatus -eq 404 -or ($left.Id -and $left.Lifecycle -in 'completed', 'archived')
        if (-not $over) { throw "$HostName is not known to be free (answer $($left.HttpStatus), exercise '$($left.Id)', '$($left.Lifecycle)'), so the address was kept. Run the workflow again with 'cleanup only'." }
        Invoke-Arm PUT $bindingPath @{ properties = @{ siteName = $script:WebApp; sslState = 'Disabled' } } | Out-Null
    }
    if (Invoke-Arm GET $certificatePath -AllowMissing) {
        foreach ($attempt in 1..6) { # the certificate counts as in use for a moment after it is unbound
            try { Invoke-Arm DELETE $certificatePath -AllowMissing | Out-Null; break }
            catch { if ($attempt -eq 6) { throw }; Start-Sleep -Seconds 20 }
        }
    }
    if ($binding) { Invoke-Arm DELETE $bindingPath -AllowMissing | Out-Null }
    $left = @(@($bindingPath, $certificatePath) | Where-Object { Invoke-Arm GET $_ -AllowMissing })
    if ($left) { throw "Still there: $($left -join ', ')" }
    Write-LoadLine PASS "The host name $HostName and its certificate are off the App Service."
    return 0
}

function Invoke-Setup {
    param([string] $HostName)
    Assert-LoadTestHost $HostName
    Import-RunSecrets -Bootstrap
    $setup = @{ ExerciseHost = $HostName; Participants = 65; BurstItems = 2; SeedEngine = $true }
    & "$PSScriptRoot/New-LoadTestExercise.ps1" @setup | Out-Host
    if ($LASTEXITCODE -eq 0) { return 0 }
    # An address can't be used for a second exercise, so try to finish the one just made. The script refuses to resume
    # once the roster has been started.
    Write-LoadLine WARN 'Setup stopped. Trying once more in a minute.'
    Start-Sleep -Seconds 60
    $made = Get-ExerciseContext -BaseUrl "https://$HostName"
    & "$PSScriptRoot/New-LoadTestExercise.ps1" @setup -Resume:([bool] $made.Id) | Out-Host
    return [int] $LASTEXITCODE
}

function Invoke-LoadTool {
    param([string] $HostName, [switch] $DryRun, [int] $Rise)
    Assert-LoadTestHost $HostName
    $links = Get-JoinFile
    if (-not $links) { throw 'No join-URL file: run the Setup step first.' }
    Import-RunSecrets
    [Environment]::SetEnvironmentVariable('PULSE_PLANNER_SECRET', $null) # the tool signs in as the controller only
    $arguments = @('run', '--no-build', '--project', $script:ToolProject, '-c', 'Release', '--', '--config', "$($script:ToolProject)/loadtest.60-users.json",
        '--api-host', $HostName, '--join-urls', $links, '--demo-exercise-id', $script:DemoExerciseId)
    if ($DryRun) { $arguments += '--dry-run' }
    else {
        $wait = Get-StartDelay -Rise (Resolve-Rise -Rise $Rise) -Now ([DateTime]::UtcNow)
        Write-Host "Starting at $([DateTime]::UtcNow.AddSeconds($wait).ToString('HH:mm:ss')) UTC."
        Start-Sleep -Seconds $wait
    }
    dotnet @arguments | Out-Host
    return [int] $LASTEXITCODE
}

function Invoke-Teardown {
    param([string] $HostName)
    Assert-LoadTestHost $HostName
    $binding = Invoke-Arm GET "$($script:WebProvider)/sites/$($script:WebApp)/hostNameBindings/$HostName" -AllowMissing
    if (-not $binding -or $binding['properties']['sslState'] -ne 'SniEnabled') { Write-LoadLine INFO "$HostName is not in use: nothing to tear down."; return 0 }
    $target = Get-ExerciseContext -BaseUrl "https://$HostName"
    if (-not $target.Id -and $target.HttpStatus -eq 404) { Write-LoadLine INFO 'No exercise on this address: nothing to tear down.'; return 0 }
    if ($target.Id -and -not $target.Name) {
        # Setup was cut off before it named the exercise for participants, and teardown refuses an unnamed one. -Resume checks
        # the internal name and that it isn't the demo exercise, then finishes the setup, so that teardown can end it.
        Write-LoadLine WARN 'Setup was cut off on this address. Finishing it first, so that it can be taken down.'
        Import-RunSecrets -Bootstrap
        & "$PSScriptRoot/New-LoadTestExercise.ps1" -ExerciseHost $HostName -Participants 1 -NpcCount 1 -NoisePoolSize 1 -BurstItems 0 -Resume | Out-Host
        Clear-RunSecrets
    }
    Import-RunSecrets
    & "$PSScriptRoot/Remove-LoadTestExercise.ps1" -ExerciseHost $HostName | Out-Host
    return [int] $LASTEXITCODE
}

function Invoke-Results {
    $folder = Get-RunFolder
    if (-not $folder -or -not (Test-Path -LiteralPath "$folder/summary.json")) { Write-Report '**No results: the load did not run.**'; return 1 }
    & "$PSScriptRoot/Get-LoadTestMetrics.ps1" -SummaryPath "$folder/summary.json" -OutFile "$folder/metrics.csv" | Out-Host
    $judge = @{ RunFolder = $folder }
    if (Test-Path -LiteralPath "$folder/metrics.csv") { $judge.MetricsPath = "$folder/metrics.csv" }
    $lines = @(& "$PSScriptRoot/Test-LoadTestResult.ps1" @judge 6>&1 | ForEach-Object { [string] $_ })
    $code = [int] $LASTEXITCODE
    Write-Report '```text'
    foreach ($line in $lines) { Write-Report $line }
    Write-Report '```'
    return $code
}

function Invoke-LoadTestAutomation {
    param([string] $Step, [string] $ExerciseHost, [int] $Rise)
    Assert-LoadTestHost $ExerciseHost
    try {
        switch ($Step) {
            'Check' { return Invoke-Check -HostName $ExerciseHost -Rise $Rise }
            'AddAddress' { return Add-LoadAddress -HostName $ExerciseHost }
            'Setup' { return Invoke-Setup -HostName $ExerciseHost }
            'DryRun' { return Invoke-LoadTool -HostName $ExerciseHost -DryRun }
            'Run' { return Invoke-LoadTool -HostName $ExerciseHost -Rise $Rise }
            'Teardown' { return Invoke-Teardown -HostName $ExerciseHost }
            'RemoveAddress' { return Remove-LoadAddress -HostName $ExerciseHost }
            'Results' { return Invoke-Results }
            default { throw "-Step '$Step' is not one of Check, AddAddress, Setup, DryRun, Run, Teardown, RemoveAddress, Results." }
        }
    }
    finally { Clear-RunSecrets }
}

# Dot-sourcing (the Pester tests) loads the functions above and stops here.
if ($MyInvocation.InvocationName -eq '.') { return }

try { exit ([int] (Invoke-LoadTestAutomation -Step $Step -ExerciseHost $ExerciseHost -Rise $Rise | Select-Object -Last 1)) }
catch { Write-LoadLine FAIL $_.Exception.Message; exit 1 }
