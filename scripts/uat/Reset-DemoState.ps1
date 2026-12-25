#Requires -Version 7.0

<#
.SYNOPSIS
    Puts Pulse UAT into a known, demo-ready state and reports what it found.

.DESCRIPTION
    Run it before every rehearsal and before the demo. It:

      1. Checks the API is alive (/health) and the database reachable (/health/ready).
      2. Checks the deployed code and the database schema agree: /api/exercise-context must return 200
         for the UAT host. A 5xx there is what the 2026-08-03 silent migration failure looked like, while
         both health checks stayed green.
      3. Only with -Restart: restarts the App Service, then STOPS. Engine state (loop registration,
         storylines, autonomy overrides, the kill switch) lives in process memory, so a restart clears
         whatever the last rehearsal left behind. Until story 18 is deployed the pause tier and the scenario
         clock are in memory too, and a restart clears them. AFTER STORY 18 (DF-28) A RESTART NO LONGER
         CLEARS THE PAUSE TIER, THE SCENARIO CLOCK OR THE OVERLAY: they are kept per exercise and come back
         on start, so a world left FROZEN stays frozen. The clean slate is then POST
         /api/steering/runtime-state/reset, which Invoke-DemoReset.ps1 runs first (and falls back to -Restart
         while the route answers 404).
         The old process keeps serving for several minutes, and the new one starts empty. On 2026-10-07 a
         seed sent straight after a restart landed on the old process and vanished at the handover ~6 minutes
         later. So after -Restart, wait ~8 minutes and run the script again without it (Invoke-DemoReset.ps1
         polls for the new process instead).
      4. Re-seeds the engine (POST /api/ops/seed-engine-content): registers the reaction loop and rebuilds
         the starter storyline at scenario minute 0. Persona rows are reused, never duplicated (but see the
         one-time rename below). With -AutoConfirmResponses, a PIO post that plausibly answers the storyline
         addresses it straight away.
      5. Optionally binds a participant account to a posting persona (-ParticipantUsername with
         -PersonaHandle), so the participant's composer is present.
      6. Confirms the session-gated routes the demo uses answer 401 (wired), never 404 (dead).

    Posts, accounts and other persisted rows are NOT touched.

    ONE-TIME RENAME after the deploy of the 2026-10-13 fiction rename (Fulton County -> Kestrel County,
    Newsline 7 -> Metro Desk 9): the first run's re-seed renames the existing @FulcoEM and @Newsline7
    personas IN PLACE to @KestrelCoEM and @MetroDesk9. The handle always changes; the display name and bio
    change only if staff had not edited them. Ids, posts and participant bindings are kept. That run
    reports personasRenamed: 2 as a 'Seed modified rows' WARN, and the server note it prints lists each
    rename and anything it kept (a staff-edited name or bio, a location still naming the old fiction).
    Every later run reports 0. A 'Retired handles left' WARN means a row could not be renamed because its
    new handle already exists; check that exercise's personas by hand.
      - PIO: a PIO bound to @FulcoEM stays bound, now as @KestrelCoEM. If the binding is missing, re-bind
        with -ParticipantUsername <name> -PersonaHandle KestrelCoEM, then sign that participant out and in.
      - Drafts: review drafts queued before the rename still address @FulcoEM / @Newsline7 and fail to
        publish. After this first re-seed, run Clear-DemoContent.ps1 (try -WhatIf first). It vetoes Queued
        and Held drafts of every storyline except the one just seeded, which covers all pre-rename drafts,
        and archives posts created before -Before as usual. It leaves drafts that are counting down alone
        and reports them; veto those in the console.
      - Not touched: the exercise's outlet names (Exercise.OutletNamesJson; if it says "Newsline 7", change
        it in exercise settings) and the text of old posts.

    The bootstrap secret comes from $env:PULSE_BOOTSTRAP_SECRET if set, otherwise from the App Service's
    settings through YOUR az login. It is held in memory, sent only as the X-Bootstrap-Secret header, and
    never printed, logged or written to disk. The UAT runbook forbids pasting it into an agent session;
    this script exists so nobody has to.

