#Requires -Version 7.0

<#
.SYNOPSIS
    Loads the weather sample storm (weather-source 15) into the demo exercise, timed for the demo. -WhatIf shows the
    timing and changes nothing.

.DESCRIPTION
    The storm is three weather products that POST /api/weather/seed-sample-timeline lays out (ExternalSource
    pulse-sample): a forecast at the START, a Severe Thunderstorm Watch two scenario hours later (it raises an advisory
    alert, and posts from the weather desk's account when the outlet has one) and the Warning that replaces it an hour
    after that (an emergency alert; the watch's alert gives way to it). The times are RELATIVE: counted from the start,
    which is -StartScenarioTime, or now on the scenario clock less what -WarningInMinutes needs, or now. After a demo
    reset the scenario clock runs with the wall clock, so a scenario time is also the time of day.

    A START IN THE PAST is how a demo of an hour or so shows the warning. Anything whose time has passed goes out at once
    (the server's scheduler publishes an overdue item on its next tick, within seconds), stamped with the scenario time
    of the load, never back-dated; the products still carry their script times (effective and expiry) and keep their
    scheduled time. A watch that goes out late still raises its alert. A warning whose hour (start +3 h to +4 h) has
    already passed would go out expired and raise nothing, so the server leaves it out (its note says so); this script
    refuses such a start, and one that leaves the warning less than ten minutes of its hour (its alert would barely
    show). So for the warning 20 minutes from now, use -WarningInMinutes 20: the start is 2 h 40
    min ago, the forecast and the watch go out at once (the watch's alert goes up now), and the warning goes out in 20
    minutes, replacing the watch's alert with its own.

    It signs in as a staff CONTROLLER (the route is controller-only) the way Invoke-DemoReset.ps1 does: the secret
    comes from PULSE_STAFF_SECRET or, through your az login, the App Service setting, and is never printed or logged.
    It signs out whatever happens. Before it loads anything it reads, as that controller:
      - the exercise (GET /api/staff/exercise-settings): its name and time zone;
      - the scenario clock (GET /api/clock). It REFUSES when the clock is not started, with the fix. A frozen clock
        is allowed: the scenario times are then known, the wall-clock times are not (they move while it is frozen);
      - the weather list (GET /api/content-items?channel=weather), for a storm already loaded: exactly the source
        pulse-sample and the three references scripted-storm/forecast, /watch and /warning.
    Then it prints the plan: the exercise, the scenario time now, and for each item its scenario time and the wall-clock
    time it publishes (or "at once"). With all three already loaded it says ALREADY LOADED, lists them and changes
    nothing (the server would keep their start anyway). A storm with a draft or retracted item (the reset's step 1, or
    the console, unscheduled it) is HELD: it would never go out, so nothing is changed, it exits 1 and says to reset.
    A draft an earlier load created but never scheduled is not held: the POST schedules it. Otherwise it sends the
    POST (not under -WhatIf) with the planned start (the minute it printed, when no start was given) and prints what
    the server laid out, with its notes. Two answers exit 1: the server created nothing while no storm is listed (one
    deleted in the console is still archived and counts as loaded), and the server laid the storm out from another
    start than the plan (an archived item holds an older one). A demo reset (Clear-DemoContent.ps1) frees both.

    WHERE IT RUNS. UAT by default. A host that looks like production (a "prod" label, as in
    app-pulse-api-prod-dynamis.azurewebsites.net) is refused unless -Production is given WITH -ExerciseId, and then
    the secret must not come from UAT's app (set PULSE_STAFF_SECRET, or give production's -Subscription,
    -ResourceGroup and -WebAppName). -ExerciseId, when given, must be the exercise bound to the host, or nothing is
    sent beyond that check.

    When to run it: after the last demo reset (the reset unschedules and archives a storm loaded before it) and before
    go-live. Then run Test-DemoReady.ps1 again: its check 18 lists the storm and when the watch and warning publish,
    and checks 14 and 15 let exactly the storm's items, alerts and post be. scripts/uat/README-seed.md, The sample
    storm, has the 12 Jan steps.

.PARAMETER StartScenarioTime
    The storm's start, an ISO-8601 instant WITH its offset, e.g. 2027-01-12T08:30:00-06:00 (America/Chicago in
    January). The forecast is at the start, the watch +2 h, the warning +3 h. In the past is fine (see above).

.PARAMETER WarningInMinutes
    Instead of -StartScenarioTime: the warning goes out this many scenario minutes from now (1 to 1440). The start is
    now (to the minute) plus that, less three hours.

.PARAMETER WhatIf
    Reads, signs in and out, prints the plan. Sends no POST and changes nothing.

.PARAMETER Production
    Allows a production host. Needs -ExerciseId.

.EXAMPLE
    pwsh scripts/uat/Add-SampleStorm.ps1 -WarningInMinutes 30 -WhatIf     # the plan: the warning 30 min from now
.EXAMPLE
    pwsh scripts/uat/Add-SampleStorm.ps1 -WarningInMinutes 30             # load it
.EXAMPLE
    pwsh scripts/uat/Add-SampleStorm.ps1 -StartScenarioTime 2027-01-12T08:30:00-06:00   # watch 10:30, warning 11:30 CST
#>
[CmdletBinding(DefaultParameterSetName = 'Now')]
param(
    [Parameter(ParameterSetName = 'Start', Mandatory)] [string] $StartScenarioTime,
    [Parameter(ParameterSetName = 'Warning', Mandatory)] [ValidateRange(1, 1440)] [int] $WarningInMinutes,
    [switch] $WhatIf,
    [string] $ExerciseId,
    [switch] $Production,
    # UAT defaults, the same as the other UAT scripts.
    [ValidateNotNullOrEmpty()] [string] $ApiHost = 'app-pulse-api-uat-dynamis.azurewebsites.net',
    [ValidateNotNullOrEmpty()] [string] $StaffUsername = 'controller1',
    [string] $Subscription = '2a127d53-c9bf-471a-8196-3155eae6cb1b',
    [string] $ResourceGroup = 'rg-pulse-uat-centralus',
    [string] $WebAppName = 'app-pulse-api-uat-dynamis'
)

$ErrorActionPreference = 'Stop'
$PSDefaultParameterValues = @{}
. "$PSScriptRoot/Common.ps1"

# The storm's exact identity (WeatherSampleScript.cs). Test-DemoReady.ps1 checks 14, 15 and 18 use the same.
$script:SampleStormSource = 'pulse-sample'
$script:SampleStormSteps = [ordered]@{ forecast = 'scripted-storm/forecast'; watch = 'scripted-storm/watch'; warning = 'scripted-storm/warning' }
# The script's offsets and the warning's validity (WeatherSampleScript.WatchAt, WarningAt, WarningValidity).
$script:StepOffsets = [ordered]@{ forecast = [TimeSpan]::Zero; watch = [TimeSpan]::FromHours(2); warning = [TimeSpan]::FromHours(3) }
$script:WarningValidity = [TimeSpan]::FromHours(1)
# A start whose warning has less than this left of its hour is refused: its emergency alert would barely show.
$script:WarningMargin = [TimeSpan]::FromMinutes(10)
$script:UatSubscription = '2a127d53-c9bf-471a-8196-3155eae6cb1b'
$script:UatWebAppName = 'app-pulse-api-uat-dynamis'

# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
# HTTP and the staff session (as Invoke-DemoReset.ps1; each UAT script is self-contained)
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════

function Get-PrintableText {
    param([AllowNull()] [object] $Value, [int] $Max = 0)
    $text = ([string] $Value) -replace '[\t\r\n]', ' ' -replace '[\p{Cc}\p{Cf}]', ''
    if ($Max -gt 1 -and $text.Length -gt $Max) { $text = $text.Substring(0, $Max - 1) + '…' }
    return $text
}

function Resolve-ApiHost {
    <# A bare host or an https URL, reduced to the bare host. http, a port, user info or odd characters are refused. #>
    param([AllowNull()] [AllowEmptyString()] [string] $ApiHost)
    $value = ([string] $ApiHost).Trim()
    $hint = "Use the API's host name, e.g. app-pulse-api-uat-dynamis.azurewebsites.net (an https:// URL is accepted too). Nothing was sent."
    if (-not $value) { throw "-ApiHost is empty. $hint" }
    if ($value -notmatch '^[A-Za-z][A-Za-z0-9+.-]*://') { $value = "https://$value" }
    $uri = $null
    if (-not [Uri]::TryCreate($value, [UriKind]::Absolute, [ref] $uri) -or $uri.Scheme -notin 'https', 'http' -or
        $uri.UserInfo -or $uri.HostNameType -notin 'Dns', 'IPv4' -or $uri.Host -notmatch '^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$') {
        throw "-ApiHost '$ApiHost' is not a host name or an http(s) URL. $hint"
    }
    if ($uri.Scheme -ne 'https') { throw "-ApiHost '$ApiHost' uses plain http: the UAT scripts use https only (the staff secret and the session token must not travel in the clear). Nothing was sent." }
    if ($value -match '^[A-Za-z][A-Za-z0-9+.-]*://[^/?#]*:\d*(?:[/?#]|$)') { throw "-ApiHost '$ApiHost' names a port: the UAT scripts use https on 443 only. Nothing was sent." }
    return [pscustomobject]@{ Host = $uri.Host.ToLowerInvariant(); BaseUrl = 'https://' + $uri.Host.ToLowerInvariant() }
}

function Assert-Target {
    <#
        The environment guard, before any request: a production-looking host needs -Production and -ExerciseId, and then
        a secret that does not come from UAT's app. -Production on any other host is refused too, so the switch always
        means what it says.
    #>
    param([string] $HostName, [switch] $Production, [string] $ExerciseId, [string] $Subscription, [string] $WebAppName)
    # Production is known by a "prod" label in the host name (app-pulse-api-prod-dynamis today). A production custom
    # domain without one would not be caught here; UAT's secret would still be refused there (401).
    $looksProduction = $HostName -match '(^|[.-])prod([.-]|$)'
    if ($looksProduction -and -not $Production) {
        throw "$HostName looks like PRODUCTION. This script loads into UAT unless told otherwise: to load into production on purpose, add -Production and -ExerciseId <the demo exercise's id>. Nothing was sent."
    }
    if ($Production -and -not $looksProduction) { throw "-Production was given, but $HostName does not look like production. Leave -Production out for UAT. Nothing was sent." }
    if ($Production) {
        if (-not ($ExerciseId -as [guid])) { throw '-Production needs -ExerciseId: the id of the production demo exercise, so that only that exercise can be touched. Nothing was sent.' }
        $fromUat = -not $env:PULSE_STAFF_SECRET -and (([guid] $Subscription) -eq [guid] $script:UatSubscription -or $WebAppName -ieq $script:UatWebAppName)
        if ($fromUat) { throw "-Production: the staff secret would be read from UAT's app ($WebAppName). Set PULSE_STAFF_SECRET, or give production's -Subscription, -ResourceGroup and -WebAppName. Nothing was sent." }
    }
}

function Clear-WebErrorRecord {
    param([AllowEmptyCollection()] [object[]] $Exceptions = @())
    foreach ($record in @($global:Error)) {
        if ($record -isnot [System.Management.Automation.ErrorRecord]) { continue }
        $fromRequest = $record.TargetObject -is [System.Net.Http.HttpRequestMessage]
        $listed = @($Exceptions | Where-Object { $null -ne $_ -and [object]::ReferenceEquals($_, $record.Exception) }).Count -gt 0
        if ($fromRequest -or $listed) { $global:Error.Remove($record) }
    }
}

function Invoke-PulseApi {
    <# One request to the API. Returns @{ Status; Json; Text }. Throws a readable error when no response arrives. #>
    param(
        [Parameter(Mandatory)] [string] $BaseUrl,
        [Parameter(Mandatory)] [ValidateSet('GET', 'POST')] [string] $Method,
        [Parameter(Mandatory)] [string] $Path,
        [string] $Token,
        [AllowNull()] [object] $Body,
        [int] $TimeoutSec = 90
    )
    $headers = @{ Accept = 'application/json' }
    if ($Token) { $headers['Authorization'] = "Bearer $Token" }
    $request = @{
        Uri = "$BaseUrl$Path"; Method = $Method; Headers = $headers; TimeoutSec = $TimeoutSec
        SkipHttpErrorCheck = $true; MaximumRedirection = 0; Debug = $false; Verbose = $false; ErrorAction = 'Stop'
    }
    if ($BaseUrl -like 'http://*') { $request['AllowUnencryptedAuthentication'] = $true }
    if ($null -ne $Body) {
        $request['Body'] = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $Body -Compress -Depth 5))
        $request['ContentType'] = 'application/json; charset=utf-8'
    }
    $bare = ($Path -split '\?', 2)[0]
    $response = $null
    try {
        try { $response = Invoke-WebRequest @request }
        catch {
            $redirected = "$($_.FullyQualifiedErrorId)" -like 'MaximumRedirect*'
            $reason = (Get-PrintableText $_.Exception.Message).TrimEnd('.')
            Clear-WebErrorRecord -Exceptions @($_.Exception)
            if ($redirected) { throw [System.Exception]::new("$Method $bare answered a redirect, which was not followed. Check -ApiHost ($BaseUrl).") }
            throw [System.Exception]::new("No answer from the API to $Method ${bare}: $reason. Check -ApiHost ($BaseUrl).")
        }
    }
    finally {
        if ($request['Body'] -is [byte[]]) { [Array]::Clear($request['Body'], 0, $request['Body'].Length) }
        $headers.Clear()
    }
    $status = [int] $response.StatusCode
    if ($status -ge 300 -and $status -lt 400) { throw [System.Exception]::new("$Method $bare answered a redirect ($status), which was not followed. Check -ApiHost ($BaseUrl).") }
    $content = $response.Content
    $text = if ($content -is [byte[]]) { [Text.Encoding]::UTF8.GetString($content) } else { [string] $content }
    $json = $null
    if ($text.Trim()) {
        try { $json = ConvertFrom-Json -InputObject $text -AsHashtable }
        catch { $json = $null }
    }
    return [pscustomobject]@{ Status = $status; Json = $json; Text = $text }
}

