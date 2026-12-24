#Requires -Version 7.4

<#
.SYNOPSIS
    Pester 5 tests for Test-LoadTestResult.ps1 (#1022), on small made-up runs in TestDrive.

.EXAMPLE
    Invoke-Pester scripts/uat/Test-LoadTestResult.Tests.ps1 -Output Detailed
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'Test-LoadTestResult.ps1')

    function New-Run {
        <# One 1-minute step of 2 users: a post, a burst post and a feed read each second. -Change edits the summary; -Slow = seconds whose requests take 6 s. #>
        param([scriptblock] $Change, [int[]] $Slow = @(), [int[]] $Failed = @(), [string[]] $Drops = @(), [hashtable] $Metric = @{}, [string] $Join, [string] $SkipMetric, [switch] $OneReading, [switch] $NoMetrics)
        $folder = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $folder | Out-Null
        $summary = [ordered]@{
            startedAt = '2027-01-04T15:00:00+00:00'; endedAt = '2027-01-04T15:02:00+00:00'; completed = $true; stopReason = $null
            config = [ordered]@{ steps = @(2); stepMinutes = 1; engineOn = $true; burst = [ordered]@{ postsPerMinute = 120; durationMinutes = 0.5; burstItemAtMinute = 0.5 } }
            steps = @([ordered]@{ step = 1; targetUsers = 2; joined = 2; connectedAtStart = 2; startedAt = '2027-01-04T15:01:00+00:00'; endedAt = '2027-01-04T15:02:00+00:00'
                    durationSeconds = 60; noiseHigh = $true; burstItemFired = $true; pacedPostsSent = 60; engineDraftsApproved = 1
                    fanOut = [ordered]@{ framesDelivered = 100; framesDropped = $Drops.Count; endToEndP95Ms = 300 }
                    reconnects = 0; connectionsClosed = 0; connectFailures = 0; events = @() })
        }
        if ($Change) { & $Change $summary }
        $summary | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $folder 'summary.json')
        $start = [DateTimeOffset]::Parse('2027-01-04T15:01:00Z')
        $rows = @('at,step,users,metric,latencyMs,status,success', '2027-01-04T15:00:10.0+00:00,1,2,join,9000,200,true') # the ramp is not judged
        if ($Join) { $rows += "2027-01-04T15:00:11.0+00:00,1,2,join,50,$Join,false" }
        $rows += foreach ($second in 0..59) {
            foreach ($name in 'post', 'controller-post', 'feed') {
                '{0:yyyy-MM-ddTHH:mm:ss.fffzzz},1,2,{1},{2},{3}' -f $start.AddSeconds($second), $name, $(if ($second -in $Slow) { 6000 } else { 120.5 }), $(if ($second -in $Failed) { '0,false' } else { '200,true' })
            }
        }
        Set-Content -LiteralPath (Join-Path $folder 'samples.csv') -Value $rows
        Set-Content -LiteralPath (Join-Path $folder 'fanout-drops.csv') -Value (@('step,secondsAfterConnect') + $Drops)
        $value = @{ CpuPercentage = 50; MemoryPercentage = 80; 'pulse.threadpool.delay_ms' = 1; 'pulse.sql.active-hard-connections' = 52; 'pulse.sql.hard-connects' = 0; Http5xx = 0 }
        foreach ($name in $Metric.Keys) { $value[$name] = $Metric[$name] }
        $lines = @('timestamp,resource,metric,unit,average,maximum,total')
        # New connections while the pool fills, before the first burst item, are expected.
        $lines += '2027-01-04T15:00:20Z,ai,pulse.sql.hard-connects,,30,30,30'
        $lines += foreach ($at in $(if ($OneReading) { '15:01:30' } else { '15:01:10', '15:01:20', '15:01:30', '15:01:40', '15:01:50', '15:02:00' })) { foreach ($name in $value.Keys | Where-Object { $_ -ne $SkipMetric }) { "2027-01-04T${at}Z,r,$name,,$($value[$name]),$($value[$name]),$($value[$name])" } }
        # Idle padding after the run must not dilute the averages.
        $lines += '2027-01-04T15:05:00Z,r,CpuPercentage,,1,1,1'
        Set-Content -LiteralPath (Join-Path $folder 'metrics.csv') -Value $lines
        $text = (& { $script:code = Invoke-LoadTestVerdict -RunFolder $folder -MetricsPath $(if (-not $NoMetrics) { Join-Path $folder 'metrics.csv' }) } *>&1 | Out-String)
        return $text
    }
}

