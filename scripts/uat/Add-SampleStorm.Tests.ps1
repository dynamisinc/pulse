#Requires -Version 7.0

<#
.SYNOPSIS
    Pester tests for Add-SampleStorm.ps1 (the weather sample storm loader). No network: the API is an in-memory fake
    behind a mocked Invoke-WebRequest; az is mocked to fail (the secret comes from PULSE_STAFF_SECRET).

.DESCRIPTION
    Covers the environment guards (production needs -Production and -ExerciseId and a secret not from UAT's app; http,
    a bad start), the exercise check, the refusal on an unstarted clock, the plan (-WhatIf: the exercise, the scenario
    time, each item's scenario and wall-clock time, AT ONCE for an overdue one, a frozen clock), the refusal of a start
    whose warning hour has passed, ALREADY LOADED (the storm's exact identity) and PART LOADED, the POST (its body, the
    answer, the notes, a 409, nothing created), the sign-out on every path, and that no secret or token is printed.

.EXAMPLE
    Invoke-Pester scripts/uat/Add-SampleStorm.Tests.ps1 -Output Detailed
#>

BeforeAll {
    $script:ScriptFile = Join-Path $PSScriptRoot 'Add-SampleStorm.ps1'
    . $script:ScriptFile

    $script:Secret = 'Sekr1t-' + [guid]::NewGuid().ToString('N')
    $script:SavedSecret = $env:PULSE_STAFF_SECRET
    $env:PULSE_STAFF_SECRET = $script:Secret
    $script:ExerciseGuid = '6f1d2c3b-0a9e-4d8c-b7a6-5e4f3d2c1b0a'
    $script:Uat = 'app-pulse-api-uat-dynamis.azurewebsites.net'

    function New-StormFake {
        # 09:50 CST on 12 Jan 2027: the scenario clock runs with the wall clock, as after a demo reset.
        $now = [DateTimeOffset] '2027-01-12T15:50:00+00:00'
        $fake = [pscustomobject]@{ Token = 'tok-' + [guid]::NewGuid().ToString('N'); Routes = @{}; Calls = [System.Collections.Generic.List[object]]::new() }
        $fake.Routes['GET /api/exercise-context'] = @{ Status = 200; Body = [ordered]@{ exerciseId = $script:ExerciseGuid; exerciseName = $null; timeZone = 'America/Chicago'; status = 'live' } }
        $fake.Routes['POST /api/auth/staff/login'] = @{ Status = 200; Body = [ordered]@{ token = $fake.Token; session = [ordered]@{ actingHumanId = 'h1' } } }
        $fake.Routes['POST /api/auth/logout'] = @{ Status = 204; Body = $null }
        $fake.Routes['GET /api/staff/exercise-settings'] = @{ Status = 200; Body = [ordered]@{ exerciseId = $script:ExerciseGuid; name = 'Kestrel Demo'; timeZone = 'America/Chicago' } }
        $fake.Routes['GET /api/clock'] = @{ Status = 200; Body = [ordered]@{ started = $true; frozen = $false; scenarioTime = $now.ToString('o'); serverTime = $now.ToString('o') } }
        $fake.Routes['GET /api/content-items?channel=weather&limit=200'] = @{ Status = 200; Body = @() }
        $fake.Routes['POST /api/weather/seed-sample-timeline'] = @{ Status = 200; Body = [ordered]@{
                startScenarioTime = '2027-01-12T07:10:00-06:00'; createdCount = 3
                items = @(
                    [ordered]@{ step = 'forecast'; status = 'scheduled'; scheduledScenarioTime = '2027-01-12T07:10:00-06:00'; created = $true }
                    [ordered]@{ step = 'watch'; status = 'scheduled'; scheduledScenarioTime = '2027-01-12T09:10:00-06:00'; created = $true }
                    [ordered]@{ step = 'warning'; status = 'scheduled'; scheduledScenarioTime = '2027-01-12T10:10:00-06:00'; created = $true }
                )
                notes = @("The warning has an empty imagery slot.`u{202E}")
            }
        }
        return $fake
    }

    function Invoke-FakeWeb {
        param($Uri, $Method, $Headers, $Body)
        $fake = $global:StormFake
        $u = [Uri] [string] $Uri
        $key = "$Method $($u.PathAndQuery)"
        $text = if ($Body -is [byte[]]) { [Text.Encoding]::UTF8.GetString($Body) } else { [string] $Body }
        $fake.Calls.Add([pscustomobject]@{ Method = [string] $Method; Path = $u.AbsolutePath; Key = $key; Body = $text; Authorization = [string] $Headers['Authorization']; Host = $u.Host })
        $route = $fake.Routes[$key]
        if (-not $route) { return [pscustomobject]@{ StatusCode = 404; Content = '' } }
        if ($u.AbsolutePath -notin '/api/exercise-context', '/api/auth/staff/login' -and [string] $Headers['Authorization'] -cne "Bearer $($fake.Token)") { return [pscustomobject]@{ StatusCode = 401; Content = '' } }
        $content = if ($null -eq $route.Body) { '' } else { ConvertTo-Json -InputObject $route.Body -Depth 10 -Compress }
        return [pscustomobject]@{ StatusCode = $route.Status; Content = $content }
    }

    function Invoke-Storm {
        <# The real run (Invoke-AddSampleStorm, as the script's last line calls it); returns { Code; Text }. #>
        param([hashtable] $Extra = @{})
        $arguments = @{ ApiHost = $script:Uat; StaffUsername = 'controller1'; Subscription = '2a127d53-c9bf-471a-8196-3155eae6cb1b'; ResourceGroup = 'rg-pulse-uat-centralus'; WebAppName = 'app-pulse-api-uat-dynamis' }
        foreach ($key in $Extra.Keys) { $arguments[$key] = $Extra[$key] }
        $text = (& { $script:code = Invoke-AddSampleStorm @arguments } *>&1 | Out-String)
        return [pscustomobject]@{ Code = $script:code; Text = $text }
    }

    function Get-Call([string] $Key) { @($global:StormFake.Calls | Where-Object Key -eq $Key) }

    function New-StormItem([string] $Step, [string] $Status, [string] $At, [string] $Source = 'pulse-sample', [string] $Channel = 'weather') {
        [ordered]@{ id = "storm-$Step"; channelId = $Channel; kind = 'weather_product'; status = $Status; externalSource = $Source; externalRef = "scripted-storm/$Step"; scheduledScenarioTime = $At; publishedScenarioTime = $(if ($Status -eq 'published') { $At } else { $null }) }
    }
}

AfterAll {
    $env:PULSE_STAFF_SECRET = $script:SavedSecret
    Remove-Variable -Name StormFake -Scope Global -ErrorAction SilentlyContinue
}

Describe 'Add-SampleStorm.ps1' {
    BeforeEach {
        $global:StormFake = New-StormFake
        Mock Invoke-WebRequest { Invoke-FakeWeb -Uri $Uri -Method $Method -Headers $Headers -Body $Body }
        Mock Invoke-Az { throw 'az must not be called while PULSE_STAFF_SECRET is set' }
    }

    Context 'Where it runs: refused before any request' {
        It '<Case>' -ForEach @(
            @{ Case = 'a production host without -Production'; Extra = @{ ApiHost = 'app-pulse-api-prod-dynamis.azurewebsites.net' }; Expected = 'looks like PRODUCTION\. .*add -Production and -ExerciseId' }
            @{ Case = 'a production URL without -Production'; Extra = @{ ApiHost = 'https://prod.pulse.example.test/' }; Expected = 'looks like PRODUCTION' }
            @{ Case = '-Production on the UAT host'; Extra = @{ Production = $true; ExerciseId = '6f1d2c3b-0a9e-4d8c-b7a6-5e4f3d2c1b0a' }; Expected = '-Production was given, but app-pulse-api-uat-dynamis\.azurewebsites\.net does not look like production' }
            @{ Case = '-Production without -ExerciseId'; Extra = @{ ApiHost = 'app-pulse-api-prod-dynamis.azurewebsites.net'; Production = $true }; Expected = '-Production needs -ExerciseId' }
            @{ Case = 'plain http'; Extra = @{ ApiHost = 'http://localhost' }; Expected = 'uses plain http' }
            @{ Case = 'a port'; Extra = @{ ApiHost = 'https://api.fake.test:8443' }; Expected = 'names a port' }
            @{ Case = 'a start with no offset'; Extra = @{ StartScenarioTime = '2027-01-12T08:30:00' }; Expected = "is not an ISO-8601 instant with its offset, e\.g\. 2027-01-12T08:30:00-06:00" }
            @{ Case = 'a start that is not a time'; Extra = @{ StartScenarioTime = 'tomorrow' }; Expected = 'is not an ISO-8601 instant' }
            @{ Case = 'both a start and -WarningInMinutes'; Extra = @{ StartScenarioTime = '2027-01-12T08:30:00-06:00'; WarningInMinutes = 20 }; Expected = 'not both' }
        ) {
            $run = Invoke-Storm -Extra $Extra
            $run.Code | Should -Be 1
            $run.Text | Should -Match $Expected
            $run.Text | Should -Match 'Nothing was sent'
            Should -Invoke Invoke-WebRequest -Times 0 -Exactly
        }

        It '-Production with -ExerciseId: the secret must not come from UAT''s app (no PULSE_STAFF_SECRET, UAT defaults)' {
            $env:PULSE_STAFF_SECRET = $null
            try {
                $run = Invoke-Storm -Extra @{ ApiHost = 'app-pulse-api-prod-dynamis.azurewebsites.net'; Production = $true; ExerciseId = $script:ExerciseGuid }
                $run.Text | Should -Match "the staff secret would be read from UAT's app \(app-pulse-api-uat-dynamis\)\. Set PULSE_STAFF_SECRET, or give production's"
                Should -Invoke Invoke-WebRequest -Times 0 -Exactly
                Should -Invoke Invoke-Az -Times 0 -Exactly
            }
            finally { $env:PULSE_STAFF_SECRET = $script:Secret }
        }

        It '-Production with -ExerciseId and PULSE_STAFF_SECRET goes on to the host it names (and checks the exercise)' {
            $run = Invoke-Storm -Extra @{ ApiHost = 'app-pulse-api-prod-dynamis.azurewebsites.net'; Production = $true; ExerciseId = $script:ExerciseGuid; WhatIf = $true }
            $run.Code | Should -Be 0
            @($global:StormFake.Calls.Host | Sort-Object -Unique) | Should -Be @('app-pulse-api-prod-dynamis.azurewebsites.net')
        }

        It 'UAT is the default host' {
            Invoke-Storm -Extra @{ WhatIf = $true } | Out-Null
            @($global:StormFake.Calls.Host | Sort-Object -Unique) | Should -Be @($script:Uat)
        }

        It '-ExerciseId that is not the host''s exercise: stops after the anonymous lookup, before the sign-in' {
            $run = Invoke-Storm -Extra @{ ExerciseId = '11111111-2222-4333-8444-555555555555' }
            $run.Code | Should -Be 1
            $run.Text | Should -Match '-ExerciseId is 11111111-2222-4333-8444-555555555555, but https://app-pulse-api-uat-dynamis\.azurewebsites\.net is bound to exercise 6f1d2c3b'
            @($global:StormFake.Calls.Key) | Should -Be @('GET /api/exercise-context')
        }
    }

    Context 'The clock' {
        It 'not started: REFUSED with the fix, no POST, and it signs out' {
            $global:StormFake.Routes['GET /api/clock'].Body = [ordered]@{ started = $false; frozen = $false; scenarioTime = $null; serverTime = '2027-01-12T15:50:00Z' }
            $run = Invoke-Storm -Extra @{ WarningInMinutes = 20 }
            $run.Code | Should -Be 1
            $run.Text | Should -Match "REFUSED, nothing was loaded: the scenario clock of 'Kestrel Demo' is not started"
            $run.Text | Should -Match 'run Invoke-DemoReset\.ps1 \(its step 1 restarts the clock\), or from the console''s pause pill choose Freeze world \(confirm\), then Pause engine and Change'
            $run.Text | Should -Match 'On a STAGED exercise the clock starts at StartEx'
            Get-Call 'POST /api/weather/seed-sample-timeline' | Should -BeNullOrEmpty
            $global:StormFake.Calls[-1].Key | Should -Be 'POST /api/auth/logout'
        }

        It 'a clock that cannot be read: refused, no POST' {
            $global:StormFake.Routes['GET /api/clock'] = @{ Status = 500; Body = $null }
            $run = Invoke-Storm
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'GET /api/clock answered 500'
            Get-Call 'POST /api/weather/seed-sample-timeline' | Should -BeNullOrEmpty
        }

        It 'frozen: the plan gives scenario times and says the wall-clock time is not known; an overdue item waits too' {
            $global:StormFake.Routes['GET /api/clock'].Body.frozen = $true
            $run = Invoke-Storm -Extra @{ WarningInMinutes = 20; WhatIf = $true }
            $run.Text | Should -Match 'FROZEN: the storm waits while the world is frozen'
            $run.Text | Should -Match 'watch +scenario 2027-01-12 09:10 America/Chicago \(15:10 UTC\); publishes when the world is unfrozen \(its time has passed; nothing publishes while the world is frozen\)'
            $run.Text | Should -Not -Match 'AT ONCE'
            $run.Text | Should -Match 'warning +scenario 2027-01-12 10:10 America/Chicago \(16:10 UTC\); publishes when the clock reaches it \(the clock is FROZEN now'
        }
    }

    Context 'The plan (-WhatIf)' {
        It '-WarningInMinutes 20: the exercise, the times now, the forecast and watch AT ONCE, the warning in 20 min; nothing sent' {
            $run = Invoke-Storm -Extra @{ WarningInMinutes = 20; WhatIf = $true }
            $run.Code | Should -Be 0
            $run.Text | Should -Match 'Exercise: +Kestrel Demo \(America/Chicago\)'
            $run.Text | Should -Match 'Scenario time: +2027-01-12 09:50 America/Chicago \(15:50 UTC\)'
            $run.Text | Should -Match 'Wall clock: +2027-01-12 09:50 America/Chicago \(15:50 UTC\)'
            $run.Text | Should -Match 'Start: +2027-01-12 07:10 America/Chicago \(13:10 UTC\)'
            $run.Text | Should -Match 'forecast +scenario 2027-01-12 07:10 America/Chicago \(13:10 UTC\); publishes AT ONCE \(its time has passed\), stamped with the scenario time of the load\. It updates the weather page''s forecast; no alert\.'
            $run.Text | Should -Match 'watch +scenario 2027-01-12 09:10 America/Chicago \(15:10 UTC\); publishes AT ONCE .*raises an advisory alert'
            $run.Text | Should -Match 'warning +scenario 2027-01-12 10:10 America/Chicago \(16:10 UTC\); publishes 2027-01-12 10:10 America/Chicago \(16:10 UTC\), in 20 min\. It raises an emergency alert, which replaces the watch''s\.'
            $run.Text | Should -Match 'WhatIf: nothing was sent or changed'
            Get-Call 'POST /api/weather/seed-sample-timeline' | Should -BeNullOrEmpty
            @($global:StormFake.Calls | Where-Object Method -eq 'POST').Key | Should -Be @('POST /api/auth/staff/login', 'POST /api/auth/logout')
        }

        It 'the wall-clock time is the server''s now plus the scenario wait (a scenario clock behind the wall clock)' {
            $global:StormFake.Routes['GET /api/clock'].Body.serverTime = '2027-01-12T16:50:00Z'
            $run = Invoke-Storm -Extra @{ StartScenarioTime = '2027-01-12T08:30:00-06:00'; WhatIf = $true }
            $run.Text | Should -Match 'watch +scenario 2027-01-12 10:30 America/Chicago \(16:30 UTC\); publishes 2027-01-12 11:30 America/Chicago \(17:30 UTC\), in 40 min'
            $run.Text | Should -Match 'warning +scenario 2027-01-12 11:30 America/Chicago \(17:30 UTC\); publishes 2027-01-12 12:30 America/Chicago \(18:30 UTC\), in 1 h 40 min'
        }

        It 'no start: from now on the scenario clock, to the minute' {
            $global:StormFake.Routes['GET /api/clock'].Body.scenarioTime = '2027-01-12T15:50:42Z'
            $run = Invoke-Storm -Extra @{ WhatIf = $true }
            $run.Text | Should -Match 'Start: +2027-01-12 09:50 America/Chicago \(15:50 UTC\) \(now on the scenario clock, to the minute\)'
            $run.Text | Should -Match 'forecast +scenario 2027-01-12 09:50 .*publishes AT ONCE'
            $run.Text | Should -Match 'watch +scenario 2027-01-12 11:50 America/Chicago \(17:50 UTC\); publishes .*in 1 h 59 min' -Because 'the wait is from the clock''s own now (15:50:42), not the minute'
        }

        It 'a start whose warning hour has passed: REFUSED before the POST (the server would leave the warning out)' {
            $run = Invoke-Storm -Extra @{ StartScenarioTime = '2027-01-12T05:50:00-06:00' }
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'REFUSED, nothing was loaded: with the start 2027-01-12 05:50 America/Chicago \(11:50 UTC\) the warning''s hour has passed or has under 10 minutes left'
            Get-Call 'POST /api/weather/seed-sample-timeline' | Should -BeNullOrEmpty
            $global:StormFake.Calls[-1].Key | Should -Be 'POST /api/auth/logout'
        }

        It 'a start whose warning has under ten minutes of its hour left: REFUSED (its alert would barely show)' {
            $run = Invoke-Storm -Extra @{ StartScenarioTime = '2027-01-12T05:58:00-06:00'; WhatIf = $true }
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'has under 10 minutes left'
            Invoke-Storm -Extra @{ StartScenarioTime = '2027-01-12T06:01:00-06:00'; WhatIf = $true } | Select-Object -ExpandProperty Code | Should -Be 0 -Because 'eleven minutes left is enough'
            Invoke-Storm -Extra @{ StartScenarioTime = '2027-01-12T06:00:00-06:00'; WhatIf = $true } | Select-Object -ExpandProperty Code | Should -Be 0 -Because 'exactly ten minutes left is not under ten'
        }

        It 'a start whose warning is inside its hour: allowed, the warning AT ONCE' {
            $run = Invoke-Storm -Extra @{ StartScenarioTime = '2027-01-12T06:20:00-06:00'; WhatIf = $true }
            $run.Code | Should -Be 0
            $run.Text | Should -Match 'warning +scenario 2027-01-12 09:20 America/Chicago \(15:20 UTC\); publishes AT ONCE'
        }
    }

    Context 'Already loaded' {
        It 'all three (the exact identity): ALREADY LOADED, each with its time, no POST, exit 0 (with or without -WhatIf)' {
            $global:StormFake.Routes['GET /api/content-items?channel=weather&limit=200'].Body = @(
                (New-StormItem 'forecast' 'published' '2027-01-12T13:10:00Z')
                (New-StormItem 'watch' 'published' '2027-01-12T15:10:00Z')
                (New-StormItem 'warning' 'scheduled' '2027-01-12T16:10:00Z')
            )
            foreach ($extra in @{ WarningInMinutes = 20 }, @{ WhatIf = $true }) {
                $global:StormFake.Calls.Clear()
                $run = Invoke-Storm -Extra $extra
                $run.Code | Should -Be 0
                $run.Text | Should -Match 'ALREADY LOADED: the sample storm is in this exercise, so nothing was changed'
                $run.Text | Should -Match 'watch +published published at scenario 2027-01-12 09:10 America/Chicago \(15:10 UTC\)'
                $run.Text | Should -Match 'warning +scheduled for scenario 2027-01-12 10:10 America/Chicago \(16:10 UTC\), wall clock 2027-01-12 10:10'
                Get-Call 'POST /api/weather/seed-sample-timeline' | Should -BeNullOrEmpty
            }
        }

        It 'a <Status> step: HELD, exit 1, no POST (it would never go out; only a reset frees it), with or without -WhatIf' -ForEach @(
            @{ Status = 'draft' }
            @{ Status = 'retracted' }
        ) {
            foreach ($items in @(
                    @((New-StormItem 'forecast' 'published' '2027-01-12T13:10:00Z'), (New-StormItem 'watch' $Status '2027-01-12T15:10:00Z'), (New-StormItem 'warning' $Status '2027-01-12T16:10:00Z')),
                    @((New-StormItem 'watch' $Status '2027-01-12T15:10:00Z')))) {
                $global:StormFake.Routes['GET /api/content-items?channel=weather&limit=200'].Body = $items
                foreach ($extra in @{ WarningInMinutes = 20 }, @{ WhatIf = $true }) {
                    $global:StormFake.Calls.Clear()
                    $run = Invoke-Storm -Extra $extra
                    $run.Code | Should -Be 1
                    $run.Text | Should -Match "HELD: the sample storm is here, but .*watch.* not scheduled or published, so .* would never go out\. Nothing was changed\. Run the demo reset"
                    $run.Text | Should -Not -Match 'ALREADY LOADED|PART LOADED'
                    Get-Call 'POST /api/weather/seed-sample-timeline' | Should -BeNullOrEmpty
                    $global:StormFake.Calls[-1].Key | Should -Be 'POST /api/auth/logout'
                }
            }
        }

        It 'an unfinished load (a draft created but never scheduled: no time, version 1) is not HELD: the POST schedules it' {
            $stranded = [ordered]@{ id = 'storm-warning'; channelId = 'weather'; kind = 'weather_product'; status = 'draft'; externalSource = 'pulse-sample'; externalRef = 'scripted-storm/warning'; scheduledScenarioTime = $null; version = 1 }
            $global:StormFake.Routes['GET /api/content-items?channel=weather&limit=200'].Body = @(
                (New-StormItem 'forecast' 'published' '2027-01-12T13:10:00Z')
                (New-StormItem 'watch' 'scheduled' '2027-01-12T15:10:00Z')
                $stranded
            )
            $run = Invoke-Storm
            $run.Code | Should -Be 0
            $run.Text | Should -Match 'UNFINISHED: an earlier load created warning but never scheduled it \(it stopped part way\)\. Loading schedules it, as the server does when it runs again\.'
            $run.Text | Should -Match 'PART LOADED: forecast and watch are here already'
            $run.Text | Should -Not -Match 'HELD|ALREADY LOADED'
            (Get-Call 'POST /api/weather/seed-sample-timeline')[0].Body | Should -BeExactly '{}' -Because 'the server keeps the storm''s start'

            # Only unfinished items: nothing carries a start, so it is a fresh plan, and the planned minute is sent.
            $global:StormFake.Calls.Clear()
            $global:StormFake.Routes['GET /api/content-items?channel=weather&limit=200'].Body = @($stranded)
            $run = Invoke-Storm -Extra @{ WarningInMinutes = 20 }
            $run.Code | Should -Be 0
            $run.Text | Should -Match 'Start: +2027-01-12 07:10 America/Chicago'
            (Get-Call 'POST /api/weather/seed-sample-timeline')[0].Body | Should -BeExactly '{"startScenarioTime":"2027-01-12T13:10:00+00:00"}'

            $run.Text | Should -Not -Match 'PART LOADED' -Because 'nothing carries a start'

            # -WhatIf says it would not happen now.
            (Invoke-Storm -Extra @{ WarningInMinutes = 20; WhatIf = $true }).Text | Should -Match 'Loading schedules it, as the server does when it runs again \(not under -WhatIf\)\.'

            # The same draft at a later version was unscheduled by someone (the reset's step 1): HELD.
            $global:StormFake.Calls.Clear()
            $stranded.version = 3
            (Invoke-Storm).Text | Should -Match 'HELD: the sample storm is here, but warning is not scheduled'
        }

        Context 'Only unfinished items (nothing carries a start)' {
            BeforeEach {
                $global:StormFake.Routes['GET /api/content-items?channel=weather&limit=200'].Body = @(
                    [ordered]@{ id = 'storm-forecast'; channelId = 'weather'; kind = 'forecast'; status = 'draft'; externalSource = 'pulse-sample'; externalRef = 'scripted-storm/forecast'; scheduledScenarioTime = $null; version = 1 }
                )
            }

            It 'a too-late start is REFUSED, as for a fresh load' {
                $run = Invoke-Storm -Extra @{ StartScenarioTime = '2027-01-12T05:50:00-06:00' }
                $run.Code | Should -Be 1
                $run.Text | Should -Match 'REFUSED, nothing was loaded: with the start 2027-01-12 05:50'
                Get-Call 'POST /api/weather/seed-sample-timeline' | Should -BeNullOrEmpty
            }

            It 'the server took another start while creating nothing new: THE TIMES ARE NOT THE PLAN, exit 1' {
                $global:StormFake.Routes['POST /api/weather/seed-sample-timeline'].Body.createdCount = 0
                $global:StormFake.Routes['POST /api/weather/seed-sample-timeline'].Body.startScenarioTime = '2027-01-12T05:00:00-06:00'
                $run = Invoke-Storm -Extra @{ WarningInMinutes = 20 }
                $run.Code | Should -Be 1
                $run.Text | Should -Match 'THE TIMES ARE NOT THE PLAN'
            }
        }

        It 'the server leaves an unfinished warning a draft (its time has passed): NOT SCHEDULED, exit 1, says to reset' {
            $global:StormFake.Routes['GET /api/content-items?channel=weather&limit=200'].Body = @(
                (New-StormItem 'forecast' 'published' '2027-01-12T13:10:00Z')
                (New-StormItem 'watch' 'published' '2027-01-12T15:10:00Z')
                [ordered]@{ id = 'storm-warning'; channelId = 'weather'; kind = 'weather_product'; status = 'draft'; externalSource = 'pulse-sample'; externalRef = 'scripted-storm/warning'; scheduledScenarioTime = $null; version = 1 }
            )
            $answer = $global:StormFake.Routes['POST /api/weather/seed-sample-timeline'].Body
            $answer.createdCount = 0
            $answer.items[2].status = 'draft'; $answer.items[2].created = $false
            $answer.notes = @('The warning is left a draft: its hour has passed.')
            $run = Invoke-Storm
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'Note: The warning is left a draft'
            $run.Text | Should -Match 'NOT SCHEDULED: the server left warning a draft \(its note above says why\), so it would never go out, and loading again does not change that\. Run the demo reset'
            $run.Text | Should -Not -Match 'NEXT:'
            $answer.items[2].status = 'scheduled'
            (Invoke-Storm).Code | Should -Be 0 -Because 'scheduled this time, it is finished'
        }

        It 'look-alikes are not the storm: another source, another reference or another channel, so it loads' {
            $global:StormFake.Routes['GET /api/content-items?channel=weather&limit=200'].Body = @(
                (New-StormItem 'forecast' 'published' '2027-01-12T13:10:00Z' -Source 'PULSE-SAMPLE')
                (New-StormItem 'watch' 'published' '2027-01-12T15:10:00Z' -Channel 'news')
                ([ordered]@{ id = 'x'; channelId = 'weather'; status = 'scheduled'; externalSource = 'pulse-sample'; externalRef = 'scripted-storm/other' })
            )
            $run = Invoke-Storm -Extra @{ WarningInMinutes = 20 }
            $run.Text | Should -Not -Match 'ALREADY LOADED|PART LOADED'
            @(Get-Call 'POST /api/weather/seed-sample-timeline').Count | Should -Be 1
        }

        It 'part of it: PART LOADED (the server keeps that start and adds what is missing), then the POST' {
            $global:StormFake.Routes['GET /api/content-items?channel=weather&limit=200'].Body = @((New-StormItem 'forecast' 'published' '2027-01-12T13:10:00Z'))
            $run = Invoke-Storm -Extra @{ WarningInMinutes = 20 }
            $run.Text | Should -Match 'PART LOADED: forecast is here already, so the server keeps that storm''s start'
            $run.Text | Should -Match 'forecast published published at scenario 2027-01-12 07:10 America/Chicago \(13:10 UTC\)' -Because 'it shows the times of what is here'
            @(Get-Call 'POST /api/weather/seed-sample-timeline').Count | Should -Be 1
        }

        It 'a weather list that cannot be read: refused (a loaded storm could not be seen), no POST' {
            $global:StormFake.Routes['GET /api/content-items?channel=weather&limit=200'] = @{ Status = 403; Body = $null }
            $run = Invoke-Storm
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'answered 403: the weather list could not be read'
            Get-Call 'POST /api/weather/seed-sample-timeline' | Should -BeNullOrEmpty
        }
    }

    Context 'The load' {
        It '-WarningInMinutes 20: one POST with the start (to the minute, with its offset), the answer and its notes, the NEXT line' {
            $run = Invoke-Storm -Extra @{ WarningInMinutes = 20 }
            $run.Code | Should -Be 0
            $post = @(Get-Call 'POST /api/weather/seed-sample-timeline')
            $post.Count | Should -Be 1
            $post[0].Body | Should -BeExactly '{"startScenarioTime":"2027-01-12T13:10:00+00:00"}'
            $post[0].Authorization | Should -BeExactly "Bearer $($global:StormFake.Token)"
            $run.Text | Should -Match 'Loaded: the server created 3 item\(s\), from the start 2027-01-12 07:10 America/Chicago \(13:10 UTC\)'
            $run.Text | Should -Match 'warning +scheduled for scenario 2027-01-12 10:10 America/Chicago \(16:10 UTC\) \(created\)'
            $run.Text | Should -Match 'Note: The warning has an empty imagery slot\.'
            $run.Text | Should -Not -Match "`u{202E}" -Because 'format characters in a note are removed'
            $run.Text | Should -Match 'NEXT: run Test-DemoReady\.ps1 again'
            $global:StormFake.Calls[-1].Key | Should -Be 'POST /api/auth/logout'
        }

        It '-StartScenarioTime is sent as given (its instant, with an offset)' {
            Invoke-Storm -Extra @{ StartScenarioTime = '2027-01-12T08:30:00-06:00' } | Out-Null
            (Get-Call 'POST /api/weather/seed-sample-timeline')[0].Body | Should -BeExactly '{"startScenarioTime":"2027-01-12T14:30:00+00:00"}' -Because 'the same instant, sent in UTC'
        }

        It 'no start: the planned minute is sent, so a minute passing before the POST cannot move the storm' {
            $global:StormFake.Routes['GET /api/clock'].Body.scenarioTime = '2027-01-12T15:50:59Z'
            Invoke-Storm | Out-Null
            (Get-Call 'POST /api/weather/seed-sample-timeline')[0].Body | Should -BeExactly '{"startScenarioTime":"2027-01-12T15:50:00+00:00"}'
        }

        It 'part loaded: no start is made up for it (the server keeps the storm''s own)' {
            $global:StormFake.Routes['GET /api/content-items?channel=weather&limit=200'].Body = @((New-StormItem 'forecast' 'published' '2027-01-12T13:10:00Z'))
            Invoke-Storm | Out-Null
            (Get-Call 'POST /api/weather/seed-sample-timeline')[0].Body | Should -BeExactly '{}'
        }

        It 'a <Status> answer: exit 1 with the server''s reason and the fix, and it signs out' -ForEach @(
            @{ Status = 409; Detail = 'This exercise has no weather outlet.'; Expected = 'answered 409: This exercise has no weather outlet\. The exercise needs an enabled weather outlet \(the console: Outlets, Add defaults for Weather\)\. Then run this again\.' }
            @{ Status = 403; Detail = 'Forbidden'; Expected = 'answered 403: Forbidden\. The route is for a controller of the exercise' }
            @{ Status = 500; Detail = $null; Expected = '(?m)answered 500: x\.\r?$' }
            @{ Status = 400; Detail = 'startScenarioTime must be an ISO instant.'; Expected = 'answered 400: startScenarioTime must be an ISO instant\.' }
        ) {
            $global:StormFake.Routes['POST /api/weather/seed-sample-timeline'] = @{ Status = $Status; Body = [ordered]@{ title = 'x'; detail = $Detail } }
            $run = Invoke-Storm -Extra @{ WarningInMinutes = 20 }
            $run.Code | Should -Be 1
            $run.Text | Should -Match $Expected
            $global:StormFake.Calls[-1].Key | Should -Be 'POST /api/auth/logout'
        }

        It 'the server laid it out from another start (an archived item holds an older one): exit 1, says to reset' {
            $global:StormFake.Routes['POST /api/weather/seed-sample-timeline'].Body.startScenarioTime = '2027-01-12T05:00:00-06:00'
            $global:StormFake.Routes['POST /api/weather/seed-sample-timeline'].Body.createdCount = 2
            $run = Invoke-Storm -Extra @{ WarningInMinutes = 20 }
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'THE TIMES ARE NOT THE PLAN: the server laid the storm out from 2027-01-12 05:00 America/Chicago \(11:00 UTC\), not 2027-01-12 07:10 America/Chicago \(13:10 UTC\)\. A storm item deleted in the console'
            $run.Text | Should -Not -Match 'NEXT:'
            $global:StormFake.Calls[-1].Key | Should -Be 'POST /api/auth/logout'
        }

        It 'no start given: the server lays it out from the planned minute, so it is not flagged' {
            $global:StormFake.Routes['POST /api/weather/seed-sample-timeline'].Body.startScenarioTime = '2027-01-12T09:50:00-06:00'
            (Invoke-Storm).Code | Should -Be 0
        }

        It 'nothing created and none listed (a storm deleted in the console holds it): exit 1, says to reset' {
            $global:StormFake.Routes['POST /api/weather/seed-sample-timeline'].Body.createdCount = 0
            $run = Invoke-Storm -Extra @{ WarningInMinutes = 20 }
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'NOTHING WAS CREATED, and no storm is listed: one deleted in the console is still archived and counts as loaded\. Run the demo reset'
        }

        It 'the exercise settings cannot be read: refused before anything else, and it signs out' {
            $global:StormFake.Routes['GET /api/staff/exercise-settings'] = @{ Status = 500; Body = $null }
            $run = Invoke-Storm
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'exercise-settings answered 500'
            Get-Call 'POST /api/weather/seed-sample-timeline' | Should -BeNullOrEmpty
            $global:StormFake.Calls[-1].Key | Should -Be 'POST /api/auth/logout'
        }
    }

    Context 'Secrets' {
        It 'the secret goes only in the sign-in body, and neither it nor the token is printed (load, refusal, failure)' {
            $runs = @(
                Invoke-Storm -Extra @{ WarningInMinutes = 20 }
                Invoke-Storm -Extra @{ StartScenarioTime = '2027-01-12T05:50:00-06:00' }
            )
            $global:StormFake.Routes['POST /api/weather/seed-sample-timeline'] = @{ Status = 500; Body = $null }
            $runs += Invoke-Storm -Extra @{ WarningInMinutes = 20 }
            foreach ($run in $runs) {
                $run.Text | Should -Not -Match ([regex]::Escape($script:Secret))
                $run.Text | Should -Not -Match ([regex]::Escape($global:StormFake.Token))
            }
            @($global:StormFake.Calls | Where-Object { $_.Body -match [regex]::Escape($script:Secret) }).Key | Sort-Object -Unique | Should -Be @('POST /api/auth/staff/login')
        }

        It 'the script itself, with -Verbose -Debug: no secret or token in any stream or in $Error' {
            $global:Error.Clear()
            $text = & $script:ScriptFile -WarningInMinutes 20 -Verbose -Debug *>&1 | Out-String
            $text | Should -Match 'Loaded: the server created 3'
            foreach ($needle in $script:Secret, $global:StormFake.Token) {
                $text | Should -Not -Match ([regex]::Escape($needle))
                ($global:Error | Out-String) | Should -Not -Match ([regex]::Escape($needle))
            }
        }

        It 'a refused sign-in (401): exit 1, no POST, and nothing to sign out' {
            $global:StormFake.Routes['POST /api/auth/staff/login'] = @{ Status = 401; Body = $null }
            $run = Invoke-Storm -Extra @{ WarningInMinutes = 20 }
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'Sign-in was refused \(401\)'
            Get-Call 'POST /api/auth/logout' | Should -BeNullOrEmpty
        }
    }
}