function Get-ExerciseId {
    <# The exercise bound to the API host (anonymous GET /api/exercise-context). #>
    param([Parameter(Mandatory)] [string] $BaseUrl)
    $response = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/exercise-context'
    $id = [guid]::Empty
    if ($response.Status -eq 200 -and $response.Json -is [System.Collections.IDictionary] -and [guid]::TryParse([string] $response.Json['exerciseId'], [ref] $id)) { return $id.ToString('D') }
    throw "GET /api/exercise-context answered $($response.Status): no exercise is bound to $BaseUrl, or the API is not healthy (Reset-DemoState.ps1 -CheckOnly)."
}

function Get-StaffSecret {
    <# PULSE_STAFF_SECRET, otherwise the App Service setting through the caller's az login. Never printed. #>
    param([Parameter(Mandatory)] [string] $StaffUsername, [string] $Subscription, [string] $ResourceGroup, [string] $WebAppName)
    if ($env:PULSE_STAFF_SECRET) { return $env:PULSE_STAFF_SECRET }
    $hint = "Set PULSE_STAFF_SECRET instead (Copy-StaffSecret.ps1 $StaffUsername copies the secret to the clipboard)."
    try {
        $json = Invoke-Az webapp config appsettings list --resource-group $ResourceGroup --name $WebAppName --subscription $Subscription `
            --query "[?starts_with(name, 'Authentication__StaffIdentity__Accounts__') && ends_with(name, '__Username')]" -o json
        $names = @($json | ConvertFrom-Json)
    }
    catch { throw "Could not read the staff logins from ${WebAppName}: $($_.Exception.Message) $hint" }
    $entry = $names | Where-Object { $_.value -ieq $StaffUsername } | Select-Object -First 1
    if (-not $entry) { throw "No staff login '$StaffUsername' is configured on $WebAppName. Use -StaffUsername, or $hint" }
    $index = [regex]::Match([string] $entry.name, '__Accounts__(\d+)__').Groups[1].Value
    try {
        $value = Invoke-Az webapp config appsettings list --resource-group $ResourceGroup --name $WebAppName --subscription $Subscription `
            --query "[?name == 'Authentication__StaffIdentity__Accounts__${index}__Secret'] | [0]" -o json
        $secret = [string] ($value | ConvertFrom-Json).value
    }
    catch { throw "Could not read the secret for '$StaffUsername' from ${WebAppName}: $($_.Exception.Message) $hint" }
    finally { $value = $null }
    if ([string]::IsNullOrEmpty($secret)) { throw "'$StaffUsername' has no secret configured on $WebAppName. $hint" }
    return $secret
}

