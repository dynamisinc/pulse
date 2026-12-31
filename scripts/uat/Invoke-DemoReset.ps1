#Requires -Version 7.4

<#
.SYNOPSIS
    The one-shot demo reset: puts Pulse UAT back to the demo's opening state and checks it (story 26, #544).

.DESCRIPTION
    Runs, in order, and stops at the first failure, naming the step:

      1. The runtime reset: POST /api/steering/runtime-state/reset (story 18, DF-28) as a staff controller. It
         sets the pause tier to running, clears the scenario clock (unstarted) and the overlay. Until story 18 is
         deployed the route answers 404, and this step falls back to an App Service restart:
           a. it marks the OLD process: if the pause tier reads running, it sets engine (POST
              /api/steering/pause-tier), so the old process never reads running;
           b. Reset-DemoState.ps1 -Restart (which restarts the App Service and exits 3);
           c. instead of a fixed 8-minute wait, it polls /health and GET /api/steering/pause-tier until the tier
              reads running twice in a row: only the NEW process, which starts empty, answers that. On
              2026-10-07 a seed sent before the handover landed on the old process and was lost. This proof
              assumes ONE instance (UAT's plan runs one): with several, the polls could reach a new instance
              while an old one still serves. If story 17 is deployed without 18, the tier is persisted but not
              cleared by a restart, so the marker survives it, running is never read, and the wait times out:
              deploy 18 (the reset route), or set the tier to running in the console and run again.
         Before its first call, step 1 waits for /health and then /health/ready (up to 2 minutes each): on
         demo morning serverless SQL is usually paused and takes a while to wake.
         Then, still step 1, white noise goes OFF before anything else runs: PUT /api/staff/noise { level: off },
         checked with GET, then GET /api/staff/noise is polled until postedCount has not moved for 10 s (at
         most 90 s), so a noise post already in flight lands BEFORE Clear-DemoContent.ps1 takes its cutoff and is
         archived with the rest. A rehearsal's noise level and pool survive the restart fallback, and step 2
         restarts the clock, so without this noise could publish into the opening feed. If noise cannot be
         turned off or does not settle, the run stops.
         BEFORE the reset call, step 1 unschedules every content item still 'scheduled', on any channel (POST
         /api/content-items/{id}/unschedule), and names each one: the engine loop starts the clock again within
         seconds of the reset, and an item that is then due would publish itself. The item goes back to draft.
         Then the exercise's set-up (#945), in one staff session:
           1c. notes the customer personas (the ones STAFF made in the console: createdByStaff in GET
               /api/personas) and the accounts bound to them, for the comparison in 5b, and saves them to
               logs/personas-before-<timestamp>.json (git-ignored). It stops if one of them has a handle the
               demo pack also uses, because the seeds would overwrite its profile;
           1d. looks for scheduled items a second time, for one scheduled meanwhile;
           1e. sets the channels to exactly Social, News, Weather and Portal (Press off). Already right:
               nothing is written and no planner signs in. Otherwise the change needs a PLANNER
               (-PlannerUsername): PUT /api/staff/exercise-settings replaces the whole settings block, so every
               other setting is sent back exactly as read, and both are checked afterwards.
      2. Reset-DemoState.ps1: the engine loop re-seed, with auto-confirm, so that an official post calms the crowd
         (-AutoConfirmResponses:$false turns it off). It fails if the server did not apply auto-confirm.
      3. Clear-DemoContent.ps1: archives old posts, the MSEL-imported run-sheet items, the news articles
         and their alerts, the weather products and weather alerts, the direct messages and the evaluator notes (0, saying why, while
         the evaluator-notes migration is not applied); vetoes stale drafts. It never touches a persona, account,
         outlet or weather zone.
      4. Seed-DemoContent.ps1 -RunSheet exceptMsel: the opening feed, pins, noise pool, media marking, the run
         sheet without the msel items (DF-16), and pause tier engine (DF-38).
      5. Seed-DemoNews.ps1: the news outlets and the opening articles from docs/demo/pack/news-pack.json. It
         runs after step 3 (which archives the old articles) and after step 4, so the articles are stamped
         after the opening feed. Step 1e turned the news channel on, and Portal, whose Top Stories show the news.
         5b. Reads the customer personas again and compares them with 1c: the run stops, naming each persona and
         the values before and after, if one was changed, archived, unbound or removed. It also runs when a step
         from 2 to 5 fails.
      6. Test-DemoReady.ps1: the pre-flight (its check 12 is the news, 13 the channels, 15 the scheduled items, 16
         the customer personas). With auto-confirm on, it gets -AutoConfirmApplied: no route reports auto-confirm,
         so its Auto-confirm line passes on step 2's word (step 2 stops the run if the server did not apply it).

    -SkipNews leaves news out, for a demo that does not use the channel: step 1e leaves the News channel as it is,
    step 3 gets -KeepNews, step 5 is not run, and step 6 gets -SkipNews. Scheduled news items are still
    unscheduled. Portal is still turned on. Its Top Stories are news articles and show only while News is on, so
    with -SkipNews and News on, Portal shows the news as it was, starter stories included: any starter story that
    was scheduled is a draft now (step 1), and a draft never publishes. Check 17 then reports them. A News alert that is still up stays up, and check 14 then
    fails: clear it in the console.

    PORTAL'S STARTER STORIES. Step 3 archives them with the rest of the news, so after a reset Portal's Top Stories
    hold only step 5's articles. The closing lines say so: before go-live, a controller or planner chooses Add
    starter stories in Portal set-up, then runs Test-DemoReady.ps1 again with the same -ApiHost (check 17 warns
    until then).

    THE WEATHER SAMPLE STORM. Step 1 unschedules a loaded storm (a draft never goes out) and step 3 archives and
    frees it, with or without -SkipNews, so a reset always takes it away. Its times are relative to the start it is
    loaded with (forecast at the start, watch +2 h, warning +3 h, in scenario time, which runs with the wall clock
    from the reset). So for a demo that shows it, load it AFTER the last reset, with Add-SampleStorm.ps1
    (README-seed.md, The sample storm). The closing lines say so; Test-DemoReady.ps1's check 18 warns while none is
    loaded (never a FAIL).

    ONE EXERCISE. Everything acts on the exercise bound to -ApiHost: each script resolves it from that host, and a
    staff session reaches no other. For a second demo exercise, pass its own -ApiHost. Add -ExerciseId to be sure:
    if the host is bound to another exercise, the run stops before it writes anything.

    If a step after step 1 fails, the script makes a best-effort POST /api/steering/pause-tier { tier: engine }
    before it exits, so a half-reset world (step 1 left the tier at running) does not leave the engine reacting,
    and prints the tier it ended on in red (or says to pause the engine from the console if that call fails).
    The pre-flight's results also go to scripts/uat/logs/demo-ready-<timestamp>.json.

    -WhatIf prints the plan and each script's own preview, and writes nothing: no runtime reset and no restart
    (step 1 is described, not run, apart from reads: it waits for /health and /health/ready as step 1 does
    (serverless SQL may be paused), signs in as -StaffUsername, lists each item still
    scheduled, on any channel, that step 1 would put back to draft, with its channel, kind, headline and
    scheduled scenario time, and signs out; a sign-in or a list that fails is a failed preview, and the other
    previews still run), Reset-DemoState.ps1 -CheckOnly (its read-only mode; it has no -WhatIf),
    Clear-DemoContent.ps1 -WhatIf, Seed-DemoContent.ps1 -RunSheet exceptMsel -WhatIf, Seed-DemoNews.ps1 -WhatIf
    (which checks the news pack and prints its plan without any network call). Step 6 is not run (it
    would only report the state before the reset). A -WhatIf run goes through every preview even if one fails,
    except with -ExerciseId: it stops before any preview when the exercise is another one, or cannot be checked
    because the API does not wake.

    A transcript of the whole run goes to scripts/uat/logs/demo-reset-<yyyyMMdd-HHmmss>.log (git-ignored).

    SECRETS. This script takes no secret and passes none to another script, on a command line or otherwise. The
    planner's (step 1e, only when a channel must change) comes from $env:PULSE_PLANNER_SECRET, else the App Service
    setting through YOUR az login; PULSE_STAFF_SECRET is never tried for the planner.
    Step 1 reads the staff secret like Import-Roster.ps1 ($env:PULSE_STAFF_SECRET, else the App Service setting
    through YOUR az login), and so does its -WhatIf listing; the other scripts get their own: Reset-DemoState.ps1
    the bootstrap secret (PULSE_BOOTSTRAP_SECRET or az), Clear-DemoContent.ps1 an Entra token from your az login,
    Seed-DemoContent.ps1 and Seed-DemoNews.ps1 the staff secret from PULSE_STAFF_SECRET or a hidden prompt, which
    you answer in this window (once each: set PULSE_STAFF_SECRET to be asked nothing). A hidden prompt's answer is
    not echoed, so the transcript never holds it, and no script prints a secret or a token.

    Needs: az login (Shared SandBox subscription) and the SQL firewall rule for Clear-DemoContent.ps1.

.PARAMETER WhatIf
    Print the plan, the items still scheduled, and each script's own preview; write nothing.

.PARAMETER ApiHost
    The API's host name, which the exercise is bound to. An https URL is accepted and reduced to its host; http://
    and an explicit port are refused before anything is sent (https on 443 only).

.PARAMETER SiteUrl
    The participant site.

.PARAMETER StaffUsername
    The staff controller for the runtime reset, the seed and the pre-flight.

.PARAMETER ExerciseId
    A safety check: the exercise you mean to reset. Every step acts on the exercise bound to -ApiHost; if that is
    another one, the run stops before it writes anything. Also passed to Test-DemoReady.ps1.

.PARAMETER PlannerUsername
    The staff planner who changes the channels (step 1e), used only when a channel is wrong. The planner must be
    assigned to the exercise. Default planner1.

.PARAMETER AutoConfirmResponses
    Passed to Reset-DemoState.ps1 (step 2): demo beat 4's setting. ON by default since #945;
    -AutoConfirmResponses:$false turns it off.

.PARAMETER AllowLiveProvider
    Passed to Test-DemoReady.ps1 (step 6): its check 4 then accepts a live generation provider (AzureOpenAI or ClaudeFoundry), for a
    demo that runs the live AI on purpose instead of DF-38's Fake provider.

.PARAMETER ReloadFiredRunSheet
    Passed to Seed-DemoContent.ps1 (step 4): after a rehearsal that fired the run sheet (README-seed.md).

.PARAMETER SkipNews
    Leave the news channel out of the reset: Clear-DemoContent.ps1 -KeepNews, no Seed-DemoNews.ps1, and
    Test-DemoReady.ps1 -SkipNews. Step 1e still turns Portal on (and leaves News as it is).

.PARAMETER RestartTimeoutMinutes
    The fallback's longest wait for the new process (step 1c). Default 15.

.PARAMETER PollSeconds
    How often the fallback polls (step 1c). Default 20.

.PARAMETER SqlServer
    The database server Clear-DemoContent.ps1 (step 3) writes to. Leave it out for UAT; scripts/prod sets it.

.PARAMETER Database
    The database on that server. Leave it out for UAT; scripts/prod sets it.

.PARAMETER LogDirectory
    Where the transcript and the pre-flight's JSON go. Default scripts/uat/logs.

.EXAMPLE
    pwsh scripts/uat/Invoke-DemoReset.ps1 -WhatIf

.EXAMPLE
    pwsh scripts/uat/Invoke-DemoReset.ps1

.EXAMPLE
    pwsh scripts/uat/Invoke-DemoReset.ps1 -ReloadFiredRunSheet     # after a rehearsal

.EXAMPLE
    pwsh scripts/uat/Invoke-DemoReset.ps1 -AllowLiveProvider      # the demo runs the live AI

.EXAMPLE
    pwsh scripts/uat/Invoke-DemoReset.ps1 -ApiHost second.example.test -ExerciseId <guid> -WhatIf   # another exercise
#>
[CmdletBinding()]
param(
    [switch] $WhatIf,
    [ValidateNotNullOrEmpty()] [string] $ApiHost = 'app-pulse-api-uat-dynamis.azurewebsites.net',
    [string] $SiteUrl = 'https://pulse-uat.cobrasoftware.com',
    [ValidateNotNullOrEmpty()] [string] $StaffUsername = 'controller1',
    [ValidateNotNullOrEmpty()] [string] $PlannerUsername = 'planner1',
    [string] $ExerciseId,
    [switch] $AutoConfirmResponses = $true,
    [switch] $ReloadFiredRunSheet,
    [switch] $AllowLiveProvider,
    [switch] $SkipNews,
    [ValidateRange(1, 120)] [int] $RestartTimeoutMinutes = 15,
    [ValidateRange(1, 600)] [int] $PollSeconds = 20,
    [string] $LogDirectory = (Join-Path $PSScriptRoot 'logs'),
    [string] $Subscription = '2a127d53-c9bf-471a-8196-3155eae6cb1b',
    [string] $ResourceGroup = 'rg-pulse-uat-centralus',
    [string] $WebAppName = 'app-pulse-api-uat-dynamis',
    [string] $SqlServer,
    [string] $Database
)

$ErrorActionPreference = 'Stop'
$PSDefaultParameterValues = @{}
. "$PSScriptRoot/Common.ps1"

# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
# HTTP and the staff session (as Import-Roster.ps1 and Test-DemoReady.ps1; each UAT script is self-contained)
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════

function Get-PrintableText {
    param([AllowNull()] [object] $Value, [int] $Max = 0)
    $text = ([string] $Value) -replace '[\t\r\n]', ' ' -replace '[\p{Cc}\p{Cf}]', ''
    if ($Max -gt 1 -and $text.Length -gt $Max) { $text = $text.Substring(0, $Max - 1) + '…' }
    return $text
}

function Resolve-ApiHost {
    <#
    .SYNOPSIS
        Normalizes -ApiHost ONCE, before any network call: a bare host name, or an http(s) URL whose scheme, trailing
        slash, path and query are dropped. Returns @{ Host (the bare host, with a port only when not the default);
        BaseUrl (the origin this script calls) }. Only the bare host is passed to other scripts: Reset-DemoState.ps1
        prepends https:// itself, and Clear-DemoContent.ps1 looks the exercise up by host name. Anything else (another
        scheme, a user name or password, characters a host name cannot hold) is refused with a clear error. So are
        any http:// (localhost included) and any explicit port: the UAT scripts all target https on 443
        (Reset-DemoState.ps1 always uses https://, and Clear-DemoContent.ps1 matches Exercises.Hostname, which
        holds no port), so a value they would read differently is refused rather than half-run.
    #>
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
    if ($uri.Scheme -ne 'https') {
        throw "-ApiHost '$ApiHost' uses plain http: the UAT scripts use https only (localhost included; the staff secret and the session token must not travel in the clear). Nothing was sent."
    }
    # An explicit port, even :443: the authority as typed (before any path, query or fragment) ends in :digits.
    if ($value -match '^[A-Za-z][A-Za-z0-9+.-]*://[^/?#]*:\d*(?:[/?#]|$)') {
        throw "-ApiHost '$ApiHost' names a port: the UAT scripts use https on 443 only (Clear-DemoContent.ps1 looks the exercise up by a host name without a port). Nothing was sent."
    }
    return [pscustomobject]@{ Host = $uri.Host.ToLowerInvariant(); BaseUrl = 'https://' + $uri.Host.ToLowerInvariant() }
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
        [Parameter(Mandatory)] [ValidateSet('GET', 'POST', 'PUT')] [string] $Method,
        [Parameter(Mandatory)] [string] $Path,
        [string] $Token,
        [AllowNull()] [object] $Body,
        [string] $JsonText,          # a body that is JSON already, sent as it is (instead of -Body)
        [int] $TimeoutSec = 90
    )
    $headers = @{ Accept = 'application/json' }
    if ($Token) { $headers['Authorization'] = "Bearer $Token" }
    $request = @{
        Uri = "$BaseUrl$Path"; Method = $Method; Headers = $headers; TimeoutSec = $TimeoutSec
        SkipHttpErrorCheck = $true; MaximumRedirection = 0; Debug = $false; Verbose = $false; ErrorAction = 'Stop'
    }
    if ($BaseUrl -like 'http://*') { $request['AllowUnencryptedAuthentication'] = $true }
    if ($JsonText -or $null -ne $Body) {
        $request['Body'] = [Text.Encoding]::UTF8.GetBytes($(if ($JsonText) { $JsonText } else { ConvertTo-Json -InputObject $Body -Compress -Depth 5 }))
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

function Get-ExerciseMismatch {
    <# Why -ExerciseId is not the exercise bound to the host, or $null when it is. One anonymous GET. #>
    param([Parameter(Mandatory)] [string] $BaseUrl, [Parameter(Mandatory)] [string] $ExerciseId)
    $bound = Get-ExerciseId -BaseUrl $BaseUrl
    $wanted = [guid]::Empty
    if ([guid]::TryParse($ExerciseId, [ref] $wanted) -and $wanted.ToString('D') -eq $bound) { return $null }
    return "-ExerciseId is $(Get-PrintableText $ExerciseId -Max 60), but $BaseUrl is bound to exercise $bound. Nothing was changed. Pass the -ApiHost of the exercise you mean"
}

function Get-StaffSecret {
    <#
        The secret variable (PULSE_STAFF_SECRET; PULSE_PLANNER_SECRET for the planner), otherwise the App Service
        setting through the caller's az login. Never printed.
    #>
    param([Parameter(Mandatory)] [string] $StaffUsername, [string] $Subscription, [string] $ResourceGroup, [string] $WebAppName, [string] $SecretVariable = 'PULSE_STAFF_SECRET')
    $fromEnvironment = [Environment]::GetEnvironmentVariable($SecretVariable)
    if ($fromEnvironment) { return $fromEnvironment }
    $hint = "Set $SecretVariable instead (Copy-StaffSecret.ps1 $StaffUsername copies the secret to the clipboard)."
    try {
        $json = Invoke-Az webapp config appsettings list --resource-group $ResourceGroup --name $WebAppName --subscription $Subscription `
            --query "[?starts_with(name, 'Authentication__StaffIdentity__Accounts__') && ends_with(name, '__Username')]" -o json
        $names = @($json | ConvertFrom-Json)
    }
    catch { throw "Could not read the staff logins from ${WebAppName}: $($_.Exception.Message) $hint" }
    $entry = $names | Where-Object { $_.value -ieq $StaffUsername } | Select-Object -First 1
    if (-not $entry) { throw "No staff login '$StaffUsername' is configured on $WebAppName. Name another login, or $hint" }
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
    <#
    .SYNOPSIS
        POST /api/auth/staff/login { username, secret, exerciseId }. Returns @{ Token; ActingHumanId }: the pause
        tier needs the staff user's actingHumanId (COR-018).
    #>
    param([Parameter(Mandatory)] [string] $BaseUrl, [Parameter(Mandatory)] [string] $StaffUsername, [Parameter(Mandatory)] [string] $Secret, [Parameter(Mandatory)] [string] $ExerciseId, [string] $SecretVariable = 'PULSE_STAFF_SECRET')
    $body = [ordered]@{ username = $StaffUsername; secret = $Secret; exerciseId = $ExerciseId }
    try { $response = Invoke-PulseApi -BaseUrl $BaseUrl -Method POST -Path '/api/auth/staff/login' -Body $body }
    finally { $body['secret'] = $null }
    if ($response.Status -eq 200 -and $response.Json -is [System.Collections.IDictionary] -and $response.Json['token']) {
        $session = $response.Json['session']
        $result = [pscustomobject]@{
            Token         = [string] $response.Json['token']
            ActingHumanId = if ($session -is [System.Collections.IDictionary]) { [string] $session['actingHumanId'] } else { '' }
        }
        $response.Json.Clear()
        return $result
    }
    switch ($response.Status) {
        401 { throw "Sign-in was refused (401): '$StaffUsername' or its secret was rejected. Check $(if ($SecretVariable -eq 'PULSE_PLANNER_SECRET') { '-PlannerUsername' } else { '-StaffUsername' }) and $SecretVariable (or the App Service setting)." }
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
        if ($response.Status -ge 200 -and $response.Status -lt 300) { Write-Host '    Signed out.' -ForegroundColor DarkGray }
        else { Write-Warning "Sign-out answered $($response.Status); the staff session will expire on its own." }
    }
    catch { Write-Warning "Sign-out failed ($($_.Exception.Message)); the staff session will expire on its own." }
}

# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
# Steps
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════

function Invoke-DemoScript {
    <#
    .SYNOPSIS
        Runs one of the UAT scripts in this session (so its colours, prompts and output reach the console and the
        transcript) and returns its exit code. A script that throws, or ends without an exit code, is handled:
        a throw is a failure, no exit code is 0.
    #>
    param([Parameter(Mandatory)] [string] $Name, [hashtable] $Arguments = @{})
    $path = Join-Path $PSScriptRoot $Name
    $global:LASTEXITCODE = 0
    & $path @Arguments | Out-Host
    return [int] $global:LASTEXITCODE
}

function Format-StepArguments {
    <# The arguments a step runs with, for the plan and the transcript. They never include a secret (none is passed). #>
    param([hashtable] $Arguments)
    $parts = foreach ($key in ($Arguments.Keys | Sort-Object)) {
        $value = $Arguments[$key]
        if ($value -is [switch] -or $value -is [bool]) { if ($value) { "-$key" } }
        else { "-$key '$value'" }
    }
    return ($parts -join ' ')
}

function Get-MonotonicSeconds {
    <# Seconds on a monotonic clock (Stopwatch ticks): wall-clock changes cannot stretch or cut a wait. #>
    return [Diagnostics.Stopwatch]::GetTimestamp() / [double] [Diagnostics.Stopwatch]::Frequency
}

function Wait-NewProcess {
    <#
    .SYNOPSIS
        After the fallback restart: polls /health and the pause tier until the tier reads running twice in a row.
        The old process was marked (never running), so only the new process answers running. The budget is elapsed
        time on a monotonic clock, not a number of polls: each request's timeout (at most 30 s) and each sleep are
        capped to what is left, so a slow API cannot stretch the wait past -TimeoutMinutes. Returns @{ Ok; Minutes }
        with the time actually spent.
    #>
    param([string] $BaseUrl, [string] $Token, [int] $TimeoutMinutes, [int] $PollSeconds)
    $budget = $TimeoutMinutes * 60
    $start = Get-MonotonicSeconds
    $left = { $budget - ((Get-MonotonicSeconds) - $start) }
    $cap = { param([double] $Most) [int] [math]::Max(1, [math]::Min($Most, [math]::Ceiling((& $left)))) }
    $streak = 0
    while ((& $left) -gt 0) {
        $health = 0; $tier = '-'
        try { $health = (Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/health' -TimeoutSec (& $cap 30)).Status } catch { $health = 0 }
        if ($health -eq 200 -and (& $left) -gt 0) {
            try {
                $read = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/steering/pause-tier' -Token $Token -TimeoutSec (& $cap 30)
                $tier = if ($read.Status -eq 200 -and $read.Json -is [System.Collections.IDictionary]) { Get-PrintableText $read.Json['tier'] -Max 20 } else { "($($read.Status))" }
            }
            catch { $tier = '(no answer)' }
        }
        $streak = if ($tier -eq 'running') { $streak + 1 } else { 0 }
        $elapsed = [math]::Round(((Get-MonotonicSeconds) - $start) / 60, 1)
        Write-Host "    ~$elapsed min: /health $health, pause tier $tier" -ForegroundColor DarkGray
        if ($streak -ge 2) { return [pscustomobject]@{ Ok = $true; Minutes = $elapsed } }
        if ((& $left) -le 0) { break }
        Start-Sleep -Seconds (& $cap $PollSeconds)
    }
    return [pscustomobject]@{ Ok = $false; Minutes = [math]::Round(((Get-MonotonicSeconds) - $start) / 60, 1) }
}

function Wait-ApiStatus {
    <# Polls an anonymous route until it answers 200; returns the last status (0: no answer). #>
    param([string] $BaseUrl, [string] $Path, [int] $Attempts = 12, [int] $DelaySeconds = 10)
    $code = 0
    for ($i = 1; $i -le $Attempts; $i++) {
        try { $code = (Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path $Path -TimeoutSec 90).Status } catch { $code = 0 }
        if ($code -eq 200) { return $code }
        if ($i -lt $Attempts) {
            Write-Host "    $Path -> $code (attempt $i/$Attempts), retrying in ${DelaySeconds}s…" -ForegroundColor DarkGray
            Start-Sleep -Seconds $DelaySeconds
        }
    }
    return $code
}

function Connect-DemoStaff {
    <# The host's exercise, the staff secret and the sign-in, as one call. The secret is dropped at once. #>
    param([string] $BaseUrl, [string] $StaffUsername, [string] $Subscription, [string] $ResourceGroup, [string] $WebAppName, [string] $SecretVariable = 'PULSE_STAFF_SECRET')
    $exerciseId = Get-ExerciseId -BaseUrl $BaseUrl
    $secret = Get-StaffSecret -StaffUsername $StaffUsername -Subscription $Subscription -ResourceGroup $ResourceGroup -WebAppName $WebAppName -SecretVariable $SecretVariable
    try { return (Connect-StaffSession -BaseUrl $BaseUrl -StaffUsername $StaffUsername -Secret $secret -ExerciseId $exerciseId -SecretVariable $SecretVariable) }
    finally { $secret = $null }
}

function Set-EngineTierAfterFailure {
    <#
    .SYNOPSIS
        After a failure past step 1 (1b to 6): best effort POST /api/steering/pause-tier { tier: engine }, so a half-reset world
        never leaves the engine reacting. Never throws; prints the tier it ended on in red.
    #>
    param([string] $BaseUrl, [string] $StaffUsername, [string] $Subscription, [string] $ResourceGroup, [string] $WebAppName)
    $session = $null
    try {
        $session = Connect-DemoStaff -BaseUrl $BaseUrl -StaffUsername $StaffUsername -Subscription $Subscription -ResourceGroup $ResourceGroup -WebAppName $WebAppName
        $set = Invoke-PulseApi -BaseUrl $BaseUrl -Method POST -Path '/api/steering/pause-tier' -Token $session.Token -Body ([ordered]@{ tier = 'engine'; actingHumanId = $session.ActingHumanId })
        $tier = if ($set.Json -is [System.Collections.IDictionary] -and $set.Json['tier']) { Get-PrintableText $set.Json['tier'] -Max 20 } else { $null }
        if ($set.Status -eq 200 -and $tier) { Write-Host "  Pause tier after the failure: $tier (set engine, so the engine does not react to a half-reset world)." -ForegroundColor Red }
        else { Write-Host "  Pause tier after the failure: UNKNOWN (POST /api/steering/pause-tier -> $($set.Status)). Pause the engine from the console." -ForegroundColor Red }
    }
    catch { Write-Host "  Pause tier after the failure: UNKNOWN ($(Get-PrintableText $_.Exception.Message -Max 200)). Pause the engine from the console." -ForegroundColor Red }
    finally { if ($session) { Disconnect-StaffSession -BaseUrl $BaseUrl -Token $session.Token; $session.Token = $null } }
}

function Stop-WhiteNoise {
    <#
    .SYNOPSIS
        Step 1, after the reset: white noise off (PUT, then GET to check), then wait until postedCount has been still
        for -SettleSeconds, so an in-flight noise post lands before Clear-DemoContent.ps1 picks its cutoff. Returns
        @{ Ok; Detail }. Signs out whatever happens.
    #>
    param(
        [string] $BaseUrl, [string] $StaffUsername, [string] $Subscription, [string] $ResourceGroup, [string] $WebAppName,
        [int] $SettleSeconds = 10, [int] $PollSeconds = 5, [int] $MaxSeconds = 90
    )
    $session = $null
    try {
        $session = Connect-DemoStaff -BaseUrl $BaseUrl -StaffUsername $StaffUsername -Subscription $Subscription -ResourceGroup $ResourceGroup -WebAppName $WebAppName
        $put = Invoke-PulseApi -BaseUrl $BaseUrl -Method PUT -Path '/api/staff/noise' -Token $session.Token -Body ([ordered]@{ level = 'off' })
        if ($put.Status -ne 200) { return [pscustomobject]@{ Ok = $false; Detail = "PUT /api/staff/noise { level: off } -> $($put.Status): white noise may still be running. Turn it off with the console's knob, then run again" } }
        $read = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/staff/noise' -Token $session.Token
        $level = if ($read.Json -is [System.Collections.IDictionary]) { Get-PrintableText $read.Json['level'] -Max 20 } else { $null }
        if ($read.Status -ne 200 -or $level -cne 'off') { return [pscustomobject]@{ Ok = $false; Detail = "GET /api/staff/noise -> $($read.Status), level '$level' (expected off): white noise may still be running" } }
        $count = [int] $read.Json['postedCount']
        $first = $count
        $still = 0
        for ($waited = 0; $waited -lt $MaxSeconds; ) {
            Start-Sleep -Seconds $PollSeconds
            $waited += $PollSeconds
            $poll = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/staff/noise' -Token $session.Token
            if ($poll.Status -ne 200 -or $poll.Json -isnot [System.Collections.IDictionary]) { return [pscustomobject]@{ Ok = $false; Detail = "GET /api/staff/noise -> $($poll.Status) while waiting for noise to settle" } }
            $now = [int] $poll.Json['postedCount']
            if ($now -eq $count) { $still += $PollSeconds } else { $still = 0; $count = $now }
            Write-Host "    noise off: postedCount $now, still for $still s" -ForegroundColor DarkGray
            if ($still -ge $SettleSeconds) {
                return [pscustomobject]@{ Ok = $true; Detail = "level off; postedCount still at $count for $still s ($($count - $first) landed while settling), so Clear-DemoContent.ps1's cutoff comes after the last noise post" }
            }
        }
        return [pscustomobject]@{ Ok = $false; Detail = "white noise is off but postedCount kept moving for $MaxSeconds s ($first -> $count): something is still publishing noise. Check the console, then run again" }
    }
    catch { return [pscustomobject]@{ Ok = $false; Detail = $_.Exception.Message } }
    finally { if ($session) { Disconnect-StaffSession -BaseUrl $BaseUrl -Token $session.Token; $session.Token = $null } }
}

function Invoke-RuntimeReset {
    <#
    .SYNOPSIS
        Step 1. The runtime reset route, or (404: story 18 not deployed) the restart fallback. Returns
        @{ Ok; Detail }. Signs out whatever happens.
    #>
    param(
        [Parameter(Mandatory)] [string] $BaseUrl,
        [Parameter(Mandatory)] [string] $StaffUsername,
        [string] $ApiHost, [string] $SiteUrl, [string] $Subscription, [string] $ResourceGroup, [string] $WebAppName,
        [int] $RestartTimeoutMinutes, [int] $PollSeconds, [string] $ExerciseId
    )
    $session = $null
    try {
        # Serverless SQL is usually paused on demo morning: wake it before the first real call.
        $health = Wait-ApiStatus -BaseUrl $BaseUrl -Path '/health'
        if ($health -ne 200) { return [pscustomobject]@{ Ok = $false; Detail = "/health -> $health after 2 min: the App Service is down or still starting" } }
        $ready = Wait-ApiStatus -BaseUrl $BaseUrl -Path '/health/ready'
        if ($ready -ne 200) { return [pscustomobject]@{ Ok = $false; Detail = "/health/ready -> $ready after 2 min: serverless SQL has not woken; run again in a minute" } }
        if ($ExerciseId) {
            # Before any write: the exercise the caller named must be the one this host is bound to.
            $mismatch = Get-ExerciseMismatch -BaseUrl $BaseUrl -ExerciseId $ExerciseId
            if ($mismatch) { return [pscustomobject]@{ Ok = $false; Detail = $mismatch } }
        }
        $session = Connect-DemoStaff -BaseUrl $BaseUrl -StaffUsername $StaffUsername -Subscription $Subscription -ResourceGroup $ResourceGroup -WebAppName $WebAppName
        Write-Host "    Signed in as $StaffUsername." -ForegroundColor DarkGray

        # Before the reset: it restarts the scenario clock, and an item that is due by then would publish itself.
        $scheduled = Clear-ScheduledItems -BaseUrl $BaseUrl -Token $session.Token
        if (-not $scheduled.Ok) { return [pscustomobject]@{ Ok = $false; Detail = "before the reset: $($scheduled.Detail). The runtime was not reset" } }
        Write-Host "    Scheduled items, before the clock restarts: $($scheduled.Detail)." -ForegroundColor DarkGray

        $reset = Invoke-PulseApi -BaseUrl $BaseUrl -Method POST -Path '/api/steering/runtime-state/reset' -Token $session.Token -Body ([ordered]@{ actingHumanId = $session.ActingHumanId })
        if ($reset.Status -eq 200) {
            $tier = if ($reset.Json -is [System.Collections.IDictionary]) { Get-PrintableText $reset.Json['tier'] -Max 20 } else { '?' }
            return [pscustomobject]@{ Ok = $true; Detail = "POST /api/steering/runtime-state/reset -> 200: tier $tier, scenario clock unstarted, overlay none (DF-28)" }
        }
        if ($reset.Status -ne 404) {
            return [pscustomobject]@{ Ok = $false; Detail = "POST /api/steering/runtime-state/reset -> $($reset.Status) (expected 200; 403 means '$StaffUsername' is not a controller)" }
        }

        Write-Host '    POST /api/steering/runtime-state/reset -> 404: story 18 is not deployed. Falling back to an App Service restart.' -ForegroundColor Yellow
        # a. Mark the old process, so that "running" can only come from the new one.
        $read = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/steering/pause-tier' -Token $session.Token
        if ($read.Status -ne 200 -or $read.Json -isnot [System.Collections.IDictionary]) {
            return [pscustomobject]@{ Ok = $false; Detail = "fallback: GET /api/steering/pause-tier -> $($read.Status); the old process could not be marked" }
        }
        $before = Get-PrintableText $read.Json['tier'] -Max 20
        if ($before -eq 'running') {
            $mark = Invoke-PulseApi -BaseUrl $BaseUrl -Method POST -Path '/api/steering/pause-tier' -Token $session.Token -Body ([ordered]@{ tier = 'engine'; actingHumanId = $session.ActingHumanId })
            if ($mark.Status -ne 200) { return [pscustomobject]@{ Ok = $false; Detail = "fallback: marking the old process (pause tier engine) -> $($mark.Status)" } }
            Write-Host '    Marked the old process: pause tier running -> engine.' -ForegroundColor DarkGray
        }
        else { Write-Host "    The old process reads pause tier $before (not running): already marked." -ForegroundColor DarkGray }

        # b. Restart.
        $restartArguments = @{ Restart = $true; ApiHost = $ApiHost; SiteUrl = $SiteUrl; Subscription = $Subscription; ResourceGroup = $ResourceGroup; WebAppName = $WebAppName }
        Write-Host "    Reset-DemoState.ps1 $(Format-StepArguments $restartArguments)" -ForegroundColor DarkGray
        $code = Invoke-DemoScript -Name 'Reset-DemoState.ps1' -Arguments $restartArguments
        if ($code -ne 3) { return [pscustomobject]@{ Ok = $false; Detail = "fallback: Reset-DemoState.ps1 -Restart exited $code (expected 3, restarted)" } }

        # c. Wait for the new process instead of a fixed 8 minutes.
        Write-Host "    Waiting for the new process (polling every $PollSeconds s, at most $RestartTimeoutMinutes min)…" -ForegroundColor Cyan
        $wait = Wait-NewProcess -BaseUrl $BaseUrl -Token $session.Token -TimeoutMinutes $RestartTimeoutMinutes -PollSeconds $PollSeconds
        if (-not $wait.Ok) { return [pscustomobject]@{ Ok = $false; Detail = "fallback: the new process did not answer within $RestartTimeoutMinutes min (waited ~$($wait.Minutes) min; the tier never read running twice). Check the App Service, then run again. If story 17 is deployed without 18 the marker (pause tier engine) persists across the restart: set the tier to running in the console, or deploy 18" } }
        return [pscustomobject]@{ Ok = $true; Detail = "restart fallback: the new process is serving after ~$($wait.Minutes) min (tier running, clock unstarted)" }
    }
    catch { return [pscustomobject]@{ Ok = $false; Detail = $_.Exception.Message } }
    finally {
        if ($session) { Disconnect-StaffSession -BaseUrl $BaseUrl -Token $session.Token; $session.Token = $null }
    }
}

# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
# The exercise's set-up (#945): customer personas, scheduled items, channels
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════

# Test-DemoReady.ps1's check 13 expects the same ($script:DemoChannels there). Press stays off.
$DemoChannels = 'social', 'news', 'weather', 'portal'

function Get-CustomerPersonas {
    <#
    .SYNOPSIS
        The personas staff made in the console (createdByStaff, set by the server when a planner or controller
        creates one; the seeds, the roster and the ops routes leave it false), archived ones included, each with
        the participant accounts bound to it. Returns an ordered map: id -> { Handle; Fields }. Throws when either
        read fails, so a reset never runs without its comparison.
    #>
    param([string] $BaseUrl, [string] $Token)
    $read = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/personas?includeArchived=true' -Token $Token
    if ($read.Status -ne 200 -or $read.Text -notmatch '^\s*\[') { throw "GET /api/personas -> $($read.Status): the customer personas cannot be read" }
    $roster = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/staff/roster' -Token $Token
    if ($roster.Status -ne 200 -or $roster.Json -isnot [System.Collections.IDictionary] -or -not $roster.Json.Contains('participants')) { throw "GET /api/staff/roster -> $($roster.Status): the accounts bound to the customer personas cannot be read" }
    $bound = @{}
    foreach ($entry in @($roster.Json['participants'])) {
        if ($entry -isnot [System.Collections.IDictionary] -or $entry['persona'] -isnot [System.Collections.IDictionary]) { continue }
        $id = [string] $entry['persona']['id']
        $bound[$id] = @($bound[$id]) + @([string] $entry['id']) | Where-Object { $_ }
    }
    $personas = [ordered]@{}
    foreach ($persona in @($read.Json)) {
        if ($persona -isnot [System.Collections.IDictionary] -or $persona['createdByStaff'] -ne $true) { continue }
        $fields = [ordered]@{}
        foreach ($name in 'handle', 'displayName', 'kind', 'personaType', 'verified', 'bio', 'location', 'voiceNotes', 'backstory', 'imitatesPersonaId', 'audienceBand', 'audienceMagnitude', 'archived', 'castable') { $fields[$name] = [string] $persona[$name] }
        # An image address is signed afresh on each read: compare it without its query, and never save the signature.
        foreach ($name in 'avatarUrl', 'bannerUrl') { $fields[$name] = ([string] $persona[$name] -split '\?', 2)[0] }
        $fields['bound accounts'] = (@($bound[[string] $persona['id']]) | Where-Object { $_ } | Sort-Object) -join ','
        $personas[[string] $persona['id']] = [pscustomobject]@{ Handle = Get-PrintableText $persona['handle'] -Max 60; Fields = $fields }
    }
    return $personas
}

function Compare-CustomerPersonas {
    <# What differs from -Before to -After, one line per persona with old and new values. One made meanwhile is no loss, so it is ignored. #>
    param([System.Collections.IDictionary] $Before, [System.Collections.IDictionary] $After)
    foreach ($id in $Before.Keys) {
        $handle = $Before[$id].Handle
        if (-not $After.Contains($id)) { "@$handle is gone"; continue }
        $changed = @(foreach ($name in $Before[$id].Fields.Keys) {
                $old = $Before[$id].Fields[$name]; $new = $After[$id].Fields[$name]
                if ($old -cne $new) { "$name '$(Get-PrintableText $old -Max 80)' -> '$(Get-PrintableText $new -Max 80)'" }
            })
        if ($changed) { "@$handle changed: $($changed -join ', ')" }
    }
}

function Get-PackPersonaHandles {
    <# The handles whose profiles Seed-DemoContent.ps1 (step 4) writes. They are the engine seed's cast too. The last two
       are that cast's retired handles: the engine seed (step 2) renames a persona that still has one. #>
    $path = Join-Path $PSScriptRoot '../../docs/demo/pack/pack.json'
    $pack = Get-Content -LiteralPath $path -Raw -ErrorAction Stop | ConvertFrom-Json -AsHashtable
    return @($pack['personas'] | ForEach-Object { ([string] $_['handle']).TrimStart('@') }) + 'FulcoEM' + 'Newsline7'
}

function Clear-ScheduledItems {
    <#
    .SYNOPSIS
        Unschedules every content item of the session's exercise still 'scheduled', on any channel, and prints each.
        The list holds at most 200, so it is read again until it is empty. An item that cannot be unscheduled (it
        published meanwhile, or the server refused) is only a failure if it is still scheduled at the end.
        Returns @{ Ok; Detail }.
    #>
    param([string] $BaseUrl, [string] $Token, [int] $MaxPasses = 5)
    $done = 0
    $refused = @{}
    for ($pass = 1; $pass -le $MaxPasses; $pass++) {
        $list = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/content-items?status=scheduled&limit=200' -Token $Token
        if ($list.Status -ne 200 -or $list.Text -notmatch '^\s*\[') { return [pscustomobject]@{ Ok = $false; Detail = "GET /api/content-items?status=scheduled -> $($list.Status): the scheduled items cannot be read ($done unscheduled so far)" } }
        $items = @(@($list.Json) | Where-Object { $_ -is [System.Collections.IDictionary] })
        if ($items.Count -eq 0) { return [pscustomobject]@{ Ok = $true; Detail = "$(if ($done) { "$done item(s) put back to draft; " })none left scheduled on any channel" } }
        if ($pass -eq $MaxPasses) { break }
        foreach ($item in $items) {
            $id = [string] $item['id']
            $what = Format-ScheduledItem $item
            $answer = Invoke-PulseApi -BaseUrl $BaseUrl -Method POST -Path "/api/content-items/$([Uri]::EscapeDataString($id))/unschedule" -Token $Token
            if ($answer.Status -eq 200) { $done++; Write-Host "    Unscheduled (now a draft): $what" -ForegroundColor Yellow }
            else { $refused[$id] = $answer.Status }
        }
    }
    $left = @($items | ForEach-Object { "$(Format-ScheduledItem $_) (unschedule -> $($refused[[string] $_['id']]))" })
    return [pscustomobject]@{ Ok = $false; Detail = "$($left.Count) item(s) are still scheduled: $($left -join '; '). Unschedule them in the console, then run again" }
}

function Show-ScheduledItems {
    <#
    .SYNOPSIS
        The -WhatIf listing for step 1: signs in, names each content item of the host's exercise still 'scheduled',
        on any channel, and signs out. Read-only: the sign-in, one GET and the sign-out. Returns @{ Ok; Detail }.
    #>
    param(
        [Parameter(Mandatory)] [string] $BaseUrl, [Parameter(Mandatory)] [string] $StaffUsername,
        [string] $Subscription, [string] $ResourceGroup, [string] $WebAppName
    )
    $session = $null
    try {
        try { $session = Connect-DemoStaff -BaseUrl $BaseUrl -StaffUsername $StaffUsername -Subscription $Subscription -ResourceGroup $ResourceGroup -WebAppName $WebAppName }
        catch { return [pscustomobject]@{ Ok = $false; Detail = "the scheduled items could not be listed: $(Get-PrintableText $_.Exception.Message -Max 400)" } }
        $list = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/content-items?status=scheduled&limit=200' -Token $session.Token
        if ($list.Status -ne 200 -or $list.Text -notmatch '^\s*\[') { return [pscustomobject]@{ Ok = $false; Detail = "GET /api/content-items?status=scheduled -> $($list.Status): the scheduled items could not be listed" } }
        $items = @(@($list.Json) | Where-Object { $_ -is [System.Collections.IDictionary] })
        foreach ($item in $items) { Write-Host "    WhatIf: would unschedule (back to draft): $(Format-ScheduledItem $item)" -ForegroundColor Yellow }
        $detail = if (-not $items.Count) { 'none scheduled on any channel: step 1 would unschedule nothing' }
        elseif ($items.Count -ge 200) { "200 or more scheduled (only the first 200 are listed): step 1 would put every one back to draft" }
        else { "$($items.Count) scheduled: step 1 would put each back to draft" }
        return [pscustomobject]@{ Ok = $true; Detail = $detail }
    }
    # A request with no answer (timeout, reset, redirect) throws in Invoke-PulseApi: a failed preview, not a stopped run.
    catch { return [pscustomobject]@{ Ok = $false; Detail = "the scheduled items could not be listed: $(Get-PrintableText $_.Exception.Message -Max 400)" } }
    finally { if ($session) { Disconnect-StaffSession -BaseUrl $BaseUrl -Token $session.Token; $session.Token = $null } }
}

function Format-ScheduledItem {
    <# "news article 'Headline' for 2027-01-12 18:05 UTC (scenario time)", printable. #>
    param([System.Collections.IDictionary] $Item)
    $time = $Item['scheduledScenarioTime']
    $when = if ($time -is [datetime] -or $time -is [DateTimeOffset]) { $time.ToUniversalTime().ToString("yyyy-MM-dd HH:mm 'UTC'", [cultureinfo]::InvariantCulture) } elseif ($time) { Get-PrintableText $time -Max 40 } else { 'no time' }
    return "$(Get-PrintableText $Item['channelId'] -Max 20) $(Get-PrintableText $Item['kind'] -Max 30) '$(Get-PrintableText $Item['headline'] -Max 80)' for $when (scenario time)"
}

function Read-ExerciseSettings {
    <#
        GET /api/staff/exercise-settings, kept as JSON nodes: ConvertFrom-Json would turn the schedule's instants
        into local dates. Returns { Node; Enabled (the enabled channel ids) }.
    #>
    param([string] $BaseUrl, [string] $Token)
    $read = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/staff/exercise-settings' -Token $Token
    if ($read.Status -ne 200 -or $read.Json -isnot [System.Collections.IDictionary] -or -not @($read.Json['channels']).Count) { throw "GET /api/staff/exercise-settings -> $($read.Status): the channels cannot be read" }
    return [pscustomobject]@{
        Node    = [System.Text.Json.Nodes.JsonNode]::Parse($read.Text)
        Enabled = @($read.Json['channels'] | Where-Object { $_['enabled'] -eq $true } | ForEach-Object { [string] $_['id'] })
    }
}

function Get-SettingText {
    <# One setting's JSON, for a comparison; a schedule instant as UTC, because the server stores it so. #>
    param([System.Text.Json.Nodes.JsonObject] $Node, [string] $Name)
    $value = $Node[$Name]
    if ($null -eq $value) { return 'null' }
    $instant = [DateTimeOffset]::MinValue
    if ($Name -in 'scheduledStartAt', 'scheduledEndAt' -and [DateTimeOffset]::TryParse([string] $value.GetValue[string](), [cultureinfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::AssumeUniversal, [ref] $instant)) { return $instant.ToUniversalTime().ToString('O') }
    return $value.ToJsonString()
}

function Set-DemoChannels {
    <#
    .SYNOPSIS
        Step 1e: exactly Social, News, Weather and Portal on. The PUT is planner only and a FULL REPLACE, so the planner's own
        read of the settings is sent back whole, with only the channels changed. Returns @{ Ok; Detail }.
    #>
    param([string] $BaseUrl, [string] $Token, [string] $PlannerUsername, [switch] $SkipNews, [string] $Subscription, [string] $ResourceGroup, [string] $WebAppName)
    $settings = Read-ExerciseSettings -BaseUrl $BaseUrl -Token $Token
    $wanted = @($DemoChannels | Where-Object { $_ -ne 'news' -or -not $SkipNews -or $settings.Enabled -contains 'news' })
    $isRight = { param($Enabled) -not (Compare-Object @($Enabled) @($wanted)) }
    if ($settings.Enabled.Count -and (& $isRight $settings.Enabled)) { return [pscustomobject]@{ Ok = $true; Detail = "already exactly $($wanted -join ', '); nothing written" } }
    $was = if ($settings.Enabled.Count) { $settings.Enabled -join ', ' } else { 'none' }

    $planner = $null
    try {
        try { $planner = Connect-DemoStaff -BaseUrl $BaseUrl -StaffUsername $PlannerUsername -Subscription $Subscription -ResourceGroup $ResourceGroup -WebAppName $WebAppName -SecretVariable 'PULSE_PLANNER_SECRET' }
        catch { return [pscustomobject]@{ Ok = $false; Detail = "channels are $was, expected $($wanted -join ', '), and only a planner can change them. Planner sign-in: $($_.Exception.Message) Or set the channels in Exercise Settings, then run again" } }
        # Read again as the planner, just before the write, so the block sent back is the current one.
        $before = (Read-ExerciseSettings -BaseUrl $BaseUrl -Token $planner.Token).Node
        $body = $before.DeepClone()
        foreach ($name in 'exerciseId', 'channels') { [void] $body.Remove($name) }
        $list = [System.Text.Json.Nodes.JsonArray]::new()
        foreach ($id in $wanted) { $list.Add([System.Text.Json.Nodes.JsonValue]::Create([string] $id)) }
        $body['enabledChannels'] = $list
        $put = Invoke-PulseApi -BaseUrl $BaseUrl -Method PUT -Path '/api/staff/exercise-settings' -Token $planner.Token -JsonText $body.ToJsonString()
        if ($put.Status -ne 200) { return [pscustomobject]@{ Ok = $false; Detail = "PUT /api/staff/exercise-settings as $PlannerUsername -> $($put.Status) $(Get-PrintableText $put.Text -Max 200) (403: not a planner of this exercise). The channels are still $was" } }
        $after = Read-ExerciseSettings -BaseUrl $BaseUrl -Token $planner.Token
    }
    finally { if ($planner) { Disconnect-StaffSession -BaseUrl $BaseUrl -Token $planner.Token; $planner.Token = $null } }

    if (-not $after.Enabled.Count -or -not (& $isRight $after.Enabled)) { return [pscustomobject]@{ Ok = $false; Detail = "the channels read back as $($after.Enabled -join ', ') after the write, expected $($wanted -join ', ')" } }
    $lost = @($before | ForEach-Object Key | Where-Object { $_ -ne 'channels' -and (Get-SettingText $before $_) -cne (Get-SettingText $after.Node $_) })
    if ($lost) { return [pscustomobject]@{ Ok = $false; Detail = "the channels are right, but these settings changed with them: $($lost -join ', '). Check Exercise Settings" } }
    return [pscustomobject]@{ Ok = $true; Detail = "$($wanted -join ', ') (was $was), set by $PlannerUsername; every other setting unchanged" }
}

function Invoke-DemoSetup {
    <#
    .SYNOPSIS
        Steps 1c to 1e in one staff session, stopping at the first failure; prints each. Returns @{ Failed (the step's
        name, or $null); Personas (the 1c snapshot) }. Signs out whatever happens.
    #>
    param([string] $BaseUrl, [string] $StaffUsername, [string] $PlannerUsername, [switch] $SkipNews, [Parameter(Mandatory)] [string] $SnapshotPath, [string] $Subscription, [string] $ResourceGroup, [string] $WebAppName)
    $azure = @{ Subscription = $Subscription; ResourceGroup = $ResourceGroup; WebAppName = $WebAppName }
    $session = $null
    $personas = $null
    $step = '1c. Customer personas noted'
    try {
        Write-Host "`n$step" -ForegroundColor Cyan
        $session = Connect-DemoStaff -BaseUrl $BaseUrl -StaffUsername $StaffUsername @azure
        $personas = Get-CustomerPersonas -BaseUrl $BaseUrl -Token $session.Token
        $seeded = @(Get-PackPersonaHandles)
        $taken = @($personas.Values | Where-Object { $_.Handle -in $seeded } | ForEach-Object { "@$($_.Handle)" })
        if ($taken) { throw "staff made $($taken -join ', '), but the demo pack seeds a persona with the same handle, so the seeds would overwrite its profile. No persona was changed. Give the staff-made persona another handle (the server refuses that once the persona has been used: then this exercise cannot take the demo pack)" }
        if ($personas.Count) {
            ConvertTo-Json -InputObject $personas -Depth 5 | Set-Content -LiteralPath $SnapshotPath -Encoding utf8
            Write-Host "    Saved as they are now: $SnapshotPath" -ForegroundColor DarkGray
        }
        $names = @($personas.Values | ForEach-Object { "@$($_.Handle)" }) -join ', '
        Write-Host "  [PASS] $step — $(if ($personas.Count) { "$($personas.Count) made by staff: $names" } else { 'none made by staff, so nothing to protect' })" -ForegroundColor Green

        $step = '1d. Scheduled items unscheduled'
        Write-Host "`n$step" -ForegroundColor Cyan
        $result = Clear-ScheduledItems -BaseUrl $BaseUrl -Token $session.Token
        if (-not $result.Ok) { throw $result.Detail }
        Write-Host "  [PASS] $step — $($result.Detail)" -ForegroundColor Green

        $step = '1e. Channels set'
        Write-Host "`n$step" -ForegroundColor Cyan
        $result = Set-DemoChannels -BaseUrl $BaseUrl -Token $session.Token -PlannerUsername $PlannerUsername -SkipNews:$SkipNews @azure
        if (-not $result.Ok) { throw $result.Detail }
        Write-Host "  [PASS] $step — $($result.Detail)" -ForegroundColor Green
        return [pscustomobject]@{ Failed = $null; Personas = $personas }
    }
    catch {
        Write-Host "  [FAIL] $step — $($_.Exception.Message)" -ForegroundColor Red
        return [pscustomobject]@{ Failed = $step; Personas = $personas }
    }
    finally { if ($session) { Disconnect-StaffSession -BaseUrl $BaseUrl -Token $session.Token; $session.Token = $null } }
}

function Test-CustomerPersonasKept {
    <# Step 5b: the customer personas as 1c noted them? Returns @{ Ok; Detail }. Signs out whatever happens. #>
    param([string] $BaseUrl, [string] $StaffUsername, [System.Collections.IDictionary] $Before, [string] $SnapshotPath, [string] $Subscription, [string] $ResourceGroup, [string] $WebAppName)
    if ($Before.Count -eq 0) { return [pscustomobject]@{ Ok = $true; Detail = 'there were none to protect' } }
    $session = $null
    try {
        $session = Connect-DemoStaff -BaseUrl $BaseUrl -StaffUsername $StaffUsername -Subscription $Subscription -ResourceGroup $ResourceGroup -WebAppName $WebAppName
        $after = Get-CustomerPersonas -BaseUrl $BaseUrl -Token $session.Token
        $differences = @(Compare-CustomerPersonas -Before $Before -After $after)
        if ($differences) { return [pscustomobject]@{ Ok = $false; Detail = "this run changed the customer's set-up: $($differences -join '; '). Put it back in the console BEFORE you run the reset again: the next run compares with what it finds then. The values before are in $SnapshotPath" } }
        return [pscustomobject]@{ Ok = $true; Detail = "all $($Before.Count) unchanged, with their accounts" }
    }
    catch { return [pscustomobject]@{ Ok = $false; Detail = "could not compare them: $($_.Exception.Message.TrimEnd(".")). Check them in the console against $SnapshotPath BEFORE you run the reset again" } }
    finally { if ($session) { Disconnect-StaffSession -BaseUrl $BaseUrl -Token $session.Token; $session.Token = $null } }
}

function Write-StarterStoriesNext {
    <# After a reset that passed: what Portal's starter stories need before go-live (Test-DemoReady.ps1 check 17). #>
    param([switch] $SkipNews)
    if ($SkipNews) {
        Write-Host 'NEXT: Portal is on. -SkipNews left the news as it was, Portal''s starter stories included, except that step 1 put any scheduled one back to draft, and a draft never publishes. Portal shows them only while News is on; check 17 above reports them then. For a fresh set, run the reset without -SkipNews, then a controller or planner chooses Add starter stories in Portal set-up.' -ForegroundColor Yellow
        return
    }
    Write-Host 'NEXT: Portal is on, and step 3 archived its starter stories with the rest of the news, so its Top Stories show only the demo''s news articles. Before go-live, a controller or planner opens Portal set-up and chooses Add starter stories (the first few publish, the rest are scheduled an hour apart from the clock then). Then run Test-DemoReady.ps1 again, with this run''s -ApiHost (and -AllowLiveProvider if you used it): check 17 warns until they are added.' -ForegroundColor Yellow
}

function Get-SampleStormCommand {
    <#
        The loader's command for this run's exercise: its -ApiHost and -StaffUsername, and on a production host the
        arguments Add-SampleStorm.ps1 needs there (-Production, -ExerciseId and production's app), since it defaults
        to UAT. None of them is a secret.
    #>
    param([string] $ApiHost, [string] $StaffUsername, [string] $ExerciseId, [string] $Subscription, [string] $ResourceGroup, [string] $WebAppName)
    $command = "pwsh scripts/uat/Add-SampleStorm.ps1 -ApiHost $ApiHost -StaffUsername $StaffUsername"
    if ($ApiHost -match '(^|[.-])prod([.-]|$)') {
        $command += " -Production -ExerciseId $(if ($ExerciseId) { $ExerciseId } else { '<the demo exercise id>' })"
        if ($Subscription) { $command += " -Subscription $Subscription" }
        if ($ResourceGroup) { $command += " -ResourceGroup $ResourceGroup" }
        if ($WebAppName) { $command += " -WebAppName $WebAppName" }
    }
    return "$command -WarningInMinutes N"
}

function Write-SampleStormNext {
    <# After a reset that passed: the weather sample storm is gone, and how to load it (Test-DemoReady.ps1 check 18). #>
    param([string] $Command)
    Write-Host "NEXT: the weather sample storm, if this demo shows it. Step 1 unscheduled any loaded storm and step 3 archived and freed it, so load it after this reset, for THIS exercise: $Command (add -WhatIf first: it shows each time). -WarningInMinutes N puts the warning N minutes from the load (with N of 60 or less the forecast and the watch are overdue and go out at once, and the watch raises its advisory alert). README-seed.md, The sample storm, has the worked example. Then run Test-DemoReady.ps1 again, with this run's -ApiHost: check 18 lists when the watch and the warning publish (it warns until the storm is loaded), and checks 14 and 15 let the storm's own items, alerts and post through." -ForegroundColor Yellow
}

function Get-DemoResetPlan {
    <# The steps after step 1: name, script and arguments. -WhatIf swaps in each script's own preview. #>
    param(
        [string] $ApiHost, [string] $SiteUrl, [string] $StaffUsername, [string] $ExerciseId, [switch] $AutoConfirmResponses,
        [switch] $ReloadFiredRunSheet, [switch] $AllowLiveProvider, [switch] $WhatIf, [string] $Subscription, [string] $ResourceGroup,
        [string] $WebAppName, [string] $ReadyJsonPath, [switch] $SkipNews, [string] $SqlServer, [string] $Database
    )
    $resetArguments = @{ ApiHost = $ApiHost; SiteUrl = $SiteUrl; Subscription = $Subscription; ResourceGroup = $ResourceGroup; WebAppName = $WebAppName }
    if ($WhatIf) { $resetArguments['CheckOnly'] = $true }
    elseif ($AutoConfirmResponses) { $resetArguments['AutoConfirmResponses'] = $true }

    $clearArguments = @{ ApiHost = $ApiHost; Subscription = $Subscription }
    if ($WhatIf) { $clearArguments['WhatIf'] = $true }
    if ($SkipNews) { $clearArguments['KeepNews'] = $true }
    if ($SqlServer) { $clearArguments['SqlServer'] = $SqlServer }
    if ($Database) { $clearArguments['Database'] = $Database }

    $seedArguments = @{ ApiHost = $ApiHost; SiteUrl = $SiteUrl; StaffUsername = $StaffUsername; RunSheet = 'exceptMsel' }
    if ($ReloadFiredRunSheet) { $seedArguments['ReloadFiredRunSheet'] = $true }
    if ($WhatIf) { $seedArguments['WhatIf'] = $true }

    # -NoTranscript: this script's transcript already holds the news seed's output.
    $newsArguments = @{ ApiHost = $ApiHost; SiteUrl = $SiteUrl; StaffUsername = $StaffUsername; NoTranscript = $true }
    if ($WhatIf) { $newsArguments['WhatIf'] = $true }

    $readyArguments = @{ ApiHost = $ApiHost; SiteUrl = $SiteUrl; StaffUsername = $StaffUsername; Subscription = $Subscription; ResourceGroup = $ResourceGroup; WebAppName = $WebAppName; Json = $true; JsonPath = $ReadyJsonPath }
    if ($ExerciseId) { $readyArguments['ExerciseId'] = $ExerciseId }
    if ($AllowLiveProvider) { $readyArguments['AllowLiveProvider'] = $true }
    if ($SkipNews) { $readyArguments['SkipNews'] = $true }
    # Step 6 runs only after step 2 passed, and step 2 fails when the server did not apply auto-confirm.
    if ($AutoConfirmResponses -and -not $WhatIf) { $readyArguments['AutoConfirmApplied'] = $true }

    # The step numbers are fixed: with -SkipNews there is no step 5, and the pre-flight is still step 6.
    @(
        [pscustomobject]@{ Number = 2; Name = 'Engine re-seed'; Script = 'Reset-DemoState.ps1'; Arguments = $resetArguments; Run = $true }
        [pscustomobject]@{ Number = 3; Name = 'Clear old content'; Script = 'Clear-DemoContent.ps1'; Arguments = $clearArguments; Run = $true }
        [pscustomobject]@{ Number = 4; Name = 'Seed the demo'; Script = 'Seed-DemoContent.ps1'; Arguments = $seedArguments; Run = $true }
        if (-not $SkipNews) { [pscustomobject]@{ Number = 5; Name = 'Seed the news'; Script = 'Seed-DemoNews.ps1'; Arguments = $newsArguments; Run = $true } }
        [pscustomobject]@{ Number = 6; Name = 'Pre-flight'; Script = 'Test-DemoReady.ps1'; Arguments = $readyArguments; Run = (-not $WhatIf) }
    )
}

function Invoke-DemoReset {
    <# The whole run. Returns the exit code: 0 when every step passed (or every preview ran), 1 otherwise. #>
    [CmdletBinding()]
    param(
        [switch] $WhatIf,
        [Parameter(Mandatory)] [string] $ApiHost,
        [string] $SiteUrl,
        [Parameter(Mandatory)] [string] $StaffUsername,
        [string] $PlannerUsername = 'planner1',
        [string] $ExerciseId,
        [switch] $AutoConfirmResponses = $true,
        [switch] $ReloadFiredRunSheet,
        [switch] $AllowLiveProvider,
        [switch] $SkipNews,
        [int] $RestartTimeoutMinutes = 15,
        [int] $PollSeconds = 20,
        [Parameter(Mandatory)] [string] $LogDirectory,
        [string] $Subscription,
        [string] $ResourceGroup,
        [string] $WebAppName,
        [string] $SqlServer,
        [string] $Database
    )
    $ProgressPreference = 'SilentlyContinue'
    # Normalized once, before any network call; only the bare host goes to the other scripts.
    try { $resolved = Resolve-ApiHost -ApiHost $ApiHost }
    catch { Write-Host $_.Exception.Message -ForegroundColor Red; return 1 }
    $baseUrl = $resolved.BaseUrl
    $ApiHost = $resolved.Host

    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    if (-not (Test-Path -LiteralPath $LogDirectory)) { New-Item -ItemType Directory -Force -Path $LogDirectory | Out-Null }
    $logPath = Join-Path $LogDirectory "demo-reset-$stamp.log"
    $readyJson = Join-Path $LogDirectory "demo-ready-$stamp.json"
    $snapshotPath = Join-Path $LogDirectory "personas-before-$stamp.json"
    Start-Transcript -LiteralPath $logPath -UseMinimalHeader | Out-Null
    $exitCode = 1
    try {
        $mode = if ($WhatIf) { 'WHATIF: plan and previews only, nothing is written' } else { 'live' }
        Write-Host "Pulse demo reset — $baseUrl — $mode" -ForegroundColor Cyan
        Write-Host "  Transcript: $logPath" -ForegroundColor DarkGray

        $planArguments = @{
            ApiHost = $ApiHost; SiteUrl = $SiteUrl; StaffUsername = $StaffUsername; ExerciseId = $ExerciseId
            AutoConfirmResponses = $AutoConfirmResponses; ReloadFiredRunSheet = $ReloadFiredRunSheet
            AllowLiveProvider = $AllowLiveProvider; WhatIf = $WhatIf; SkipNews = $SkipNews
            Subscription = $Subscription; ResourceGroup = $ResourceGroup; WebAppName = $WebAppName; ReadyJsonPath = $readyJson
            SqlServer = $SqlServer; Database = $Database
        }
        $plan = @(Get-DemoResetPlan @planArguments)

        Write-Host "`nPlan:" -ForegroundColor Cyan
        Write-Host '  1. Runtime reset: POST /api/steering/runtime-state/reset (story 18); on 404, Reset-DemoState.ps1 -Restart, then poll until the new process serves; then white noise off and settled'
        Write-Host "     First: unschedule every scheduled item. Then: note the customer personas; channels exactly Social, News, Weather, Portal (as $PlannerUsername, only if they are not)"
        foreach ($step in $plan) {
            $note = if ($step.Run) { '' } else { '   (not run with -WhatIf)' }
            Write-Host "  $($step.Number). $($step.Name): $($step.Script) $(Format-StepArguments $step.Arguments)$note"
        }

        $failures = [System.Collections.Generic.List[string]]::new()
        Write-Host "`n1. Runtime reset" -ForegroundColor Cyan
        if ($WhatIf) {
            # The preview is often the first command on demo morning, when serverless SQL is paused: wait as step 1 does.
            $health = Wait-ApiStatus -BaseUrl $baseUrl -Path '/health'
            $ready = if ($health -eq 200) { Wait-ApiStatus -BaseUrl $baseUrl -Path '/health/ready' } else { 0 }
            $awake = $health -eq 200 -and $ready -eq 200
            if (-not $awake) { Write-Host "    $(if ($health -ne 200) { "/health -> $health after 2 min: the App Service is down or still starting" } else { "/health/ready -> $ready after 2 min: serverless SQL has not woken; run again in a minute" })." -ForegroundColor Yellow }
            if ($ExerciseId) {
                # Before any sign-in (an anonymous GET), so that it never previews another exercise. If the API did not
                # wake, the exercise cannot be checked, so the preview stops: it would otherwise sign in somewhere unchecked.
                if (-not $awake) { Write-Host "  [FAIL] 1. Runtime reset — could not check -ExerciseId: the API is not answering (above)" -ForegroundColor Red; Write-Host 'WHATIF STOPPED: no preview was run.' -ForegroundColor Red; return 1 }
                $mismatch = try { Get-ExerciseMismatch -BaseUrl $baseUrl -ExerciseId $ExerciseId } catch { $_.Exception.Message }
                if ($mismatch) { Write-Host "  [FAIL] 1. Runtime reset — $mismatch" -ForegroundColor Red; Write-Host 'WHATIF STOPPED: no preview was run.' -ForegroundColor Red; return 1 }
                Write-Host "    -ExerciseId is the exercise bound to $baseUrl." -ForegroundColor DarkGray
            }
            Write-Host '    WhatIf: would unschedule every content item still scheduled, on any channel, naming each. Now (read-only):'
            $listing = if ($awake) { Show-ScheduledItems -BaseUrl $baseUrl -StaffUsername $StaffUsername -Subscription $Subscription -ResourceGroup $ResourceGroup -WebAppName $WebAppName }
            else { [pscustomobject]@{ Ok = $false; Detail = 'the scheduled items could not be listed: the API is not answering (above)' } }
            if ($listing.Ok) { Write-Host "  [PASS] 1. Scheduled items (preview) — $($listing.Detail)" -ForegroundColor Green }
            else {
                Write-Host "  [FAIL] 1. Scheduled items (preview) — $($listing.Detail)" -ForegroundColor Red
                $failures.Add('1. Scheduled items (preview)')
            }
            Write-Host '    WhatIf: would POST /api/steering/runtime-state/reset as a staff controller (nothing sent).'
            Write-Host '    WhatIf: would then PUT /api/staff/noise { level: off } and wait until postedCount is still for 10 s.'
            Write-Host '    WhatIf: would then read the customer personas (staff-made) and their accounts, to compare after step 5.'
            Write-Host "    WhatIf: would then set the channels to exactly Social, News, Weather and Portal$(if ($SkipNews) { ' (News left as it is: -SkipNews)' }), as $PlannerUsername, if they are not already."
            Write-Host '    To see the personas and channels as they are now, run Test-DemoReady.ps1 (read-only) yourself; this preview does not.'
        }
        else {
            $resetArguments = @{
                BaseUrl = $baseUrl; StaffUsername = $StaffUsername; ApiHost = $ApiHost; SiteUrl = $SiteUrl; Subscription = $Subscription
                ResourceGroup = $ResourceGroup; WebAppName = $WebAppName; RestartTimeoutMinutes = $RestartTimeoutMinutes; PollSeconds = $PollSeconds; ExerciseId = $ExerciseId
            }
            $result = Invoke-RuntimeReset @resetArguments
            if ($result.Ok) { Write-Host "  [PASS] 1. Runtime reset — $($result.Detail)" -ForegroundColor Green }
            else {
                Write-Host "  [FAIL] 1. Runtime reset — $($result.Detail)" -ForegroundColor Red
                $failures.Add('1. Runtime reset')
            }
            if ($failures.Count -eq 0) {
                Write-Host "`n1b. White noise off (before Clear-DemoContent.ps1 picks its cutoff)" -ForegroundColor Cyan
                $noise = Stop-WhiteNoise -BaseUrl $baseUrl -StaffUsername $StaffUsername -Subscription $Subscription -ResourceGroup $ResourceGroup -WebAppName $WebAppName
                if ($noise.Ok) { Write-Host "  [PASS] 1b. White noise off — $($noise.Detail)" -ForegroundColor Green }
                else {
                    Write-Host "  [FAIL] 1b. White noise off — $($noise.Detail)" -ForegroundColor Red
                    $failures.Add('1b. White noise off')
                }
            }
            if ($failures.Count -eq 0) {
                $setup = Invoke-DemoSetup -BaseUrl $baseUrl -StaffUsername $StaffUsername -PlannerUsername $PlannerUsername -SkipNews:$SkipNews -SnapshotPath $snapshotPath -Subscription $Subscription -ResourceGroup $ResourceGroup -WebAppName $WebAppName
                if ($setup.Failed) { $failures.Add($setup.Failed) }
            }
        }

        foreach ($step in $plan) {
            if ($failures.Count -and -not $WhatIf) { break }
            if ($step.Number -eq 6 -and -not $WhatIf) {
                # After every step that writes, before the pre-flight.
                Write-Host "`n5b. Customer personas unchanged" -ForegroundColor Cyan
                $kept = Test-CustomerPersonasKept -BaseUrl $baseUrl -StaffUsername $StaffUsername -Before $setup.Personas -SnapshotPath $snapshotPath -Subscription $Subscription -ResourceGroup $ResourceGroup -WebAppName $WebAppName
                if (-not $kept.Ok) {
                    Write-Host "  [FAIL] 5b. Customer personas unchanged — $($kept.Detail)" -ForegroundColor Red
                    $failures.Add('5b. Customer personas unchanged')
                    break
                }
                Write-Host "  [PASS] 5b. Customer personas unchanged — $($kept.Detail)" -ForegroundColor Green
            }
            Write-Host "`n$($step.Number). $($step.Name): $($step.Script) $(Format-StepArguments $step.Arguments)" -ForegroundColor Cyan
            if (-not $step.Run) { Write-Host '    WhatIf: not run (it would only report the state before the reset).'; continue }
            $code = 1
            $reason = $null
            try { $code = Invoke-DemoScript -Name $step.Script -Arguments $step.Arguments }
            catch { $reason = Get-PrintableText $_.Exception.Message -Max 400 }
            if ($null -eq $reason -and $code -eq 0) { Write-Host "  [PASS] $($step.Number). $($step.Name) — $($step.Script) exited 0" -ForegroundColor Green; continue }
            $why = if ($reason) { "it stopped with an error: $reason" } else { "exited $code" }
            Write-Host "  [FAIL] $($step.Number). $($step.Name) — $($step.Script) $why" -ForegroundColor Red
            $failures.Add("$($step.Number). $($step.Name) ($($step.Script))")
        }

        Write-Host ''
        if ($failures.Count -eq 0) {
            if ($WhatIf) { Write-Host 'WHATIF DONE — every preview ran; nothing was written. Run again without -WhatIf to reset.' -ForegroundColor Green }
            else {
                Write-Host "DEMO RESET DONE — every step passed, and Test-DemoReady says READY ($readyJson)." -ForegroundColor Green
                Write-StarterStoriesNext -SkipNews:$SkipNews
                Write-SampleStormNext -Command (Get-SampleStormCommand -ApiHost $ApiHost -StaffUsername $StaffUsername -ExerciseId $ExerciseId -Subscription $Subscription -ResourceGroup $ResourceGroup -WebAppName $WebAppName)
            }
            $exitCode = 0
        }
        elseif ($WhatIf) {
            Write-Host "WHATIF — $($failures.Count) preview(s) failed: $($failures -join '; ')." -ForegroundColor Red
        }
        else {
            if ($failures[0] -notmatch '^1\. ') {
                Set-EngineTierAfterFailure -BaseUrl $baseUrl -StaffUsername $StaffUsername -Subscription $Subscription -ResourceGroup $ResourceGroup -WebAppName $WebAppName
            }
            $personasInDoubt = $failures[0] -like '5b.*'
            if ($failures[0] -match '^[2-5]\. ') {
                # A step that writes failed, so 5b did not run: a persona it changed must not become the next run's baseline.
                $kept = Test-CustomerPersonasKept -BaseUrl $baseUrl -StaffUsername $StaffUsername -Before $setup.Personas -SnapshotPath $snapshotPath -Subscription $Subscription -ResourceGroup $ResourceGroup -WebAppName $WebAppName
                Write-Host "  [$(if ($kept.Ok) { 'PASS' } else { 'FAIL' })] 5b. Customer personas unchanged — $($kept.Detail)" -ForegroundColor $(if ($kept.Ok) { 'Green' } else { 'Red' })
                $personasInDoubt = -not $kept.Ok
            }
            $firstSteps = @('1. Runtime reset', '1b. White noise off', '1c. Customer personas noted', '1d. Scheduled items unscheduled', '1e. Channels set')
            $at = $firstSteps.IndexOf($failures[0])
            $remaining = @(if ($at -ge 0) { $firstSteps | Select-Object -Skip ($at + 1) }) + @($plan | Where-Object { $_.Number -gt [int] [regex]::Match($failures[0], '^\d+').Value } | ForEach-Object { "$($_.Number). $($_.Name)" })
            Write-Host "STOPPED at step $($failures[0]). Not run: $(if ($remaining) { $remaining -join ', ' } else { 'nothing' }). $(if ($personasInDoubt) { "FIRST check the customer personas against $snapshotPath and put back what changed (5b, above). Then fix" } else { 'Fix' }) the cause and run again (every step is safe to re-run; the pause tier was set to engine above if the failure came after step 1)." -ForegroundColor Red
        }
    }
    finally {
        Stop-Transcript | Out-Null
    }
    return $exitCode
}

# Dot-sourcing (the Pester tests) loads the functions above and stops here.
if ($MyInvocation.InvocationName -eq '.') { return }

$runArguments = @{
    WhatIf = $WhatIf; ApiHost = $ApiHost; SiteUrl = $SiteUrl; StaffUsername = $StaffUsername; PlannerUsername = $PlannerUsername; ExerciseId = $ExerciseId
    AutoConfirmResponses = $AutoConfirmResponses; ReloadFiredRunSheet = $ReloadFiredRunSheet; AllowLiveProvider = $AllowLiveProvider
    SkipNews = $SkipNews
    RestartTimeoutMinutes = $RestartTimeoutMinutes; PollSeconds = $PollSeconds; LogDirectory = $LogDirectory
    Subscription = $Subscription; ResourceGroup = $ResourceGroup; WebAppName = $WebAppName
    SqlServer = $SqlServer; Database = $Database
}
$exitCode = Invoke-DemoReset @runArguments | Select-Object -Last 1
exit ([int] $exitCode)
