#Requires -Version 7.0

<#
.SYNOPSIS
    Demo pre-flight: a read-only yes/no on whether Pulse UAT is ready for the show (story 26, #544).

.DESCRIPTION
    Signs in as a staff controller the way Import-Roster.ps1 does, runs eighteen checks, signs out, and prints PASS /
    WARN / FAIL (or SKIP, with the reason) per check, each with the value it expected. It exits 1 on any FAIL and 0
    otherwise. It writes nothing to Pulse: every request is a GET, apart from the sign-in and the sign-out.

      1. API health and schema. /health, then /health/ready (the first call wakes serverless SQL, which auto-pauses
         after 60 minutes; the wake time is reported), then /api/exercise-context (200 means the deployed code and
         the database schema agree). Wave 4: the API does not expose applied migrations, so the
         DemoFeedbackWave4RuntimeAndEdits migration (story 17) is read from its contract: GET
         /api/steering/pause-tier carries `persisted` once 17 is deployed. WARN until then.
      2. Pause tier (GET /api/steering/pause-tier) is `engine` (DF-38). FAIL on `running` or `injects`; FAIL on
         `freeze`: never leave FROZEN.
      3. Engine review queue (GET /api/engine/review-queue): 0 pending drafts (queued, counting down or held).
         WARN on 1 to 5, FAIL on more.
      4. Generation provider (GET /api/engine/settings): the effective provider is Fake (DF-38). With
         -AllowLiveProvider a live provider (AzureOpenAI or ClaudeFoundry) is a PASS too, for a demo that runs the live AI on
         purpose; a live provider configured but cut to Fake is then a WARN (the live AI will not answer).
      5. White noise (GET /api/staff/noise) is `off`, and media marking (GET /api/staff/chrome-settings,
         `watermarkEnabled`) is on. Noise posts newer than the seed anchor cannot be flagged: GET /api/feed has no
         origin field, so that line is a SKIP that reports the noise post count and the last one's scenario time.
      6. The pack's exercise pins (p09 and p10) are pinned for everyone (GET /api/feed/pinned, as staff), matched
         by the pack post's text.
      7. Run sheet (GET /api/injects): every seeded item (a pack item without an msel ref) is there and pending,
         and nothing an MSEL import created is, so the on-stage import shows its rows (DF-16). The API does not
         expose an item's Inject # (ExternalRef), so the check goes by title: a pending or held item whose title
         is not a seeded pack item's FAILS (an import, a seeded copy of an msel item, or a console item), and a
         spent one WARNS (if an import created it, Clear-DemoContent.ps1 archives it).
      8. Media: one image and one video from the feed (a pack item, matched by its alt text or file name, when
         there is one; otherwise any) answer a ranged GET with 200 or 206 and an image/* or
         video/* content type (the SAS links are reachable). Sent without the session token. The links themselves
         are never printed: they carry a SAS signature.
      9. Scenario clock (GET /api/clock: started, frozen and the server's scenario time; the participant app runs
         on this clock). FAIL when the clock is not started: every participant would see the browser's wall clock,
         and no run-sheet item or engine post has a scenario minute. The engine loop starts the clock within seconds
         of a runtime reset, so an unstarted clock is read again, 7 reads 5 seconds apart (30 seconds of waiting,
         plus the reads themselves), before the FAIL. If it stays unstarted, a controller starts it from the
         console's pause pill: Freeze world (confirm), then Pause engine (Change). A Freeze starts an unstarted
         clock and leaving Freeze runs it; ending on Pause engine keeps check 2's tier. (Resume runs the clock too,
         but it sets the pause tier to running, which check 2 fails, and it may start the AI engine writing again:
         the popover says what Resume does to the engine. Choose Pause engine afterwards.) The server refuses a Freeze unless the exercise is live: on a STAGED exercise
         (check 11) the clock does not run until StartEx, which starts it, so an unstarted clock there is a WARN,
         read once. A FROZEN clock is reported on every path: a WARN, or added to a FAIL. Then the window: the seed's anchor comes from the feed (a pack post's scenarioTime plus its
         minutesBeforeAnchor), and the server's scenario time must fall 0 to 720 minutes after it (Trending counts
         12 hours). WARN otherwise.
     10. Wave 3 and 4 routes answer (not 404): GET /api/feed/pinned, and GET /api/posts/{a seeded post}/edits. A
         404 on the edits route is a WARN until Wave 4 (story 19) is deployed.
     11. Exercise lifecycle (GET /api/staff/exercise-lifecycle, for the signed-in exercise): `live` PASS; `staged`
         WARN (participants see the pre-start page until StartEx; the demo may start staged); anything else FAIL.
         Also 'End locked' (#941): the same answer's endLocked is true PASS. false FAIL (a stray End would lose the
         exercise: an ended exercise cannot be reopened); absent FAIL (the API predates #941). The fix for both is the
         API setting Lifecycle__EndLockedExerciseIds (endLockedExerciseIds in uat.bicepparam).
     12. News (skipped with -SkipNews), against the news pack (docs/demo/pack/news-pack.json):
           - the news channel is enabled for participants (GET /api/staff/exercise-settings). FAIL when it is off:
             a PLANNER turns it on in Exercise Settings, Channels (a controller cannot);
           - each pack outlet exists and is enabled (GET /api/outlets/staff?channel=news);
           - every pack article that should be published is in its outlet's participant list (GET
             /api/channels/news/content?outlet=...&featured=true), matched by outlet and slug as
             Seed-DemoNews.ps1 does (the headline's slug, or that slug with the server's -2, -3 ... suffix),
             AND is the seed's own: the staff item with the same id (GET /api/content-items?channel=news)
             carries the seed's mark for that pack key (externalSource 'pulse-demo-news', externalRef
             '<key>/...'). An article a person wrote under a pack headline has no mark and does not count;
           - each outlet's page leads with the pack's one featured article of that outlet. The lead is chosen
             as the page chooses it (GET /api/channels/news/content?outlet=..., newest first; the first row
             marked featured, else the first row), so it holds when the seed ran with the scenario clock
             stopped and every story carries the same time. The lead must carry the seed's mark. A lead with
             breaking text in the pack must carry that text on its list row (what the page draws the banner
             from) and on its article read;
           - the participant article read (GET /api/channels/news/content/{outlet}/{slug}) shows the pack's
             correction, its update (both with an Updated time) and its breaking text;
           - the pack's retracted article (found in the staff list by slug and the seed's mark) answers that
             read with a retraction notice (state retracted).
     13. Channels (GET /api/staff/exercise-settings, #945): exactly Social, News, Weather and Portal are on. FAIL when
         one of them is off, or when another (Press) is on. With -SkipNews, News may be on or off.
     14. Weather, for this exercise:
           - at least one weather zone (GET /api/weather/zones/staff). FAIL when there is none: a warning cannot be
             issued without one, and the message says how to add it. The reset does not add zones: which areas
             the demo needs is the customer's set-up;
           - no leftover product (GET /api/content-items?channel=weather): FAIL on a published one, WARN on a draft
             or a retracted one (a scheduled one is check 15's). The sample storm's items are loaded on purpose:
             check 18 reports them, this line lets them be. Only its exact identity: the weather channel, source
             pulse-sample (case-sensitive) and its three references (scripted-storm/forecast, watch, warning);
           - no active alert from Weather on the alert bar (GET /api/alerts): FAIL. Another channel's: WARN. The
             storm's own alerts (an alert whose contentId is one of its items) are let through: its watch raises an
             advisory, its warning the emergency alert that replaces it;
           - no post by the weather outlet's account in the feed: FAIL. The posts paired with the storm's items
             (their pairedPostId) are let through. Nothing is let through when the weather list cannot be read.
     15. Scheduled items (GET /api/content-items?status=scheduled), every channel: FAIL on any, naming each one's
         channel, kind, headline and scheduled scenario time. It would publish itself during the demo. Portal's
         starter stories are scheduled on purpose (an hour apart), so they do not fail it: check 17 counts them.
         Nor do the sample storm's (check 18).
     16. Customer personas (GET /api/personas?includeArchived=true): the ones staff made in the console
         (createdByStaff), with their handles. Nothing in the data tells a customer's persona from a test one that
         staff also made, so READ THE LIST. WARN when there are none, when one is archived, and when the AI may post
         as one (castable).
     17. Starter stories (GET /api/content-items?channel=news; with -SkipNews, skipped when check 13 read News as off:
         Portal shows them in its Top Stories, which shows only while News is on): Portal set-up's starter stories (news articles,
         ExternalSource pulse-filler-v1), with how many are published, scheduled (and the next one's scenario time),
         draft and retracted (if any). WARN when there are none (fine if they are seeded later: a reset archives them
         and frees them, so Portal set-up seeds a fresh set), when none is published or scheduled, and when any is a
         draft, which never publishes by itself.
     18. Sample storm (GET /api/content-items?channel=weather; weather-source 15): the storm POST
         /api/weather/seed-sample-timeline lays out (ExternalSource pulse-sample: the forecast, the watch and the
         warning), each with its status and scheduled scenario time. A WARN at most, never a FAIL: WARN when none is
         loaded (fine for a demo that does not show it), when one of the three is missing, and when one is a draft or
         retracted (a draft never publishes by itself; the reset's step 1 unschedules a storm loaded before it, and
         its step 3 archives and frees it, so load the storm after the last reset). A read that fails is a WARN too.
     Auto-confirm (listed under check 4): no route reports it. Invoke-DemoReset.ps1 turns it on and stops if the
     server does not apply it, so when the reset runs this pre-flight as its step 6 it passes -AutoConfirmApplied
     and the line is a PASS that names the reset's step 2 as its evidence. Run on its own, the line is a SKIP. A
     restart or a deploy after the reset turns auto-confirm off, along with the engine.

    SECRETS. The staff secret comes from $env:PULSE_STAFF_SECRET if set, otherwise from the API's App Service
    settings through YOUR az login (as Import-Roster.ps1 and Copy-StaffSecret.ps1 do). The secret and the session
    token stay in memory. They are never printed, logged or written to the -Json file, and the web cmdlet's own
    verbose and debug output is switched off.

.PARAMETER ExerciseId
    The exercise to sign in to. Default: the exercise bound to -ApiHost (GET /api/exercise-context), as the other
    UAT scripts resolve it.

.PARAMETER ApiHost
    The API's host name, which the exercise is bound to (not the participant site). An https URL is accepted and
    reduced to its host; http:// and an explicit port are refused (https on 443 only).

.PARAMETER SiteUrl
    The participant site, printed at the end.

.PARAMETER StaffUsername
    The staff login to read as: a controller or planner assigned to the exercise.

.PARAMETER PackPath
    The demo pack the pins, run sheet and anchor checks compare against. Default: docs/demo/pack/pack.json.

.PARAMETER NewsPackPath
    The news pack check 12 compares against. Default: docs/demo/pack/news-pack.json.

.PARAMETER SkipNews
    Skip check 12, for a demo that does not use the news channel; check 13 then accepts News on or off. Check 17 (the
    Portal starter stories, which are news articles) is skipped too when check 13 reads News as off: Portal's Top
    Stories show only while News is on. With News on, Portal shows them, so check 17 runs.

.PARAMETER Json
    Also write the results as JSON for the run-of-show log: to -JsonPath, or by default to
    scripts/uat/logs/demo-ready-<yyyyMMdd-HHmmss>.json (git-ignored). It holds no secret, token or media link.

.PARAMETER JsonPath
    Where -Json writes.

.PARAMETER AllowLiveProvider
    Check 4 accepts a live generation provider (AzureOpenAI or ClaudeFoundry) as well as Fake. Use it when the demo runs the live
    AI on purpose instead of DF-38's Fake provider; without it a live provider FAILS check 4.

.PARAMETER AutoConfirmApplied
    For Invoke-DemoReset.ps1 only: its step 2 saw the server apply auto-confirm earlier in the same run. The
    Auto-confirm line is then a PASS that says so; without it, a SKIP. Do not pass it by hand: no route lets this
    script see auto-confirm, so the switch is the reset's word, not a check.

.EXAMPLE
    pwsh scripts/uat/Test-DemoReady.ps1

.EXAMPLE
    pwsh scripts/uat/Test-DemoReady.ps1 -Json

.EXAMPLE
    pwsh scripts/uat/Test-DemoReady.ps1 -AllowLiveProvider     # the demo runs the live AI on purpose

.EXAMPLE
    $env:PULSE_STAFF_SECRET = Get-Clipboard; pwsh scripts/uat/Test-DemoReady.ps1; $env:PULSE_STAFF_SECRET = $null
#>
[CmdletBinding()]
param(
    [string] $ExerciseId,

    # UAT defaults, the same as the other UAT scripts. The exercise is bound to the API's own host, not to
    # pulse-uat.cobrasoftware.com (docs/features/login/06-uat-goLive-config-runbook.md, step 4).
    [ValidateNotNullOrEmpty()] [string] $ApiHost = 'app-pulse-api-uat-dynamis.azurewebsites.net',
    [string] $SiteUrl = 'https://pulse-uat.cobrasoftware.com',
    [ValidateNotNullOrEmpty()] [string] $StaffUsername = 'controller1',
    [string] $PackPath = (Join-Path $PSScriptRoot '../../docs/demo/pack/pack.json'),
    [string] $NewsPackPath = (Join-Path $PSScriptRoot '../../docs/demo/pack/news-pack.json'),
    [switch] $SkipNews,
    [switch] $Json,
    [string] $JsonPath,
    [switch] $AllowLiveProvider,
    [Parameter(DontShow)] [switch] $AutoConfirmApplied,
    [string] $Subscription = '2a127d53-c9bf-471a-8196-3155eae6cb1b',
    [string] $ResourceGroup = 'rg-pulse-uat-centralus',
    [string] $WebAppName = 'app-pulse-api-uat-dynamis'
)

$ErrorActionPreference = 'Stop'
$PSDefaultParameterValues = @{}
. "$PSScriptRoot/Common.ps1"

# The review-queue dispositions that are still pending (EngineReviewItemDto.disposition).
$script:PendingDispositions = @('queued', 'counting-down', 'held')
# Run-sheet statuses (InjectItemDto.status). Armable: the console can still fire it.
$script:ArmableStatuses = @('pending', 'held')
$script:SpentStatuses = @('fired', 'skipped', 'failed')
# The pack's window after its anchor, in scenario minutes: Trending counts the last 12 hours.
$script:WindowMinutes = 720
# Check 9's wait for an unstarted clock: the engine loop ticks every 5 s and starts it on its next tick after a
# runtime reset. Read up to 7 times, 5 s apart (30 s at most), before the FAIL.
$script:ClockReads = 7
$script:ClockReadDelaySeconds = 5
$script:ClockReading = $null
# The demo's channels (check 13; Invoke-DemoReset.ps1's $DemoChannels, step 1e, sets the same). Press stays off.
$script:DemoChannels = 'social', 'news', 'weather', 'portal'

# The weather sample storm (WeatherSampleScript.cs): weather products carrying this ExternalSource, by these references.
$script:SampleStormSource = 'pulse-sample'
$script:SampleStormSteps = [ordered]@{ forecast = 'scripted-storm/forecast'; watch = 'scripted-storm/watch'; warning = 'scripted-storm/warning' }

function Test-SampleStormItem {
    <# The storm's exact identity: a weather item with source pulse-sample and one of its three references (case-sensitive). #>
    param([AllowNull()] [object] $Item)
    return $Item -is [System.Collections.IDictionary] -and [string] $Item['channelId'] -ceq 'weather' -and
        [string] $Item['externalSource'] -ceq $script:SampleStormSource -and [string] $Item['externalRef'] -cin @($script:SampleStormSteps.Values)
}

# Portal's starter stories (FillerSeedService): news articles carrying this ExternalSource.
$script:StarterStorySource = 'pulse-filler-v1'

# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
# Results
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════

$script:ReadyResults = [System.Collections.Generic.List[object]]::new()

function Add-ReadyResult {
    param(
        [Parameter(Mandatory)] [string] $Number,
        [Parameter(Mandatory)] [string] $Check,
        [Parameter(Mandatory)] [ValidateSet('PASS', 'WARN', 'FAIL', 'SKIP')] [string] $Status,
        [Parameter(Mandatory)] [string] $Detail
    )
    $script:ReadyResults.Add([pscustomobject][ordered]@{ number = $Number; check = $Check; status = $Status; detail = $Detail })
    $color = @{ PASS = 'Green'; WARN = 'Yellow'; FAIL = 'Red'; SKIP = 'DarkGray' }[$Status]
    Write-Host ('  [{0}] {1}. {2} — {3}' -f $Status, $Number, $Check, $Detail) -ForegroundColor $color
}

function Get-PrintableText {
    <# Server text made safe for the console: control and format characters removed, cut to -Max characters. #>
    param([AllowNull()] [object] $Value, [int] $Max = 0)
    $text = ([string] $Value) -replace '[\t\r\n]', ' ' -replace '[\p{Cc}\p{Cf}]', ''
    if ($Max -gt 1 -and $text.Length -gt $Max) { $text = $text.Substring(0, $Max - 1) + '…' }
    return $text
}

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
    <#
    .SYNOPSIS
        The elements of a JSON array, one per pipeline item; nothing for an empty or missing one. Wrap the call in
        @(). ConvertFrom-Json turns [] into $null and a one-element array into its element, so @($json) alone
        would count a $null.
    #>
    param([AllowNull()] [object] $Value)
    if ($null -eq $Value) { return }
    foreach ($element in @($Value)) { if ($null -ne $element) { $element } }
}

# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
# HTTP (as Import-Roster.ps1): no redirects followed, the web cmdlet's verbose and debug streams off, the body
# bytes wiped after sending, and the error records a failed request leaves in $Error removed (their
# HttpRequestMessage holds the Authorization header).
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════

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
    <#
    .SYNOPSIS
        One request to the API. Returns @{ Status; Json; Text; ContentType }. Throws a readable error when no
        response arrives or the host answers with a redirect.
    #>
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

function Wait-ApiStatus {
    <# Polls an anonymous route until it answers one of -Accept; returns the last status (0: no answer). #>
    param([string] $BaseUrl, [string] $Path, [int[]] $Accept = @(200), [int] $Attempts = 12, [int] $DelaySeconds = 10)
    $code = 0
    for ($i = 1; $i -le $Attempts; $i++) {
        try { $code = (Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path $Path -TimeoutSec 90).Status }
        catch { $code = 0 }
        if ($Accept -contains $code) { return $code }
        if ($i -lt $Attempts) {
            Write-Host "    $Path -> $code (attempt $i/$Attempts), retrying in ${DelaySeconds}s…" -ForegroundColor DarkGray
            Start-Sleep -Seconds $DelaySeconds
        }
    }
    return $code
}

function Invoke-MediaProbe {
    <#
    .SYNOPSIS
        A ranged GET (bytes=0-1) of one media link, WITHOUT the session token. Returns @{ Status; ContentType }.
        The link is never printed or put in an error: it carries a SAS signature.
    #>
    param([Parameter(Mandatory)] [string] $Url)
    try {
        $response = Invoke-WebRequest -Uri $Url -Method GET -Headers @{ Range = 'bytes=0-1' } -TimeoutSec 60 `
            -SkipHttpErrorCheck -MaximumRedirection 0 -Debug:$false -Verbose:$false -ErrorAction Stop
        $type = [string] (@($response.Headers['Content-Type']) -join '')
        return [pscustomobject]@{ Status = [int] $response.StatusCode; ContentType = $type }
    }
    catch {
        Clear-WebErrorRecord -Exceptions @($_.Exception)
        return [pscustomobject]@{ Status = 0; ContentType = '' }
    }
}

# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
# Staff session (as Import-Roster.ps1: Get-StaffSecret, Connect-StaffSession, Disconnect-StaffSession)
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════

function Get-StaffSecret {
    <#
    .SYNOPSIS
        The staff secret: $env:PULSE_STAFF_SECRET, otherwise the App Service setting through the caller's az login.
        It reads the usernames first and then only the one secret it needs. Never printed.
    #>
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
    <# POST /api/auth/logout. Never throws: a failed sign-out only warns (the session then expires on its own). #>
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
# Checks
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════

function Test-HealthAndSchema {
    <# Check 1 (health, wake time, schema). Returns the host's exercise @{ Id; Name }, or $null when the API is not up. #>
    param([Parameter(Mandatory)] [string] $BaseUrl)
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $health = Wait-ApiStatus -BaseUrl $BaseUrl -Path '/health' -Attempts 12 -DelaySeconds 10
    if ($health -ne 200) { Add-ReadyResult 1 'API health' FAIL "expected /health 200; got $health. The App Service is down or still starting"; return $null }
    $ready = Wait-ApiStatus -BaseUrl $BaseUrl -Path '/health/ready' -Attempts 12 -DelaySeconds 10
    $wake = [math]::Round($watch.Elapsed.TotalSeconds)
    if ($ready -ne 200) { Add-ReadyResult 1 'API health' FAIL "expected /health/ready 200; got $ready after $wake s. Serverless SQL may still be resuming: run again in a minute"; return $null }
    Add-ReadyResult 1 'API health' PASS "expected /health and /health/ready 200; got both, the database answering after $wake s (the first call wakes serverless SQL, which auto-pauses after 60 min)"

    $context = $null
    try { $context = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/exercise-context' }
    catch { Add-ReadyResult 1 'Schema matches code' FAIL $_.Exception.Message; return $null }
    $id = [guid]::Empty
    if ($context.Status -eq 200 -and $context.Json -is [System.Collections.IDictionary] -and [guid]::TryParse([string] $context.Json['exerciseId'], [ref] $id)) {
        $name = Get-PrintableText $context.Json['exerciseName'] -Max 80
        Add-ReadyResult 1 'Schema matches code' PASS "expected /api/exercise-context 200; got 200, exercise '$name' ($id), status $(Get-PrintableText $context.Json['status'] -Max 20)"
        return [pscustomobject]@{ Id = $id.ToString('D'); Name = $name }
    }
    if ($context.Status -eq 404) { Add-ReadyResult 1 'Schema matches code' FAIL "expected /api/exercise-context 200; got 404: no exercise is bound to $BaseUrl (runbook step 4)"; return $null }
    Add-ReadyResult 1 'Schema matches code' FAIL "expected /api/exercise-context 200; got $($context.Status): the deployed code and the database disagree (check the last Deploy Backend run's migration step)"
    return $null
}

function Test-Wave4Schema {
    <# Check 1, Wave 4: the migration is not readable through the API; story 17's contract field `persisted` is. #>
    param([AllowNull()] [object] $TierState)
    if ($TierState -isnot [System.Collections.IDictionary]) { Add-ReadyResult 1 'Wave 4 schema' SKIP 'the pause tier could not be read (check 2), so story 17''s contract could not be seen'; return }
    if (-not $TierState.Contains('persisted')) {
        Add-ReadyResult 1 'Wave 4 schema' WARN 'expected migration DemoFeedbackWave4RuntimeAndEdits (story 17); not deployed yet: the pause tier carries no `persisted` field. The tier and clock live in memory until 17 and 18 deploy'
    }
    elseif ($TierState['persisted'] -eq $true) {
        Add-ReadyResult 1 'Wave 4 schema' PASS 'expected migration DemoFeedbackWave4RuntimeAndEdits (story 17); deployed: the pause tier reports persisted = true'
    }
    else {
        Add-ReadyResult 1 'Wave 4 schema' WARN 'story 17 is deployed but the pause tier reports persisted = false: its write-through failed (see the API log), so a restart would not keep the tier'
    }
}

function Test-PauseTier {
    <# Check 2. Returns the pause-tier body (for checks 1 and 9), or $null. #>
    param([string] $BaseUrl, [string] $Token)
    $r = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/steering/pause-tier' -Token $Token
    if ($r.Status -ne 200 -or $r.Json -isnot [System.Collections.IDictionary]) { Add-ReadyResult 2 'Pause tier' FAIL "expected GET /api/steering/pause-tier 200; got $($r.Status)"; return $null }
    $tier = Get-PrintableText $r.Json['tier'] -Max 20
    switch ($tier) {
        'engine' { Add-ReadyResult 2 'Pause tier' PASS 'expected engine (DF-38); got engine' }
        'freeze' { Add-ReadyResult 2 'Pause tier' FAIL 'expected engine; got freeze. Never leave FROZEN: run Invoke-DemoReset.ps1 (the runtime reset, then the seed sets engine)' }
        default { Add-ReadyResult 2 'Pause tier' FAIL "expected engine; got $tier. The engine would react to the demo: run Seed-DemoContent.ps1 (it sets engine) or pause the engine from the console" }
    }
    return $r.Json
}

function Test-ReviewQueue {
    <# Check 3. #>
    param([string] $BaseUrl, [string] $Token)
    $r = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/engine/review-queue' -Token $Token
    if ($r.Status -ne 200) { Add-ReadyResult 3 'Engine review queue' FAIL "expected GET /api/engine/review-queue 200; got $($r.Status)"; return }
    # The queue is a JSON array (ConvertFrom-Json hides that: [] is $null, a one-item array its item), so read the text.
    if (-not $r.Text.TrimStart().StartsWith('[')) { Add-ReadyResult 3 'Engine review queue' FAIL 'expected 0 pending drafts; GET /api/engine/review-queue answered an unexpected shape (not a JSON array)'; return }
    $pending = @((Get-JsonList $r.Json) | Where-Object { $_ -is [System.Collections.IDictionary] -and $script:PendingDispositions -contains [string] $_['disposition'] })
    $byKind = ($script:PendingDispositions | ForEach-Object { $d = $_; "$d $(@($pending | Where-Object { $_['disposition'] -eq $d }).Count)" }) -join ', '
    $n = $pending.Count
    if ($n -eq 0) { Add-ReadyResult 3 'Engine review queue' PASS 'expected 0 pending drafts; got 0' }
    elseif ($n -le 5) { Add-ReadyResult 3 'Engine review queue' WARN "expected 0 pending drafts; got $n ($byKind). Veto them in the console, or run Clear-DemoContent.ps1 (it vetoes other storylines' drafts)" }
    else { Add-ReadyResult 3 'Engine review queue' FAIL "expected 0 pending drafts; got $n ($byKind). Batch approve would publish them: run Clear-DemoContent.ps1, then re-run this check" }
}

function Test-GenerationProvider {
    <# Check 4. -AllowLiveProvider: a live provider passes too (the demo runs the live AI on purpose). #>
    param([string] $BaseUrl, [string] $Token, [switch] $AllowLiveProvider)
    $r = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/engine/settings' -Token $Token
    if ($r.Status -ne 200 -or $r.Json -isnot [System.Collections.IDictionary]) { Add-ReadyResult 4 'Generation provider' FAIL "expected GET /api/engine/settings 200; got $($r.Status)"; return }
    $effective = Get-PrintableText $r.Json['effectiveProvider'] -Max 40
    $configured = Get-PrintableText $r.Json['provider'] -Max 40
    if (-not $AllowLiveProvider) {
        if ($effective -ceq 'Fake') { Add-ReadyResult 4 'Generation provider' PASS 'expected Fake (DF-38); got Fake' }
        else { Add-ReadyResult 4 'Generation provider' FAIL "expected Fake (DF-38); got $effective (configured $configured). Cut generation to Fake in the console's engine settings, or pass -AllowLiveProvider if the demo runs the live AI on purpose" }
        return
    }
    # The live providers the API can select (Pulse.Core ServiceCollectionExtensions); anything else is not one.
    $liveProviders = @('AzureOpenAI', 'ClaudeFoundry')
    $effective = $effective.Trim()
    $expected = 'expected Fake or a live provider (-AllowLiveProvider)'
    if (-not $effective) { Add-ReadyResult 4 'Generation provider' FAIL "$expected; got no effective provider (configured $configured)" }
    elseif ($effective -cin $liveProviders) { Add-ReadyResult 4 'Generation provider' PASS "$expected; got $effective, the live AI" }
    elseif ($effective -cne 'Fake') { Add-ReadyResult 4 'Generation provider' FAIL "$expected; got '$effective', which is neither Fake nor a live provider ($($liveProviders -join ', '))" }
    elseif ($configured.Trim() -and $configured.Trim() -cne 'Fake') { Add-ReadyResult 4 'Generation provider' WARN "$expected; got Fake, but $configured is configured: generation was cut to Fake, so the live AI will not answer. Restore the provider in the console's engine settings if the demo needs it" }
    else { Add-ReadyResult 4 'Generation provider' PASS "$expected; got Fake" }
}

function Test-NoiseAndWatermark {
    <# Check 5. #>
    param([string] $BaseUrl, [string] $Token)
    $noise = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/staff/noise' -Token $Token
    if ($noise.Status -ne 200 -or $noise.Json -isnot [System.Collections.IDictionary]) { Add-ReadyResult 5 'White noise' FAIL "expected GET /api/staff/noise 200; got $($noise.Status)" }
    else {
        $level = Get-PrintableText $noise.Json['level'] -Max 20
        if ($level -ceq 'off') { Add-ReadyResult 5 'White noise' PASS "expected off; got off (pool $([int] $noise.Json['poolSize']))" }
        else { Add-ReadyResult 5 'White noise' FAIL "expected off; got $level. Turn it off with the console's knob (turn it up on stage)" }
        # Noise posts newer than the seed anchor would sit in the opening feed, but GET /api/feed has no origin field
        # (only the write route's StaffPostDto does), so they cannot be picked out. Say so, with what the noise state knows.
        $lastAt = ConvertTo-Instant $noise.Json['lastPostedAt']
        $last = if ($lastAt) { "the last at scenario time $($lastAt.UtcDateTime.ToString('yyyy-MM-dd HH:mm')) UTC" } else { 'none yet' }
        Add-ReadyResult 5 'Noise posts in the opening feed' SKIP "expected none newer than the seed anchor; the feed does not expose a post's origin, so they cannot be picked out. White noise has published $([int] $noise.Json['postedCount']) post(s), $last"
    }
    $chrome = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/staff/chrome-settings' -Token $Token
    if ($chrome.Status -ne 200 -or $chrome.Json -isnot [System.Collections.IDictionary]) { Add-ReadyResult 5 'Media marking' FAIL "expected GET /api/staff/chrome-settings 200; got $($chrome.Status)"; return }
    if ($chrome.Json['watermarkEnabled'] -eq $true) { Add-ReadyResult 5 'Media marking' PASS 'expected watermarkEnabled on; got on' }
    else { Add-ReadyResult 5 'Media marking' FAIL 'expected watermarkEnabled on; got off. Run Seed-DemoContent.ps1 (it turns it on) or switch it on in exercise settings' }
}

function Test-ExercisePins {
    <# Check 6. Returns the GET /api/feed/pinned status for check 10. #>
    param([string] $BaseUrl, [string] $Token, [AllowNull()] [System.Collections.IDictionary] $Pack)
    $r = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/feed/pinned' -Token $Token
    if ($null -eq $Pack) { Add-ReadyResult 6 'Exercise pins' FAIL "expected the pack's pins pinned for everyone; $(Get-PackFailure)"; return $r.Status }
    $pins = @(Get-JsonList $Pack['pins'])
    $expected = "$($pins -join ', ') pinned for everyone"
    if ($r.Status -ne 200 -or $r.Json -isnot [System.Collections.IDictionary]) { Add-ReadyResult 6 'Exercise pins' FAIL "expected $expected; GET /api/feed/pinned answered $($r.Status)"; return $r.Status }
    $pinnedTexts = @((Get-JsonList $r.Json['items']) | Where-Object { $_['reason'] -eq 'exercise' -and $_['post'] -is [System.Collections.IDictionary] -and $_['post']['pinnedForAll'] } | ForEach-Object { [string] $_['post']['text'] })
    $missing = @(foreach ($key in $pins) {
            $post = @(Get-JsonList $Pack['posts']) | Where-Object { $_['key'] -ceq $key } | Select-Object -First 1
            if (-not $post -or $pinnedTexts -notcontains [string] $post['text']) { $key }
        })
    if ($missing.Count -eq 0) { Add-ReadyResult 6 'Exercise pins' PASS "expected $expected; got all $($pins.Count)" }
    else { Add-ReadyResult 6 'Exercise pins' FAIL "expected $expected; missing $($missing -join ', '). Run Seed-DemoContent.ps1 (it pins them)" }
    return $r.Status
}

function Test-ExerciseLifecycle {
    <# Check 11: the lifecycle of the signed-in exercise (so -ExerciseId is honoured). Returns the state (check 9 reads it), or $null. #>
    param([string] $BaseUrl, [string] $Token)
    $r = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/staff/exercise-lifecycle' -Token $Token
    if ($r.Status -ne 200 -or $r.Json -isnot [System.Collections.IDictionary]) { Add-ReadyResult 11 'Exercise lifecycle' FAIL "expected live; GET /api/staff/exercise-lifecycle answered $($r.Status)"; return $null }
    $state = Get-PrintableText $r.Json['state'] -Max 20
    switch -CaseSensitive ($state) {
        'live' { Add-ReadyResult 11 'Exercise lifecycle' PASS 'expected live; got live' }
        'staged' { Add-ReadyResult 11 'Exercise lifecycle' WARN 'expected live; got staged: participants see the pre-start page until StartEx (fine if the demo starts staged)' }
        default { Add-ReadyResult 11 'Exercise lifecycle' FAIL "expected live (or staged); got $(if ($state) { $state } else { 'no state' }). Participants cannot use the exercise: move it to live in Exercise Management" }
    }
    # #941: End must be turned off for the demo exercise, or one stray End loses it (completed cannot be reopened).
    $fix = 'Add the exercise id to the API setting Lifecycle__EndLockedExerciseIds (endLockedExerciseIds in uat.bicepparam); the API restarts, so do it at a quiet time'
    $endLocked = $r.Json['endLocked']
    if ($endLocked -is [bool] -and $endLocked) { Add-ReadyResult 11 'End locked' PASS 'expected End turned off; it is' }
    elseif ($endLocked -is [bool]) { Add-ReadyResult 11 'End locked' FAIL "expected End turned off; it is ON, so a controller could end the demo exercise for good. $fix" }
    else { Add-ReadyResult 11 'End locked' FAIL "expected End turned off; the API does not report it (it predates #941). Deploy the API, then: $fix" }
    return $state
}

function Test-RunSheet {
    <# Check 7. The API hides an item's Inject # (ExternalRef), so items are told apart by title (see the help). #>
    param([string] $BaseUrl, [string] $Token, [AllowNull()] [System.Collections.IDictionary] $Pack)
    if ($null -eq $Pack) { Add-ReadyResult 7 'Run sheet' FAIL "expected the seeded items pending and no MSEL-imported item; $(Get-PackFailure)"; return }
    $r = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/injects' -Token $Token
    if ($r.Status -ne 200 -or $r.Json -isnot [System.Collections.IDictionary]) { Add-ReadyResult 7 'Run sheet' FAIL "expected GET /api/injects 200; got $($r.Status)"; return }
    $queue = @((Get-JsonList $r.Json['items']) | Where-Object { $_ -is [System.Collections.IDictionary] })
    $runSheet = $Pack['runSheet']
    $packItems = @(if ($runSheet -is [System.Collections.IDictionary]) { Get-JsonList $runSheet['items'] | Where-Object { $_ -is [System.Collections.IDictionary] } })
    $seeded = @($packItems | Where-Object { [string]::IsNullOrEmpty([string] $_['msel']) })
    $mselItems = @($packItems | Where-Object { -not [string]::IsNullOrEmpty([string] $_['msel']) })
    $seededTitles = @($seeded | ForEach-Object { [string] $_['title'] })
    $mselTitles = @($mselItems | ForEach-Object { [string] $_['title'] })

    $missing = @(foreach ($item in $seeded) {
            $copies = @($queue | Where-Object { [string] $_['title'] -ceq [string] $item['title'] -and [string] $_['kind'] -ceq [string] $item['kind'] })
            if (@($copies | Where-Object { $_['status'] -eq 'pending' }).Count -eq 0) {
                $state = if ($copies.Count) { ($copies | ForEach-Object { [string] $_['status'] }) -join '/' } else { 'not in the queue' }
                "$($item['key']) ($state)"
            }
        })
    $foreign = @($queue | Where-Object { $seededTitles -cnotcontains [string] $_['title'] })
    $mselCopies = @($foreign | Where-Object { $mselTitles -ccontains [string] $_['title'] -and $script:SpentStatuses -notcontains [string] $_['status'] })
    $unknownLive = @($foreign | Where-Object { $mselTitles -cnotcontains [string] $_['title'] -and $script:SpentStatuses -notcontains [string] $_['status'] })
    $unknownSpent = @($foreign | Where-Object { $mselTitles -cnotcontains [string] $_['title'] -and $script:SpentStatuses -contains [string] $_['status'] })

    $expected = "expected the $($seeded.Count) seeded items pending and no MSEL-imported item (DF-16)"
    $problems = [System.Collections.Generic.List[string]]::new()
    if ($missing.Count) { $problems.Add("seeded items not pending: $($missing -join ', ') (run Seed-DemoContent.ps1 -RunSheet exceptMsel, with -ReloadFiredRunSheet after a rehearsal)") }
    if ($mselCopies.Count) { $problems.Add("$($mselCopies.Count) seeded cop$(if ($mselCopies.Count -eq 1) { 'y' } else { 'ies' }) of an msel item still armable ('$(($mselCopies | ForEach-Object { Get-PrintableText $_['title'] -Max 60 }) -join "', '")'): the import would add a second one; delete it in the console") }
    if ($unknownLive.Count) { $problems.Add("$($unknownLive.Count) item(s) the seed did not load, not spent ('$(($unknownLive | ForEach-Object { Get-PrintableText $_['title'] -Max 60 }) -join "', '")'): an MSEL import or a console item (the API does not show Inject #). Run Clear-DemoContent.ps1 -WhatIf: it lists the imported ones and archives them") }
    if ($problems.Count) { Add-ReadyResult 7 'Run sheet' FAIL "$expected; $($problems -join '; ')"; return }
    $duplicates = @(foreach ($item in $seeded) {
            $pending = @($queue | Where-Object { [string] $_['title'] -ceq [string] $item['title'] -and [string] $_['kind'] -ceq [string] $item['kind'] -and $_['status'] -eq 'pending' }).Count
            if ($pending -gt 1) { "$($item['key']) ($pending pending)" }
        })
    if ($duplicates.Count) {
        Add-ReadyResult 7 'Run sheet' WARN "$expected; duplicate pending copies of a seeded item: $($duplicates -join ', '). ""Fire next"" would fire each; Skip or delete the extra copies in the console"
        return
    }
    if ($unknownSpent.Count) {
        Add-ReadyResult 7 'Run sheet' WARN "$expected; the seeded items are pending, but $($unknownSpent.Count) spent item(s) the seed did not load remain ('$(($unknownSpent | ForEach-Object { Get-PrintableText $_['title'] -Max 60 }) -join "', '")'). If an MSEL import created them the on-stage import skips their rows: run Clear-DemoContent.ps1"
        return
    }
    Add-ReadyResult 7 'Run sheet' PASS "$expected; got all $($seeded.Count) pending, no other live item (judged by title: the API does not show Inject #)"
}

function Find-PackPostsInFeed {
    <# The pack's posts found in the feed (by text): @{ Key; MinutesBeforeAnchor; Post }, nearest the anchor first. #>
    param([object[]] $Feed, [AllowNull()] [System.Collections.IDictionary] $Pack)
    if ($null -eq $Pack) { return }
    $found = foreach ($packPost in @(Get-JsonList $Pack['posts'])) {
        $post = $Feed | Where-Object { [string] $_['text'] -ceq [string] $packPost['text'] } | Select-Object -First 1
        if ($post) { [pscustomobject]@{ Key = [string] $packPost['key']; MinutesBeforeAnchor = [int] $packPost['minutesBeforeAnchor']; Post = $post } }
    }
    $found | Sort-Object MinutesBeforeAnchor
}

function Test-Media {
    <#
    Check 8: one image and one video link from the feed, probed without the token. A pack media item is preferred
    (matched by the pack's alt text, or its file name in the link); any feed media of that kind is the fallback.
    #>
    param([string] $BaseUrl, [object[]] $Feed, [AllowNull()] [System.Collections.IDictionary] $Pack)
    $packMedia = @(if ($Pack) { Get-JsonList $Pack['media'] | Where-Object { $_ -is [System.Collections.IDictionary] } })
    foreach ($kind in 'image', 'video') {
        $candidates = @(foreach ($post in $Feed) { Get-JsonList $post['media'] | Where-Object { $_ -is [System.Collections.IDictionary] -and $_['kind'] -eq $kind -and $_['url'] } })
        $ofKind = @($packMedia | Where-Object { [string] $_['kind'] -eq $kind })
        $alts = @($ofKind | ForEach-Object { [string] $_['alt'] } | Where-Object { $_ })
        $files = @($ofKind | ForEach-Object { [IO.Path]::GetFileName([string] $_['file']) } | Where-Object { $_ })
        $media = $candidates | Where-Object {
            $path = try { [Uri]::UnescapeDataString(([Uri] [string] $_['url']).AbsolutePath) } catch { [string] $_['url'] }
            $alts -ccontains [string] $_['alt'] -or @($files | Where-Object { $path.EndsWith("/$_", [StringComparison]::OrdinalIgnoreCase) }).Count
        } | Select-Object -First 1
        $source = 'a pack'
        if (-not $media) { $media = $candidates | Select-Object -First 1; $source = 'a non-pack' }
        if ($media -and $packMedia.Count -and $source -eq 'a non-pack') { Write-Host "    No pack $kind found in the feed; probing $source $kind instead." -ForegroundColor DarkGray }
        if (-not $media) { Add-ReadyResult 8 "Media ($kind)" FAIL "expected a pack $kind in the feed answering 200 with $kind/*; the feed has no $kind (did the seed run?)"; continue }
        $url = [string] $media['url']
        if ($url -notmatch '^https?://') { $url = "$BaseUrl/$($url.TrimStart('/'))" }
        $probe = Invoke-MediaProbe -Url $url
        $hostName = try { ([Uri] $url).Host } catch { 'the media host' }
        if ($probe.Status -in 200, 206 -and $probe.ContentType -like "$kind/*") {
            Add-ReadyResult 8 "Media ($kind)" PASS "expected 200 with $kind/*; got $($probe.Status) $(Get-PrintableText $probe.ContentType -Max 40) from $hostName (SAS reachable)"
        }
        else {
            $got = if ($probe.Status -eq 0) { 'no answer' } else { "$($probe.Status) $(Get-PrintableText $probe.ContentType -Max 40)" }
            Add-ReadyResult 8 "Media ($kind)" FAIL "expected 200 with $kind/*; got $got from $hostName. Check the storage account and the SAS lifetime"
        }
    }
}

function Read-ScenarioClock {
    <#
    GET /api/clock, read again while the clock is not started (up to $script:ClockReads reads,
    $script:ClockReadDelaySeconds apart). Returns @{ Ok; Started; Frozen; ScenarioTime; Waited; Failure }. A thrown
    error (no answer) goes up to Invoke-ReadyStep, which makes it check 9's FAIL.
    #>
    param([string] $BaseUrl, [string] $Token, [int] $Reads = $script:ClockReads)
    $waited = 0
    for ($read = 1; ; $read++) {
        $r = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/clock' -Token $Token
        $json = $r.Json
        if ($r.Status -ne 200) { return @{ Ok = $false; Failure = "GET /api/clock answered $($r.Status)" } }
        if ($json -isnot [System.Collections.IDictionary] -or $json['started'] -isnot [bool] -or $json['frozen'] -isnot [bool]) {
            return @{ Ok = $false; Failure = 'GET /api/clock answered an unexpected shape (no started and frozen flags)' }
        }
        if ($json['started']) {
            $at = ConvertTo-Instant $json['scenarioTime']
            if ($null -eq $at) { return @{ Ok = $false; Failure = 'GET /api/clock says the clock is started but its scenarioTime is not readable' } }
            # Kept for check 18 (when the storm's watch and warning publish), so it needs no second read.
            $script:ClockReading = @{ ScenarioTime = $at; Frozen = [bool] $json['frozen']; ReadAt = [DateTimeOffset]::UtcNow }
            return @{ Ok = $true; Started = $true; Frozen = [bool] $json['frozen']; ScenarioTime = $at; Waited = $waited }
        }
        if ($read -ge $Reads) { return @{ Ok = $true; Started = $false; Frozen = $false; ScenarioTime = $null; Waited = $waited } }
        Write-Host "    GET /api/clock: not started yet (read $read/$Reads), reading again in $($script:ClockReadDelaySeconds)s…" -ForegroundColor DarkGray
        Start-Sleep -Seconds $script:ClockReadDelaySeconds
        $waited += $script:ClockReadDelaySeconds
    }
}

function Test-ScenarioWindow {
    <#
    Check 9 (see the help): the server's scenario clock is started, not frozen, and inside the pack's window.
    -Lifecycle is check 11's state: a staged exercise's clock waits for StartEx (COR-032), and the server refuses a
    Freeze there, so an unstarted clock is then a WARN with no wait.
    #>
    param([string] $BaseUrl, [string] $Token, [object[]] $Found, [AllowNull()] [string] $Lifecycle)
    $staged = $Lifecycle -ceq 'staged'
    $clock = Read-ScenarioClock -BaseUrl $BaseUrl -Token $Token -Reads $(if ($staged) { 1 } else { $script:ClockReads })
    if (-not $clock.Ok) { Add-ReadyResult 9 'Scenario clock' FAIL "expected the server's scenario clock started; $($clock.Failure)"; return }
    if (-not $clock.Started -and $staged) {
        Add-ReadyResult 9 'Scenario clock' WARN 'expected the server''s scenario clock started; got not started, and the exercise is staged (check 11): its clock does not run until StartEx, and going live starts it. Run this pre-flight again after StartEx to check the clock and the pack''s window'
        return
    }
    if (-not $clock.Started) {
        $after = if ($clock.Waited -gt 0) { " after $($clock.Waited)s of waiting between reads" } else { '' }
        $where = if ($Lifecycle -ceq 'live') { '' } else { ' (Freeze is refused unless the exercise is live: check 11)' }
        Add-ReadyResult 9 'Scenario clock' FAIL ("expected the server's scenario clock started; got not started$after. Participants would see the browser's wall clock, and the run sheet and the engine have no scenario minute. " +
            "The engine loop starts it within seconds of a reset: if it stays unstarted, a controller opens the console's pause pill, chooses Freeze world and confirms, then chooses Pause engine and presses Change (a Freeze starts the clock, and leaving Freeze runs it)$where. Then run this pre-flight again")
        return
    }
    $now = $clock.ScenarioTime
    $serverNow = "the server's scenario time is $($now.UtcDateTime.ToString('yyyy-MM-dd HH:mm')) UTC"
    $frozenText = 'the server''s clock is FROZEN, so run-sheet and engine posts would be stamped behind. Never leave the world frozen: unfreeze it from the console''s pause pill (Pause engine, Change)'
    if ($script:PackError) {
        $also = if ($clock.Frozen) { ". Also, $frozenText" } else { '' }
        Add-ReadyResult 9 'Scenario clock' FAIL "expected a minute inside the pack's window; $(Get-PackFailure)$also"; return
    }
    if ($Found.Count -eq 0) {
        if ($clock.Frozen) { Add-ReadyResult 9 'Scenario clock' WARN "expected a minute inside the pack's window; no pack post is in the feed to read the anchor from, and $frozenText. Unfreeze first, then run Seed-DemoContent.ps1" }
        else { Add-ReadyResult 9 'Scenario clock' WARN "expected a minute inside the pack's window; no pack post is in the feed to read the anchor from ($serverNow). Run Seed-DemoContent.ps1" }
        return
    }
    $nearest = $Found[0]
    $at = ConvertTo-Instant $nearest.Post['scenarioTime']
    if ($null -eq $at) {
        $status = if ($clock.Frozen) { 'WARN' } else { 'SKIP' }
        $why = if ($clock.Frozen) { "; and $frozenText" } else { '' }
        Add-ReadyResult 9 'Scenario clock' $status "post $($nearest.Key) has no readable scenarioTime ($serverNow)$why"; return
    }
    $anchor = $at.AddMinutes($nearest.MinutesBeforeAnchor)
    $minute = [math]::Floor(($now - $anchor).TotalMinutes)
    $expected = "expected a minute inside the pack's window (0 to $($script:WindowMinutes) after the seed anchor $($anchor.UtcDateTime.ToString('yyyy-MM-dd HH:mm')) UTC)"
    if ($clock.Frozen) { Add-ReadyResult 9 'Scenario clock' WARN "$expected; got minute $minute, but $frozenText"; return }
    if ($minute -ge 0 -and $minute -le $script:WindowMinutes) { Add-ReadyResult 9 'Scenario clock' PASS "$expected; got minute $minute (from the server's scenario clock)" }
    else { Add-ReadyResult 9 'Scenario clock' WARN "$expected; got minute $minute (from the server's scenario clock): the opening feed would not trend. Seed on the morning of the show" }
}

function Test-NewRoutes {
    <# Check 10. #>
    param([string] $BaseUrl, [string] $Token, [int] $PinnedStatus, [object[]] $Found)
    if ($PinnedStatus -le 0) { Add-ReadyResult 10 'Route /api/feed/pinned' FAIL 'expected an answer, not 404; got no answer (see check 6)' }
    elseif ($PinnedStatus -eq 404) { Add-ReadyResult 10 'Route /api/feed/pinned' FAIL 'expected an answer, not 404; got 404: Wave 3 is not deployed on this host' }
    else { Add-ReadyResult 10 'Route /api/feed/pinned' PASS "expected an answer, not 404; got $PinnedStatus" }
    if ($script:PackError) { Add-ReadyResult 10 'Route /api/posts/{id}/edits' FAIL "expected an answer for a seeded post; $(Get-PackFailure)"; return }
    if ($Found.Count -eq 0) { Add-ReadyResult 10 'Route /api/posts/{id}/edits' SKIP 'no seeded post in the feed to ask about'; return }
    $postId = [string] $Found[0].Post['id']
    $guid = [guid]::Empty
    if (-not [guid]::TryParse($postId, [ref] $guid)) { Add-ReadyResult 10 'Route /api/posts/{id}/edits' SKIP "seeded post $($Found[0].Key) has no readable id"; return }
    $r = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path "/api/posts/$($guid.ToString('D'))/edits" -Token $Token
    switch ($r.Status) {
        200 { Add-ReadyResult 10 'Route /api/posts/{id}/edits' PASS "expected an answer, not 404; got 200 for seeded post $($Found[0].Key)" }
        404 { Add-ReadyResult 10 'Route /api/posts/{id}/edits' WARN 'expected an answer, not 404; got 404: Wave 4 (story 19) is not deployed yet. A FAIL once it is' }
        default { Add-ReadyResult 10 'Route /api/posts/{id}/edits' FAIL "expected 200; got $($r.Status)" }
    }
}

function Get-NewsBaseSlug {
    <#
    .SYNOPSIS
        The slug the server derives from a headline (ContentPublishService.BaseSlug), as Seed-DemoNews.ps1 computes
        it: diacritics folded, ASCII letters and digits lower-cased, every other run one hyphen, at most 80.
    #>
    param([AllowNull()] [string] $Headline)
    $builder = [System.Text.StringBuilder]::new()
    foreach ($c in ([string] $Headline).Normalize([System.Text.NormalizationForm]::FormD).ToCharArray()) {
        if ([System.Globalization.CharUnicodeInfo]::GetUnicodeCategory($c) -eq [System.Globalization.UnicodeCategory]::NonSpacingMark) { continue }
        if ([char]::IsAsciiLetterOrDigit($c)) { [void] $builder.Append([char]::ToLowerInvariant($c)) }
        elseif ($builder.Length -gt 0 -and $builder[$builder.Length - 1] -ne '-') { [void] $builder.Append('-') }
        if ($builder.Length -ge 80) { break }
    }
    $slug = $builder.ToString().Trim('-')
    if ($slug.Length -eq 0) { return 'item' }
    return $slug
}

function Find-NewsItem {
    <# The items of -Items (participant summaries or staff items) that are this pack article: same outlet, the headline's slug or that slug with -2, -3 ... #>
    param([System.Collections.IDictionary] $Article, [AllowEmptyCollection()] [object[]] $Items = @())
    $pattern = "^$([regex]::Escape((Get-NewsBaseSlug $Article['headline'])))(-\d+)?$"
    return @($Items | Where-Object {
            $_ -is [System.Collections.IDictionary] -and $_['outlet'] -is [System.Collections.IDictionary] -and
            [string] $_['outlet']['slug'] -ceq [string] $Article['outlet'] -and [string] $_['slug'] -cmatch $pattern
        })
}

function Test-NewsSeedMark {
    <#
    .SYNOPSIS
        Whether a STAFF item carries Seed-DemoNews.ps1's mark for this pack article: externalSource
        'pulse-demo-news' and an externalRef that starts with the pack key and a slash. Only the staff reads carry
        these fields; the staff page never sets them, so an article a person wrote under a pack headline has none.
    #>
    param([Parameter(Mandatory)] [System.Collections.IDictionary] $Article, [AllowNull()] [object] $StaffItem)
    return ($StaffItem -is [System.Collections.IDictionary] -and [string] $StaffItem['externalSource'] -ceq 'pulse-demo-news' -and
        ([string] $StaffItem['externalRef']).StartsWith("$($Article['key'])/", [System.StringComparison]::Ordinal))
}

function Test-NewsChannel {
    <#
    .SYNOPSIS
        Check 12: the news channel is on, the pack's outlets are there, its articles are published AND are the
        seed's own (the staff read shows the seed's mark, so a person's article under a pack headline does not
        count), each outlet's page leads with its one featured article (chosen as the page chooses it, so it
        holds with the scenario clock stopped) and the lead's list row carries its breaking text (what the page
        draws its banner from), the corrected, updated and breaking articles read as the pack says, and the
        retracted one answers a retraction notice. Read-only: every request is a GET.
    #>
    param([string] $BaseUrl, [string] $Token, [string] $PackPath)
    $seedHint = 'Run Seed-DemoNews.ps1'

    $settings = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/staff/exercise-settings' -Token $Token
    $channel = if ($settings.Status -eq 200 -and $settings.Json -is [System.Collections.IDictionary]) {
        @(Get-JsonList $settings.Json['channels'] | Where-Object { $_ -is [System.Collections.IDictionary] -and [string] $_['id'] -ceq 'news' }) | Select-Object -First 1
    }
    if (-not $channel) { Add-ReadyResult 12 'News channel' FAIL "expected news enabled for participants; GET /api/staff/exercise-settings answered $($settings.Status) without a news channel entry" }
    elseif ($channel['enabled'] -eq $true) { Add-ReadyResult 12 'News channel' PASS 'expected news enabled for participants; got enabled' }
    else { Add-ReadyResult 12 'News channel' FAIL 'expected news enabled for participants; got DISABLED: participants see no News and every news page answers 404. A PLANNER turns it on: sign in at /staff/login as a planner, Exercise Settings, Channels, tick News, Save (a controller gets 403)' }

    $pack = $null
    try {
        if (-not $PackPath -or -not (Test-Path -LiteralPath $PackPath -PathType Leaf)) { throw "no file at '$PackPath'" }
        try { $pack = ConvertFrom-Json -InputObject (Get-Content -LiteralPath $PackPath -Raw -ErrorAction Stop) -AsHashtable -NoEnumerate -ErrorAction Stop } catch { throw "'$PackPath' is not valid JSON" }
        if ($pack -isnot [System.Collections.IDictionary]) { throw "'$PackPath' is not a news pack (not a JSON object)" }
    }
    catch { Add-ReadyResult 12 'News pack' FAIL "expected a readable news pack; $(Get-PrintableText $_.Exception.Message -Max 200). The outlet and article checks did not run"; return }
    $packOutlets = @(Get-JsonList $pack['outlets'] | Where-Object { $_ -is [System.Collections.IDictionary] })
    $articles = @(Get-JsonList $pack['articles'] | Where-Object { $_ -is [System.Collections.IDictionary] })

    # Outlets, as staff (the list holds disabled ones too).
    $outletRead = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/outlets/staff?channel=news' -Token $Token
    $expectedOutlets = "expected $($packOutlets.Count) pack outlet(s) present and enabled ($(($packOutlets | ForEach-Object { $_['slug'] }) -join ', '))"
    if ($outletRead.Status -ne 200) { Add-ReadyResult 12 'News outlets' FAIL "$expectedOutlets; GET /api/outlets/staff answered $($outletRead.Status). The article checks did not run"; return }
    $liveOutlets = @(Get-JsonList $outletRead.Json | Where-Object { $_ -is [System.Collections.IDictionary] })
    $usable = @()
    $problems = @()
    foreach ($outlet in $packOutlets) {
        $live = $liveOutlets | Where-Object { [string] $_['slug'] -ceq [string] $outlet['slug'] } | Select-Object -First 1
        if (-not $live) { $problems += "$($outlet['slug']) is missing" }
        elseif ($live['enabled'] -ne $true) { $problems += "$($outlet['slug']) is disabled" }
        else { $usable += [string] $outlet['slug'] }
    }
    if ($problems.Count) { Add-ReadyResult 12 'News outlets' FAIL "$expectedOutlets; $($problems -join '; '). $seedHint" }
    else { Add-ReadyResult 12 'News outlets' PASS "$expectedOutlets; got all $($usable.Count)" }

    # The participant lists, one page per outlet, featured first (what the outlet's home page reads).
    $listed = @{}
    $more = $false
    foreach ($slug in $usable) {
        $list = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path "/api/channels/news/content?outlet=$slug&featured=true&limit=50" -Token $Token
        $listed[$slug] = @()
        if ($list.Status -eq 200 -and $list.Json -is [System.Collections.IDictionary]) {
            $listed[$slug] = @(Get-JsonList $list.Json['items'] | Where-Object { $_ -is [System.Collections.IDictionary] })
            if ($list.Json['nextCursor']) { $more = $true }
        }
    }
    $everything = @($listed.Values | ForEach-Object { $_ })
    $wanted = @($articles | Where-Object { $_['retract'] -ne $true })
    $expectedArticles = "expected at least $($wanted.Count) published pack article(s), each the seed's own"

    # The staff list: only it carries the seed's mark (externalSource / externalRef). A participant row is the
    # seed's article only when the staff item with the same id has the mark for that pack key. The list answers
    # at most 200 items and has no cursor; past that, an item it did not hold is read by its id.
    $staffRead = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/content-items?channel=news&limit=200' -Token $Token
    if ($staffRead.Status -ne 200) { Add-ReadyResult 12 'News articles' FAIL "$expectedArticles; GET /api/content-items answered $($staffRead.Status), so the seed's mark could not be read. The lead, detail and retraction checks did not run"; return }
    $staffById = @{}
    $staffItems = @(Get-JsonList $staffRead.Json | Where-Object { $_ -is [System.Collections.IDictionary] })
    foreach ($item in $staffItems) { $staffById[[string] $item['id']] = $item }
    $staffCapped = $staffItems.Count -ge 200
    $staffOf = {
        param([string] $Id)
        if ($staffById.ContainsKey($Id)) { return $staffById[$Id] }
        if (-not $staffCapped -or $Id -notmatch '^[0-9a-fA-F-]{36}$') { return $null }
        $one = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path "/api/content-items/$Id" -Token $Token
        if ($one.Status -eq 200 -and $one.Json -is [System.Collections.IDictionary]) { $staffById[$Id] = $one.Json; return $one.Json }
        return $null
    }

    $found = @{}
    $missing = @()
    $foreign = @()
    foreach ($article in $wanted) {
        $hits = @(Find-NewsItem -Article $article -Items $everything)
        $own = @($hits | Where-Object { Test-NewsSeedMark -Article $article -StaffItem (& $staffOf ([string] $_['id'])) })
        if ($own.Count -ge 1) { $found[[string] $article['key']] = $own[0] }
        elseif ($hits.Count -ge 1) { $foreign += "$($article['key']) ('$(Get-PrintableText $hits[0]['slug'] -Max 80)')" }
        else { $missing += [string] $article['key'] }
    }
    $problems = @()
    if ($missing.Count) { $problems += "not published: $($missing -join ', ')" }
    if ($foreign.Count) { $problems += "published under the pack's headline but NOT the seed's own (no seed mark: a person wrote it): $($foreign -join ', ')" }
    if ($problems.Count -eq 0) { Add-ReadyResult 12 'News articles' PASS "$expectedArticles; got $($found.Count), each with the seed's mark ($($everything.Count) published in all across the pack's outlets)" }
    elseif ($foreign.Count) { Add-ReadyResult 12 'News articles' FAIL "$expectedArticles; got $($found.Count): $($problems -join '; '). Clear the news (Clear-DemoContent.ps1) and run Seed-DemoNews.ps1, or rename that article in /staff/content and run Seed-DemoNews.ps1" }
    elseif ($more) { Add-ReadyResult 12 'News articles' WARN "$expectedArticles; found $($found.Count) on the first page of 50, and the outlets hold more than one page, so $($missing -join ', ') may be further down. Clear the news (Clear-DemoContent.ps1) and seed again" }
    else { Add-ReadyResult 12 'News articles' FAIL "$expectedArticles; got $($found.Count): $($problems -join '; '). $seedHint" }

    # The lead of EACH outlet's page, chosen the way the page chooses it (news/home/homeModel.ts selectHomeContent,
    # fed by OutletHomeContainer's plain list read): the rows newest first, as GET ...?outlet= answers them (the
    # server breaks a tie in time by id), and the lead is the first row marked featured, else the first row. The
    # pack features one article per outlet, so that article must be the lead whether or not the scenario clock
    # ran during the seed. The lead must be the seed's own (its mark, from the staff read). A lead with breaking
    # text in the pack must carry that text on this list row, which is what the page draws its banner from
    # (ChannelContentSummaryDto.payload, the participant projection), and on its article read.
    $expectedLeads = @()
    $goodLeads = @()
    $badLeads = @()
    $unfixed = @()
    foreach ($slug in $usable) {
        $featuredHere = @($articles | Where-Object { [string] $_['outlet'] -ceq $slug -and $null -ne $_['featuredRank'] -and $_['retract'] -ne $true })
        if ($featuredHere.Count -ne 1) {
            if (@($articles | Where-Object { [string] $_['outlet'] -ceq $slug -and $_['retract'] -ne $true }).Count) { $unfixed += "$slug ($($featuredHere.Count) featured in the pack)" }
            continue
        }
        $lead = $featuredHere[0]
        $key = [string] $lead['key']
        $expectedLeads += "${slug}: $key"
        $homeRead = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path "/api/channels/news/content?outlet=$slug" -Token $Token
        $rows = if ($homeRead.Status -eq 200 -and $homeRead.Json -is [System.Collections.IDictionary]) { @(Get-JsonList $homeRead.Json['items'] | Where-Object { $_ -is [System.Collections.IDictionary] }) } else { @() }
        if ($homeRead.Status -ne 200) { $badLeads += "${slug}: the list answered $($homeRead.Status)"; continue }
        if ($rows.Count -eq 0) { $badLeads += "${slug}: the list is empty"; continue }
        $shown = @($rows | Where-Object { $_['featured'] -eq $true }) | Select-Object -First 1
        if (-not $shown) { $shown = $rows[0] }
        if (@(Find-NewsItem -Article $lead -Items @($shown)).Count -ne 1) {
            $why = if ($shown['featured'] -eq $true) { 'another featured story is newer, or sorts first at the same time: unfeature it in /staff/content' } else { "no story on the first page is featured: $key is not featured, or not published" }
            $badLeads += "${slug}: leads with '$(Get-PrintableText $shown['slug'] -Max 80)', not $key ($why)"
            continue
        }
        if (-not (Test-NewsSeedMark -Article $lead -StaffItem (& $staffOf ([string] $shown['id'])))) {
            $badLeads += "${slug}: leads with '$(Get-PrintableText $shown['slug'] -Max 80)', which is not the seed's $key (no seed mark: a person wrote it under the same headline)"
            continue
        }
        $breaking = if ($lead['payload'] -is [System.Collections.IDictionary] -and $lead['payload']['breaking'] -is [System.Collections.IDictionary]) { [string] $lead['payload']['breaking']['text'] } else { '' }
        if ($breaking) {
            $rowPayload = $shown['payload']
            $rowText = if ($rowPayload -is [System.Collections.IDictionary] -and $rowPayload['breaking'] -is [System.Collections.IDictionary]) { [string] $rowPayload['breaking']['text'] } else { '' }
            if ($rowText -cne $breaking) { $badLeads += "${slug}: its lead $key has no (or another) breaking text on the list row the page reads, so the page shows no (or another) banner"; continue }
            $read = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path "/api/channels/news/content/$slug/$([string] $shown['slug'])" -Token $Token
            $payload = if ($read.Json -is [System.Collections.IDictionary]) { $read.Json['payload'] } else { $null }
            $text = if ($payload -is [System.Collections.IDictionary] -and $payload['breaking'] -is [System.Collections.IDictionary]) { [string] $payload['breaking']['text'] } else { '' }
            if ($read.Status -ne 200 -or $text -cne $breaking) { $badLeads += "${slug}: its lead $key has no (or another) breaking text on its article read ($($read.Status))"; continue }
            $goodLeads += "$slug leads with $key, with its breaking text on the page's row and on the article"
        }
        else { $goodLeads += "$slug leads with $key" }
    }
    if ($expectedLeads.Count -or $unfixed.Count) {
        $expectedLead = "expected each outlet's page to lead with its one featured pack article ($($expectedLeads -join '; '))"
        if ($badLeads.Count) { Add-ReadyResult 12 'News lead' FAIL "$expectedLead; $($badLeads -join '; '). $seedHint" }
        elseif ($unfixed.Count) { Add-ReadyResult 12 'News lead' WARN "$expectedLead; the pack does not fix the lead of $($unfixed -join ', '): feature exactly one article per outlet, or that page's lead depends on publish time (one instant for every article while the clock is stopped)" }
        else { Add-ReadyResult 12 'News lead' PASS "$expectedLead; got $($goodLeads -join '; ')" }
    }

    # The participant article read: the correction, the update and the breaking text.
    $special = @($wanted | Where-Object { $_['revision'] -is [System.Collections.IDictionary] -and [string] $_['revision']['kind'] -cin 'update', 'correction' -or ($_['payload'] -is [System.Collections.IDictionary] -and $_['payload']['breaking'] -is [System.Collections.IDictionary]) })
    if ($special.Count) {
        $good = @()
        $bad = @()
        foreach ($article in $special) {
            $key = [string] $article['key']
            $item = $found[$key]
            if (-not $item) { $bad += "$key is not published as the seed's own"; continue }
            $read = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path "/api/channels/news/content/$([string] $article['outlet'])/$([string] $item['slug'])" -Token $Token
            if ($read.Status -ne 200 -or $read.Json -isnot [System.Collections.IDictionary]) { $bad += "$key answered $($read.Status)"; continue }
            if ($article['revision'] -is [System.Collections.IDictionary] -and [string] $article['revision']['kind'] -cin 'update', 'correction') {
                $kind = [string] $article['revision']['kind']
                $has = @(Get-JsonList $read.Json['revisions'] | Where-Object { $_ -is [System.Collections.IDictionary] -and [string] $_['kind'] -ceq $kind }).Count -gt 0
                if (-not $has) { $bad += "$key shows no $kind"; continue }
                if (-not $read.Json['updatedScenarioTime']) { $bad += "$key has no Updated time"; continue }
                $good += "$key $kind"
            }
            if ($article['payload'] -is [System.Collections.IDictionary] -and $article['payload']['breaking'] -is [System.Collections.IDictionary]) {
                $payload = $read.Json['payload']
                $text = if ($payload -is [System.Collections.IDictionary] -and $payload['breaking'] -is [System.Collections.IDictionary]) { [string] $payload['breaking']['text'] } else { '' }
                if ($text -cne [string] $article['payload']['breaking']['text']) { $bad += "$key has no (or another) breaking text"; continue }
                $good += "$key breaking"
            }
        }
        $expectedDetail = "expected the pack's correction, update and breaking text on the participant read ($(($special | ForEach-Object { $_['key'] }) -join ', '))"
        if ($bad.Count) { Add-ReadyResult 12 'News article details' FAIL "$expectedDetail; $($bad -join '; '). $seedHint" }
        else { Add-ReadyResult 12 'News article details' PASS "$expectedDetail; got $($good -join ', ')" }
    }

    # The retracted article: its slug comes from the staff list (a participant list never holds it), where it
    # must carry the seed's mark; the proof is the participant read, which must answer the notice and nothing of
    # the story.
    $retracted = @($articles | Where-Object { $_['retract'] -eq $true })
    if ($retracted.Count) {
        $staff = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/content-items?channel=news&status=retracted&limit=200' -Token $Token
        $staffItems = if ($staff.Status -eq 200) { @(Get-JsonList $staff.Json | Where-Object { $_ -is [System.Collections.IDictionary] }) } else { @() }
        $good = @()
        $bad = @()
        foreach ($article in $retracted) {
            $key = [string] $article['key']
            $item = @(Find-NewsItem -Article $article -Items $staffItems | Where-Object { Test-NewsSeedMark -Article $article -StaffItem $_ }) | Select-Object -First 1
            if (-not $item) { $bad += "$key is not retracted (or not seeded: no retracted item carries the seed's mark for it)"; continue }
            $read = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path "/api/channels/news/content/$([string] $article['outlet'])/$([string] $item['slug'])" -Token $Token
            $state = if ($read.Json -is [System.Collections.IDictionary]) { [string] $read.Json['state'] } else { '' }
            if ($read.Status -eq 200 -and $state -ceq 'retracted' -and -not $read.Json.Contains('headline')) { $good += $key }
            else { $bad += "$key answered $($read.Status) $(Get-PrintableText $state -Max 20)" }
        }
        $expectedNotice = "expected a retraction notice, without the story, for $(($retracted | ForEach-Object { $_['key'] }) -join ', ')"
        if ($bad.Count) { Add-ReadyResult 12 'News retraction' FAIL "$expectedNotice; $($bad -join '; '). $seedHint" }
        else { Add-ReadyResult 12 'News retraction' PASS "$expectedNotice; got state retracted for $($good -join ', ')" }
    }
}

function Format-ContentItem {
    <# "news article 'Headline'", printable. #>
    param([System.Collections.IDictionary] $Item)
    return "$(Get-PrintableText $Item['channelId'] -Max 20) $(Get-PrintableText $Item['kind'] -Max 30) '$(Get-PrintableText $Item['headline'] -Max 80)'"
}

function Test-DemoChannels {
    <# Check 13 (#945): exactly Social, News, Weather and Portal. Returns the channels that are on, or $null if unread. #>
    param([string] $BaseUrl, [string] $Token, [switch] $SkipNews)
    $expected = "expected exactly social, $(if ($SkipNews) { '(news not checked: -SkipNews) ' } else { 'news, ' })weather, portal"
    $r = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/staff/exercise-settings' -Token $Token
    $channels = if ($r.Status -eq 200 -and $r.Json -is [System.Collections.IDictionary]) { @(Get-JsonList $r.Json['channels'] | Where-Object { $_ -is [System.Collections.IDictionary] }) } else { @() }
    if (-not $channels.Count) { Add-ReadyResult 13 'Channels' FAIL "$expected; GET /api/staff/exercise-settings answered $($r.Status) without a channel list"; return $null }
    $on = @($channels | Where-Object { $_['enabled'] -eq $true } | ForEach-Object { Get-PrintableText $_['id'] -Max 20 })
    $wanted = @($script:DemoChannels | Where-Object { $_ -ne 'news' -or -not $SkipNews })
    $off = @($wanted | Where-Object { $_ -notin $on })
    $extra = @($on | Where-Object { $_ -notin $script:DemoChannels })
    if (-not $off.Count -and -not $extra.Count) { Add-ReadyResult 13 'Channels' PASS "$expected; got $($on -join ', ')" }
    else {
        $problems = @(if ($off.Count) { "OFF: $($off -join ', ')" }; if ($extra.Count) { "ON but not in this demo: $($extra -join ', ')" })
        Add-ReadyResult 13 'Channels' FAIL "$expected; $($problems -join '; '). Run Invoke-DemoReset.ps1, or a PLANNER sets them in Exercise Settings, Channels"
    }
    return , $on
}

function Test-Weather {
    <# Check 14 (#945): a zone to forecast for, and nothing left over from a test. Each line fails on its own. #>
    param([string] $BaseUrl, [string] $Token, [AllowNull()] [AllowEmptyCollection()] [object[]] $Feed)
    $zones = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/weather/zones/staff' -Token $Token
    if ($zones.Status -ne 200 -or $zones.Json -isnot [System.Collections.IDictionary]) { Add-ReadyResult 14 'Weather zones' FAIL "expected at least one; GET /api/weather/zones/staff answered $($zones.Status)" }
    else {
        $names = @(Get-JsonList $zones.Json['zones'] | Where-Object { $_ -is [System.Collections.IDictionary] } | ForEach-Object { Get-PrintableText $_['name'] -Max 60 })
        if ($names.Count) { Add-ReadyResult 14 'Weather zones' PASS "expected at least one; got $($names.Count): $($names -join ', ')" }
        else { Add-ReadyResult 14 'Weather zones' FAIL 'expected at least one; got none, so no forecast or warning can be issued. A CONTROLLER adds one: sign in at /staff/login, open /staff/weather-zones, add a zone (a name and a kind), Save. The reset keeps zones, so this is done once' }
    }

    $items = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/content-items?channel=weather&limit=200' -Token $Token
    # The storm's own alerts (by contentId) and the weather desk's posts for it (by pairedPostId) are loaded on purpose too.
    $stormIds = @(); $stormPostIds = @()
    if ($items.Status -eq 200) {
        $stormRows = @(Get-JsonList $items.Json | Where-Object { Test-SampleStormItem $_ })
        $stormIds = @($stormRows | ForEach-Object { [string] $_['id'] } | Where-Object { $_ })
        $stormPostIds = @($stormRows | ForEach-Object { [string] $_['pairedPostId'] } | Where-Object { $_ })
    }
    if ($items.Status -ne 200) { Add-ReadyResult 14 'Weather products' FAIL "expected none left over; GET /api/content-items?channel=weather answered $($items.Status)" }
    else {
        # Scheduled ones are check 15's; the sample storm's (its exact identity) are check 18's.
        $products = @(Get-JsonList $items.Json | Where-Object { $_ -is [System.Collections.IDictionary] })
        $storm = @($products | Where-Object { Test-SampleStormItem $_ })
        $left = @($products | Where-Object { $_['status'] -ne 'scheduled' -and -not (Test-SampleStormItem $_) })
        $live = @($left | Where-Object { $_['status'] -eq 'published' })
        $list = ($left | ForEach-Object { "$(Format-ContentItem $_) ($(Get-PrintableText $_['status'] -Max 20))" }) -join '; '
        $aside = if ($storm.Count) { " (the sample storm's $($storm.Count) item(s) are loaded on purpose: check 18)" } else { '' }
        if (-not $left.Count) { Add-ReadyResult 14 'Weather products' PASS "expected none left over; got none$aside" }
        elseif ($live.Count) { Add-ReadyResult 14 'Weather products' FAIL "expected none left over; participants can see $($live.Count) of $($left.Count): $list. Run Clear-DemoContent.ps1, or retract it in the console$aside" }
        else { Add-ReadyResult 14 'Weather products' WARN "expected none left over; got $($left.Count) not published: $list. Fine if prepared for this demo; the next reset archives them$aside" }
    }

    $alerts = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/alerts' -Token $Token
    if ($alerts.Status -ne 200 -or $alerts.Json -isnot [System.Collections.IDictionary]) { Add-ReadyResult 14 'Weather alerts' FAIL "expected no active alert; GET /api/alerts answered $($alerts.Status)" }
    else {
        $all = @(Get-JsonList $alerts.Json['alerts'] | Where-Object { $_ -is [System.Collections.IDictionary] })
        $stormAlerts = @($all | Where-Object { $_['contentId'] -and [string] $_['contentId'] -in $stormIds })
        $active = @($all | Where-Object { -not ($_['contentId'] -and [string] $_['contentId'] -in $stormIds) })
        $alertAside = if ($stormAlerts.Count) { " (the sample storm's own $($stormAlerts.Count) alert(s) are up on purpose: check 18)" } else { '' }
        $list = ($active | ForEach-Object { "'$(Get-PrintableText $_['message'] -Max 80)' ($(if ($_['sourceChannel']) { Get-PrintableText $_['sourceChannel'] -Max 20 } else { 'raised by hand' }))" }) -join '; '
        if (-not $active.Count) { Add-ReadyResult 14 'Weather alerts' PASS "expected no active alert; got none$alertAside" }
        elseif (@($active | Where-Object { $_['sourceChannel'] -eq 'weather' }).Count) { Add-ReadyResult 14 'Weather alerts' FAIL "expected no active alert; participants see $list. Run Clear-DemoContent.ps1, or clear it in the console$alertAside" }
        else { Add-ReadyResult 14 'Weather alerts' WARN "expected no active alert; none is from Weather, but participants see $list. The reset does not clear these: clear it in the console if it is left over$alertAside" }
    }

    if ($null -eq $Feed) { Add-ReadyResult 14 'Weather posts' FAIL 'expected no post by the weather outlet in the feed; the feed could not be read (GET /api/feed, above)'; return }
    $outlets = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/outlets/staff?channel=weather' -Token $Token
    if ($outlets.Status -ne 200) { Add-ReadyResult 14 'Weather posts' FAIL "expected no post by the weather outlet in the feed; GET /api/outlets/staff?channel=weather answered $($outlets.Status)"; return }
    $authors = @(Get-JsonList $outlets.Json | Where-Object { $_ -is [System.Collections.IDictionary] -and $_['pairedPersonaId'] } | ForEach-Object { [string] $_['pairedPersonaId'] })
    $byOutlet = @($Feed | Where-Object { [string] $_['authorPersonaId'] -in $authors })
    $stormPosts = @($byOutlet | Where-Object { [string] $_['id'] -in $stormPostIds })
    $posts = @($byOutlet | Where-Object { [string] $_['id'] -notin $stormPostIds })
    $postAside = if ($stormPosts.Count) { " (the sample storm's own $($stormPosts.Count) post(s) are on purpose: check 18)" } else { '' }
    if (-not $posts.Count) { Add-ReadyResult 14 'Weather posts' PASS "expected no post by the weather outlet in the feed; got none$postAside" }
    else { Add-ReadyResult 14 'Weather posts' FAIL "expected no post by the weather outlet in the feed; got $($posts.Count), the newest '$(Get-PrintableText $posts[0]['text'] -Max 80)'. Run Clear-DemoContent.ps1$postAside" }
}

function Test-ScheduledItems {
    <# Check 15 (#945): nothing waiting to publish itself, on any channel. #>
    param([string] $BaseUrl, [string] $Token)
    $r = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/content-items?status=scheduled&limit=200' -Token $Token
    if ($r.Status -ne 200) { Add-ReadyResult 15 'Scheduled items' FAIL "expected none on any channel; GET /api/content-items?status=scheduled answered $($r.Status)"; return }
    $all = @(Get-JsonList $r.Json | Where-Object { $_ -is [System.Collections.IDictionary] })
    # Portal's starter stories are scheduled on purpose (an hour apart): check 17 reports them, this check lets them be.
    # So is the sample storm (its watch and warning, two and three scenario hours after its start): check 18 reports it.
    $starter = @($all | Where-Object { [string] $_['externalSource'] -ceq $script:StarterStorySource })
    $storm = @($all | Where-Object { Test-SampleStormItem $_ })
    $items = @($all | Where-Object { [string] $_['externalSource'] -cne $script:StarterStorySource -and -not (Test-SampleStormItem $_) })
    $asides = @(
        if ($starter.Count) { "$($starter.Count) Portal starter $(if ($starter.Count -eq 1) { 'story is' } else { 'stories are' }) scheduled on purpose: check 17" }
        if ($storm.Count) { "$($storm.Count) sample storm item(s) scheduled on purpose: check 18" }
    )
    $aside = if ($asides.Count) { " ($($asides -join '; '))" } else { '' }
    if (-not $items.Count) { Add-ReadyResult 15 'Scheduled items' PASS "expected none on any channel; got none$aside"; return }
    $list = ($items | ForEach-Object {
            $at = ConvertTo-Instant $_['scheduledScenarioTime']
            "$(Format-ContentItem $_) at scenario time $(if ($at) { $at.UtcDateTime.ToString('yyyy-MM-dd HH:mm', [cultureinfo]::InvariantCulture) + ' UTC' } else { 'unknown' })"
        }) -join '; '
    Add-ReadyResult 15 'Scheduled items' FAIL "expected none on any channel; got $($items.Count)$(if ($all.Count -ge 200) { ' or more' }): $list. Each would publish itself during the demo: run Invoke-DemoReset.ps1, or unschedule it in the console$aside"
}

function Test-StarterStories {
    <#
        Check 17 (#945): Portal's starter stories (seeded in Portal set-up, ExternalSource pulse-filler-v1): news articles,
        the first ones published, the rest scheduled an hour apart. A reset archives them and frees them for the next
        seed (Clear-DemoContent.ps1), so after a reset there are none until Portal set-up seeds them again.
    #>
    param([string] $BaseUrl, [string] $Token)
    $expected = 'expected the Portal starter stories (Portal set-up, close to go-live)'
    $r = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/content-items?channel=news&limit=200' -Token $Token
    if ($r.Status -ne 200) { Add-ReadyResult 17 'Starter stories' FAIL "$expected; GET /api/content-items?channel=news answered $($r.Status)"; return }
    $all = @(Get-JsonList $r.Json | Where-Object { $_ -is [System.Collections.IDictionary] })
    $stories = @($all | Where-Object { [string] $_['externalSource'] -ceq $script:StarterStorySource })
    $more = if ($all.Count -ge 200) { ' (the list holds 200 news items: there may be more)' } else { '' }
    if (-not $stories.Count) {
        Add-ReadyResult 17 'Starter stories' WARN "$expected; got none$more. Fine if they are seeded later: after a reset, run Portal set-up's Add starter stories again"
        return
    }
    $count = { param([string] $Status) @($stories | Where-Object { $_['status'] -eq $Status }).Count }
    $next = @($stories | Where-Object { $_['status'] -eq 'scheduled' } | ForEach-Object { ConvertTo-Instant $_['scheduledScenarioTime'] } | Where-Object { $_ } | Sort-Object) | Select-Object -First 1
    $retracted = & $count 'retracted'
    $got = "$expected; got $($stories.Count)$more`: $(& $count 'published') published, $(& $count 'scheduled') scheduled$(if ($next) { ' (the next at scenario time ' + $next.UtcDateTime.ToString('yyyy-MM-dd HH:mm', [cultureinfo]::InvariantCulture) + ' UTC)' }), $(& $count 'draft') draft$(if ($retracted) { ", $retracted retracted" })"
    $drafts = & $count 'draft'
    if (-not ((& $count 'published') + (& $count 'scheduled'))) { Add-ReadyResult 17 'Starter stories' WARN "$got. None is published or scheduled, so Portal shows none. Add starter stories skips a story that is still here (a changed draft, a retracted one): run the reset without -SkipNews (it archives and frees them), then seed again" }
    elseif ($drafts) { Add-ReadyResult 17 'Starter stories' WARN "$got. A draft starter story never publishes by itself. A reset with -SkipNews leaves the ones it unscheduled as drafts; if Add starter stories leaves one a draft, run the reset without -SkipNews, then seed again" }
    else { Add-ReadyResult 17 'Starter stories' PASS $got }
}

function Test-SampleStorm {
    <# Check 18, never a FAIL: anything unexpected inside it is a WARN too (Invoke-ReadyStep would make it a FAIL). #>
    param([string] $BaseUrl, [string] $Token)
    try { Test-SampleStormCore -BaseUrl $BaseUrl -Token $Token }
    catch { Add-ReadyResult 18 'Sample storm' WARN "expected the sample storm, for a demo that shows it; the check stopped: $(Get-PrintableText $_.Exception.Message -Max 200)" }
}

function Test-SampleStormCore {
    <#
        Check 18 (weather-source 15): the sample storm (POST /api/weather/seed-sample-timeline), if loaded. A WARN at most:
        a demo may not show it. Its times are relative to the start it was loaded with (the scenario clock's now, unless a
        start was given): the forecast at the start, the watch two scenario hours later, the warning three.
    #>
    param([string] $BaseUrl, [string] $Token)
    $expected = 'expected the sample storm, for a demo that shows it (forecast, watch +2 h, warning +3 h)'
    # Never a FAIL, so a request that throws (no answer) is caught here, not by Invoke-ReadyStep.
    try { $r = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/content-items?channel=weather&limit=200' -Token $Token }
    catch { Add-ReadyResult 18 'Sample storm' WARN "$expected; it could not be read: $(Get-PrintableText $_.Exception.Message -Max 200)"; return }
    if ($r.Status -ne 200) { Add-ReadyResult 18 'Sample storm' WARN "$expected; GET /api/content-items?channel=weather answered $($r.Status), so it could not be seen"; return }
    $storm = @(Get-JsonList $r.Json | Where-Object { Test-SampleStormItem $_ })
    if (-not $storm.Count) { Add-ReadyResult 18 'Sample storm' WARN "$expected; got none. Fine for a demo that does not show it. To show it, load it after the last reset (README-seed.md, The sample storm)"; return }
    # When the scheduled ones publish: check 9's reading of the scenario clock, carried forward by the time since (a
    # frozen clock stands still). None when check 9 found no started clock: the times are then given without a wait.
    $now = $null
    if ($script:ClockReading) {
        $now = $script:ClockReading.ScenarioTime
        if (-not $script:ClockReading.Frozen) { $now += [DateTimeOffset]::UtcNow - $script:ClockReading.ReadAt }
    }
    $missing = [System.Collections.Generic.List[string]]::new()
    $held = [System.Collections.Generic.List[string]]::new()
    $stranded = [System.Collections.Generic.List[string]]::new()
    $parts = foreach ($step in $script:SampleStormSteps.Keys) {
        $item = @($storm | Where-Object { [string] $_['externalRef'] -ceq $script:SampleStormSteps[$step] }) | Select-Object -First 1
        if (-not $item) { $missing.Add($step); "$step missing"; continue }
        $status = Get-PrintableText $item['status'] -Max 20
        # A draft an earlier load created but never scheduled (no scheduled time, version 1) is completed by loading again.
        $unfinished = $status -eq 'draft' -and -not (ConvertTo-Instant $item['scheduledScenarioTime']) -and $item['version'] -is [ValueType] -and [int] $item['version'] -eq 1
        if ($unfinished) { $stranded.Add($step) }
        elseif ($status -in 'draft', 'retracted') { $held.Add("$step $status") }
        $at = ConvertTo-Instant $item['scheduledScenarioTime']
        $published = ConvertTo-Instant $item['publishedScenarioTime']
        if ($status -eq 'scheduled' -and $at) {
            $when = if (-not $now) { '' }
                elseif ($at -le $now -and $script:ClockReading.Frozen) { ', due, but the world is FROZEN: it publishes when the clock runs again' }
                elseif ($at -le $now) { ', due now (it publishes on the scheduler''s next tick)' }
                else { ", publishes in $([int] [math]::Round(($at - $now).TotalMinutes)) scenario min" }
            "$step scheduled at scenario time $($at.UtcDateTime.ToString('yyyy-MM-dd HH:mm', [cultureinfo]::InvariantCulture)) UTC$when"
        }
        elseif ($status -eq 'published' -and $published) { "$step published at scenario time $($published.UtcDateTime.ToString('yyyy-MM-dd HH:mm', [cultureinfo]::InvariantCulture)) UTC" }
        else { "$step $status" }
    }
    $got = "$expected; got $($parts -join ', ')"
    $warning = @($storm | Where-Object { [string] $_['externalRef'] -ceq $script:SampleStormSteps['warning'] }) | Select-Object -First 1
    if ($stranded.Count -and -not $held.Count) { Add-ReadyResult 18 'Sample storm' WARN "$got. An earlier load stopped part way: $($stranded -join ' and ') $(if ($stranded.Count -eq 1) { 'was' } else { 'were' }) created but never scheduled. Run Add-SampleStorm.ps1 again: it schedules $(if ($stranded.Count -eq 1) { 'it' } else { 'them' })" }
    elseif ($held.Count) { Add-ReadyResult 18 'Sample storm' WARN "$got. A draft or retracted item never goes out by itself: the reset's step 1 unschedules a storm loaded before it. Run the reset (it archives the storm and frees it), then load it again" }
    elseif ($missing.Count) { Add-ReadyResult 18 'Sample storm' WARN "$got. A step left out does not come back by itself; the load's answer said why (the warning is left out once its hour has passed). Run the reset, then load it again with a start that leaves the whole storm ahead" }
    elseif ($warning -and [string] $warning['status'] -eq 'published') { Add-ReadyResult 18 'Sample storm' WARN "$got. It has played out: the warning is already out, so none of it is still to come in the demo. For a demo that shows it, run the reset (it archives and frees the storm), then load it again" }
    else { Add-ReadyResult 18 'Sample storm' PASS $got }
}

function Test-CustomerPersonas {
    <# Check 16 (#945): the personas staff made in the console, for a person to read. #>
    param([string] $BaseUrl, [string] $Token)
    $r = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/personas?includeArchived=true' -Token $Token
    if ($r.Status -ne 200) { Add-ReadyResult 16 'Customer personas' FAIL "expected the personas staff made for the customer; GET /api/personas answered $($r.Status)"; return }
    $made = @(Get-JsonList $r.Json | Where-Object { $_ -is [System.Collections.IDictionary] -and $_['createdByStaff'] -eq $true })
    if (-not $made.Count) { Add-ReadyResult 16 'Customer personas' WARN 'expected the personas staff made for the customer; got none. Fine only if this exercise never had any'; return }
    $name = { param($Persona) "@$(Get-PrintableText $Persona['handle'] -Max 40)" }
    $archived = @($made | Where-Object { $_['archived'] -eq $true } | ForEach-Object { & $name $_ })
    $castable = @($made | Where-Object { $_['archived'] -ne $true -and $_['castable'] -eq $true } | ForEach-Object { & $name $_ })
    $got = "expected the personas staff made for the customer; got $($made.Count): $(($made | ForEach-Object { & $name $_ }) -join ', ')"
    $problems = @(if ($archived.Count) { "archived: $($archived -join ', ')" }; if ($castable.Count) { "the AI may post as $($castable -join ', '): take it out of the AI cast" })
    if ($problems.Count) { Add-ReadyResult 16 'Customer personas' WARN "$got. $($problems -join '; ')" }
    else { Add-ReadyResult 16 'Customer personas' PASS "$got. Check the list: a test persona made in the console would be on it too" }
}

function Invoke-ReadyStep {
    <# Runs one check; a thrown error (no answer from the API) becomes that check's FAIL, and the run goes on. #>
    param([string] $Number, [string] $Name, [scriptblock] $Body)
    try { & $Body } catch { Add-ReadyResult $Number $Name FAIL $_.Exception.Message }
}

function Read-DemoPack {
    <#
    The demo pack, or $null after recording a FAIL ("demo pack could not be loaded: <reason>") and setting
    $script:PackError, which makes the checks that need the pack (6, 7, 9 and the edits route in 10) FAIL too.
    #>
    param([string] $Path)
    $script:PackError = $null
    $pack = $null
    try {
        if (-not $Path) { throw 'no -PackPath given' }
        if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw "no file at '$Path'" }
        $text = Get-Content -LiteralPath $Path -Raw -ErrorAction Stop
        try { $pack = ConvertFrom-Json -InputObject $text -AsHashtable -NoEnumerate -ErrorAction Stop } catch { throw "'$Path' is not valid JSON" }
        if ($pack -isnot [System.Collections.IDictionary]) { throw "'$Path' is not a demo pack (not a JSON object)" }
        return $pack
    }
    catch {
        $script:PackError = Get-PrintableText $_.Exception.Message -Max 200
        Add-ReadyResult 0 'Demo pack' FAIL "demo pack could not be loaded: $($script:PackError). The pins, run-sheet, anchor and edits checks fail with it"
        return $null
    }
}

function Get-PackFailure {
    <# The FAIL text for a check that needs the pack, when it could not be loaded. #>
    return "demo pack could not be loaded: $($script:PackError)"
}

function Write-ReadyJson {
    param([string] $Path, [string] $ApiHost, [string] $ExerciseId)
    $directory = Split-Path -Parent $Path
    if ($directory -and -not (Test-Path -LiteralPath $directory)) { New-Item -ItemType Directory -Force -Path $directory | Out-Null }
    $failed = @($script:ReadyResults | Where-Object status -eq 'FAIL').Count
    [ordered]@{
        schema      = 'pulse.demoready.v1'
        checkedAt   = [DateTimeOffset]::UtcNow.ToString('o')     # wall clock: a staff run log, never shown to participants
        apiHost     = $ApiHost
        exerciseId  = $ExerciseId
        ready       = ($failed -eq 0)
        counts      = [ordered]@{
            pass = @($script:ReadyResults | Where-Object status -eq 'PASS').Count
            warn = @($script:ReadyResults | Where-Object status -eq 'WARN').Count
            fail = $failed
            skip = @($script:ReadyResults | Where-Object status -eq 'SKIP').Count
        }
        results     = @($script:ReadyResults)
    } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $Path -Encoding utf8
    Write-Host "Results written to $Path" -ForegroundColor DarkGray
}

function Invoke-DemoReadyCheck {
    <# The whole run. Returns the exit code: 1 on any FAIL, 0 otherwise. #>
    [CmdletBinding()]
    param(
        [string] $ExerciseId,
        [Parameter(Mandatory)] [string] $ApiHost,
        [string] $SiteUrl,
        [Parameter(Mandatory)] [string] $StaffUsername,
        [string] $PackPath,
        [string] $NewsPackPath,
        [switch] $SkipNews,
        [switch] $Json,
        [string] $JsonPath,
        [switch] $AllowLiveProvider,
        [switch] $AutoConfirmApplied,
        [string] $Subscription,
        [string] $ResourceGroup,
        [string] $WebAppName
    )
    $ProgressPreference = 'SilentlyContinue'
    $script:ReadyResults = [System.Collections.Generic.List[object]]::new()
    $script:ClockReading = $null
    $script:PackError = $null
    try { $resolved = Resolve-ApiHost -ApiHost $ApiHost }
    catch { Write-Host $_.Exception.Message -ForegroundColor Red; return 1 }
    $baseUrl = $resolved.BaseUrl
    $ApiHost = $resolved.Host
    if ($Json -and -not $JsonPath) { $JsonPath = Join-Path $PSScriptRoot 'logs' ('demo-ready-{0}.json' -f (Get-Date -Format 'yyyyMMdd-HHmmss')) }

    Write-Host "Pulse demo pre-flight (read-only) — $baseUrl" -ForegroundColor Cyan
    $exercise = Test-HealthAndSchema -BaseUrl $baseUrl
    $token = $null
    $targetId = $null
    try {
        if ($exercise) {
            $targetId = $exercise.Id
            if ($ExerciseId) {
                $given = [guid]::Empty
                if (-not [guid]::TryParse($ExerciseId, [ref] $given)) { throw "-ExerciseId '$ExerciseId' is not a GUID." }
                $targetId = $given.ToString('D')
                if ($targetId -ne $exercise.Id) { Write-Host "  -ExerciseId $targetId is not the exercise bound to the host ($($exercise.Id)); checking $targetId." -ForegroundColor Yellow }
            }
            $secret = Get-StaffSecret -StaffUsername $StaffUsername -Subscription $Subscription -ResourceGroup $ResourceGroup -WebAppName $WebAppName
            try { $token = Connect-StaffSession -BaseUrl $baseUrl -StaffUsername $StaffUsername -Secret $secret -ExerciseId $targetId }
            finally { $secret = $null }
            Write-Host "  Signed in as $StaffUsername." -ForegroundColor DarkGray

            $pack = Read-DemoPack -Path $PackPath
            $tierState = Invoke-ReadyStep 2 'Pause tier' { Test-PauseTier -BaseUrl $baseUrl -Token $token }
            Test-Wave4Schema -TierState $tierState
            Invoke-ReadyStep 3 'Engine review queue' { Test-ReviewQueue -BaseUrl $baseUrl -Token $token }
            Invoke-ReadyStep 4 'Generation provider' { Test-GenerationProvider -BaseUrl $baseUrl -Token $token -AllowLiveProvider:$AllowLiveProvider }
            Invoke-ReadyStep 5 'White noise and media marking' { Test-NoiseAndWatermark -BaseUrl $baseUrl -Token $token }
            $pinnedStatus = Invoke-ReadyStep 6 'Exercise pins' { Test-ExercisePins -BaseUrl $baseUrl -Token $token -Pack $pack }
            Invoke-ReadyStep 7 'Run sheet' { Test-RunSheet -BaseUrl $baseUrl -Token $token -Pack $pack }
            $lifecycle = Invoke-ReadyStep 11 'Exercise lifecycle' { Test-ExerciseLifecycle -BaseUrl $baseUrl -Token $token }

            $feed = @()
            $feedRead = $false
            try {
                $feedResponse = Invoke-PulseApi -BaseUrl $baseUrl -Method GET -Path '/api/feed?includeReplies=true' -Token $token
                if ($feedResponse.Status -eq 200) { $feedRead = $true; $feed = @(Get-JsonList $feedResponse.Json | Where-Object { $_ -is [System.Collections.IDictionary] }) }
                else { Write-Host "  GET /api/feed answered $($feedResponse.Status): checks 8 to 10 see an empty feed, and check 14 fails." -ForegroundColor Yellow }
            }
            catch { Write-Host "  $($_.Exception.Message): checks 8 to 10 see an empty feed, and check 14 fails." -ForegroundColor Yellow }
            $found = @(Find-PackPostsInFeed -Feed $feed -Pack $pack)
            Invoke-ReadyStep 8 'Media' { Test-Media -BaseUrl $baseUrl -Feed $feed -Pack $pack }
            Invoke-ReadyStep 9 'Scenario clock' { Test-ScenarioWindow -BaseUrl $baseUrl -Token $token -Found $found -Lifecycle $lifecycle }
            Invoke-ReadyStep 10 'Wave 3/4 routes' { Test-NewRoutes -BaseUrl $baseUrl -Token $token -PinnedStatus ([int] $pinnedStatus) -Found $found }
            if ($SkipNews) { Add-ReadyResult 12 'News channel' SKIP 'expected news enabled and seeded; not checked (-SkipNews)' }
            else { Invoke-ReadyStep 12 'News channel' { Test-NewsChannel -BaseUrl $baseUrl -Token $token -PackPath $NewsPackPath } }
            $channelsOn = Invoke-ReadyStep 13 'Channels' { Test-DemoChannels -BaseUrl $baseUrl -Token $token -SkipNews:$SkipNews }
            Invoke-ReadyStep 14 'Weather' { Test-Weather -BaseUrl $baseUrl -Token $token -Feed $(if ($feedRead) { , $feed } else { $null }) }
            Invoke-ReadyStep 15 'Scheduled items' { Test-ScheduledItems -BaseUrl $baseUrl -Token $token }
            Invoke-ReadyStep 16 'Customer personas' { Test-CustomerPersonas -BaseUrl $baseUrl -Token $token }
            # With -SkipNews the starter stories still show on Portal while News is on; unread channels run the check too.
            if ($SkipNews -and $null -ne $channelsOn -and 'news' -notin @($channelsOn)) { Add-ReadyResult 17 'Starter stories' SKIP 'expected the Portal starter stories; not checked (-SkipNews, and News is off: they are news articles, and Portal shows its Top Stories only while News is on)' }
            else { Invoke-ReadyStep 17 'Starter stories' { Test-StarterStories -BaseUrl $baseUrl -Token $token } }
            Invoke-ReadyStep 18 'Sample storm' { Test-SampleStorm -BaseUrl $baseUrl -Token $token }
            if ($AutoConfirmApplied) { Add-ReadyResult 4 'Auto-confirm' PASS 'expected on, so an official post calms the crowd; got on: Invoke-DemoReset.ps1''s step 2 saw the server apply it in this run (no route reports it, so a later pre-flight on its own shows SKIP). A restart or a deploy turns it off: then run the reset again' }
            else { Add-ReadyResult 4 'Auto-confirm' SKIP 'expected on, so an official post calms the crowd; no route reports it. Invoke-DemoReset.ps1 turns it on and stops if the server does not apply it. If the API restarted since (a deploy does that), run the reset again' }
        }
    }
    catch { Add-ReadyResult 0 'Sign-in' FAIL $_.Exception.Message }
    finally {
        Disconnect-StaffSession -BaseUrl $baseUrl -Token $token
        $token = $null
    }

    if ($Json) { Write-ReadyJson -Path $JsonPath -ApiHost $ApiHost -ExerciseId $targetId }
    $failed = @($script:ReadyResults | Where-Object status -eq 'FAIL').Count
    $warned = @($script:ReadyResults | Where-Object status -eq 'WARN').Count
    $skipped = @($script:ReadyResults | Where-Object status -eq 'SKIP').Count
    Write-Host ''
    if ($failed -eq 0) {
        Write-Host "READY — $($script:ReadyResults.Count) checks, $warned warning(s), $skipped skipped." -ForegroundColor Green
        Write-Host "  Participant: $SiteUrl/login     Controller: $SiteUrl/staff/login"
        return 0
    }
    Write-Host "NOT READY — $failed check(s) failed, $warned warning(s)." -ForegroundColor Red
    return 1
}

# Dot-sourcing (the Pester tests) loads the functions above and stops here.
if ($MyInvocation.InvocationName -eq '.') { return }

$runArguments = @{
    ExerciseId = $ExerciseId; ApiHost = $ApiHost; SiteUrl = $SiteUrl; StaffUsername = $StaffUsername; PackPath = $PackPath
    NewsPackPath = $NewsPackPath; SkipNews = $SkipNews
    Json = $Json; JsonPath = $JsonPath; AllowLiveProvider = $AllowLiveProvider; AutoConfirmApplied = $AutoConfirmApplied
    Subscription = $Subscription; ResourceGroup = $ResourceGroup; WebAppName = $WebAppName
}
$exitCode = Invoke-DemoReadyCheck @runArguments | Select-Object -Last 1
exit ([int] $exitCode)