function Connect-StaffSession {
    <# POST /api/auth/staff/login { username, secret, exerciseId }; returns the session token. #>
    param([Parameter(Mandatory)] [string] $BaseUrl, [Parameter(Mandatory)] [string] $StaffUsername, [Parameter(Mandatory)] [string] $Secret, [Parameter(Mandatory)] [string] $ExerciseId)
    $body = [ordered]@{ username = $StaffUsername; secret = $Secret; exerciseId = $ExerciseId }
    try { $response = Invoke-PulseApi -BaseUrl $BaseUrl -Method POST -Path '/api/auth/staff/login' -Body $body }
    finally { $body['secret'] = $null }
    if ($response.Status -eq 200 -and $response.Json -is [System.Collections.IDictionary] -and $response.Json['token']) {
        $token = [string] $response.Json['token']
        $response.Json.Clear()
        return $token
    }
    switch ($response.Status) {
        401 { throw "Sign-in was refused (401): '$StaffUsername' or its secret was rejected. Check -StaffUsername and PULSE_STAFF_SECRET (or the App Service setting)." }
        403 { throw "Sign-in was refused (403): '$StaffUsername' is not assigned to exercise $ExerciseId." }
        429 { throw 'Sign-in was refused (429): too many sign-in attempts (10 a minute). Wait a minute and run again.' }
        default { throw "Sign-in failed ($($response.Status))." }
    }
}