.PARAMETER CheckOnly
    Read-only: run checks 1, 2 and 6, change nothing, need no secret and no az login.

.PARAMETER Restart
    Restart the App Service and stop (step 3); run again without it ~8 minutes later. Use it to clear the
    autonomy and kill-switch state that a rehearsal left behind. Before story 18 it also clears the pause tier
    and the scenario clock. After story 18 (DF-28) a restart no longer clears the pause tier, the scenario
    clock or the overlay (they are persisted): use POST /api/steering/runtime-state/reset for that, which
    Invoke-DemoReset.ps1 runs as its first step.

.PARAMETER NoRestart
    Accepted for old command lines and ignored: restarting is now opt-in (-Restart).

.PARAMETER ResponseWindowMinutes
    Scenario minutes of participant silence before the storyline escalates. Omit for the server's
    demo-tuned default (3). The server clamps it to 1–180.

.PARAMETER AutoConfirmResponses
    Let a participant post that plausibly answers the storyline address it without a controller confirming
    the match (the response-matching opt-in; the engine never turns it on itself). Demo beat 4 needs it: the
    console has no confirm button yet, so without it a PIO's statement only SLOWS the escalation. Matching
    is keyword-based: the post should carry #WaterIssues or the expectation's wording (water, safety, an
    official statement). Needs the engine-runtime/06 build (#415); an older server ignores the field, and
    the script then reports FAIL.

.PARAMETER ParticipantUsername
    With -PersonaHandle: bind this participant account to that persona (idempotent; re-binding a
    different persona replaces the old binding and the response says which).

.PARAMETER PersonaHandle
    The persona to bind. For the PIO demo use KestrelCoEM: the starter storyline's silence test waits for
    "an official statement from Kestrel County Emergency Management". Avoid the citizen personas
    (mvega_fh, tbrandt41, kwardFH, dreyes_fh): the engine writes as them, so the participant would see the
    engine posting under their own name. The participant must sign out and back in afterwards, because a
    session keeps the persona it signed in with.

.EXAMPLE
    pwsh scripts/uat/Reset-DemoState.ps1 -CheckOnly

.EXAMPLE
    pwsh scripts/uat/Reset-DemoState.ps1

.EXAMPLE
    pwsh scripts/uat/Reset-DemoState.ps1 -AutoConfirmResponses     # the demo setting, once #415 is deployed

.EXAMPLE
    pwsh scripts/uat/Reset-DemoState.ps1 -ParticipantUsername pio1 -PersonaHandle KestrelCoEM

.EXAMPLE
    pwsh scripts/uat/Reset-DemoState.ps1 -Restart     # then, ~8 minutes later: pwsh scripts/uat/Reset-DemoState.ps1
#>
[CmdletBinding()]
param(
    [switch] $CheckOnly,
    [switch] $Restart,
    [switch] $NoRestart,
    [ValidateRange(1, 180)] [int] $ResponseWindowMinutes,
    [switch] $AutoConfirmResponses,
    [string] $ParticipantUsername,
    [string] $PersonaHandle,

    # UAT defaults (infrastructure/parameters/uat.bicepparam). The exercise is bound to the API's own host,
    # not pulse-uat.cobrasoftware.com — see docs/features/login/06-uat-goLive-config-runbook.md, step 4.
    [string] $ApiHost = 'app-pulse-api-uat-dynamis.azurewebsites.net',
    [string] $SiteUrl = 'https://pulse-uat.cobrasoftware.com',
    [string] $Subscription = '2a127d53-c9bf-471a-8196-3155eae6cb1b',
    [string] $ResourceGroup = 'rg-pulse-uat-centralus',
    [string] $WebAppName = 'app-pulse-api-uat-dynamis'
)

$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/Common.ps1"
$api = "https://$ApiHost"
$results = [System.Collections.Generic.List[object]]::new()

function Add-Result([string] $Check, [ValidateSet('PASS', 'WARN', 'FAIL')] [string] $Status, [string] $Detail) {
    $results.Add([pscustomobject]@{ Check = $Check; Status = $Status; Detail = $Detail })
    $color = @{ PASS = 'Green'; WARN = 'Yellow'; FAIL = 'Red' }[$Status]
    Write-Host ("  [{0}] {1} — {2}" -f $Status, $Check, $Detail) -ForegroundColor $color
}

function Invoke-Probe([string] $Path, [string] $Method = 'GET', [hashtable] $Headers = @{}, [string] $Body) {
    $params = @{ Uri = "$api$Path"; Method = $Method; Headers = $Headers; TimeoutSec = 90; SkipHttpErrorCheck = $true }
    if ($Body) { $params.Body = $Body; $params.ContentType = 'application/json' }
    try { return Invoke-WebRequest @params } catch { return $null }
}

function Wait-ForStatus([string] $Path, [int[]] $Accept, [int] $Attempts, [int] $DelaySeconds) {
    for ($i = 1; $i -le $Attempts; $i++) {
        $response = Invoke-Probe $Path
        $code = if ($response) { [int] $response.StatusCode } else { 0 }
        if ($Accept -contains $code) { return $response }
        if ($i -lt $Attempts) {
            Write-Host "    $Path -> $code (attempt $i/$Attempts), retrying in ${DelaySeconds}s…" -ForegroundColor DarkGray
            Start-Sleep -Seconds $DelaySeconds
        }
    }
    return $response
}

function Test-ApiAndSchema([int] $Attempts) {
    $health = Wait-ForStatus '/health' -Accept 200 -Attempts $Attempts -DelaySeconds 10
    if ($health -and $health.StatusCode -eq 200) { Add-Result 'API alive' PASS '/health -> 200' }
    else { Add-Result 'API alive' FAIL "/health -> $($health.StatusCode) — the App Service is down or still cold-starting"; return $false }

    $ready = Wait-ForStatus '/health/ready' -Accept 200 -Attempts 6 -DelaySeconds 10
    if ($ready -and $ready.StatusCode -eq 200) { Add-Result 'Database reachable' PASS '/health/ready -> 200' }
    else { Add-Result 'Database reachable' FAIL "/health/ready -> $($ready.StatusCode) — serverless SQL may be resuming; re-run in a minute" }

    # Reads [Exercises] through the full model: a code/schema mismatch shows up here and nowhere else.
    $context = Wait-ForStatus '/api/exercise-context' -Accept 200, 404 -Attempts 3 -DelaySeconds 10
    switch ([int] $context.StatusCode) {
        200 {
            $exercise = $context.Content | ConvertFrom-Json
            Add-Result 'Schema matches code' PASS "exercise '$($exercise.exerciseName)' resolves for $ApiHost"
            if ($exercise.status -eq 'live') { Add-Result 'Exercise is live' PASS 'status = live (Freeze works only in a live world)' }
            else { Add-Result 'Exercise is live' WARN "status = $($exercise.status) — Freeze is refused (409) outside a live world" }
            return $true
        }
        404 { Add-Result 'Schema matches code' FAIL "no exercise is bound to $ApiHost — run the bootstrap (runbook step 4)"; return $false }
        default { Add-Result 'Schema matches code' FAIL "/api/exercise-context -> $($context.StatusCode). The deployed code and the database disagree; check the last Deploy Backend run's migration step for 'Msg' lines."; return $false }
    }
}

function Test-Wiring {
    # Session-gated: an anonymous call must be refused (401). 404 means the route was never mapped.
    $routes = '/api/engine/settings', '/api/engine/review-queue', '/api/engine/usage', '/api/steering/pause-tier', '/api/overlay-state'
    $bad = foreach ($route in $routes) {
        $code = [int] (Invoke-Probe $route).StatusCode
        if ($code -ne 401) { "$route -> $code" }
    }
    if ($bad) { Add-Result 'Demo routes wired' FAIL ($bad -join '; ') }
    else { Add-Result 'Demo routes wired' PASS "$($routes.Count) session-gated routes answer 401, none 404" }
}

function Get-BootstrapSecret {
    if ($env:PULSE_BOOTSTRAP_SECRET) { return $env:PULSE_BOOTSTRAP_SECRET }
    $value = Invoke-Az webapp config appsettings list --resource-group $ResourceGroup --name $WebAppName `
        --subscription $Subscription --query "[?name=='Authentication__Bootstrap__Secret'].value | [0]" -o tsv
    if ([string]::IsNullOrWhiteSpace($value)) {
        throw "$WebAppName has no Authentication__Bootstrap__Secret setting. Set PULSE_BOOTSTRAP_SECRET instead."
    }
    return $value.Trim()
}

Write-Host "Pulse UAT demo reset — $api" -ForegroundColor Cyan
Write-Host "`n1-2. Health and schema" -ForegroundColor Cyan
$healthy = Test-ApiAndSchema -Attempts 3

if ($CheckOnly) {
    Write-Host "`n6. Wiring" -ForegroundColor Cyan
    Test-Wiring
}
elseif ($Restart) {
    Write-Host "`n3. Restart the App Service (clears in-memory engine and autonomy state; the pause tier and clock only before story 18)" -ForegroundColor Cyan
    try {
        Invoke-Az webapp restart --resource-group $ResourceGroup --name $WebAppName --subscription $Subscription | Out-Null
        Write-Host "  [PASS] Restart — $WebAppName restart requested" -ForegroundColor Green
    }
    catch {
        Write-Host "  [FAIL] Restart — $($_.Exception.Message)" -ForegroundColor Red
        exit 1
    }
    Write-Host ''
    Write-Host 'RESTARTED — not seeded yet, on purpose.' -ForegroundColor Yellow
    Write-Host '  The old process keeps serving for several minutes and the new one starts with an empty engine, so a'
    Write-Host '  seed sent now would be lost at the handover. Wait ~8 minutes, then run this script again without -Restart.'
    Write-Host '  Once story 18 is deployed, a restart no longer clears the pause tier or the scenario clock (DF-28): use'
    Write-Host '  Invoke-DemoReset.ps1, which calls POST /api/steering/runtime-state/reset.'
    exit 3
}

if (-not $CheckOnly) {
    Write-Host "`n4. Re-seed the engine" -ForegroundColor Cyan
    $secret = $null
    try {
        $secret = Get-BootstrapSecret
        $headers = @{ 'X-Bootstrap-Secret' = $secret }

        $seedBody = @{ hostname = $ApiHost }
        if ($PSBoundParameters.ContainsKey('ResponseWindowMinutes')) { $seedBody.responseWindowMinutes = $ResponseWindowMinutes }
        if ($AutoConfirmResponses) { $seedBody.autoConfirmResponses = $true }

        # The seed is idempotent (loop registration replaced, personas reused), so a transient server or
        # connection failure is safe to retry. On 2026-10-07 a single Azure SQL login reset mid-seed
        # returned 500, and the next call would have succeeded.
        $seed = $null
        for ($attempt = 1; $attempt -le 3; $attempt++) {
            $seed = Invoke-Probe '/api/ops/seed-engine-content' -Method POST -Headers $headers -Body ($seedBody | ConvertTo-Json -Compress)
            $code = if ($seed) { [int] $seed.StatusCode } else { 0 }
            if ($code -ne 0 -and $code -lt 500) { break }
            if ($attempt -lt 3) {
                Write-Host "    seed -> $code (attempt $attempt/3), retrying in 10s…" -ForegroundColor DarkGray
                Start-Sleep -Seconds 10
            }
        }
        switch ([int] $seed.StatusCode) {
            200 {
                $s = $seed.Content | ConvertFrom-Json
                Add-Result 'Engine seeded' PASS ("storyline '{0}' at minute 0; escalates after {1} scenario min of silence; personas {2} created / {3} reused" -f `
                    $s.storylineTitle, $s.responseWindowMinutes, $s.personasCreated, $s.personasReused)
                # personasRenamed / personasOnRetiredHandle are absent on a server that predates the fiction
                # rename; $null -gt 0 is false.
                if ($s.personasBackfilled -gt 0 -or $s.personasCastableClosed -gt 0 -or $s.personasRenamed -gt 0) {
                    $detail = $s.note
                    if ($s.personasRenamed -gt 0) {
                        # The count may be 1, so name the retired handles as a set, not as two certain renames;
                        # the server note says exactly which row went where.
                        $detail = ("{0} persona(s) renamed in place from retired handle(s) (@FulcoEM / @Newsline7); " +
                            "ids, posts and bindings kept; one-time after the fiction rename, 0 on later runs. " +
                            "The server note lists each rename and anything it kept: {1}") -f $s.personasRenamed, $s.note
                    }
                    Add-Result 'Seed modified rows' WARN $detail
                }
                if ($s.personasOnRetiredHandle -gt 0) {
                    Add-Result 'Retired handles left' WARN (("{0} persona row(s) still on a retired handle (@FulcoEM / @Newsline7) " +
                        "were NOT renamed: the new handle already exists or the casing differs. Check that exercise's " +
                        "personas by hand.") -f $s.personasOnRetiredHandle)
                }

                # A server older than engine-runtime/06 (#415) silently ignores the field and omits it from
                # the response, so report what the SERVER says it applied, not what was asked for.
                $applied = $s.PSObject.Properties['autoConfirmResponses']
                if ($AutoConfirmResponses -and -not ($applied -and $applied.Value)) {
                    # Asked for and not applied: the crowd would not calm down, so this is not a ready state (#945).
                    Add-Result 'Official posts' FAIL 'auto-confirm was asked for, but the server did not apply it: an official post would not calm the crowd'
                }
                elseif ($null -eq $applied) {
                    Add-Result 'Official posts' WARN 'server predates #415: participant posts never reach the engine, so a PIO statement cannot address the storyline'
                }
                elseif ($applied.Value) {
                    Add-Result 'Official posts' PASS 'auto-confirm ON: a PIO post that plausibly answers the storyline addresses it'
                }
                else {
                    Add-Result 'Official posts' WARN 'auto-confirm OFF: a PIO post only slows the escalation (re-run with -AutoConfirmResponses for demo beat 4)'
                }
            }
            404 { Add-Result 'Engine seeded' FAIL '404 — the secret was rejected, or no exercise is bound to the host (the endpoint does not say which)' }
            429 { Add-Result 'Engine seeded' FAIL '429 — seed rate limit (10/min); wait a minute and re-run' }
            default { Add-Result 'Engine seeded' FAIL "$($seed.StatusCode) $($seed.Content)" }
        }

        if ($ParticipantUsername -and $PersonaHandle) {
            Write-Host "`n5. Bind the participant to a posting persona" -ForegroundColor Cyan
            $bindBody = @{ hostname = $ApiHost; username = $ParticipantUsername; personaHandle = $PersonaHandle } | ConvertTo-Json -Compress
            $bind = Invoke-Probe '/api/ops/bind-participant-persona' -Method POST -Headers $headers -Body $bindBody
            if ([int] $bind.StatusCode -eq 200) { Add-Result 'Participant bound' PASS "$ParticipantUsername -> @$PersonaHandle (sign that participant out and back in)" }
            else { Add-Result 'Participant bound' FAIL "$($bind.StatusCode) — unknown username or persona, or the secret was rejected (all answer 404)" }
        }
        elseif ($ParticipantUsername -or $PersonaHandle) {
            Add-Result 'Participant bound' WARN 'pass BOTH -ParticipantUsername and -PersonaHandle to bind; skipped'
        }
    }
    catch {
        Add-Result 'Engine seeded' FAIL $_.Exception.Message
    }
    finally {
        $secret = $null
        $headers = $null
    }

    Write-Host "`n6. Wiring" -ForegroundColor Cyan
    Test-Wiring
}

$failed = @($results | Where-Object Status -eq 'FAIL').Count
$warned = @($results | Where-Object Status -eq 'WARN').Count
Write-Host ''
if ($failed -eq 0) {
    Write-Host "READY — $($results.Count) checks, $warned warning(s)." -ForegroundColor Green
    if (-not $CheckOnly) {
        Write-Host "  Participant: $SiteUrl/login     Controller: $SiteUrl/staff/login  (then /staff/console)"
        Write-Host '  Use two FRESH tabs, not a duplicated one: each tab keeps its own session.'
        Write-Host '  Refresh any console tab that was already open so it picks up the new storyline.'
    }
    exit 0
}
Write-Host "NOT READY — $failed check(s) failed." -ForegroundColor Red
exit 1
