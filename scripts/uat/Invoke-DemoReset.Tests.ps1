#Requires -Version 7.4

<#
.SYNOPSIS
    Pester 5 tests for Invoke-DemoReset.ps1 (demo-feedback story 26, #544). No network and no child script really
    runs: the API is an in-memory fake behind a mocked Invoke-WebRequest, Invoke-DemoScript (the one seam that runs
    Reset-DemoState / Clear-DemoContent / Seed-DemoContent / Seed-DemoNews / Test-DemoReady) is mocked, and
    Start-Sleep is mocked.

.DESCRIPTION
    Covers:
      - the order: the runtime reset, then Reset-DemoState, Clear-DemoContent, Seed-DemoContent -RunSheet
        exceptMsel, Seed-DemoNews and Test-DemoReady, with the arguments each gets; -SkipNews leaves news out;
      - stop at the first failure (a non-zero exit or a throw), naming the failed step and the steps not run;
      - the fallback when POST /api/steering/runtime-state/reset answers 404 (story 18 not deployed): mark the old
        process, Reset-DemoState -Restart, poll until the new process serves; its failures;
      - -WhatIf: no write; its only requests are the sign-in, the list of scheduled items it names, and the
        sign-out; each script's own preview (-CheckOnly / -WhatIf), Test-DemoReady not run;
      - the transcript in the log folder; no secret or token in it, in any output stream or in any argument;
      - the set-up (#945): channels exactly Social, News, Weather and Portal with every other setting kept, scheduled items
        unscheduled on every channel (and listed, untouched, by -WhatIf; another exercise's never touched),
        customer personas compared before and after, auto-confirm on by default and passed to the pre-flight as
        -AutoConfirmApplied, a second run in a row, and -ExerciseId refusing another exercise before any write;
      - the closing NEXT line about Portal's starter stories (seed them again; with -SkipNews, what was kept);
      - .gitignore lists scripts/uat/logs/, and Reset-DemoState -Restart's help says what a restart no longer clears.

.EXAMPLE
    Invoke-Pester scripts/uat/Invoke-DemoReset.Tests.ps1 -Output Detailed
#>

BeforeAll {
    $script:ScriptFile = Join-Path $PSScriptRoot 'Invoke-DemoReset.ps1'
    . $script:ScriptFile

    $script:Secret = 'Sekr1t-' + [guid]::NewGuid().ToString('N')
    $script:SavedSecret = $env:PULSE_STAFF_SECRET
    $env:PULSE_STAFF_SECRET = $script:Secret
    $script:PlannerSecret = 'Plann3r-' + [guid]::NewGuid().ToString('N')
    $script:SavedPlannerSecret = $env:PULSE_PLANNER_SECRET
    $env:PULSE_PLANNER_SECRET = $script:PlannerSecret

    function New-FakePersona {
        param([string] $Handle, [bool] $ByStaff)
        [ordered]@{
            id = [guid]::NewGuid().ToString(); handle = $Handle; displayName = "Name of $Handle"; kind = 'org'; personaType = 'outlet'; verified = $true
            bio = 'A bio'; location = 'Kestrel'; voiceNotes = 'Calm'; backstory = $null; imitatesPersonaId = $null
            avatarUrl = 'https://media.fake.test/a.png?sig=one'; bannerUrl = $null; createdByStaff = $ByStaff; archived = $false; castable = $false
        }
    }

    function New-ResetFake {
        $fake = @{
            ExerciseId  = '7e1c2f00-1111-4222-8333-444455556666'
            Token       = 'TOKEN-' + [guid]::NewGuid().ToString('N')
            ResetStatus = 200                     # POST /api/steering/runtime-state/reset
            Tier        = 'engine'                # the old process's pause tier
            AfterRestart = [System.Collections.Generic.Queue[string]]::new()   # tiers the polls read after the restart
            MarkStatus  = 200
            ReadyCodes  = [System.Collections.Generic.Queue[int]]::new()   # /health/ready answers, then 200
            NoiseLevel  = 'off'
            NoisePutStatus = 200
            NoiseCounts = [System.Collections.Generic.Queue[int]]::new()  # postedCount per GET /api/staff/noise, then the last
            NoiseLast   = 0
            Restarted   = $false
            Clock       = 0.0                     # the fake monotonic clock (seconds): sleeps and slow answers advance it
            Delay       = 0                       # seconds each /health and pause-tier read takes after the restart
            Codes       = @{}                     # script name (or 'Reset-DemoState.ps1 -Restart') -> exit code
            Throws      = @{}                     # script name -> message it throws
            PlannerToken = 'PLANNER-' + [guid]::NewGuid().ToString('N')
            PlannerLogin = 200
            StaffLogin  = 200                     # what the controller's sign-in answers
            ListThrows  = $false                  # GET /api/content-items gets no answer (a timeout)
            SettingsPut = 200
            # The whole settings block, as the server answers it: schedule instants, accents and nulls included.
            Settings    = [ordered]@{
                exerciseId = '7e1c2f00-1111-4222-8333-444455556666'; name = 'Kestrel Démo "A"'; worldName = 'Kestrel'; participantName = $null; locale = 'en-US'; timeZone = 'America/Chicago'
                scheduledStartAt = '2027-01-12T18:00:00.0000000+00:00'; scheduledEndAt = $null
                channels = @(foreach ($id in 'social', 'portal', 'news', 'press', 'weather') { [ordered]@{ id = $id; label = $id; enabled = ($id -in 'social', 'news', 'weather', 'portal') } })
                brandName = 'Kestrel'; brandPrimary = '#112233'; brandAccent = $null; brandSurface = $null; brandOnSurface = $null
                outletNames = [ordered]@{ 'metro-desk-9' = 'Metro Desk 9' }
            }
            LosesOnPut  = $null                   # a setting the fake server drops on a PUT
            Scheduled   = [System.Collections.Generic.List[object]]::new()   # content items with status scheduled
            # Another exercise's scheduled items: only a session signed in to OtherExerciseId (OtherToken) reaches them.
            OtherExerciseId = '0be70000-aaaa-4bbb-8ccc-ddddeeeeffff'
            OtherToken  = 'OTHER-' + [guid]::NewGuid().ToString('N')
            OtherScheduled = [System.Collections.Generic.List[object]]::new()
            Drafts      = [System.Collections.Generic.List[string]]::new()   # ids put back to draft
            Unschedule  = @{}                     # item id -> the status POST unschedule answers instead of 200
            Personas    = @((New-FakePersona 'SampleAgency' $true), (New-FakePersona 'SampleOutlet' $true), (New-FakePersona 'tbrandt41' $false))
            Roster      = @()
            OnScript    = @{}                     # script name -> what else it does (a scriptblock)
            Log         = [System.Collections.Generic.List[string]]::new()
            Calls       = [System.Collections.Generic.List[object]]::new()
            Scripts     = [System.Collections.Generic.List[object]]::new()
        }
        return $fake
    }

    function Invoke-FakeWeb {
        param($Uri, $Method, $Headers, $Body, $TimeoutSec)
        $fake = $global:ResetFake
        $u = [Uri] [string] $Uri
        $Method = ([string] $Method).ToUpperInvariant()     # the mocked cmdlet's -Method is a WebRequestMethod ('Post')
        $h = @{}
        if ($Headers) { foreach ($k in $Headers.Keys) { $h[$k] = [string] $Headers[$k] } }
        $text = if ($Body -is [byte[]]) { [Text.Encoding]::UTF8.GetString($Body) } elseif ($Body) { [string] $Body } else { '' }
        $fake.Calls.Add([pscustomobject]@{ Method = $Method; Host = $u.Host; Path = $u.AbsolutePath; Query = $u.Query; Headers = $h; Body = $text; TimeoutSec = $TimeoutSec; At = $fake.Clock; AfterRestart = $fake.Restarted })
        if ($fake.Restarted -and $fake.Delay -gt 0 -and $Method -eq 'GET' -and $u.AbsolutePath -in '/health', '/api/steering/pause-tier') {
            # A slow answer: it takes Delay seconds, or times out at TimeoutSec (as the real cmdlet would).
            if ($TimeoutSec -and $fake.Delay -gt $TimeoutSec) { $fake.Clock += $TimeoutSec; throw [System.Net.Http.HttpRequestException]::new("The request was canceled due to the configured HttpClient.Timeout of $TimeoutSec seconds elapsing.") }
            $fake.Clock += $fake.Delay
        }
        $fake.Log.Add("$Method $($u.AbsolutePath)")
        $reply = { param([int] $Status, $Json) [pscustomobject]@{ StatusCode = $Status; Content = $(if ($null -ne $Json) { ConvertTo-Json -InputObject $Json -Compress -Depth 8 } else { '' }); Headers = @{} } }
        $isPlanner = $h['Authorization'] -ceq "Bearer $($fake.PlannerToken)"
        $authorized = $isPlanner -or $h['Authorization'] -ceq "Bearer $($fake.Token)"
        $isOther = $h['Authorization'] -ceq "Bearer $($fake.OtherToken)"
        # Exercise scoping, as the server does it: a session reads and writes only its own exercise's items.
        $store = $fake.Scheduled     # assigned, not from an if-expression, which would unroll the list into a copy
        if ($isOther) { $store = $fake.OtherScheduled }
        if ($Method -eq 'POST' -and $u.AbsolutePath -match '^/api/content-items/([^/]+)/unschedule$') {
            if (-not ($authorized -or $isOther)) { return & $reply 401 $null }
            $id = $Matches[1]
            if ($fake.Unschedule[$id]) { return & $reply $fake.Unschedule[$id] $null }
            $item = $store | Where-Object { $_.id -eq $id }
            if (-not $item) { return & $reply 404 $null }
            [void] $store.Remove($item)
            if (-not $isOther) { $fake.Drafts.Add($id) }
            return & $reply 200 ([ordered]@{ id = $id; status = 'draft' })
        }
        if ($fake.ListThrows -and "$Method $($u.AbsolutePath)" -eq 'GET /api/content-items') { throw [System.Net.Http.HttpRequestException]::new('The request was canceled due to the configured HttpClient.Timeout of 90 seconds elapsing.') }
        if ($isOther -and "$Method $($u.AbsolutePath)" -eq 'GET /api/content-items') { return & $reply 200 @($fake.OtherScheduled | Select-Object -First 200) }
        switch ("$Method $($u.AbsolutePath)") {
            'GET /api/exercise-context' { return & $reply 200 ([ordered]@{ exerciseId = $fake.ExerciseId; exerciseName = 'Kestrel Demo' }) }
            'GET /api/personas' { if (-not $authorized) { return & $reply 401 $null }; return & $reply 200 @($fake.Personas) }
            'GET /api/staff/roster' { if (-not $authorized) { return & $reply 401 $null }; return & $reply 200 ([ordered]@{ participants = @($fake.Roster); joinLinksAvailable = $true }) }
            'GET /api/content-items' { if (-not $authorized) { return & $reply 401 $null }; return & $reply 200 @($fake.Scheduled | Select-Object -First 200) }
            'GET /api/staff/exercise-settings' { if (-not $authorized) { return & $reply 401 $null }; return & $reply 200 $fake.Settings }
            'PUT /api/staff/exercise-settings' {
                if (-not $isPlanner) { return & $reply 403 $null }
                if ($fake.SettingsPut -ne 200) { return & $reply $fake.SettingsPut 'refused' }
                # A full replace, as the server does it: what the body leaves out is cleared.
                $sent = [System.Text.Json.Nodes.JsonNode]::Parse($text)
                foreach ($name in @($fake.Settings.Keys | Where-Object { $_ -notin 'exerciseId', 'channels', 'outletNames' })) { $fake.Settings[$name] = if ($null -eq $sent[$name] -or $name -eq $fake.LosesOnPut) { $null } else { $sent[$name].GetValue[string]() } }
                $fake.Settings['outletNames'] = if ($sent['outletNames']) { ConvertFrom-Json $sent['outletNames'].ToJsonString() -AsHashtable } else { @{} }
                $enabled = @($sent['enabledChannels'] | ForEach-Object { $_.GetValue[string]() })
                foreach ($channel in $fake.Settings['channels']) { $channel['enabled'] = $channel['id'] -in $enabled }
                return & $reply 200 $fake.Settings
            }
            'POST /api/auth/staff/login' {
                if (($text | ConvertFrom-Json).username -like 'planner*') {
                    if ($fake.PlannerLogin -ne 200) { return & $reply $fake.PlannerLogin $null }
                    return & $reply 200 ([ordered]@{ token = $fake.PlannerToken; session = [ordered]@{ actingHumanId = 'human-2' } })
                }
                if ($fake.StaffLogin -ne 200) { return & $reply $fake.StaffLogin $null }
                # A sign-in to the other exercise gets a session that reaches only that exercise.
                if (($text | ConvertFrom-Json).exerciseId -eq $fake.OtherExerciseId) { return & $reply 200 ([ordered]@{ token = $fake.OtherToken; session = [ordered]@{ actingHumanId = 'human-1' } }) }
                return & $reply 200 ([ordered]@{ token = $fake.Token; session = [ordered]@{ actingHumanId = 'human-1' } })
            }
            'POST /api/auth/logout' { return & $reply 204 $null }
            'GET /health' { return & $reply 200 $null }
            'GET /health/ready' { return & $reply $(if ($fake.ReadyCodes.Count) { $fake.ReadyCodes.Dequeue() } else { 200 }) $null }
            'POST /api/steering/runtime-state/reset' {
                if (-not $authorized) { return & $reply 401 $null }
                if ($fake.ResetStatus -eq 200) { return & $reply 200 ([ordered]@{ tier = 'running'; clockFrozen = $false; persisted = $true }) }
                return & $reply $fake.ResetStatus $null
            }
            'GET /api/steering/pause-tier' {
                if (-not $authorized) { return & $reply 401 $null }
                $tier = if ($fake.Restarted -and $fake.AfterRestart.Count) { $fake.AfterRestart.Dequeue() } elseif ($fake.Restarted) { 'engine' } else { $fake.Tier }
                return & $reply 200 ([ordered]@{ tier = $tier; clockFrozen = $false })
            }
            'POST /api/steering/pause-tier' {
                if (-not $authorized) { return & $reply 401 $null }
                if ($fake.MarkStatus -eq 200) { $fake.Tier = ($text | ConvertFrom-Json).tier }
                return & $reply $fake.MarkStatus ([ordered]@{ tier = $fake.Tier; clockFrozen = $false })
            }
            'PUT /api/staff/noise' {
                if (-not $authorized) { return & $reply 401 $null }
                if ($fake.NoisePutStatus -ne 200) { return & $reply $fake.NoisePutStatus $null }
                $fake.NoiseLevel = ($text | ConvertFrom-Json).level
                return & $reply 200 ([ordered]@{ level = $fake.NoiseLevel; postedCount = $fake.NoiseLast; running = $false })
            }
            'GET /api/staff/noise' {
                if (-not $authorized) { return & $reply 401 $null }
                if ($fake.NoiseCounts.Count) { $fake.NoiseLast = $fake.NoiseCounts.Dequeue() }
                return & $reply 200 ([ordered]@{ level = $fake.NoiseLevel; postedCount = $fake.NoiseLast; running = ($fake.NoiseLevel -ne 'off') })
            }
            default { return & $reply 404 $null }
        }
    }

    function Invoke-FakeScript {
        param([string] $Name, [hashtable] $Arguments)
        $fake = $global:ResetFake
        $copy = @{} + $Arguments
        $fake.Scripts.Add([pscustomobject]@{ Name = $Name; Arguments = $copy })
        $key = if ($Name -eq 'Reset-DemoState.ps1' -and $Arguments['Restart']) { 'Reset-DemoState.ps1 -Restart' } else { $Name }
        $fake.Log.Add("script $key")
        Write-Host "[$key says hello]"
        if ($fake.OnScript[$key]) { & $fake.OnScript[$key] }
        if ($fake.Throws.ContainsKey($key)) { throw $fake.Throws[$key] }
        if ($key -eq 'Reset-DemoState.ps1 -Restart') { $fake.Restarted = $true }
        if ($fake.Codes.ContainsKey($key)) { return $fake.Codes[$key] }
        if ($key -eq 'Reset-DemoState.ps1 -Restart') { return 3 }
        return 0
    }

    function Invoke-Reset {
        <# Runs the reset (the function, as the script's last lines do); returns { Code; Text; Log }. #>
        param([hashtable] $Extra = @{})
        $logs = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $arguments = @{ ApiHost = 'api.fake.test'; SiteUrl = 'https://site.fake.test'; StaffUsername = 'controller1'; LogDirectory = $logs; PollSeconds = 20; RestartTimeoutMinutes = 15; Subscription = 'sub'; ResourceGroup = 'rg'; WebAppName = 'app' }
        foreach ($key in $Extra.Keys) { $arguments[$key] = $Extra[$key] }
        $text = (& { $script:code = Invoke-DemoReset @arguments } *>&1 | Out-String)
        $logFile = Get-ChildItem -LiteralPath $logs -Filter 'demo-reset-*.log' -ErrorAction SilentlyContinue | Select-Object -First 1
        return [pscustomobject]@{ Code = $script:code; Text = $text; LogFile = $logFile; LogText = $(if ($logFile) { Get-Content -LiteralPath $logFile.FullName -Raw } else { '' }) }
    }

    function Get-ScriptNames { @($global:ResetFake.Scripts | ForEach-Object { if ($_.Name -eq 'Reset-DemoState.ps1' -and $_.Arguments['Restart']) { 'Reset-DemoState.ps1 -Restart' } else { $_.Name } }) }
}

AfterAll {
    $env:PULSE_STAFF_SECRET = $script:SavedSecret
    $env:PULSE_PLANNER_SECRET = $script:SavedPlannerSecret
    Remove-Variable -Name ResetFake -Scope Global -ErrorAction SilentlyContinue
}

Describe 'Invoke-DemoReset.ps1' {
    BeforeEach {
        $global:ResetFake = New-ResetFake
        Mock Invoke-WebRequest { Invoke-FakeWeb -Uri $Uri -Method $Method -Headers $Headers -Body $Body -TimeoutSec $TimeoutSec }
        Mock Invoke-DemoScript { Invoke-FakeScript -Name $Name -Arguments $Arguments }
        Mock Start-Sleep { $global:ResetFake.Clock += $Seconds }
        Mock Get-MonotonicSeconds { $global:ResetFake.Clock }
        Mock Invoke-Az { throw 'az must not be called while PULSE_STAFF_SECRET is set' }
    }

    Describe 'Order' {
        It 'runs the runtime reset, then Reset-DemoState, Clear-DemoContent, Seed-DemoContent, Seed-DemoNews and Test-DemoReady, and exits 0' {
            $run = Invoke-Reset
            $run.Code | Should -Be 0
            $log = @($global:ResetFake.Log | Where-Object { $_ -like 'script *' -or $_ -eq 'POST /api/steering/runtime-state/reset' })
            $log | Should -Be @(
                'POST /api/steering/runtime-state/reset'
                'script Reset-DemoState.ps1'
                'script Clear-DemoContent.ps1'
                'script Seed-DemoContent.ps1'
                'script Seed-DemoNews.ps1'
                'script Test-DemoReady.ps1'
            )
            $run.Text | Should -Match 'DEMO RESET DONE'
        }

        It 'the news seed gets the host, the site and the staff login, and -NoTranscript (this run''s transcript holds it); no -WhatIf on a live run' {
            Invoke-Reset | Out-Null
            $news = ($global:ResetFake.Scripts | Where-Object Name -eq 'Seed-DemoNews.ps1').Arguments
            $news['ApiHost'] | Should -Be 'api.fake.test'
            $news['SiteUrl'] | Should -Be 'https://site.fake.test'
            $news['StaffUsername'] | Should -Be 'controller1'
            $news['NoTranscript'] | Should -BeTrue
            $news.ContainsKey('WhatIf') | Should -BeFalse
            @($news.Keys | Sort-Object) | Should -Be @('ApiHost', 'NoTranscript', 'SiteUrl', 'StaffUsername')
            # News is cleared (step 3, no -KeepNews) before it is seeded (step 5), and checked last (no -SkipNews).
            $byName = @{}; foreach ($s in $global:ResetFake.Scripts) { $byName[$s.Name] = $s.Arguments }
            $byName['Clear-DemoContent.ps1'].ContainsKey('KeepNews') | Should -BeFalse
            $byName['Test-DemoReady.ps1'].ContainsKey('SkipNews') | Should -BeFalse
        }

        It 'passes -SqlServer and -Database to Clear-DemoContent only, and leaves them out when not given' {
            Invoke-Reset | Out-Null
            $clear = ($global:ResetFake.Scripts | Where-Object Name -EQ 'Clear-DemoContent.ps1')[0].Arguments
            $clear.ContainsKey('SqlServer') | Should -BeFalse
            $clear.ContainsKey('Database') | Should -BeFalse

            $global:ResetFake = New-ResetFake
            Invoke-Reset @{ SqlServer = 'sql.fake.test'; Database = 'db-fake' } | Out-Null
            foreach ($script in $global:ResetFake.Scripts) {
                $isClear = $script.Name -eq 'Clear-DemoContent.ps1'
                $script.Arguments.ContainsKey('SqlServer') | Should -Be $isClear
                $script.Arguments.ContainsKey('Database') | Should -Be $isClear
            }
            $clear = ($global:ResetFake.Scripts | Where-Object Name -EQ 'Clear-DemoContent.ps1')[0].Arguments
            $clear['SqlServer'] | Should -Be 'sql.fake.test'
            $clear['Database'] | Should -Be 'db-fake'
        }

        It '-SkipNews leaves news out: Clear-DemoContent -KeepNews, no Seed-DemoNews, Test-DemoReady -SkipNews, and the pre-flight is still step 6' {
            $run = Invoke-Reset -Extra @{ SkipNews = $true }
            $run.Code | Should -Be 0
            Get-ScriptNames | Should -Be @('Reset-DemoState.ps1', 'Clear-DemoContent.ps1', 'Seed-DemoContent.ps1', 'Test-DemoReady.ps1')
            $byName = @{}; foreach ($s in $global:ResetFake.Scripts) { $byName[$s.Name] = $s.Arguments }
            $byName['Clear-DemoContent.ps1']['KeepNews'] | Should -BeTrue
            $byName['Test-DemoReady.ps1']['SkipNews'] | Should -BeTrue
            $run.Text | Should -Not -Match 'Seed-DemoNews\.ps1 -'
            $run.Text | Should -Match '6\. Pre-flight: Test-DemoReady\.ps1'
        }

        It 'the runtime reset signs in as staff for the host''s exercise and signs out before step 2' {
            Invoke-Reset | Out-Null
            $login = $global:ResetFake.Calls | Where-Object Path -eq '/api/auth/staff/login' | Select-Object -First 1
            ($login.Body | ConvertFrom-Json).exerciseId | Should -Be $global:ResetFake.ExerciseId
            $logoutAt = $global:ResetFake.Log.IndexOf('POST /api/auth/logout')
            $logoutAt | Should -BeGreaterThan $global:ResetFake.Log.IndexOf('POST /api/steering/runtime-state/reset')
            $logoutAt | Should -BeLessThan $global:ResetFake.Log.IndexOf('script Reset-DemoState.ps1')
        }

        It 'passes each script its arguments: the seed gets -RunSheet exceptMsel, the pre-flight writes its JSON beside the transcript' {
            $run = Invoke-Reset -Extra @{ ReloadFiredRunSheet = $true; ExerciseId = $global:ResetFake.ExerciseId.ToUpperInvariant() }
            $byName = @{}; foreach ($s in $global:ResetFake.Scripts) { $byName[$s.Name] = $s.Arguments }
            $byName['Reset-DemoState.ps1']['AutoConfirmResponses'] | Should -BeTrue -Because 'auto-confirm is on by default (#945)'
            $byName['Reset-DemoState.ps1'].ContainsKey('Restart') | Should -BeFalse
            $byName['Reset-DemoState.ps1']['ApiHost'] | Should -Be 'api.fake.test'
            $byName['Clear-DemoContent.ps1'].ContainsKey('WhatIf') | Should -BeFalse
            $byName['Seed-DemoContent.ps1']['RunSheet'] | Should -Be 'exceptMsel'
            $byName['Seed-DemoContent.ps1']['ReloadFiredRunSheet'] | Should -BeTrue
            $byName['Seed-DemoContent.ps1']['StaffUsername'] | Should -Be 'controller1'
            $byName['Test-DemoReady.ps1']['ExerciseId'] | Should -Be $global:ResetFake.ExerciseId
            $byName['Test-DemoReady.ps1']['Json'] | Should -BeTrue
            (Split-Path -Parent $byName['Test-DemoReady.ps1']['JsonPath']) | Should -Be $run.LogFile.DirectoryName
        }

        It 'passes -AllowLiveProvider to the pre-flight only, and only when given' {
            $run = Invoke-Reset -Extra @{ AllowLiveProvider = $true }
            $byName = @{}; foreach ($s in $global:ResetFake.Scripts) { $byName[$s.Name] = $s.Arguments }
            $byName['Test-DemoReady.ps1']['AllowLiveProvider'] | Should -BeTrue
            foreach ($other in 'Reset-DemoState.ps1', 'Clear-DemoContent.ps1', 'Seed-DemoContent.ps1', 'Seed-DemoNews.ps1') { $byName[$other].ContainsKey('AllowLiveProvider') | Should -BeFalse }

            $global:ResetFake.Scripts.Clear()
            $run = Invoke-Reset
            $byName = @{}; foreach ($s in $global:ResetFake.Scripts) { $byName[$s.Name] = $s.Arguments }
            $byName['Test-DemoReady.ps1'].ContainsKey('AllowLiveProvider') | Should -BeFalse
        }
    }

    Describe 'Script entry: every parameter reaches the run splat (PR #674 adversarial review W1)' {
        It 'the script-level $runArguments carries each of the script''s parameters' {
            $ast = [System.Management.Automation.Language.Parser]::ParseFile($script:ScriptFile, [ref] $null, [ref] $null)
            $parameters = @($ast.ParamBlock.Parameters | ForEach-Object { $_.Name.VariablePath.UserPath })
            $splat = $ast.EndBlock.Statements |
                Where-Object { $_ -is [System.Management.Automation.Language.AssignmentStatementAst] -and $_.Left.VariablePath.UserPath -eq 'runArguments' } |
                Select-Object -First 1
            $splat | Should -Not -BeNullOrEmpty
            $keys = @($splat.Right.Expression.KeyValuePairs | ForEach-Object { $_.Item1.Value })
            $parameters | Should -Not -BeNullOrEmpty
            foreach ($name in $parameters) { $keys | Should -Contain $name -Because "-$name must reach the run, or the script silently ignores it" }
        }
    }

    Describe '-ApiHost is normalized once, before any request (PR #548 review)' {
        It '<Value>: every request goes to the origin, and every script gets the bare host api.fake.test' -ForEach @(
            @{ Value = 'https://api.fake.test' }
            @{ Value = 'https://api.fake.test/' }
            @{ Value = 'api.fake.test/' }
            @{ Value = 'HTTPS://Api.Fake.Test/swagger' }
        ) {
            $global:ResetFake.ResetStatus = 404          # the fallback passes -ApiHost to Reset-DemoState -Restart too
            'running', 'running' | ForEach-Object { $global:ResetFake.AfterRestart.Enqueue($_) }
            $run = Invoke-Reset -Extra @{ ApiHost = $Value }
            $run.Code | Should -Be 0
            @($global:ResetFake.Calls | ForEach-Object Host | Select-Object -Unique) | Should -Be 'api.fake.test'
            @($global:ResetFake.Scripts).Count | Should -Be 6      # -Restart, then steps 2 to 6
            foreach ($s in $global:ResetFake.Scripts) { $s.Arguments['ApiHost'] | Should -BeExactly 'api.fake.test' }
        }

        It '<Value> is refused before anything is sent: no request, no script, exit 1' -ForEach @(
            @{ Value = 'ftp://api.fake.test' }
            @{ Value = 'api fake test' }
            @{ Value = 'https://user:pw@api.fake.test' }
            @{ Value = 'http://api.fake.test' }
            @{ Value = 'http://localhost:5000' }
            @{ Value = 'https://api.fake.test:8443' }
            @{ Value = 'https://api.fake.test:443/' }
            @{ Value = 'api.fake.test:8443' }
            @{ Value = '   ' }
        ) {
            $run = Invoke-Reset -Extra @{ ApiHost = $Value }
            $run.Code | Should -Be 1
            $global:ResetFake.Calls | Should -BeNullOrEmpty
            $global:ResetFake.Scripts | Should -BeNullOrEmpty
            $run.Text | Should -Match 'Nothing was sent'
        }
    }

    Describe 'Stop at the first failure' {
        It 'step <Number> (<Script>) failing with <How> stops the run, names the step, and runs nothing after it' -ForEach @(
            @{ Number = 2; Script = 'Reset-DemoState.ps1'; How = 'exit 1'; Throw = $null }
            @{ Number = 3; Script = 'Clear-DemoContent.ps1'; How = 'a throw'; Throw = 'No exercise is bound to api.fake.test.' }
            @{ Number = 4; Script = 'Seed-DemoContent.ps1'; How = 'exit 1'; Throw = $null }
            @{ Number = 5; Script = 'Seed-DemoNews.ps1'; How = 'exit 1'; Throw = $null }
            @{ Number = 6; Script = 'Test-DemoReady.ps1'; How = 'exit 1'; Throw = $null }
        ) {
            if ($Throw) { $global:ResetFake.Throws[$Script] = $Throw } else { $global:ResetFake.Codes[$Script] = 1 }
            $run = Invoke-Reset
            $run.Code | Should -Be 1
            $order = 'Reset-DemoState.ps1', 'Clear-DemoContent.ps1', 'Seed-DemoContent.ps1', 'Seed-DemoNews.ps1', 'Test-DemoReady.ps1'
            Get-ScriptNames | Should -Be @($order[0..($Number - 2)])
            $run.Text | Should -Match "\[FAIL\] $Number\. .*$([regex]::Escape($Script))"
            $run.Text | Should -Match "STOPPED at step $Number\."
            if ($Throw) { $run.Text | Should -Match ([regex]::Escape($Throw)) }
            if ($Number -lt 6) { $run.Text | Should -Match 'Not run: .*6\. Pre-flight' }
            if ($Number -lt 5) { $run.Text | Should -Match 'Not run: .*5\. Seed the news, 6\. Pre-flight' }
        }

        It 'a refused runtime reset (<Status>) stops at step 1 and runs no script' -ForEach @(@{ Status = 403 }, @{ Status = 500 }) {
            $global:ResetFake.ResetStatus = $Status
            $run = Invoke-Reset
            $run.Code | Should -Be 1
            $global:ResetFake.Scripts | Should -BeNullOrEmpty
            $run.Text | Should -Match "\[FAIL\] 1\. Runtime reset — POST /api/steering/runtime-state/reset -> $Status"
            $run.Text | Should -Match 'STOPPED at step 1\. Runtime reset'
            $global:ResetFake.Log[-1] | Should -Be 'POST /api/auth/logout'
        }
    }

    Describe 'After a failure past step 1, the engine is paused (M-1)' {
        It 'a failed step <Number> sets pause tier engine after the failure and prints the tier in red' -ForEach @(@{ Number = 3; Script = 'Clear-DemoContent.ps1' }, @{ Number = 5; Script = 'Seed-DemoNews.ps1' }, @{ Number = 6; Script = 'Test-DemoReady.ps1' }) {
            $global:ResetFake.Codes[$Script] = 1
            $global:ResetFake.Tier = 'running'
            $run = Invoke-Reset
            $run.Code | Should -Be 1
            $failedAt = $global:ResetFake.Log.IndexOf("script $Script")
            $posts = @(for ($i = 0; $i -lt $global:ResetFake.Calls.Count; $i++) { $global:ResetFake.Calls[$i] } ) | Where-Object { $_.Method -eq 'POST' -and $_.Path -eq '/api/steering/pause-tier' }
            @($posts).Count | Should -Be 1
            (@($posts)[0].Body | ConvertFrom-Json).tier | Should -Be 'engine'
            $global:ResetFake.Log.LastIndexOf('POST /api/steering/pause-tier') | Should -BeGreaterThan $failedAt
            $global:ResetFake.Log[-1] | Should -Be 'POST /api/auth/logout'
            $run.Text | Should -Match 'Pause tier after the failure: engine'
            $run.Text | Should -Match 'safe to re-run; the pause tier was set to engine'
        }

        It 'a refused pause tier says to pause the engine from the console' {
            $global:ResetFake.Codes['Seed-DemoContent.ps1'] = 1
            $global:ResetFake.MarkStatus = 500
            $run = Invoke-Reset
            $run.Text | Should -Match 'Pause tier after the failure: UNKNOWN .*Pause the engine from the console'
        }

        It 'no pause-tier call after a step 1 failure, or under -WhatIf' {
            $global:ResetFake.ResetStatus = 403
            Invoke-Reset | Out-Null
            @($global:ResetFake.Calls | Where-Object { $_.Path -eq '/api/steering/pause-tier' }) | Should -BeNullOrEmpty
            $global:ResetFake = New-ResetFake
            $global:ResetFake.Codes['Clear-DemoContent.ps1'] = 1
            Invoke-Reset -Extra @{ WhatIf = $true } | Out-Null
            @($global:ResetFake.Calls | Where-Object { $_.Path -eq '/api/steering/pause-tier' }) | Should -BeNullOrEmpty
        }
    }

    Describe 'White noise goes off and settles before Clear-DemoContent picks its cutoff (PR #548 review)' {
        It 'a reset that starts with noise ON: PUT off, checked, polled until postedCount is still for 10 s, all before step 2' {
            $global:ResetFake.NoiseLevel = 'low'
            $global:ResetFake.NoiseLast = 5
            5, 6, 6, 6 | ForEach-Object { $global:ResetFake.NoiseCounts.Enqueue($_) }   # one post lands while settling
            $run = Invoke-Reset
            $run.Code | Should -Be 0
            $global:ResetFake.NoiseLevel | Should -Be 'off'
            $put = @($global:ResetFake.Calls | Where-Object { $_.Method -eq 'PUT' -and $_.Path -eq '/api/staff/noise' })
            $put.Count | Should -Be 1
            ($put[0].Body | ConvertFrom-Json).level | Should -Be 'off'
            $log = $global:ResetFake.Log
            $log.IndexOf('PUT /api/staff/noise') | Should -BeGreaterThan $log.IndexOf('POST /api/steering/runtime-state/reset')
            $log.LastIndexOf('GET /api/staff/noise') | Should -BeLessThan $log.IndexOf('script Reset-DemoState.ps1')
            $log.LastIndexOf('GET /api/staff/noise') | Should -BeLessThan $log.IndexOf('script Clear-DemoContent.ps1')
            # Read after the PUT (5), then 6 (moved), 6, 6: still for 10 s after three 5-second waits.
            @($log | Where-Object { $_ -eq 'GET /api/staff/noise' }).Count | Should -Be 4
            Should -Invoke Start-Sleep -ParameterFilter { $Seconds -eq 5 } -Times 3 -Exactly
            $run.Text | Should -Match '\[PASS\] 1b\. White noise off — level off; postedCount still at 6 for 10 s \(1 landed while settling\)'
        }

        It 'the noise-off write failing (<Status>) stops the run before step 2, and the engine is paused' -ForEach @(@{ Status = 500 }, @{ Status = 403 }) {
            $global:ResetFake.NoiseLevel = 'low'
            $global:ResetFake.NoisePutStatus = $Status
            $run = Invoke-Reset
            $run.Code | Should -Be 1
            $global:ResetFake.Scripts | Should -BeNullOrEmpty
            $run.Text | Should -Match "\[FAIL\] 1b\. White noise off — PUT /api/staff/noise \{ level: off \} -> $Status"
            $run.Text | Should -Match 'STOPPED at step 1b\. White noise off\. Not run: 1c\. Customer personas noted, 1d\. Scheduled items unscheduled, 1e\. Channels set, 2\. Engine re-seed, 3\. Clear old content, 4\. Seed the demo, 5\. Seed the news, 6\. Pre-flight'
            @($global:ResetFake.Calls | Where-Object { $_.Method -eq 'POST' -and $_.Path -eq '/api/steering/pause-tier' }).Count | Should -Be 1
            $run.Text | Should -Match 'Pause tier after the failure: engine'
        }

        It 'noise that reads back on after the PUT stops the run' {
            Mock Invoke-WebRequest {
                $r = Invoke-FakeWeb -Uri $Uri -Method $Method -Headers $Headers -Body $Body
                if ("$Method" -eq 'Get' -and ([Uri] [string] $Uri).AbsolutePath -eq '/api/staff/noise') { $global:ResetFake.NoiseLevel = 'low'; return [pscustomobject]@{ StatusCode = 200; Content = '{"level":"low","postedCount":0}'; Headers = @{} } }
                $r
            }
            $run = Invoke-Reset
            $run.Code | Should -Be 1
            $run.Text | Should -Match "level 'low' \(expected off\)"
            $global:ResetFake.Scripts | Should -BeNullOrEmpty
        }

        It 'noise that never settles (postedCount keeps moving for 90 s) stops the run' {
            1..40 | ForEach-Object { $global:ResetFake.NoiseCounts.Enqueue($_) }
            $run = Invoke-Reset
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'postedCount kept moving for 90 s'
            $global:ResetFake.Scripts | Should -BeNullOrEmpty
        }

        It '-WhatIf only describes it' {
            $run = Invoke-Reset -Extra @{ WhatIf = $true }
            $run.Text | Should -Match 'WhatIf: would then PUT /api/staff/noise'
            @($global:ResetFake.Calls | Where-Object { $_.Path -like '/api/staff/noise*' }) | Should -BeNullOrEmpty
        }
    }

    Describe 'Step 1 waits for the API and serverless SQL first (M-2)' {
        It 'polls /health then /health/ready before the first call, and goes on once SQL answers' {
            503, 503 | ForEach-Object { $global:ResetFake.ReadyCodes.Enqueue($_) }
            $run = Invoke-Reset
            $run.Code | Should -Be 0
            @($global:ResetFake.Log | Select-Object -First 5) | Should -Be @('GET /health', 'GET /health/ready', 'GET /health/ready', 'GET /health/ready', 'GET /api/exercise-context')
            Should -Invoke Start-Sleep -ParameterFilter { $Seconds -eq 10 } -Times 2 -Exactly
        }

        It 'SQL never waking fails step 1 before any sign-in or reset' {
            1..12 | ForEach-Object { $global:ResetFake.ReadyCodes.Enqueue(503) }
            $run = Invoke-Reset
            $run.Code | Should -Be 1
            @($global:ResetFake.Calls | Where-Object { $_.Method -eq 'POST' }) | Should -BeNullOrEmpty
            $run.Text | Should -Match '/health/ready -> 503 after 2 min'
            $global:ResetFake.Scripts | Should -BeNullOrEmpty
        }
    }

    Describe 'Fallback: the reset route answers 404 (story 18 not deployed)' {
        BeforeEach { $global:ResetFake.ResetStatus = 404 }

        It 'marks the old process, restarts, polls until the new process serves, then runs steps 2 to 6' {
            $global:ResetFake.Tier = 'running'
            'engine', 'engine', 'running', 'running' | ForEach-Object { $global:ResetFake.AfterRestart.Enqueue($_) }
            $run = Invoke-Reset
            $run.Code | Should -Be 0
            $log = @($global:ResetFake.Log | Where-Object { $_ -like 'script *' -or $_ -like 'POST /api/steering/*' })
            $log | Should -Be @(
                'POST /api/steering/runtime-state/reset'
                'POST /api/steering/pause-tier'
                'script Reset-DemoState.ps1 -Restart'
                'script Reset-DemoState.ps1'
                'script Clear-DemoContent.ps1'
                'script Seed-DemoContent.ps1'
                'script Seed-DemoNews.ps1'
                'script Test-DemoReady.ps1'
            )
            (($global:ResetFake.Calls | Where-Object { $_.Method -eq 'POST' -and $_.Path -eq '/api/steering/pause-tier' }).Body | ConvertFrom-Json).tier | Should -Be 'engine'
            # Four polls (engine, engine, running, running): three waits between them, never a fixed 8 minutes.
            Should -Invoke Start-Sleep -ParameterFilter { $Seconds -eq 20 } -Times 3 -Exactly
            $run.Text | Should -Match 'restart fallback: the new process is serving after ~1 min'
        }

        It 'an old process already off running is not marked again' {
            $global:ResetFake.Tier = 'freeze'
            'running', 'running' | ForEach-Object { $global:ResetFake.AfterRestart.Enqueue($_) }
            (Invoke-Reset).Code | Should -Be 0
            @($global:ResetFake.Calls | Where-Object { $_.Method -eq 'POST' -and $_.Path -eq '/api/steering/pause-tier' }) | Should -BeNullOrEmpty
        }

        It 'one running read is not enough: a flapping handover needs two in a row' {
            'running', 'engine', 'running', 'running' | ForEach-Object { $global:ResetFake.AfterRestart.Enqueue($_) }
            (Invoke-Reset).Code | Should -Be 0
            @($global:ResetFake.Calls | Where-Object { $_.Method -eq 'GET' -and $_.Path -eq '/api/steering/pause-tier' }).Count | Should -Be 5   # 1 before + 4 polls
        }

        It 'Reset-DemoState -Restart exiting <Code> (not 3) fails step 1' -ForEach @(@{ Code = 1 }, @{ Code = 0 }) {
            $global:ResetFake.Codes['Reset-DemoState.ps1 -Restart'] = $Code
            $run = Invoke-Reset
            $run.Code | Should -Be 1
            Get-ScriptNames | Should -Be @('Reset-DemoState.ps1 -Restart')
            $run.Text | Should -Match "Reset-DemoState.ps1 -Restart exited $Code \(expected 3"
        }

        It 'the new process never answering within -RestartTimeoutMinutes fails step 1' {
            $run = Invoke-Reset -Extra @{ RestartTimeoutMinutes = 2; PollSeconds = 60 }
            $run.Code | Should -Be 1
            # Elapsed-time budget: polls at 0 and 60 s, sleeps of 60 s, and the deadline at 120 s.
            Should -Invoke Start-Sleep -ParameterFilter { $Seconds -eq 60 } -Times 2 -Exactly
            $run.Text | Should -Match 'waited ~2 min'
            $run.Text | Should -Match 'did not answer within 2 min'
            Get-ScriptNames | Should -Be @('Reset-DemoState.ps1 -Restart')
        }

        It 'slow answers count against the budget: success is reported with the real elapsed time' {
            $global:ResetFake.Delay = 10
            'running', 'running' | ForEach-Object { $global:ResetFake.AfterRestart.Enqueue($_) }
            $run = Invoke-Reset
            $run.Code | Should -Be 0
            # health 10 s + tier 10 s, sleep 20 s, health 10 s + tier 10 s = 60 s.
            $run.Text | Should -Match 'the new process is serving after ~1 min'
            Should -Invoke Start-Sleep -ParameterFilter { $Seconds -eq 20 } -Times 1 -Exactly
        }

        It 'very slow answers never stretch the wait past -RestartTimeoutMinutes: each timeout and sleep is capped to what is left' {
            $global:ResetFake.Delay = 25
            $run = Invoke-Reset -Extra @{ RestartTimeoutMinutes = 2; PollSeconds = 20 }
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'did not answer within 2 min \(waited ~2 min'
            $polls = @($global:ResetFake.Calls | Where-Object { $_.AfterRestart -and $_.Method -eq 'GET' -and $_.Path -in '/health', '/api/steering/pause-tier' })
            $polls.Count | Should -BeGreaterThan 1
            $begin = $polls[0].At
            foreach ($call in $polls) {
                $call.TimeoutSec | Should -BeLessOrEqual 30
                ($call.At - $begin + $call.TimeoutSec) | Should -BeLessOrEqual 121
            }
            ($global:ResetFake.Clock - $begin) | Should -BeLessOrEqual 121
            ($global:ResetFake.Clock - $begin) | Should -BeGreaterOrEqual 120
            Get-ScriptNames | Should -Be @('Reset-DemoState.ps1 -Restart')
        }

        It 'a refused marker fails step 1 before any restart' {
            $global:ResetFake.Tier = 'running'
            $global:ResetFake.MarkStatus = 403
            $run = Invoke-Reset
            $run.Code | Should -Be 1
            $global:ResetFake.Scripts | Should -BeNullOrEmpty
            $run.Text | Should -Match 'marking the old process \(pause tier engine\) -> 403'
        }
    }

    Describe '-WhatIf' {
        It 'writes nothing (only the sign-in, the scheduled list and the sign-out), runs each script''s own preview, does not run the pre-flight, and exits 0' {
            $run = Invoke-Reset -Extra @{ WhatIf = $true }
            $run.Code | Should -Be 0
            @($global:ResetFake.Log | Where-Object { $_ -notlike 'script *' }) | Should -Be @('GET /health', 'GET /health/ready', 'GET /api/exercise-context', 'POST /api/auth/staff/login', 'GET /api/content-items', 'POST /api/auth/logout')
            ($global:ResetFake.Calls | Where-Object Path -eq '/api/content-items').Query | Should -Be '?status=scheduled&limit=200'
            Get-ScriptNames | Should -Be @('Reset-DemoState.ps1', 'Clear-DemoContent.ps1', 'Seed-DemoContent.ps1', 'Seed-DemoNews.ps1')
            $byName = @{}; foreach ($s in $global:ResetFake.Scripts) { $byName[$s.Name] = $s.Arguments }
            $byName['Seed-DemoNews.ps1']['WhatIf'] | Should -BeTrue
            $byName['Seed-DemoNews.ps1']['NoTranscript'] | Should -BeTrue
            $run.Text | Should -Match '6\. Pre-flight: Test-DemoReady\.ps1 .*\(not run with -WhatIf\)'
            $byName['Reset-DemoState.ps1']['CheckOnly'] | Should -BeTrue
            $byName['Reset-DemoState.ps1'].ContainsKey('Restart') | Should -BeFalse
            $byName['Reset-DemoState.ps1'].ContainsKey('AutoConfirmResponses') | Should -BeFalse
            $byName['Clear-DemoContent.ps1']['WhatIf'] | Should -BeTrue
            $byName['Seed-DemoContent.ps1']['WhatIf'] | Should -BeTrue
            $byName['Seed-DemoContent.ps1']['RunSheet'] | Should -Be 'exceptMsel'
            $run.Text | Should -Match 'Plan:'
            $run.Text | Should -Match 'WhatIf: would POST /api/steering/runtime-state/reset'
            $run.Text | Should -Match '\[Seed-DemoContent.ps1 says hello\]'
            $run.Text | Should -Match 'WHATIF DONE'
        }

        It 'a failed preview is reported, the other previews still run, and it exits 1' {
            $global:ResetFake.Throws['Clear-DemoContent.ps1'] = 'az login needed'
            $run = Invoke-Reset -Extra @{ WhatIf = $true }
            $run.Code | Should -Be 1
            Get-ScriptNames | Should -Be @('Reset-DemoState.ps1', 'Clear-DemoContent.ps1', 'Seed-DemoContent.ps1', 'Seed-DemoNews.ps1')
            $run.Text | Should -Match 'WHATIF — 1 preview\(s\) failed: 3\. Clear old content'
        }
    }

    Describe 'The exercise''s set-up (#945)' {
        BeforeAll {
            function Set-FakeChannels([string[]] $On) { foreach ($channel in $global:ResetFake.Settings['channels']) { $channel['enabled'] = $channel['id'] -in $On } }
            function Get-FakeChannels { @($global:ResetFake.Settings['channels'] | Where-Object { $_['enabled'] } | ForEach-Object { $_['id'] }) }
            function Get-Writes { @($global:ResetFake.Calls | Where-Object { $_.Method -ne 'GET' -and $_.Path -notlike '/api/auth/*' } | ForEach-Object { "$($_.Method) $($_.Path)" }) }
            function Get-FakePersona([string] $Handle) { $global:ResetFake.Personas | Where-Object { $_['handle'] -eq $Handle } }
            function Add-Scheduled([string] $Channel, [string] $Kind, [string] $Headline) {
                $item = [ordered]@{ id = [guid]::NewGuid().ToString(); channelId = $Channel; kind = $Kind; headline = $Headline; status = 'scheduled'; scheduledScenarioTime = '2027-01-12T19:30:00+00:00' }
                $global:ResetFake.Scheduled.Add($item)
                return $item.id
            }
        }

        It 'a clean exercise: every line passes, nothing in the set-up is written, and no planner signs in' {
            $run = Invoke-Reset
            $run.Code | Should -Be 0
            Get-Writes | Should -Be @('POST /api/steering/runtime-state/reset', 'PUT /api/staff/noise')
            @($global:ResetFake.Calls | Where-Object { $_.Path -eq '/api/auth/staff/login' } | ForEach-Object { ($_.Body | ConvertFrom-Json).username } | Select-Object -Unique) | Should -Be 'controller1'
            $run.Text | Should -Match '\[PASS\] 1c\. Customer personas noted — 2 made by staff: @SampleAgency, @SampleOutlet'
            $run.Text | Should -Match '\[PASS\] 1d\. Scheduled items unscheduled — none left scheduled on any channel'
            $run.Text | Should -Match '\[PASS\] 1e\. Channels set — already exactly social, news, weather, portal; nothing written'
            $run.Text | Should -Match '\[PASS\] 5b\. Customer personas unchanged — all 2 unchanged'
        }

        It 'channels <On> become exactly social, news, weather, portal, as the planner, and every other setting is kept' -ForEach @(
            @{ On = @('social', 'news', 'weather') }
            @{ On = @('social') }
            @{ On = @('social', 'portal', 'news', 'press', 'weather') }
            @{ On = @('social', 'news', 'press') }
            @{ On = @() }
        ) {
            Set-FakeChannels $On
            $before = $global:ResetFake.Settings | ConvertTo-Json -Depth 8 | ConvertFrom-Json -AsHashtable -DateKind String
            $run = Invoke-Reset
            $run.Code | Should -Be 0
            Get-FakeChannels | Should -Be @('social', 'portal', 'news', 'weather')
            $puts = @($global:ResetFake.Calls | Where-Object { $_.Method -eq 'PUT' -and $_.Path -eq '/api/staff/exercise-settings' })
            $puts.Count | Should -Be 1
            $puts[0].Headers['Authorization'] | Should -BeExactly "Bearer $($global:ResetFake.PlannerToken)"
            $sent = $puts[0].Body | ConvertFrom-Json -AsHashtable -DateKind String
            $sent.ContainsKey('exerciseId') | Should -BeFalse
            $sent.ContainsKey('channels') | Should -BeFalse
            foreach ($name in $before.Keys | Where-Object { $_ -notin 'exerciseId', 'channels' }) {
                $sent.ContainsKey($name) | Should -BeTrue -Because "the PUT is a full replace: leaving out $name would clear it"
                ($sent[$name] | ConvertTo-Json) | Should -BeExactly ($before[$name] | ConvertTo-Json) -Because $name
            }
            $sent['scheduledStartAt'] | Should -BeExactly '2027-01-12T18:00:00.0000000+00:00'
            @($sent['enabledChannels']) | Should -Be @('social', 'news', 'weather', 'portal')
            $run.Text | Should -Match '\[PASS\] 1e\. Channels set — social, news, weather, portal \(was '
            $run.Text | Should -Match 'set by planner1; every other setting unchanged'
            # Both sessions are closed.
            @($global:ResetFake.Calls | Where-Object { $_.Path -eq '/api/auth/logout' -and $_.Headers['Authorization'] -ceq "Bearer $($global:ResetFake.PlannerToken)" }).Count | Should -Be 1
        }

        It '-SkipNews leaves News as it is (on: <NewsOn>) and still puts the others right, Portal on and Press off' -ForEach @(@{ NewsOn = $true }, @{ NewsOn = $false }) {
            Set-FakeChannels @('social', 'press'; if ($NewsOn) { 'news' })
            (Invoke-Reset -Extra @{ SkipNews = $true }).Code | Should -Be 0
            Get-FakeChannels | Should -Be @('social', 'portal'; if ($NewsOn) { 'news' }; 'weather')
        }

        It 'a reset that passes ends with the NEXT line: seed Portal''s starter stories again (check 17 warns until then)' {
            $run = Invoke-Reset
            $run.Code | Should -Be 0
            $run.Text | Should -Match '(?s)DEMO RESET DONE.*NEXT: Portal is on, and step 3 archived its starter stories with the rest of the news'
            $run.Text | Should -Match 'a controller or planner opens Portal set-up and chooses Add starter stories.*Then run Test-DemoReady\.ps1 again, with this run''s -ApiHost.*check 17 warns until they are added'
            $run.LogText | Should -Match 'NEXT: Portal is on'
        }

        It 'a reset that passes ends with the sample storm''s NEXT line too, with or without -SkipNews (step 3 frees the storm either way)' {
            foreach ($extra in @{}, @{ SkipNews = $true }) {
                $run = Invoke-Reset -Extra $extra
                $run.Code | Should -Be 0
                $run.Text | Should -Match '(?s)NEXT: Portal is on.*NEXT: the weather sample storm, if this demo shows it\. Step 1 unscheduled any loaded storm and step 3 archived and freed it, so load it after this reset'
                $run.Text | Should -Match 'so load it after this reset, for THIS exercise: pwsh scripts/uat/Add-SampleStorm\.ps1 -ApiHost api\.fake\.test -StaffUsername controller1 -WarningInMinutes N \(add -WhatIf first: it shows each time\)\. -WarningInMinutes N puts the warning N minutes from the load \(with N of 60 or less the forecast and the watch are overdue and go out at once, and the watch raises its advisory alert\)\.'
                $run.Text | Should -Match 'Then run Test-DemoReady\.ps1 again, with this run''s -ApiHost: check 18 lists when the watch and the warning publish \(it warns until the storm is loaded\), and checks 14 and 15 let the storm''s own items, alerts and post through\.'
                $run.Text | Should -Not -Match '-Production|check 14 fails|storm''''s' -Because 'UAT needs no production arguments, the storm''s alert is exempt, and the text is not double-quoted'
            }
        }

        It 'the loader command in the NEXT line: UAT gets its host only; a production host gets -Production and its app (the production wrapper runs this reset)' {
            Get-SampleStormCommand -ApiHost 'app-pulse-api-uat-dynamis.azurewebsites.net' -StaffUsername 'controller1' -ExerciseId '' -Subscription 'uat-sub' -ResourceGroup 'rg-uat' -WebAppName 'app-uat' |
                Should -BeExactly 'pwsh scripts/uat/Add-SampleStorm.ps1 -ApiHost app-pulse-api-uat-dynamis.azurewebsites.net -StaffUsername controller1 -WarningInMinutes N'
            Get-SampleStormCommand -ApiHost 'app-pulse-api-prod-dynamis.azurewebsites.net' -StaffUsername 'controller1' -ExerciseId '6f1d2c3b-0a9e-4d8c-b7a6-5e4f3d2c1b0a' -Subscription 'prod-sub' -ResourceGroup 'rg-pulse-prod-centralus' -WebAppName 'app-pulse-api-prod-dynamis' |
                Should -BeExactly 'pwsh scripts/uat/Add-SampleStorm.ps1 -ApiHost app-pulse-api-prod-dynamis.azurewebsites.net -StaffUsername controller1 -Production -ExerciseId 6f1d2c3b-0a9e-4d8c-b7a6-5e4f3d2c1b0a -Subscription prod-sub -ResourceGroup rg-pulse-prod-centralus -WebAppName app-pulse-api-prod-dynamis -WarningInMinutes N'
            Get-SampleStormCommand -ApiHost 'app-pulse-api-prod-dynamis.azurewebsites.net' -StaffUsername 'controller1' -ExerciseId '' -Subscription 'prod-sub' |
                Should -BeExactly 'pwsh scripts/uat/Add-SampleStorm.ps1 -ApiHost app-pulse-api-prod-dynamis.azurewebsites.net -StaffUsername controller1 -Production -ExerciseId <the demo exercise id> -Subscription prod-sub -WarningInMinutes N'
        }

        It '-SkipNews: the NEXT line says the news and the starter stories were kept, scheduled ones are drafts now, and how to get a fresh set' {
            $run = Invoke-Reset -Extra @{ SkipNews = $true }
            $run.Code | Should -Be 0
            $run.Text | Should -Match 'NEXT: Portal is on\. -SkipNews left the news as it was, Portal''s starter stories included, except that step 1 put any scheduled one back to draft'
            $run.Text | Should -Match 'Portal shows them only while News is on; check 17 above reports them then\. For a fresh set, run the reset without -SkipNews'
            $run.Text | Should -Not -Match 'step 3 archived its starter stories'
        }

        It 'no NEXT line when the run stops, or under -WhatIf (nothing was archived)' {
            $run = Invoke-Reset -Extra @{ WhatIf = $true }
            $run.Code | Should -Be 0
            $run.Text | Should -Match 'WHATIF DONE'
            $run.Text | Should -Not -Match 'NEXT: Portal'
            $run.Text | Should -Not -Match 'NEXT: the weather sample storm'
            $global:ResetFake.Codes['Seed-DemoNews.ps1'] = 1
            $run = Invoke-Reset
            $run.Code | Should -Be 1
            $run.Text | Should -Not -Match 'NEXT: Portal'
            $run.Text | Should -Not -Match 'NEXT: the weather sample storm'
        }

        It 'a planner who <What> stops the run at 1e, before anything is cleared, and says what to do' -ForEach @(
            @{ What = 'cannot sign in'; Login = 403; Put = 200; Expected = 'only a planner can change them\. Planner sign-in: .*not assigned.*Or set the channels in Exercise Settings' }
            @{ What = 'is not a planner here'; Login = 200; Put = 403; Expected = 'PUT /api/staff/exercise-settings as planner1 -> 403.*The channels are still social' }
        ) {
            Set-FakeChannels @('social')
            $global:ResetFake.PlannerLogin = $Login
            $global:ResetFake.SettingsPut = $Put
            $run = Invoke-Reset
            $run.Code | Should -Be 1
            $run.Text | Should -Match "\[FAIL\] 1e\. Channels set — .*$Expected"
            $run.Text | Should -Match 'STOPPED at step 1e\. Channels set\. Not run: 2\. Engine re-seed'
            $global:ResetFake.Scripts | Should -BeNullOrEmpty
            $run.Text | Should -Match 'Pause tier after the failure: engine'
        }

        It 'another setting changing with the channels fails 1e and names it' {
            Set-FakeChannels @('social')
            $global:ResetFake.LosesOnPut = 'brandPrimary'
            $run = Invoke-Reset
            $run.Code | Should -Be 1
            $run.Text | Should -Match '\[FAIL\] 1e\. Channels set — .*these settings changed with them: brandPrimary'
        }

        It 'the planner''s secret is never the controller''s: without PULSE_PLANNER_SECRET it is read through az' {
            Set-FakeChannels @('social')
            $env:PULSE_PLANNER_SECRET = $null
            try { $run = Invoke-Reset } finally { $env:PULSE_PLANNER_SECRET = $script:PlannerSecret }
            $run.Code | Should -Be 1
            Should -Invoke Invoke-Az -Times 1
            $run.Text | Should -Match 'Set PULSE_PLANNER_SECRET instead'
            @($global:ResetFake.Calls | Where-Object { $_.Path -eq '/api/auth/staff/login' -and ($_.Body | ConvertFrom-Json).username -eq 'planner1' }) | Should -BeNullOrEmpty
        }

        It 'unschedules every scheduled item on every channel and names each, before the clock restarts' {
            $ids = @(
                Add-Scheduled 'news' 'article' 'Bridge reopens'
                Add-Scheduled 'weather' 'weather.product' 'Flood warning'
                Add-Scheduled 'press' 'press.release' 'Sample release'
                Add-Scheduled 'portal' 'notice' 'Sample notice'
            )
            $run = Invoke-Reset
            $run.Code | Should -Be 0
            $global:ResetFake.Scheduled | Should -BeNullOrEmpty
            @($global:ResetFake.Drafts) | Should -Be $ids
            $run.Text | Should -Match "Unscheduled \(now a draft\): weather weather\.product 'Flood warning' for 2027-01-12 19:30 UTC \(scenario time\)"
            $run.Text | Should -Match 'Scheduled items, before the clock restarts: 4 item\(s\) put back to draft; none left scheduled'
            # Before the runtime reset: it restarts the clock, and an item due by then would publish itself.
            $log = $global:ResetFake.Log
            $log.LastIndexOf("POST /api/content-items/$($ids[3])/unschedule") | Should -BeLessThan $log.IndexOf('POST /api/steering/runtime-state/reset')
            ($global:ResetFake.Calls | Where-Object Path -eq '/api/content-items' | Select-Object -First 1).Query | Should -Be '?status=scheduled&limit=200'
        }

        It 'reads the list again until it is empty: 250 items, past the server''s 200' {
            1..250 | ForEach-Object { Add-Scheduled 'news' 'article' "Story $_" } | Out-Null
            $run = Invoke-Reset
            $run.Code | Should -Be 0
            $global:ResetFake.Drafts.Count | Should -Be 250
        }

        It 'an item scheduled while the reset runs is caught by the second look (1d)' {
            Mock Invoke-WebRequest {
                if (([Uri] [string] $Uri).AbsolutePath -eq '/api/personas' -and -not $global:ResetFake.Drafts.Count) { Add-Scheduled 'news' 'article' 'Late one' | Out-Null }
                Invoke-FakeWeb -Uri $Uri -Method $Method -Headers $Headers -Body $Body -TimeoutSec $TimeoutSec
            }
            $run = Invoke-Reset
            $run.Code | Should -Be 0
            $run.Text | Should -Match '1d\. Scheduled items unscheduled — 1 item\(s\) put back to draft'
        }

        It 'an item that cannot be unscheduled stops the run before the reset and is named' {
            $id = Add-Scheduled 'press' 'press.release' 'Sample release'
            $global:ResetFake.Unschedule[$id] = 409
            $run = Invoke-Reset
            $run.Code | Should -Be 1
            $run.Text | Should -Match "\[FAIL\] 1\. Runtime reset — before the reset: 1 item\(s\) are still scheduled: press press\.release 'Sample release' for 2027-01-12 19:30 UTC \(scenario time\) \(unschedule -> 409\)"
            $global:ResetFake.Log | Should -Not -Contain 'POST /api/steering/runtime-state/reset'
            $global:ResetFake.Scripts | Should -BeNullOrEmpty
        }

        It 'a customer persona <What> during the run fails 5b, names it, and the pre-flight does not run' -ForEach @(
            @{ What = 'archived'; Do = { $global:ResetFake.Personas[1]['archived'] = $true }; Expected = "@SampleOutlet changed: archived 'False' -> 'True'" }
            @{ What = 'overwritten'; Do = { $global:ResetFake.Personas[1]['displayName'] = 'Seeded name'; $global:ResetFake.Personas[1]['bio'] = 'x' }; Expected = "@SampleOutlet changed: displayName 'Name of SampleOutlet' -> 'Seeded name', bio 'A bio' -> 'x'" }
            @{ What = 'that lost its picture'; Do = { $global:ResetFake.Personas[1]['avatarUrl'] = $null }; Expected = "@SampleOutlet changed: avatarUrl 'https://media.fake.test/a.png' -> ''" }
            @{ What = 'given another picture'; Do = { $global:ResetFake.Personas[1]['avatarUrl'] = 'https://media.fake.test/b.png?sig=one' }; Expected = "avatarUrl 'https://media.fake.test/a.png' -> 'https://media.fake.test/b.png'" }
            @{ What = 'unbound from its account'; Do = { $global:ResetFake.Roster[0]['persona'] = $null }; Expected = "@SampleAgency changed: bound accounts 'account-1' -> ''" }
            @{ What = 'removed'; Do = { $global:ResetFake.Personas = @($global:ResetFake.Personas[0], $global:ResetFake.Personas[2]) }; Expected = '@SampleOutlet is gone' }
        ) {
            $global:ResetFake.Roster = @([ordered]@{ id = 'account-1'; name = 'A'; persona = [ordered]@{ id = $global:ResetFake.Personas[0]['id']; handle = 'SampleAgency' } })
            $global:ResetFake.OnScript['Seed-DemoContent.ps1'] = $Do
            $run = Invoke-Reset
            $run.Code | Should -Be 1
            $run.Text | Should -Match "\[FAIL\] 5b\. Customer personas unchanged — .*$([regex]::Escape($Expected))"
            $run.Text | Should -Match 'STOPPED at step 5b\. Customer personas unchanged\. Not run: 6\. Pre-flight'
            Get-ScriptNames | Should -Not -Contain 'Test-DemoReady.ps1'
        }

        It 'a failed step that left the personas alone only asks for the cause to be fixed' {
            $global:ResetFake.Codes['Seed-DemoContent.ps1'] = 1
            $run = Invoke-Reset
            $run.Text | Should -Match '\[PASS\] 5b\. '
            $run.Text | Should -Match 'STOPPED at step 4\..*Fix the cause and run again'
            $run.Text | Should -Not -Match 'FIRST check'
        }

        It 'a customer persona on a handle the seeds write (@<Taken>) stops the run at 1c, before any seed (PR #1042 review)' -ForEach @(@{ Taken = 'MetroDesk9' }, @{ Taken = 'newsline7' }) {
            $global:ResetFake.Personas[1]['handle'] = $Taken
            $run = Invoke-Reset
            $run.Code | Should -Be 1
            $run.Text | Should -Match "\[FAIL\] 1c\. Customer personas noted — staff made @$Taken, but the demo pack seeds a persona with the same handle"
            $global:ResetFake.Scripts | Should -BeNullOrEmpty
        }

        It 'saves the personas'' values beside the transcript, without an image signature' {
            $run = Invoke-Reset
            $file = @(Get-ChildItem -LiteralPath $run.LogFile.DirectoryName -Filter 'personas-before-*.json')
            $file.Count | Should -Be 1
            $text = Get-Content -LiteralPath $file[0].FullName -Raw
            $text | Should -Match 'Name of SampleOutlet'
            $text | Should -Not -Match 'sig=|tbrandt41'
        }

        It 'a step that changes a persona and then fails is still reported, so the next run cannot hide it' {
            $global:ResetFake.OnScript['Seed-DemoContent.ps1'] = { $global:ResetFake.Personas[1]['bio'] = 'x' }
            $global:ResetFake.Codes['Seed-DemoContent.ps1'] = 1
            $run = Invoke-Reset
            $run.Code | Should -Be 1
            $run.Text | Should -Match "\[FAIL\] 5b\. Customer personas unchanged — .*bio 'A bio' -> 'x'.*BEFORE you run the reset again"
            $run.Text | Should -Match 'STOPPED at step 4\..*FIRST check the customer personas against .*personas-before-.*Then fix the cause'
        }

        It 'a picture address signed afresh, and a change to a seeded persona, are not a loss' {
            $global:ResetFake.OnScript['Seed-DemoContent.ps1'] = { $global:ResetFake.Personas[0]['avatarUrl'] = 'https://media.fake.test/a.png?sig=two'; $global:ResetFake.Personas[2]['bio'] = 'Seeded again' }
            (Invoke-Reset).Code | Should -Be 0
        }

        It 'personas that cannot be read stop the run at 1c: a reset never runs without its comparison' {
            Mock Invoke-WebRequest { if (([Uri] [string] $Uri).AbsolutePath -eq '/api/personas') { return [pscustomobject]@{ StatusCode = 500; Content = ''; Headers = @{} } }; Invoke-FakeWeb -Uri $Uri -Method $Method -Headers $Headers -Body $Body -TimeoutSec $TimeoutSec }
            $run = Invoke-Reset
            $run.Code | Should -Be 1
            $run.Text | Should -Match '\[FAIL\] 1c\. Customer personas noted — GET /api/personas -> 500'
            $global:ResetFake.Scripts | Should -BeNullOrEmpty
        }

        It 'an exercise with no customer persona still resets' {
            $global:ResetFake.Personas = @($global:ResetFake.Personas[2])
            $run = Invoke-Reset
            $run.Code | Should -Be 0
            $run.Text | Should -Match '5b\. Customer personas unchanged — there were none to protect'
        }

        It 'a second run in a row passes and writes nothing more to the set-up' {
            Set-FakeChannels @('social', 'press')
            Add-Scheduled 'news' 'article' 'Bridge reopens' | Out-Null
            (Invoke-Reset).Code | Should -Be 0
            $first = Get-Writes
            $settings = $global:ResetFake.Settings | ConvertTo-Json -Depth 8
            $personas = $global:ResetFake.Personas | ConvertTo-Json -Depth 8
            $global:ResetFake.Calls.Clear()
            (Invoke-Reset).Code | Should -Be 0
            $first | Should -Contain 'PUT /api/staff/exercise-settings'
            Get-Writes | Should -Be @('POST /api/steering/runtime-state/reset', 'PUT /api/staff/noise')
            ($global:ResetFake.Settings | ConvertTo-Json -Depth 8) | Should -BeExactly $settings
            ($global:ResetFake.Personas | ConvertTo-Json -Depth 8) | Should -BeExactly $personas
        }

        It 'every sign-in, the planner''s too, is for the host''s exercise, and no request names another' {
            Set-FakeChannels @('social')
            Add-Scheduled 'news' 'article' 'Bridge reopens' | Out-Null
            Invoke-Reset | Out-Null
            $logins = @($global:ResetFake.Calls | Where-Object Path -eq '/api/auth/staff/login')
            @($logins | ForEach-Object { ($_.Body | ConvertFrom-Json).exerciseId } | Select-Object -Unique) | Should -Be $global:ResetFake.ExerciseId
            @($global:ResetFake.Calls | Where-Object { $_.Path -ne '/api/auth/staff/login' -and "$($_.Query) $($_.Body)" -match 'exerciseId' }) | Should -BeNullOrEmpty
        }

        It '-ExerciseId <Value>, when the host is bound to another exercise, is refused before any write or sign-in' -ForEach @(@{ Value = '11111111-2222-4333-8444-555555555555' }, @{ Value = 'the second one' }) {
            $run = Invoke-Reset -Extra @{ ExerciseId = $Value }
            $run.Code | Should -Be 1
            @($global:ResetFake.Calls | Where-Object Method -ne 'GET') | Should -BeNullOrEmpty
            $global:ResetFake.Scripts | Should -BeNullOrEmpty
            $run.Text | Should -Match "\[FAIL\] 1\. Runtime reset — -ExerciseId is $Value, but https://api\.fake\.test is bound to exercise $($global:ResetFake.ExerciseId)\. Nothing was changed"
        }

        It '-WhatIf with -ExerciseId checks it with one anonymous GET first: <Case>' -ForEach @(@{ Case = 'the wrong exercise stops it before any sign-in or preview'; Right = $false }, @{ Case = 'the right one goes on to the read-only listing'; Right = $true }) {
            $run = Invoke-Reset -Extra @{ WhatIf = $true; ExerciseId = $(if ($Right) { $global:ResetFake.ExerciseId } else { '11111111-2222-4333-8444-555555555555' }) }
            $expected = if ($Right) { @('GET /health', 'GET /health/ready', 'GET /api/exercise-context', 'GET /api/exercise-context', 'POST /api/auth/staff/login', 'GET /api/content-items', 'POST /api/auth/logout') } else { @('GET /health', 'GET /health/ready', 'GET /api/exercise-context') }
            @($global:ResetFake.Log | Where-Object { $_ -notlike 'script *' }) | Should -Be $expected
            $global:ResetFake.Calls[2].Headers.ContainsKey('Authorization') | Should -BeFalse -Because 'the -ExerciseId check is anonymous'
            $run.Code | Should -Be $(if ($Right) { 0 } else { 1 })
            @($global:ResetFake.Scripts).Count | Should -Be $(if ($Right) { 4 } else { 0 })
        }

        It 'a refused planner sign-in names the planner''s own settings' {
            Set-FakeChannels @('social')
            $global:ResetFake.PlannerLogin = 401
            (Invoke-Reset).Text | Should -Match 'Check -PlannerUsername and PULSE_PLANNER_SECRET'
        }

        It 'with auto-confirm on (the default) the pre-flight gets -AutoConfirmApplied; not under -WhatIf' {
            Invoke-Reset | Out-Null
            ($global:ResetFake.Scripts | Where-Object Name -eq 'Reset-DemoState.ps1').Arguments['AutoConfirmResponses'] | Should -BeTrue
            ($global:ResetFake.Scripts | Where-Object Name -eq 'Test-DemoReady.ps1').Arguments['AutoConfirmApplied'] | Should -BeTrue
            $plan = @(Get-DemoResetPlan -ApiHost 'api.fake.test' -AutoConfirmResponses -WhatIf)
            ($plan | Where-Object Number -eq 6).Arguments.ContainsKey('AutoConfirmApplied') | Should -BeFalse
        }

        It 'step 6 is never reached when step 2 fails, so -AutoConfirmApplied never stands for a failed auto-confirm' {
            $global:ResetFake.Codes['Reset-DemoState.ps1'] = 1
            $run = Invoke-Reset
            $run.Code | Should -Be 1
            @($global:ResetFake.Scripts | Where-Object Name -eq 'Test-DemoReady.ps1') | Should -BeNullOrEmpty
        }

        It '-AutoConfirmResponses:$false turns auto-confirm off; the script''s own default is on' {
            Invoke-Reset -Extra @{ AutoConfirmResponses = $false } | Out-Null
            ($global:ResetFake.Scripts | Where-Object Name -eq 'Reset-DemoState.ps1').Arguments.ContainsKey('AutoConfirmResponses') | Should -BeFalse
            ($global:ResetFake.Scripts | Where-Object Name -eq 'Test-DemoReady.ps1').Arguments.ContainsKey('AutoConfirmApplied') | Should -BeFalse
            $ast = [System.Management.Automation.Language.Parser]::ParseFile($script:ScriptFile, [ref] $null, [ref] $null)
            ($ast.ParamBlock.Parameters | Where-Object { $_.Name.VariablePath.UserPath -eq 'AutoConfirmResponses' }).DefaultValue.Extent.Text | Should -Be '$true'
        }

        It '-WhatIf describes the set-up and writes nothing' {
            $run = Invoke-Reset -Extra @{ WhatIf = $true }
            Get-Writes | Should -BeNullOrEmpty
            $run.Text | Should -Match 'WhatIf: would unschedule every content item still scheduled'
            $run.Text | Should -Match '\[PASS\] 1\. Scheduled items \(preview\) — none scheduled on any channel: step 1 would unschedule nothing'
            $run.Text | Should -Match 'WhatIf: would then set the channels to exactly Social, News, Weather and Portal, as planner1'
        }

        It '-WhatIf lists a leftover in each channel, with channel, kind, headline and scheduled scenario time, and changes nothing' {
            # The content channels' real kinds; Portal has no items of its own (its setup's filler articles are news).
            $ids = @(
                Add-Scheduled 'news' 'article' 'Bridge reopens'
                Add-Scheduled 'weather' 'weather_product' 'Flood warning'
                Add-Scheduled 'press' 'release' 'Sample release'
                Add-Scheduled 'news' 'article' 'Library extends weekend hours'
            )
            $run = Invoke-Reset -Extra @{ WhatIf = $true }
            $run.Code | Should -Be 0
            @($global:ResetFake.Scheduled | ForEach-Object { $_.id }) | Should -Be $ids -Because '-WhatIf changes nothing'
            $global:ResetFake.Drafts | Should -BeNullOrEmpty
            Get-Writes | Should -BeNullOrEmpty
            @($global:ResetFake.Calls | Where-Object { $_.Path -like '*/unschedule' }) | Should -BeNullOrEmpty
            foreach ($line in "news article 'Bridge reopens'", "weather weather_product 'Flood warning'", "press release 'Sample release'", "news article 'Library extends weekend hours'") {
                $run.Text | Should -Match "WhatIf: would unschedule \(back to draft\): $line for 2027-01-12 19:30 UTC \(scenario time\)"
            }
            $run.Text | Should -Match '\[PASS\] 1\. Scheduled items \(preview\) — 4 scheduled: step 1 would put each back to draft'
            $run.Text | Should -Match 'WHATIF DONE'
            $run.LogText | Should -Match "would unschedule \(back to draft\): weather weather_product 'Flood warning'" -Because 'the transcript keeps the list'
        }

        It '-WhatIf whose list request gets no answer: a failed preview, the other previews still run, it signs out, exit 1' {
            $global:ResetFake.ListThrows = $true
            $run = Invoke-Reset -Extra @{ WhatIf = $true }
            $run.Code | Should -Be 1
            Get-ScriptNames | Should -Be @('Reset-DemoState.ps1', 'Clear-DemoContent.ps1', 'Seed-DemoContent.ps1', 'Seed-DemoNews.ps1')
            Get-Writes | Should -BeNullOrEmpty
            $global:ResetFake.Log | Should -Contain 'POST /api/auth/logout'
            $run.Text | Should -Match '\[FAIL\] 1\. Scheduled items \(preview\) — the scheduled items could not be listed: No answer from the API to GET /api/content-items'
            $run.Text | Should -Match 'WHATIF — 1 preview\(s\) failed: 1\. Scheduled items \(preview\)'
        }

        It '-WhatIf waits for serverless SQL to wake, and if it does not, fails the listing without signing in; the other previews still run' {
            1..12 | ForEach-Object { $global:ResetFake.ReadyCodes.Enqueue(503) }
            $run = Invoke-Reset -Extra @{ WhatIf = $true }
            $run.Code | Should -Be 1
            @($global:ResetFake.Calls | Where-Object Path -eq '/health/ready').Count | Should -Be 12
            @($global:ResetFake.Calls | Where-Object Path -eq '/api/auth/staff/login') | Should -BeNullOrEmpty
            Get-ScriptNames | Should -Be @('Reset-DemoState.ps1', 'Clear-DemoContent.ps1', 'Seed-DemoContent.ps1', 'Seed-DemoNews.ps1')
            $run.Text | Should -Match '/health/ready -> 503 after 2 min: serverless SQL has not woken'
            $run.Text | Should -Match '\[FAIL\] 1\. Scheduled items \(preview\) — the scheduled items could not be listed: the API is not answering'
        }

        It '-WhatIf -ExerciseId with the API asleep: stops, saying the exercise could not be checked; no sign-in, no preview' {
            1..12 | ForEach-Object { $global:ResetFake.ReadyCodes.Enqueue(503) }
            $run = Invoke-Reset -Extra @{ WhatIf = $true; ExerciseId = $global:ResetFake.ExerciseId }
            $run.Code | Should -Be 1
            $run.Text | Should -Match '\[FAIL\] 1\. Runtime reset — could not check -ExerciseId: the API is not answering'
            $run.Text | Should -Match 'WHATIF STOPPED: no preview was run\.'
            @($global:ResetFake.Calls | Where-Object Path -in '/api/exercise-context', '/api/auth/staff/login') | Should -BeNullOrEmpty
            Get-ScriptNames | Should -BeNullOrEmpty
        }

        It '-WhatIf waits through a slow wake and then lists' {
            1..3 | ForEach-Object { $global:ResetFake.ReadyCodes.Enqueue(503) }
            $run = Invoke-Reset -Extra @{ WhatIf = $true }
            $run.Code | Should -Be 0
            $run.Text | Should -Match '\[PASS\] 1\. Scheduled items \(preview\)'
        }

        It '-WhatIf whose sign-in is refused: a failed preview, the other previews still run, nothing is written, exit 1' {
            Add-Scheduled 'weather' 'weather_product' 'Flood warning' | Out-Null
            $global:ResetFake.StaffLogin = 401
            $run = Invoke-Reset -Extra @{ WhatIf = $true }
            $run.Code | Should -Be 1
            Get-ScriptNames | Should -Be @('Reset-DemoState.ps1', 'Clear-DemoContent.ps1', 'Seed-DemoContent.ps1', 'Seed-DemoNews.ps1')
            Get-Writes | Should -BeNullOrEmpty
            $global:ResetFake.Scheduled.Count | Should -Be 1
            $run.Text | Should -Match '\[FAIL\] 1\. Scheduled items \(preview\) — the scheduled items could not be listed: Sign-in was refused \(401\)'
            $run.Text | Should -Match 'WHATIF — 1 preview\(s\) failed: 1\. Scheduled items \(preview\)'
        }

        It 'every sign-in (live and -WhatIf, with and without -ExerciseId) is to the host''s exercise, so another exercise''s items are never reached' {
            Add-Scheduled 'weather' 'weather_product' 'Ours' | Out-Null
            # The other exercise's items, one per channel: only a session signed in to that exercise reaches them,
            # as the server's exercise scoping does.
            $others = @(foreach ($c in 'news', 'weather', 'press') {
                    $item = [ordered]@{ id = [guid]::NewGuid().ToString(); channelId = $c; kind = 'k'; headline = "Theirs $c"; status = 'scheduled'; scheduledScenarioTime = '2027-01-12T19:30:00+00:00' }
                    $global:ResetFake.OtherScheduled.Add($item); $item.id
                })
            # The other exercise's store stands in for the server's scoping; what the script itself must get right is
            # the sign-in, which is asserted last.
            foreach ($extra in @{ WhatIf = $true }, @{ WhatIf = $true; ExerciseId = $global:ResetFake.ExerciseId }, @{ ExerciseId = $global:ResetFake.ExerciseId }, @{}) {
                $run = Invoke-Reset -Extra $extra
                $run.Code | Should -Be 0
                $run.Text | Should -Not -Match 'Theirs'
            }
            $global:ResetFake.Drafts.Count | Should -Be 1
            @($global:ResetFake.OtherScheduled | ForEach-Object { $_.id }) | Should -Be $others -Because 'the other exercise keeps every scheduled item'
            @($global:ResetFake.Calls | Where-Object { $_.Headers['Authorization'] -ceq "Bearer $($global:ResetFake.OtherToken)" }) | Should -BeNullOrEmpty
            $logins = @($global:ResetFake.Calls | Where-Object Path -eq '/api/auth/staff/login' | ForEach-Object { ($_.Body | ConvertFrom-Json).exerciseId } | Select-Object -Unique)
            $logins | Should -Be $global:ResetFake.ExerciseId -Because 'every sign-in is to the exercise bound to -ApiHost'
        }
    }

    Describe 'Reset-DemoState.ps1: auto-confirm asked for (#945)' {
        It 'the server answering <Answer> gives <Status> and exit <Code>' -ForEach @(
            @{ Answer = 'applied'; Extra = @{ autoConfirmResponses = $true }; Status = 'PASS'; Code = 0 }
            @{ Answer = 'not applied'; Extra = @{ autoConfirmResponses = $false }; Status = 'FAIL'; Code = 1 }
            @{ Answer = 'nothing about it'; Extra = @{}; Status = 'FAIL'; Code = 1 }
        ) {
            $global:SeedAnswer = @{ storylineTitle = 'S'; responseWindowMinutes = 3; personasCreated = 0; personasReused = 9 } + $Extra
            Mock Invoke-WebRequest {
                $path = ([Uri] [string] $Uri).AbsolutePath
                $status, $body = switch ($path) {
                    '/api/exercise-context' { 200, '{"exerciseName":"Kestrel Demo","status":"live"}' }
                    '/api/ops/seed-engine-content' { $global:SeedBody = "$Body"; 200, ($global:SeedAnswer | ConvertTo-Json) }
                    { $_ -like '/health*' } { 200, '' }
                    default { 401, '' }
                }
                [pscustomobject]@{ StatusCode = $status; Content = $body; Headers = @{} }
            }
            $saved = $env:PULSE_BOOTSTRAP_SECRET
            $env:PULSE_BOOTSTRAP_SECRET = 'boot-test-value'
            try { $text = & (Join-Path $PSScriptRoot 'Reset-DemoState.ps1') -ApiHost 'api.fake.test' -AutoConfirmResponses *>&1 | Out-String; $exit = $LASTEXITCODE }
            finally { $env:PULSE_BOOTSTRAP_SECRET = $saved; Remove-Variable SeedAnswer -Scope Global }
            ($global:SeedBody | ConvertFrom-Json).autoConfirmResponses | Should -BeTrue
            Remove-Variable SeedBody -Scope Global
            $exit | Should -Be $Code
            $text | Should -Match "\[$Status\] Official posts"
        }
    }

    Describe 'Transcript and secrets' {
        It 'writes a transcript to the log folder as demo-reset-<timestamp>.log, holding every step''s output' {
            $run = Invoke-Reset
            $run.LogFile.Name | Should -Match '^demo-reset-\d{8}-\d{6}\.log$'
            foreach ($name in 'Reset-DemoState.ps1', 'Clear-DemoContent.ps1', 'Seed-DemoContent.ps1', 'Seed-DemoNews.ps1', 'Test-DemoReady.ps1') {
                $run.LogText | Should -Match ([regex]::Escape("[$name says hello]"))
            }
            $run.LogText | Should -Match 'DEMO RESET DONE'
        }

        It 'never passes or logs a secret or a token: not in an argument, the transcript or any output stream (live, fallback and -WhatIf)' {
            $global:ResetFake.Settings['channels'][3]['enabled'] = $true      # Press on, so the planner signs in too
            $runs = @(Invoke-Reset -Extra @{ Verbose = $true })
            $global:ResetFake.ResetStatus = 404
            'running', 'running' | ForEach-Object { $global:ResetFake.AfterRestart.Enqueue($_) }
            $runs += Invoke-Reset
            $runs += Invoke-Reset -Extra @{ WhatIf = $true }
            foreach ($needle in $script:Secret, $script:PlannerSecret, $global:ResetFake.Token, $global:ResetFake.PlannerToken) {
                foreach ($run in $runs) {
                    $run.Text | Should -Not -Match ([regex]::Escape($needle))
                    $run.LogText | Should -Not -Match ([regex]::Escape($needle))
                }
                foreach ($s in $global:ResetFake.Scripts) { ($s.Arguments.Values | Out-String) | Should -Not -Match ([regex]::Escape($needle)) }
                ($global:Error | Out-String) | Should -Not -Match ([regex]::Escape($needle))
            }
            # The secret goes only in the sign-in body.
            @($global:ResetFake.Calls | Where-Object { $_.Body -match [regex]::Escape($script:Secret) } | ForEach-Object Path | Select-Object -Unique) | Should -Be '/api/auth/staff/login'
        }

        It '.gitignore lists scripts/uat/logs/' {
            $gitignore = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../.gitignore')
            $gitignore | Should -Contain 'scripts/uat/logs/'
        }

        It 'Reset-DemoState.ps1 -Restart''s help says a restart no longer clears the tier or the clock after story 18 (DF-28)' {
            $help = (Get-Help (Join-Path $PSScriptRoot 'Reset-DemoState.ps1') -Parameter Restart | Out-String)
            $help | Should -Match 'DF-28'
            $help | Should -Match 'runtime-state/reset'
            $help | Should -Match 'no longer'
        }
    }

    Describe 'Invoke-DemoScript (the real seam)' {
        It 'returns a script''s exit code and survives its exit; a script that ends without one returns 0' {
            $folder = Join-Path $TestDrive 'scripts'
            New-Item -ItemType Directory -Force -Path $folder | Out-Null
            Set-Content -LiteralPath (Join-Path $folder 'Exits3.ps1') -Value "param([switch] `$Restart)`nWrite-Host 'restarting'`nexit 3"
            Set-Content -LiteralPath (Join-Path $folder 'Returns.ps1') -Value "param([switch] `$WhatIf)`nWrite-Host 'previewing'`nreturn"
            Mock Join-Path { [IO.Path]::Combine($folder, $ChildPath) } -ParameterFilter { $ChildPath -like '*.ps1' -and $Path -ne $folder }
            $real = (Get-Command Invoke-DemoScript -CommandType Function).ScriptBlock
            & $real -Name 'Exits3.ps1' -Arguments @{ Restart = $true } 6>$null | Should -Be 3
            & $real -Name 'Returns.ps1' -Arguments @{ WhatIf = $true } 6>$null | Should -Be 0
        }
    }
}