function Disconnect-StaffSession {
    <# POST /api/auth/logout. Never throws. #>
    param([Parameter(Mandatory)] [string] $BaseUrl, [AllowNull()] [AllowEmptyString()] [string] $Token)
    if (-not $Token) { return }
    try {
        $response = Invoke-PulseApi -BaseUrl $BaseUrl -Method POST -Path '/api/auth/logout' -Token $Token -TimeoutSec 30
        if ($response.Status -ge 200 -and $response.Status -lt 300) { Write-Host 'Signed out.' -ForegroundColor DarkGray }
        else { Write-Warning "Sign-out answered $($response.Status); the staff session will expire on its own." }
    }
    catch { Write-Warning "Sign-out failed ($($_.Exception.Message)); the staff session will expire on its own." }
}

# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
# The storm
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════

function ConvertTo-Instant {
    <# An ISO-8601 instant from the API (ConvertFrom-Json may already have made it a DateTime), or $null. #>
    param([AllowNull()] [object] $Value)
    if ($Value -is [DateTimeOffset]) { return $Value }
    if ($Value -is [datetime]) { return [DateTimeOffset] $Value }
    $parsed = [DateTimeOffset]::MinValue
    if ([DateTimeOffset]::TryParse([string] $Value, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal, [ref] $parsed)) { return $parsed }
    return $null
}