Describe 'Test-LoadTestResult.ps1' {
    It 'passes a healthy run' {
        $text = New-Run
        $text | Should -Match 'RESULT: PASS\.'
        $text | Should -Not -Match '\[(FAIL|WARN)\]'
        $script:code | Should -Be 0
    }

    It 'fails a run with a short stall that the p95 alone would miss' {
        $text = New-Run -Slow 20, 21
        $text | Should -Match '\[PASS\] Step 1 posting p95'
        $text | Should -Match '\[FAIL\] Step 1 worst 10 seconds: 20% over 3 s at 15:01:15 UTC'
        $script:code | Should -Be 1
    }

    It 'fails a run with a failed post' {
        New-Run -Failed 5 | Should -Match '\[FAIL\] Step 1 failed posts: 2 of 120'
        $script:code | Should -Be 1
    }

    It 'calls a run invalid when <What>, even though users were fine' -ForEach @(
        @{ What = 'the burst item did not fire'; Change = { param($s) $s.steps[0].burstItemFired = $false } }
        @{ What = 'white noise was off'; Change = { param($s) $s.steps[0].noiseHigh = $false } }
        @{ What = 'paced posts are missing'; Change = { param($s) $s.steps[0].pacedPostsSent = 59 } }
        @{ What = 'the AI published nothing'; Change = { param($s) $s.steps[0].engineDraftsApproved = 0 } }
        @{ What = 'a restart was suspected'; Change = { param($s) $s.steps[0].events = @('15:01 RESTART SUSPECTED: tier') } }
        @{ What = 'a step is missing'; Change = { param($s) $s.config.steps = @(2, 2) } }
        @{ What = 'the run was stopped'; Change = { param($s) $s.completed = $false } }
    ) {
        New-Run -Change $Change | Should -Match 'RESULT: INVALID'
        $script:code | Should -Be 2
    }

    It 'fails, not invalid, when an overloaded server ended the run' {
        New-Run -Slow (0..59) -Change { param($s) $s.completed = $false; $s.stopReason = 'step 1: p95' } | Should -Match 'RESULT: FAIL\. The planned load was not fully applied either'
        $script:code | Should -Be 1
    }

    It 'fails, not invalid, when the server could not carry the arrivals' {
        $never = { param($s) $s.completed = $false; $s.steps[0].startedAt = $null; $s.steps[0].stopReason = 'during the ramp: error rate' }
        New-Run -Join '500' -Change $never | Should -Match '\[FAIL\] Step 1 stop rule: during the ramp'
        $script:code | Should -Be 1
    }

    It 'calls a run stopped by hand (Ctrl+C) invalid' {
        New-Run -Change { param($s) $s.completed = $false; $s.interrupted = $true; $s.steps[0].stopReason = 'interrupted (Ctrl+C)' } | Should -Match 'RESULT: INVALID'
        $script:code | Should -Be 2
    }

    It 'ignores a live update missed while that user was joining, and counts any other' {
        New-Run -Drops '1,0.4' | Should -Match '\[PASS\] Step 1 live updates lost: 0 of 100, not counting 1 while joining'
        New-Run -Drops '1,0.4', '1,25' | Should -Match '\[FAIL\] Step 1 live updates lost: 1 of 100'
    }

    It 'warns when <Name> is <Value>, and still passes for users' -ForEach @(
        @{ Name = 'CpuPercentage'; Value = 75; Line = 'Step 1 CPU average: 75%' }
        @{ Name = 'MemoryPercentage'; Value = 93; Line = 'Step 1 memory: 93%' }
        @{ Name = 'pulse.threadpool.delay_ms'; Value = 150; Line = 'Step 1 thread wait' }
        @{ Name = 'pulse.sql.active-hard-connections'; Value = 90; Line = 'SQL connections, most: 90' }
        @{ Name = 'pulse.sql.active-hard-connections'; Value = 12; Line = 'SQL connections open before the first burst: 12' }
        @{ Name = 'pulse.sql.hard-connects'; Value = 3; Line = 'New SQL connections after the first burst starts: 4 of 4' }
        @{ Name = 'Http5xx'; Value = 1; Line = 'HTTP 5xx: 6' }
    ) {
        $text = New-Run -Metric @{ $Name = $Value }
        $text | Should -Match ('\[WARN\] ' + [regex]::Escape($Line))
        $text | Should -Match 'RESULT: PASS for users, with server warnings'
        $script:code | Should -Be 0
    }

    It 'never counts missing server readings as good ones' {
        $text = New-Run -NoMetrics
        ([regex]::Matches($text, '\[WARN\][^\r\n]*no readings')).Count | Should -Be 7
        $text | Should -Not -Match 'RESULT: PASS\.'
    }

    It 'does not take one reading, or a missing metric, as evidence' {
        $text = New-Run -OneReading
        $text | Should -Match '\[WARN\] Step 1 thread wait: only 1 readings, 4 due'
        $text | Should -Match '\[WARN\] New SQL connections after the first burst starts: only 1 readings, 2 due'
        New-Run -SkipMetric 'Http5xx' | Should -Match '\[WARN\] HTTP 5xx: no readings'
        New-Run -SkipMetric 'CpuPercentage' | Should -Match '\[WARN\] Step 1 CPU average: no readings'
    }

    It 'fails a refused join (<_>) that the harness retried or replaced' -ForEach '429', '500' {
        New-Run -Join $_ | Should -Match "\[FAIL\] Step 1 refused joins: 1 \(status $_\)"
        $script:code | Should -Be 1
    }

    It 'accepts an answered approval that left one draft, and not a failed one' {
        New-Run -Change { param($s) $s.steps[0].events = @('15:01 Approving 2 AI draft(s) answered 200; 1 published.') } | Should -Match 'RESULT: PASS\.'
        New-Run -Change { param($s) $s.steps[0].events = @('15:01 Approving 2 AI draft(s) answered 0; 0 published.') } | Should -Match 'RESULT: INVALID'
    }

    It 'says what was run' {
        New-Run | Should -Match 'Judged as run: 2 users, 1 min each, 120 posts/min'
    }

    It 'refuses a folder without a run' {
        (Invoke-LoadTestVerdict -RunFolder $TestDrive 6>$null) | Should -Be 2
    }
}
