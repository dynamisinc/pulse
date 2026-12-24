#Requires -Version 7.4

<#
.SYNOPSIS
    Judges a load-test run against the limits in docs/demo/LOAD-TEST-60-PLAN.md (#1022). Reads local files only.

.DESCRIPTION
    Three groups of checks, over the time when every user was in (each step's startedAt to endedAt):

      VALID     the load was really applied: every step completed, the burst item fired, all paced posts were sent, white
                noise ran, AI drafts were published, and nothing hints at a restart. A miss makes the run INVALID.
      USERS     what participants feel: errors, posting, reading, stalls, live updates. A miss is a FAIL.
      EVIDENCE  the server: SQL connections, thread pool, CPU, memory (needs -MetricsPath). A miss, or no readings, is a WARN.

    A USERS miss is a FAIL even when a VALID check missed too: an overloaded server is often why. Exit code: 0 pass, 1 fail,
    2 invalid.

.PARAMETER RunFolder
    The harness's loadtest-results/run-<timestamp> folder.

.PARAMETER MetricsPath
    The CSV Get-LoadTestMetrics.ps1 wrote for that run.

.EXAMPLE
    pwsh scripts/uat/Test-LoadTestResult.ps1 -RunFolder loadtest-results/run-20270104-150000 -MetricsPath scripts/uat/logs/loadtest-metrics-20270104-1455.csv
#>
[CmdletBinding()]
param([string] $RunFolder, [string] $MetricsPath)

$ErrorActionPreference = 'Stop'

function Get-Percentile([double[]] $Values, [double] $Percent) {
    <# Linear interpolation between the two nearest values. $null for no values. #>
    if (-not $Values) { return $null }
    $sorted = [double[]] ($Values | Sort-Object)
    $rank = $Percent / 100 * ($sorted.Count - 1)
    $low = [Math]::Floor($rank)
    $high = [Math]::Ceiling($rank)
    return $sorted[$low] + ($sorted[$high] - $sorted[$low]) * ($rank - $low)
}

function Get-StallWindow([object[]] $Samples) {
    <# The worst 10-second window by request start time (one every 5 s, at least 10 requests): its share of requests over 3 s. #>
    $worst = [pscustomobject]@{ Share = 0.0; At = $null; Requests = 0 }
    if (-not $Samples) { return $worst }
    $buckets = @{}
    $origin = ($Samples | Measure-Object -Property Ms -Minimum).Minimum
    foreach ($sample in $Samples) {
        $bucket = [long] [Math]::Floor(($sample.Ms - $origin) / 5000)
        if (-not $buckets.ContainsKey($bucket)) { $buckets[$bucket] = @(0, 0) }
        $buckets[$bucket][0]++
        if ($sample.Latency -gt 3000) { $buckets[$bucket][1]++ }
    }
    foreach ($bucket in @($buckets.Keys) | Sort-Object) {
        $next = $buckets[$bucket + 1] ?? @(0, 0)
        $count = $buckets[$bucket][0] + $next[0]
        $share = ($buckets[$bucket][1] + $next[1]) / $count
        if ($count -ge 10 -and $share -gt $worst.Share) {
            $worst = [pscustomobject]@{ Share = $share; At = [DateTimeOffset]::FromUnixTimeMilliseconds([long] ($origin + $bucket * 5000)); Requests = $count }
        }
    }
    return $worst
}

function Test-LoadTestRun {
    <# Every check as Group, Name, Ok, Actual, Limit. #>
    param([Parameter(Mandatory)] [string] $RunFolder, [string] $MetricsPath)
    $invariant = [Globalization.CultureInfo]::InvariantCulture
    # -DateKind Offset would need PowerShell 7.5; parsing the strings keeps the offset on 7.4.
    $read = { param($Text) [DateTimeOffset]::Parse([string] $Text, $invariant, [Globalization.DateTimeStyles]::AssumeUniversal) }
    $check = { param($Group, $Name, $Ok, $Actual, $Limit) [pscustomobject]@{ Group = $Group; Name = $Name; Ok = [bool] $Ok; Actual = "$Actual"; Limit = $Limit } }
    $toInstant = { param($Value) if ($Value -is [datetime]) { [DateTimeOffset] $Value.ToUniversalTime() } else { & $read $Value } }

    $summary = Get-Content -LiteralPath (Join-Path $RunFolder 'summary.json') -Raw | ConvertFrom-Json
    $config = $summary.config
    $steps = @($summary.steps)
    $samples = foreach ($row in Import-Csv -LiteralPath (Join-Path $RunFolder 'samples.csv')) {
        [pscustomobject]@{ Ms = (& $read $row.at).ToUnixTimeMilliseconds(); Metric = $row.metric; Latency = [double]::Parse($row.latencyMs, $invariant); Ok = $row.success -eq 'true'; Step = $row.step; Status = $row.status }
    }

    & $check 'VALID' 'Run completed' ($summary.completed -and $steps.Count -eq @($config.steps).Count) "$(if ($summary.completed) { 'yes' } else { "no: $($summary.stopReason)" })" 'every step, no stop rule'
    & $check 'VALID' 'AI engine on, drafts published' ($config.engineOn -and ($steps | Measure-Object engineDraftsApproved -Sum).Sum -gt 0) ($steps | Measure-Object engineDraftsApproved -Sum).Sum 'at least 1 over the run'
    $wantPaced = [int] [Math]::Round($config.burst.postsPerMinute * $config.burst.durationMinutes)

    $metrics = @(if ($MetricsPath) {
            foreach ($row in Import-Csv -LiteralPath $MetricsPath) {
                [pscustomobject]@{ At = & $read $row.timestamp; Metric = $row.metric; Average = $row.average; Maximum = $row.maximum; Total = $row.total }
            }
        })
    # A frame missed within a second of that client connecting is a join-window artefact (README, "Reading the results").
    $dropFile = Join-Path $RunFolder 'fanout-drops.csv'
    $drops = @(if (Test-Path -LiteralPath $dropFile) { Import-Csv -LiteralPath $dropFile })
    $number = { param($Text) [double]::Parse([string] $Text, $invariant) }

    foreach ($step in $steps) {
        $label = "Step $($step.step)"
        # Joins come before the step starts. The harness retries a 429 and replaces a failed join, so "joined" hides both.
        $badJoins = @($samples | Where-Object { $_.Metric -eq 'join' -and $_.Step -eq $step.step -and -not $_.Ok })
        & $check 'USERS' "$label refused joins" ($badJoins.Count -eq 0) "$($badJoins.Count)$(if ($badJoins) { " (status $(($badJoins.Status | Sort-Object -Unique) -join ', '))" })" 'none'
        # Before the "never started" exit below: a ramp the server could not carry is a FAIL, not an invalid run.
        & $check 'USERS' "$label stop rule" ($summary.interrupted -or -not $step.stopReason) "$(if ($step.stopReason) { $step.stopReason } else { 'none' })" 'none tripped'
        if (-not $step.startedAt -or -not $step.endedAt) { & $check 'VALID' "$label ran" $false 'never started with every user in' 'ran'; continue }
        $from = & $toInstant $step.startedAt
        $to = & $toInstant $step.endedAt
        $signs = @($step.events | Where-Object { $_ -match 'RESTART SUSPECTED|ended early|NOT restarted|answered (?!2\d\d)' })
        & $check 'VALID' "$label length" ($step.durationSeconds -ge $config.stepMinutes * 60 - 5) "$($step.durationSeconds) s" "$($config.stepMinutes) min"
        & $check 'VALID' "$label burst item, white noise" ($step.burstItemFired -and $step.noiseHigh) "$($step.burstItemFired), $($step.noiseHigh)" 'both'
        & $check 'VALID' "$label paced posts sent" ($step.pacedPostsSent -eq $wantPaced) $step.pacedPostsSent $wantPaced
        & $check 'VALID' "$label warnings" ($signs.Count -eq 0) "$(if ($signs) { $signs[0] } else { 'none' })" 'none about a restart, or a call that failed'

        $mine = @($samples | Where-Object { $_.Ms -ge $from.ToUnixTimeMilliseconds() -and $_.Ms -le $to.ToUnixTimeMilliseconds() })
        $posts = @($mine | Where-Object Metric -In 'post', 'reply', 'controller-post')
        $errors = @($mine | Where-Object { -not $_.Ok })
        $rate = if ($mine) { $errors.Count / $mine.Count } else { 1 }
        & $check 'USERS' "$label joined and connected" ($step.joined -eq $step.targetUsers -and $step.connectedAtStart -eq $step.targetUsers) "$($step.joined), $($step.connectedAtStart)" $step.targetUsers
        & $check 'USERS' "$label failed posts" ($posts.Count -gt 0 -and @($posts | Where-Object { -not $_.Ok }).Count -eq 0) "$(@($posts | Where-Object { -not $_.Ok }).Count) of $($posts.Count)" 'none'
        & $check 'USERS' "$label failed requests" ($rate -le 0.001) "$($errors.Count) of $($mine.Count)" 'at most 0.1%'
        foreach ($limit in @{ Name = 'posting p95'; Metrics = 'post', 'reply', 'controller-post'; Ms = 1000 }, @{ Name = 'burst posting p95'; Metrics = , 'controller-post'; Ms = 1500 }, @{ Name = 'feed read p95'; Metrics = , 'feed'; Ms = 1000 }) {
            $p95 = Get-Percentile ($mine | Where-Object Metric -In $limit.Metrics | ForEach-Object Latency) 95
            & $check 'USERS' "$label $($limit.Name)" ($null -ne $p95 -and $p95 -le $limit.Ms) "$(if ($null -eq $p95) { 'no requests' } else { "$([Math]::Round($p95)) ms" })" "$($limit.Ms) ms"
        }
        $stall = Get-StallWindow $mine
        & $check 'USERS' "$label worst 10 seconds" ($mine.Count -gt 0 -and $stall.Share -le 0.1) "$('{0:P0}' -f $stall.Share) over 3 s$(if ($stall.At) { " at $($stall.At.ToString('HH:mm:ss')) UTC" })" 'at most 10%'
        & $check 'USERS' "$label post to another screen p95" ($null -ne $step.fanOut.endToEndP95Ms -and $step.fanOut.endToEndP95Ms -le 2000) "$($step.fanOut.endToEndP95Ms) ms" '2000 ms'
        $early = @($drops | Where-Object { $_.step -eq $step.step -and $_.secondsAfterConnect -and (& $number $_.secondsAfterConnect) -lt 1 }).Count
        $lost = $step.fanOut.framesDropped - $early
        & $check 'USERS' "$label live updates lost" ($step.fanOut.framesDelivered -gt 0 -and $lost -le 0) "$lost of $($step.fanOut.framesDelivered)$(if ($early) { ", not counting $early while joining" })" 'none'
        & $check 'USERS' "$label connections lost" ($step.reconnects + $step.connectionsClosed + $step.connectFailures -eq 0) "$($step.reconnects + $step.connectionsClosed + $step.connectFailures)" 'none'

        # Azure's minutes start on the minute, so the step's first, partly ramped, minute is left out.
        $during = @($metrics | Where-Object { $_.At -ge $from -and $_.At -le $to })
        $cpu = @($during | Where-Object Metric -EQ 'CpuPercentage' | Where-Object Average | ForEach-Object { & $number $_.Average })
        $memory = @($during | Where-Object Metric -EQ 'MemoryPercentage' | Where-Object Maximum | ForEach-Object { & $number $_.Maximum })
        # A few readings are not evidence for a whole step: at least 80% of those due (one a minute, or one every 10 s).
        $minutesDue = [Math]::Max(1, [Math]::Floor(($to - $from).TotalMinutes * 0.8))
        $readingsDue = [Math]::Max(1, [Math]::Floor(($to - $from).TotalSeconds / 10 * 0.8))
        $few = { param($Got, $Due) if ($Got -eq 0) { 'no readings' } else { "only $Got readings, $Due due" } }
        $cpuAverage = if ($cpu) { ($cpu | Measure-Object -Average).Average }
        $memoryTop = if ($memory) { ($memory | Measure-Object -Maximum).Maximum }
        & $check 'EVIDENCE' "$label CPU average" ($cpu.Count -ge $minutesDue -and $cpuAverage -lt 70) "$(if ($cpu.Count -ge $minutesDue) { '{0:0}%' -f $cpuAverage } else { & $few $cpu.Count $minutesDue })" 'under 70%'
        & $check 'EVIDENCE' "$label memory" ($memory.Count -ge $minutesDue -and $memoryTop -lt 90) "$(if ($memory.Count -ge $minutesDue) { '{0:0}%' -f $memoryTop } else { & $few $memory.Count $minutesDue })" 'under 90%'
        $delay = @($during | Where-Object Metric -EQ 'pulse.threadpool.delay_ms' | ForEach-Object { & $number $_.Maximum })
        & $check 'EVIDENCE' "$label thread wait" ($delay.Count -ge $readingsDue -and (Get-Percentile $delay 95) -lt 100 -and ($delay | Measure-Object -Maximum).Maximum -le 1000) `
            "$(if ($delay.Count -ge $readingsDue) { 'p95 {0:0} ms, worst {1:0} ms' -f (Get-Percentile $delay 95), ($delay | Measure-Object -Maximum).Maximum } else { & $few $delay.Count $readingsDue })" 'p95 under 100 ms, never over 1 s'
    }

    $ran = @($steps | Where-Object { $_.startedAt -and $_.endedAt })
    if ($ran) {
        $firstBurst = (& $toInstant $ran[0].startedAt).AddMinutes($config.burst.burstItemAtMinute)
        $end = & $toInstant $ran[-1].endedAt
        $all = & $toInstant $summary.startedAt
        $open = @($metrics | Where-Object { $_.Metric -eq 'pulse.sql.active-hard-connections' -and $_.At -ge $all -and $_.At -le $end })
        $before = @($open | Where-Object { $_.At -le $firstBurst } | Sort-Object At | Select-Object -Last 1)
        $top = if ($open) { ($open | ForEach-Object { & $number $_.Maximum } | Measure-Object -Maximum).Maximum }
        & $check 'EVIDENCE' 'SQL connections open before the first burst' ($before -and (& $number $before[0].Maximum) -ge 50) "$(if ($before) { $before[0].Maximum } else { 'no readings' })" 'at least 50'
        & $check 'EVIDENCE' 'SQL connections, most' ($open -and $top -le 80) "$(if ($open) { $top } else { 'no readings' })" 'at most 80'
        $due = [Math]::Max(1, [Math]::Floor(($end - $firstBurst).TotalSeconds / 10 * 0.8))
        $new = @($metrics | Where-Object { $_.Metric -eq 'pulse.sql.hard-connects' -and $_.At -ge $firstBurst -and $_.At -le $end } | ForEach-Object { & $number $_.Maximum })
        & $check 'EVIDENCE' 'New SQL connections after the first burst starts' ($new.Count -ge $due -and ($new | Measure-Object -Maximum).Maximum -eq 0) "$(if ($new.Count -gt 0 -and $new.Count -lt $due) { "only $($new.Count) readings, $due due" } elseif ($new.Count) { "$(@($new | Where-Object { $_ -gt 0 }).Count) of $($new.Count) readings above 0" } else { 'no readings' })" '0 in every reading'
        $serverErrors = @($metrics | Where-Object { $_.Metric -eq 'Http5xx' -and $_.At -ge $all.AddMinutes(-1) -and $_.At -le $end -and $_.Total }) # Azure sends an explicit 0 for a quiet minute
        & $check 'EVIDENCE' 'HTTP 5xx' ($serverErrors.Count -gt 0 -and ($serverErrors | ForEach-Object { & $number $_.Total } | Measure-Object -Sum).Sum -eq 0) "$(if ($serverErrors.Count) { [double] ($serverErrors | ForEach-Object { & $number $_.Total } | Measure-Object -Sum).Sum } else { 'no readings' })" '0'
    }
}

function Invoke-LoadTestVerdict {
    param([string] $RunFolder, [string] $MetricsPath)
    if (-not $RunFolder -or -not (Test-Path -LiteralPath (Join-Path $RunFolder 'summary.json'))) { Write-Host '  [FAIL] -RunFolder must be a harness run folder (with summary.json).' -ForegroundColor Red; return 2 }
    if ($MetricsPath -and -not (Test-Path -LiteralPath $MetricsPath)) { Write-Host "  [FAIL] No metrics file at '$MetricsPath'." -ForegroundColor Red; return 2 }
    $checks = @(Test-LoadTestRun -RunFolder $RunFolder -MetricsPath $MetricsPath)
    foreach ($group in 'VALID', 'USERS', 'EVIDENCE') {
        Write-Host $group -ForegroundColor Cyan
        foreach ($item in $checks | Where-Object Group -EQ $group) {
            $word, $color = if ($item.Ok) { 'PASS', 'Green' } elseif ($group -eq 'EVIDENCE') { 'WARN', 'Yellow' } else { 'FAIL', 'Red' }
            Write-Host "  [$word] $($item.Name): $($item.Actual) (limit: $($item.Limit))" -ForegroundColor $color
        }
    }
    $plan = (Get-Content -LiteralPath (Join-Path $RunFolder 'summary.json') -Raw | ConvertFrom-Json).config
    Write-Host "Judged as run: $(@($plan.steps) -join ' then ') users, $($plan.stepMinutes) min each, $($plan.burst.postsPerMinute) posts/min bursts. Check that this is the planned run." -ForegroundColor Cyan
    $missed = @($checks | Where-Object { -not $_.Ok } | Group-Object Group -AsHashTable -AsString)[0]
    if ($missed -and $missed['USERS']) { Write-Host "RESULT: FAIL.$(if ($missed['VALID']) { ' The planned load was not fully applied either.' })" -ForegroundColor Red; return 1 }
    if ($missed -and $missed['VALID']) { Write-Host 'RESULT: INVALID. The planned load was not fully applied, so this is not a pass.' -ForegroundColor Red; return 2 }
    if ($missed -and $missed['EVIDENCE']) { Write-Host 'RESULT: PASS for users, with server warnings: little headroom, or evidence missing.' -ForegroundColor Yellow; return 0 }
    Write-Host 'RESULT: PASS.' -ForegroundColor Green
    return 0
}

# Dot-sourcing (the Pester tests) loads the functions above and stops here.
if ($MyInvocation.InvocationName -eq '.') { return }

exit ([int] (Invoke-LoadTestVerdict -RunFolder $RunFolder -MetricsPath $MetricsPath | Select-Object -Last 1))