function Get-JsonList {
    <# The elements of a JSON array, one per pipeline item; nothing for an empty or missing one. #>
    param([AllowNull()] [object] $Value)
    if ($null -eq $Value) { return }
    if ($Value -is [System.Collections.IList]) { foreach ($element in $Value) { $element } }
    else { $Value }
}

function ConvertFrom-StartText {
    <# -StartScenarioTime: an ISO-8601 instant that names its offset (Z or ±hh:mm), as the server requires. #>
    param([string] $Text)
    $value = ([string] $Text).Trim()
    $parsed = [DateTimeOffset]::MinValue
    if ($value -notmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$' -or
        -not [DateTimeOffset]::TryParse($value, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref] $parsed)) {
        throw "-StartScenarioTime '$(Get-PrintableText $Text -Max 60)' is not an ISO-8601 instant with its offset, e.g. 2027-01-12T08:30:00-06:00 (America/Chicago in January). Nothing was sent."
    }
    return $parsed
}

function Get-ZoneInfo {
    <# The exercise's time zone, or UTC when it is unknown here. #>
    param([string] $Id)
    if ($Id) { try { return [TimeZoneInfo]::FindSystemTimeZoneById($Id) } catch { } }
    return [TimeZoneInfo]::Utc
}

function Format-Instant {
    <# "2027-01-12 10:30 America/Chicago (16:30 UTC)". #>
    param([DateTimeOffset] $At, [TimeZoneInfo] $Zone)
    $local = [TimeZoneInfo]::ConvertTime($At, $Zone)
    $utc = $At.UtcDateTime.ToString('HH:mm', [cultureinfo]::InvariantCulture)
    if ($Zone.Id -eq 'UTC') { return "$($local.ToString('yyyy-MM-dd HH:mm', [cultureinfo]::InvariantCulture)) UTC" }
    return "$($local.ToString('yyyy-MM-dd HH:mm', [cultureinfo]::InvariantCulture)) $($Zone.Id) ($utc UTC)"
}

function Format-Wait {
    param([TimeSpan] $Span)
    $minutes = [int] [math]::Round($Span.TotalMinutes)
    if ($minutes -lt 60) { return "$minutes min" }
    return '{0} h {1:00} min' -f [math]::Floor($minutes / 60), ($minutes % 60)
}

function Get-StormItems {
    <# The storm already in the exercise, by its exact identity: @{ step = item } (live items; the list hides archived ones). #>
    param([object[]] $Items)
    $found = [ordered]@{}
    foreach ($step in $script:SampleStormSteps.Keys) {
        $item = @($Items | Where-Object { $_ -is [System.Collections.IDictionary] -and [string] $_['channelId'] -ceq 'weather' -and [string] $_['externalSource'] -ceq $script:SampleStormSource -and [string] $_['externalRef'] -ceq $script:SampleStormSteps[$step] }) | Select-Object -First 1
        if ($item) { $found[$step] = $item }
    }
    return $found
}

function Get-StormPlan {
    <#
        What the server will lay out from -Start, read against the scenario clock: per step its scenario time, and when
        it publishes (at once when its time has passed). The wall-clock time is the server's now plus the scenario
        wait, when the clock runs. The caller has already refused a start whose warning hour has passed.
    #>
    param([DateTimeOffset] $Start, [DateTimeOffset] $ScenarioNow, [DateTimeOffset] $ServerNow, [bool] $Frozen, [TimeZoneInfo] $Zone)
    foreach ($step in $script:StepOffsets.Keys) {
        $at = $Start + $script:StepOffsets[$step]
        $due = $at -le $ScenarioNow
        $wall = if ($due -and $Frozen) { 'when the world is unfrozen (its time has passed; nothing publishes while the world is frozen)' }
            elseif ($due) { 'AT ONCE (its time has passed), stamped with the scenario time of the load' }
            elseif ($Frozen) { 'when the clock reaches it (the clock is FROZEN now, so the wall-clock time is not known)' }
            else { "$(Format-Instant ($ServerNow + ($at - $ScenarioNow)) $Zone), in $(Format-Wait ($at - $ScenarioNow))" }
        $effect = switch ($step) {
            'forecast' { 'updates the weather page''s forecast; no alert' }
            'watch' { 'raises an advisory alert (and the weather desk posts, when the outlet has its account)' }
            'warning' { 'raises an emergency alert, which replaces the watch''s' }
        }
        [pscustomobject]@{ Step = $step; At = $at; Due = $due; Line = "  $($step.PadRight(8)) scenario $(Format-Instant $at $Zone); publishes $wall. It $effect." }
    }
}

function Invoke-SampleStorm {
    <#
        Everything after the sign-in: read the exercise, the clock and the storm; print the plan; POST unless -WhatIf or
        already loaded. Returns the exit code. Throws (the caller signs out) on a refusal.
    #>
    param(
        [Parameter(Mandatory)] [string] $BaseUrl,
        [Parameter(Mandatory)] [string] $Token,
        [AllowNull()] [Nullable[DateTimeOffset]] $Start,
        [int] $WarningInMinutes = 0,
        [switch] $WhatIf
    )
    $settings = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/staff/exercise-settings' -Token $Token
    if ($settings.Status -ne 200 -or $settings.Json -isnot [System.Collections.IDictionary]) { throw "GET /api/staff/exercise-settings answered $($settings.Status): the exercise could not be read. Nothing was loaded." }
    $name = Get-PrintableText $settings.Json['name'] -Max 80
    $zone = Get-ZoneInfo ([string] $settings.Json['timeZone'])

    $clock = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/clock' -Token $Token
    if ($clock.Status -ne 200 -or $clock.Json -isnot [System.Collections.IDictionary]) { throw "GET /api/clock answered $($clock.Status): the scenario clock could not be read. Nothing was loaded." }
    $scenarioNow = ConvertTo-Instant $clock.Json['scenarioTime']
    $serverNow = ConvertTo-Instant $clock.Json['serverTime']
    if (-not $clock.Json['started'] -or -not $scenarioNow) {
        throw "REFUSED, nothing was loaded: the scenario clock of '$name' is not started, so the storm's times would mean nothing. Start it: run Invoke-DemoReset.ps1 (its step 1 restarts the clock), or from the console's pause pill choose Freeze world (confirm), then Pause engine and Change (Test-DemoReady.ps1 check 9 explains). On a STAGED exercise the clock starts at StartEx: load the storm after it. Then run this again."
    }
    if (-not $serverNow) { $serverNow = [DateTimeOffset]::UtcNow }
    $frozen = [bool] $clock.Json['frozen']

    Write-Host "Exercise:        $name ($($zone.Id))"
    Write-Host "Scenario time:   $(Format-Instant $scenarioNow $zone)$(if ($frozen) { '   FROZEN: the storm waits while the world is frozen' })"
    Write-Host "Wall clock:      $(Format-Instant $serverNow $zone)"

    $list = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/content-items?channel=weather&limit=200' -Token $Token
    if ($list.Status -ne 200) { throw "GET /api/content-items?channel=weather answered $($list.Status): the weather list could not be read, so a storm already loaded could not be seen. Nothing was loaded." }
    $existing = Get-StormItems @(Get-JsonList $list.Json)
    $writeExisting = {
        foreach ($step in $existing.Keys) {
            $item = $existing[$step]
            $status = Get-PrintableText $item['status'] -Max 20
            $at = if ($status -eq 'published') { ConvertTo-Instant $item['publishedScenarioTime'] } else { ConvertTo-Instant $item['scheduledScenarioTime'] }
            $when = if ($at) { "$(if ($status -eq 'published') { 'published at' } else { 'for' }) scenario $(Format-Instant $at $zone)$(if ($status -eq 'scheduled' -and -not $frozen) { ", wall clock $(Format-Instant ($serverNow + ($at - $scenarioNow)) $zone)" })" } else { '' }
            Write-Host "  $($step.PadRight(8)) $status $when"
        }
    }
    # A draft an earlier run created but never got to schedule (no scheduled time, still at version 1) is STRANDED: the
    # server schedules it when it runs again (Test-SampleStormStranded, Common.ps1), so this run completes it. Any other
    # draft (the reset's step 1 unscheduled it, or someone in the console) or a retracted item never goes out by itself
    # and the server does not schedule it again: that storm is HELD, and only a reset frees it.
    $stranded = @($existing.Keys | Where-Object { Test-SampleStormStranded $existing[$_] })
    $held = @($existing.Keys | Where-Object { [string] $existing[$_]['status'] -in 'draft', 'retracted' -and $_ -notin $stranded })
    # Items that carry a start the server keeps (scheduled or published ones have their scheduled time).
    $anchored = @($existing.Keys | Where-Object { $_ -notin $stranded })
    if ($held.Count) {
        Write-Host "HELD: the sample storm is here, but $($held -join ' and ') $(if ($held.Count -eq 1) { 'is' } else { 'are' }) not scheduled or published, so $(if ($held.Count -eq 1) { 'it' } else { 'they' }) would never go out. Nothing was changed. Run the demo reset (it archives and frees the storm), then this script again." -ForegroundColor Red
        & $writeExisting
        return 1
    }
    if ($existing.Count -eq 3 -and -not $stranded.Count) {
        Write-Host 'ALREADY LOADED: the sample storm is in this exercise, so nothing was changed. To load it again at another time, run the demo reset (it unschedules, archives and frees it), then this script.' -ForegroundColor Yellow
        & $writeExisting
        return 0
    }

    if ($WarningInMinutes -gt 0) {
        $minute = [DateTimeOffset]::new($scenarioNow.Ticks - ($scenarioNow.Ticks % [TimeSpan]::TicksPerMinute), $scenarioNow.Offset)
        $Start = $minute.AddMinutes($WarningInMinutes) - $script:StepOffsets['warning']
    }
    $planStart = if ($null -ne $Start) { [DateTimeOffset] $Start } else { [DateTimeOffset]::new($scenarioNow.Ticks - ($scenarioNow.Ticks % [TimeSpan]::TicksPerMinute), $scenarioNow.Offset) }
    if ($stranded.Count) {
        Write-Host "UNFINISHED: an earlier load created $($stranded -join ' and ') but never scheduled $(if ($stranded.Count -eq 1) { 'it' } else { 'them' }) (it stopped part way). Loading schedules $(if ($stranded.Count -eq 1) { 'it' } else { 'them' }), as the server does when it runs again$(if ($WhatIf) { ' (not under -WhatIf)' })." -ForegroundColor Yellow
    }
    if ($anchored.Count -gt 0) {
        Write-Host "PART LOADED: $($anchored -join ' and ') $(if ($anchored.Count -eq 1) { 'is' } else { 'are' }) here already, so the server keeps that storm's start and only adds or schedules what is missing; a start you give is not used. For a fresh storm, run the demo reset first." -ForegroundColor Yellow
        & $writeExisting
    }
    elseif (($planStart + $script:StepOffsets['warning'] + $script:WarningValidity - $script:WarningMargin) -lt $scenarioNow) {
        throw "REFUSED, nothing was loaded: with the start $(Format-Instant $planStart $zone) the warning's hour has passed or has under $([int] $script:WarningMargin.TotalMinutes) minutes left, so the server would leave it out (or its emergency alert would expire almost at once). Give a later start (the warning goes out three hours after it), or -WarningInMinutes."
    }
    if ($anchored.Count -eq 0) {
        Write-Host "Start:           $(Format-Instant $planStart $zone)$(if ($null -eq $Start) { ' (now on the scenario clock, to the minute)' })"
        Write-Host 'The storm:'
        foreach ($row in (Get-StormPlan -Start $planStart -ScenarioNow $scenarioNow -ServerNow $serverNow -Frozen $frozen -Zone $zone)) { Write-Host $row.Line }
    }
    if ($WhatIf) { Write-Host 'WhatIf: nothing was sent or changed.' -ForegroundColor Cyan; return 0 }

    # Sent in UTC (+00:00), the same instant whatever the offset it was given with. With no storm here the planned start
    # is always sent, so the server lays out exactly the plan printed (its own now could be a minute later).
    if ($anchored.Count -eq 0) { $Start = $planStart }
    $body = if ($null -ne $Start) { [ordered]@{ startScenarioTime = ([DateTimeOffset] $Start).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:sszzz", [cultureinfo]::InvariantCulture) } } else { [ordered]@{} }
    $answer = Invoke-PulseApi -BaseUrl $BaseUrl -Method POST -Path '/api/weather/seed-sample-timeline' -Token $Token -Body $body
    if ($answer.Status -ne 200 -or $answer.Json -isnot [System.Collections.IDictionary]) {
        $why = if ($answer.Json -is [System.Collections.IDictionary]) { Get-PrintableText ($answer.Json['detail'] ?? $answer.Json['title'] ?? $answer.Json['error']) -Max 300 } else { Get-PrintableText $answer.Text -Max 300 }
        $fix = switch ($answer.Status) {
            409 { ' The exercise needs an enabled weather outlet (the console: Outlets, Add defaults for Weather). Then run this again.' }
            403 { ' The route is for a controller of the exercise: use -StaffUsername with a controller login.' }
            default { '' }
        }
        throw "POST /api/weather/seed-sample-timeline answered $($answer.Status): $(([string] $why).TrimEnd('.')).$fix"
    }
    $created = [int] $answer.Json['createdCount']
    $serverStart = ConvertTo-Instant $answer.Json['startScenarioTime']
    Write-Host "Loaded: the server created $created item(s), from the start $(if ($serverStart) { Format-Instant $serverStart $zone } else { 'unknown' })." -ForegroundColor $(if ($created -gt 0) { 'Green' } else { 'Yellow' })
    foreach ($item in @(Get-JsonList $answer.Json['items'])) {
        if ($item -isnot [System.Collections.IDictionary]) { continue }
        $at = ConvertTo-Instant $item['scheduledScenarioTime']
        Write-Host "  $((Get-PrintableText $item['step'] -Max 20).PadRight(8)) $(Get-PrintableText $item['status'] -Max 20)$(if ($at) { " for scenario $(Format-Instant $at $zone)" })$(if ($item['created']) { ' (created)' })"
    }
    foreach ($note in @(Get-JsonList $answer.Json['notes'])) { Write-Host "  Note: $(Get-PrintableText $note -Max 400)" -ForegroundColor DarkYellow }
    # The list hides archived items, but the server takes the start from any storm item, archived or not (one deleted
    # in the console after the reset). Then the times are not the ones printed above.
    if ($anchored.Count -eq 0 -and ($created -gt 0 -or $stranded.Count -gt 0) -and $serverStart -and [math]::Abs(($serverStart - $planStart).TotalMinutes) -ge 1) {
        Write-Host "THE TIMES ARE NOT THE PLAN: the server laid the storm out from $(Format-Instant $serverStart $zone), not $(Format-Instant $planStart $zone). A storm item deleted in the console is still archived and holds that older start. Run the demo reset (it frees it), then this script again." -ForegroundColor Red
        return 1
    }
    # The server leaves an unfinished warning a draft when its time is not after the watch's or its hour has passed
    # (its note says so): then it will never go out, and loading again does not change that.
    $answered = @(Get-JsonList $answer.Json['items'] | Where-Object { $_ -is [System.Collections.IDictionary] })
    $stillDraft = @($stranded | Where-Object { $step = $_; @($answered | Where-Object { [string] $_['step'] -eq $step -and [string] $_['status'] -eq 'draft' }).Count })
    if ($stillDraft.Count) {
        Write-Host "NOT SCHEDULED: the server left $($stillDraft -join ' and ') a draft (its note above says why), so $(if ($stillDraft.Count -eq 1) { 'it' } else { 'they' }) would never go out, and loading again does not change that. Run the demo reset (it archives and frees the storm), then this script again." -ForegroundColor Red
        return 1
    }
    if ($created -eq 0 -and $existing.Count -eq 0) {
        Write-Host 'NOTHING WAS CREATED, and no storm is listed: one deleted in the console is still archived and counts as loaded. Run the demo reset (Clear-DemoContent.ps1 frees it), then this script again.' -ForegroundColor Red
        return 1
    }
    Write-Host 'NEXT: run Test-DemoReady.ps1 again (with the same -ApiHost). Its check 18 lists the storm and when the watch and warning publish; checks 14 and 15 let exactly the storm''s items, alerts and post be.' -ForegroundColor Yellow
    return 0
}

function Invoke-AddSampleStorm {
    <# The whole run: the guards, the exercise, the sign-in, the storm, the sign-out. Returns the exit code. #>
    param(
        [string] $StartScenarioTime, [int] $WarningInMinutes = 0, [switch] $WhatIf, [string] $ExerciseId, [switch] $Production,
        [string] $ApiHost, [string] $StaffUsername, [string] $Subscription, [string] $ResourceGroup, [string] $WebAppName
    )
    $exitCode = 1
    $token = $null
    $baseUrl = $null
    try {
        if ($StartScenarioTime -and $WarningInMinutes -gt 0) { throw 'Give -StartScenarioTime or -WarningInMinutes, not both. Nothing was sent.' }
        $start = if ($StartScenarioTime) { ConvertFrom-StartText $StartScenarioTime } else { $null }
        $target = Resolve-ApiHost $ApiHost
        Assert-Target -HostName $target.Host -Production:$Production -ExerciseId $ExerciseId -Subscription $Subscription -WebAppName $WebAppName
        $baseUrl = $target.BaseUrl
        Write-Host "Sample storm loader$(if ($WhatIf) { ' (WhatIf: nothing is changed)' }) — $baseUrl" -ForegroundColor Cyan
        $bound = Get-ExerciseId -BaseUrl $baseUrl
        if ($ExerciseId) {
            $wanted = [guid]::Empty
            if (-not [guid]::TryParse($ExerciseId, [ref] $wanted) -or $wanted.ToString('D') -ne $bound) {
                throw "-ExerciseId is $(Get-PrintableText $ExerciseId -Max 60), but $baseUrl is bound to exercise $bound. Nothing was changed. Pass the -ApiHost of the exercise you mean."
            }
        }
        $secret = Get-StaffSecret -StaffUsername $StaffUsername -Subscription $Subscription -ResourceGroup $ResourceGroup -WebAppName $WebAppName
        try { $token = Connect-StaffSession -BaseUrl $baseUrl -StaffUsername $StaffUsername -Secret $secret -ExerciseId $bound }
        finally { $secret = $null }
        $exitCode = Invoke-SampleStorm -BaseUrl $baseUrl -Token $token -Start $start -WarningInMinutes $WarningInMinutes -WhatIf:$WhatIf
    }
    catch {
        Write-Host (Get-PrintableText $_.Exception.Message) -ForegroundColor Red
        $exitCode = 1
    }
    finally {
        if ($token) { Disconnect-StaffSession -BaseUrl $baseUrl -Token $token; $token = $null }
    }
    return $exitCode
}

if ($MyInvocation.InvocationName -eq '.') { return }

exit (Invoke-AddSampleStorm -StartScenarioTime $StartScenarioTime -WarningInMinutes $WarningInMinutes -WhatIf:$WhatIf -ExerciseId $ExerciseId `
        -Production:$Production -ApiHost $ApiHost -StaffUsername $StaffUsername -Subscription $Subscription -ResourceGroup $ResourceGroup -WebAppName $WebAppName)
