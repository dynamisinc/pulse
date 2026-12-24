#Requires -Version 7.4

<#
.SYNOPSIS
    Pester 5 tests for New-LoadTestExercise.ps1 (post-demo-feedback/01, #547). No network: two API hosts (the demo's and
    the load-test host) are an in-memory fake behind a mocked Invoke-WebRequest; Import-Roster.ps1 is mocked through
    Invoke-RosterImport.

.DESCRIPTION
    Covers: the happy path (ops bootstrap on the load-test host with a controller and a planner, sign-in to the NEW exercise,
    watermark, Freeze → Engine to start the clock, the generated roster through Import-Roster.ps1, a 200-entry
    pool over NPC personas, valid 20-post burst items at 57 s); -WhatIf writes nothing; refusals (same host, a host already
    bound to an exercise, an unreachable host, a name not starting "Load test"); the demo exercise is never written to;
    the secret never reaches any output.

.EXAMPLE
    Invoke-Pester scripts/uat/New-LoadTestExercise.Tests.ps1 -Output Detailed
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'New-LoadTestExercise.ps1')

    $script:Secret = 'Sekr1t-' + [guid]::NewGuid().ToString('N')
    $script:SavedSecret = $env:PULSE_STAFF_SECRET
    $script:Bootstrap = 'B00t-' + [guid]::NewGuid().ToString('N')
    $script:SavedBootstrap = $env:PULSE_BOOTSTRAP_SECRET
    $script:PlannerSecret = 'Pl4n-' + [guid]::NewGuid().ToString('N')
    $script:SavedPlanner = $env:PULSE_PLANNER_SECRET

    function New-SetupFake {
        $fake = @{
            DemoId    = '7e1c2f00-1111-4222-8333-444455556666'
            NewId     = '0b5e0b5e-2222-4333-8444-555566667777'
            Token     = 'TOKEN-' + [guid]::NewGuid().ToString('N')
            Calls     = [System.Collections.Generic.List[object]]::new()
            Created   = $false
            InternalName    = 'Load test 2026-10-17 0830'
            ParticipantName = $null
            Imported        = $false
            Routes    = @{}
        }
        $npc = 1..3 | ForEach-Object { [ordered]@{ id = "aaaaaaaa-0000-4000-8000-00000000000$_"; handle = "ltnpc0$_"; displayName = "Load NPC 0$_"; kind = 'human' } }
        $people = @([ordered]@{ id = 'bbbbbbbb-0000-4000-8000-000000000001'; handle = 'ltp001'; displayName = 'Load participant 001'; kind = 'human' })
        $fake.Routes['api.fake.test GET /api/exercise-context'] = @{ Status = 200; Body = [ordered]@{ exerciseId = $fake.DemoId; exerciseName = 'Kestrel Demo'; status = 'live'; timeZone = 'America/Chicago' } }
        $fake.Routes['load.fake.test POST /api/ops/bootstrap-exercise'] = @{ Status = 200; Body = [ordered]@{ exerciseId = $fake.NewId; hostname = 'load.fake.test'; exerciseCreated = $true; warnings = @() } }
        $fake.Routes['load.fake.test POST /api/ops/seed-engine-content'] = @{ Status = 200; Body = [ordered]@{ exerciseId = $fake.NewId; storylineTitle = 'Water main contamination fears' } }
        $fake.Routes['load.fake.test GET /health'] = @{ Status = 200; Body = 'Healthy'; Raw = $true }
        $fake.Routes['load.fake.test POST /api/auth/staff/login'] = @{ Status = 200; Body = [ordered]@{ token = $fake.Token; session = [ordered]@{ actingHumanId = 'human-1'; exerciseId = $fake.NewId } } }
        $fake.Routes['load.fake.test POST /api/auth/logout'] = @{ Status = 204; Body = $null }
        $fake.Routes['load.fake.test GET /api/staff/chrome-settings'] = @{ Status = 200; Body = [ordered]@{ exerciseId = $fake.NewId; chromeEnabled = $true; watermarkEnabled = $false; topText = 'EXERCISE'; topFg = $null; topBg = $null; bottomText = $null; bottomFg = $null; bottomBg = $null } }
        $fake.Routes['load.fake.test PUT /api/staff/chrome-settings'] = @{ Status = 200; Body = [ordered]@{ watermarkEnabled = $true } }
        $fake.Routes['load.fake.test POST /api/steering/pause-tier'] = @{ Status = 200; Body = [ordered]@{ tier = 'engine' } }
        $fake.Routes['load.fake.test GET /api/personas'] = @{ Status = 200; Body = @($npc + $people) }
        $fake.Routes['load.fake.test PUT /api/staff/noise/pool'] = @{ Status = 200; Body = [ordered]@{ poolSize = 200; rejected = @() } }
        $fake.Routes['load.fake.test POST /api/injects'] = @{ Status = 201; Body = [ordered]@{ id = [guid]::NewGuid().ToString(); kind = 'burst'; status = 'pending' } }
        return $fake
    }

    function Invoke-FakeWeb {
        param($Uri, $Method, $Headers, $Body)
        $fake = $global:SetupFake
        $u = [Uri] [string] $Uri
        $m = if ($Method) { ([string] $Method).ToUpperInvariant() } else { 'GET' }
        $h = @{}
        if ($Headers) { foreach ($k in $Headers.Keys) { $h[$k] = [string] $Headers[$k] } }
        $text = if ($Body -is [byte[]]) { [Text.Encoding]::UTF8.GetString($Body) } elseif ($Body) { [string] $Body } else { '' }
        $fake.Calls.Add([pscustomobject]@{ Method = $m; Host = $u.Host; Path = $u.AbsolutePath; Headers = $h; Body = $text })
        $key = "$($u.Host) $m $($u.AbsolutePath)"
        if ($key -eq 'load.fake.test GET /api/exercise-context') {
            # 404 until the exercise exists; then the new exercise.
            if (-not $fake.Created) { return [pscustomobject]@{ StatusCode = 404; Content = ''; Headers = @{} } }
            # As the server: the participant-facing name, null until the settings PUT sets it.
            $content = ConvertTo-Json -Compress -InputObject ([ordered]@{ exerciseId = $fake.NewId; exerciseName = $fake.ParticipantName; status = 'live'; timeZone = 'UTC' })
            return [pscustomobject]@{ StatusCode = 200; Content = $content; Headers = @{} }
        }
        if ($key -eq 'load.fake.test POST /api/auth/staff/login') {
            $who = ($text | ConvertFrom-Json).username
            $content = ConvertTo-Json -Compress -InputObject ([ordered]@{ token = "$($fake.Token)-$who"; session = [ordered]@{ actingHumanId = 'human-1'; exerciseId = $fake.NewId } })
            return [pscustomobject]@{ StatusCode = 200; Content = $content; Headers = @{} }
        }
        if ($u.AbsolutePath -in '/api/staff/exercise-settings', '/api/staff/chrome-settings' -and $m -eq 'PUT' -and -not $h['Authorization'].EndsWith('-planner1')) {
            return [pscustomobject]@{ StatusCode = 403; Content = ''; Headers = @{} } # planner-only (identity-auth-roles/17)
        }
        if ($key -eq 'load.fake.test PUT /api/staff/chrome-settings' -and $null -eq ($text | ConvertFrom-Json).chromeEnabled) {
            return [pscustomobject]@{ StatusCode = 400; Content = '"chromeEnabled is required (send the whole chrome block, not a patch)."'; Headers = @{} }
        }
        if ($key -like 'load.fake.test * /api/staff/exercise-settings') {
            if ($m -eq 'PUT') { $fake.ParticipantName = ($text | ConvertFrom-Json).participantName }
            $content = ConvertTo-Json -Compress -InputObject ([ordered]@{ exerciseId = $fake.NewId; name = $fake.InternalName; participantName = $fake.ParticipantName; timeZone = 'UTC' })
            return [pscustomobject]@{ StatusCode = 200; Content = $content; Headers = @{} }
        }
        if ($key -eq 'load.fake.test GET /api/personas' -and -not $fake.Imported) { return [pscustomobject]@{ StatusCode = 200; Content = '[]'; Headers = @{} } }
        if ($key -eq 'load.fake.test POST /api/ops/bootstrap-exercise') {
            # As the server: the first call creates, a repeat for the same host reuses.
            $first = -not $fake.Created
            if ($fake.Routes[$key].Status -eq 200) { $fake.Routes[$key].Body['exerciseCreated'] = $first; $fake.Created = $true }
        }
        $route = $fake.Routes[$key]
        if (-not $route) { return [pscustomobject]@{ StatusCode = 404; Content = ''; Headers = @{} } }
        $content = if ($route.Raw) { [string] $route.Body } elseif ($null -eq $route.Body) { '' } else { ConvertTo-Json -InputObject $route.Body -Depth 10 -Compress }
        return [pscustomobject]@{ StatusCode = $route.Status; Content = $content; Headers = @{} }
    }

    function Invoke-Setup {
        param([hashtable] $Extra = @{})
        $arguments = @{ ExerciseHost = 'load.fake.test'; ApiHost = 'api.fake.test'; StaffUsername = 'controller1'; OutFile = (Join-Path $TestDrive 'join.csv') }
        foreach ($key in $Extra.Keys) { $arguments[$key] = $Extra[$key] }
        $text = (& { $script:code = Invoke-NewLoadTestExercise @arguments } *>&1 | Out-String)
        return [pscustomobject]@{ Code = $script:code; Text = $text }
    }

    function Get-Calls([string] $HostName, [string] $Method, [string] $Path) {
        @($global:SetupFake.Calls | Where-Object { $_.Host -eq $HostName -and $_.Method -eq $Method -and $_.Path -eq $Path })
    }
}

AfterAll {
    $env:PULSE_STAFF_SECRET = $script:SavedSecret
    $env:PULSE_BOOTSTRAP_SECRET = $script:SavedBootstrap
    $env:PULSE_PLANNER_SECRET = $script:SavedPlanner
    Remove-Variable -Name SetupFake, RosterCsv -Scope Global -ErrorAction SilentlyContinue
}

Describe 'New-LoadTestExercise.ps1' {
    BeforeEach {
        $env:PULSE_STAFF_SECRET = $script:Secret
        $env:PULSE_BOOTSTRAP_SECRET = $script:Bootstrap
        $env:PULSE_PLANNER_SECRET = $script:PlannerSecret
        $global:SetupFake = New-SetupFake
        $global:RosterCsv = $null
        Mock Invoke-WebRequest { Invoke-FakeWeb -Uri $Uri -Method $Method -Headers $Headers -Body $Body }
        Mock Invoke-RosterImport { $global:SetupFake.Imported = $true; $global:RosterCsv = Get-Content -LiteralPath $CsvPath -Raw; $global:RosterArgs = @{ ExerciseHost = $ExerciseHost; OutFile = $OutFile; Secret = $Secret }; return 0 }
        Mock Read-Host { throw 'The secret prompt must not appear when PULSE_STAFF_SECRET is set.' }
    }

    Describe 'The happy path' {
        It 'bootstraps the exercise on the load-test host with a "Load test" name, a controller and a planner, and returns 0' {
            $run = Invoke-Setup
            $run.Code | Should -Be 0
            $create = Get-Calls 'load.fake.test' POST '/api/ops/bootstrap-exercise'
            $create.Count | Should -Be 2
            $bodies = @($create | ForEach-Object { $_.Body | ConvertFrom-Json })
            $bodies.hostname | Should -Be @('load.fake.test', 'load.fake.test')
            $bodies[0].exerciseName | Should -Match '^Load test \d{4}-\d{2}-\d{2} \d{4}$'
            $bodies.staff.username | Should -Be @('planner1', 'controller1')
            $bodies.staff.role | Should -Be @('planner', 'controller')
            $create[0].Headers['X-Bootstrap-Secret'] | Should -Be $script:Bootstrap
            $run.Text | Should -Match 'READY'
        }

        It 'resumes an exercise left at the name check: enrolls the controller again, and creates nothing' {
            $global:SetupFake.Created = $true
            $run = Invoke-Setup -Extra @{ Resume = $true }
            $run.Code | Should -Be 0
            $again = @(Get-Calls 'load.fake.test' POST '/api/ops/bootstrap-exercise' | ForEach-Object { $_.Body | ConvertFrom-Json })
            $again.staff.role | Should -Be @('controller')
            $global:SetupFake.ParticipantName | Should -Be $global:SetupFake.InternalName
            $run.Text | Should -Match ([regex]::Escape("READY — '$($global:SetupFake.InternalName)'"))
        }

        It '-Resume refuses <Case> and writes nothing' -ForEach @(
            @{ Case = 'an exercise not named Load test'; Setup = { $global:SetupFake.Created = $true; $global:SetupFake.InternalName = 'Kestrel Demo' }; Expect = 'is not named' }
            @{ Case = 'the demo exercise'; Setup = { $global:SetupFake.Created = $true; $global:SetupFake.NewId = $global:SetupFake.DemoId }; Expect = 'demo exercise' }
            @{ Case = 'an exercise that has its roster'; Setup = { $global:SetupFake.Created = $true; $global:SetupFake.Imported = $true }; Expect = 'already has its roster' }
            @{ Case = 'a host with no exercise'; Setup = { }; Expect = 'resolves to no exercise' }
        ) {
            & $Setup
            $run = Invoke-Setup -Extra @{ Resume = $true }
            $run.Code | Should -Be 1
            $run.Text | Should -Match $Expect
            @($global:SetupFake.Calls | Where-Object { $_.Method -ne 'GET' -and $_.Path -notlike '/api/auth/*' }).Count | Should -Be 0
        }

        It 'sends the demo host nothing but reads' {
            Invoke-Setup -Extra @{ SeedEngine = $true } | Out-Null
            @($global:SetupFake.Calls | Where-Object { $_.Host -eq 'api.fake.test' -and $_.Method -ne 'GET' }).Count | Should -Be 0
        }

        It 'seeds the AI engine only with -SeedEngine, for the load-test host, and leaves the tier at Engine paused' {
            (Invoke-Setup).Text | Should -Not -Match '--engine-on'
            @(Get-Calls 'load.fake.test' POST '/api/ops/seed-engine-content').Count | Should -Be 0
            $global:SetupFake = New-SetupFake
            $run = Invoke-Setup -Extra @{ SeedEngine = $true }
            $run.Code | Should -Be 0
            $seed = @(Get-Calls 'load.fake.test' POST '/api/ops/seed-engine-content')
            $seed.Count | Should -Be 1
            ($seed[0].Body | ConvertFrom-Json).hostname | Should -Be 'load.fake.test'
            ($seed[0].Body | ConvertFrom-Json).responseWindowMinutes | Should -Be 1
            @(Get-Calls 'load.fake.test' POST '/api/steering/pause-tier' | ForEach-Object { ($_.Body | ConvertFrom-Json).tier })[-1] | Should -Be 'engine'
            $run.Text | Should -Match '--engine-on --dry-run'
        }

        It 'signs in to the NEW exercise on the load-test host for everything else' {
            Invoke-Setup | Out-Null
            ((Get-Calls 'load.fake.test' POST '/api/auth/staff/login')[0].Body | ConvertFrom-Json).exerciseId | Should -Be $global:SetupFake.NewId
            $global:SetupFake.Calls[-1].Path | Should -Be '/api/auth/logout'
        }

        It 'turns the watermark on and starts the clock with Freeze then Engine paused' {
            Invoke-Setup | Out-Null
            ((Get-Calls 'load.fake.test' PUT '/api/staff/chrome-settings')[0].Body | ConvertFrom-Json).watermarkEnabled | Should -BeTrue
            $tiers = @(Get-Calls 'load.fake.test' POST '/api/steering/pause-tier' | ForEach-Object { $_.Body | ConvertFrom-Json })
            $tiers.tier | Should -Be @('freeze', 'engine')
            $tiers[0].actingHumanId | Should -Be 'human-1'
        }

        It 'imports N participants plus the NPC authors through Import-Roster.ps1 against the load-test host' {
            Invoke-Setup -Extra @{ Participants = 5; NpcCount = 2 } | Out-Null
            $lines = $global:RosterCsv.Trim() -split "`r`n"
            $lines[0] | Should -Be 'name,agency,role,email,personaHandle,signInName'
            $lines.Count | Should -Be 8
            $lines[1] | Should -Be 'Load participant 001,Load test,Participant,,,ltp001'
            $lines[-1] | Should -Be 'Load NPC 02,Load test,NPC,,,ltnpc02'
            $global:RosterArgs.ExerciseHost | Should -Be 'load.fake.test'
            $global:RosterArgs.OutFile | Should -Be (Join-Path $TestDrive 'join.csv')
            $global:RosterArgs.Secret | Should -Be $script:Secret
        }

        It 'loads a 200-entry pool (replace) over the NPC personas only' {
            Invoke-Setup | Out-Null
            $pool = (Get-Calls 'load.fake.test' PUT '/api/staff/noise/pool')[0].Body | ConvertFrom-Json
            $pool.mode | Should -Be 'replace'
            $pool.posts.Count | Should -Be 200
            @($pool.posts.persona | Sort-Object -Unique) | Should -Be @('aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000003')
            @($pool.posts | Where-Object { $_.text.Length -gt 280 }).Count | Should -Be 0
        }

        It 'creates valid burst items: 20 posts at the 57 s minimum window, titled "Load burst step N"' {
            Invoke-Setup -Extra @{ BurstItems = 3 } | Out-Null
            $items = @(Get-Calls 'load.fake.test' POST '/api/injects' | ForEach-Object { $_.Body | ConvertFrom-Json })
            $items.Count | Should -Be 3
            foreach ($item in $items) {
                $item.kind | Should -Be 'burst'
                $item.posts.Count | Should -Be 20
                $item.burstWindowSeconds | Should -Be 57
                $item.burstWindowSeconds | Should -BeGreaterOrEqual (19 * 3)
            }
            $items.title | Should -Be @('Load burst step 1', 'Load burst step 2', 'Load burst step 3')
        }

        It 'never sets noise above off (the harness does, per step)' {
            Invoke-Setup | Out-Null
            @(Get-Calls 'load.fake.test' PUT '/api/staff/noise').Count | Should -Be 0
        }

        It 'never prints the secret or the token' {
            $run = Invoke-Setup
            $run.Text | Should -Not -Match ([regex]::Escape($script:Secret))
            $run.Text | Should -Not -Match ([regex]::Escape($script:Bootstrap))
            $run.Text | Should -Not -Match ([regex]::Escape($global:SetupFake.Token))
        }

        It 'prompts (hidden) for the secret when PULSE_STAFF_SECRET is unset' {
            $env:PULSE_STAFF_SECRET = $null
            Mock Read-Host { ConvertTo-SecureString $script:Secret -AsPlainText -Force } -ParameterFilter { $AsSecureString }
            (Invoke-Setup).Code | Should -Be 0
            Should -Invoke Read-Host -Times 1 -Exactly
        }
    }

    Describe '-WhatIf' {
        It 'runs only the read-only checks: no sign-in, nothing created, nothing written' {
            $run = Invoke-Setup -Extra @{ WhatIf = $true }
            $run.Code | Should -Be 0
            @($global:SetupFake.Calls | Where-Object Method -ne 'GET').Count | Should -Be 0
            Should -Invoke Invoke-RosterImport -Times 0 -Exactly
            Test-Path (Join-Path $TestDrive 'join.csv') | Should -BeFalse
            $run.Text | Should -Match 'WhatIf: nothing was signed in to, created or written'
        }
    }

    Describe 'Refusals' {
        It 'refuses the demo''s own API host as -ExerciseHost, before sending anything' {
            $run = Invoke-Setup -Extra @{ ExerciseHost = 'https://API.fake.test/' }
            $run.Code | Should -Be 1
            $global:SetupFake.Calls.Count | Should -Be 0
            $run.Text | Should -Match 'OWN host name'
        }

        It 'refuses a host that already resolves to an exercise (never reuses or touches one)' {
            $global:SetupFake.Created = $true
            $run = Invoke-Setup
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'already resolves to exercise'
            @($global:SetupFake.Calls | Where-Object Method -ne 'GET').Count | Should -Be 0
        }

        It 'refuses a host that does not reach Pulse (no binding)' {
            $global:SetupFake.Routes.Remove('load.fake.test GET /health')
            $run = Invoke-Setup
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'does not reach the Pulse API'
        }

        It 'refuses a name that does not start with "Load test"' {
            $run = Invoke-Setup -Extra @{ Name = 'Kestrel rehearsal' }
            $run.Code | Should -Be 1
            $global:SetupFake.Calls.Count | Should -Be 0
        }

        It 'refuses plain http and ports' {
            (Invoke-Setup -Extra @{ ExerciseHost = 'http://load.fake.test' }).Code | Should -Be 1
            (Invoke-Setup -Extra @{ ExerciseHost = 'load.fake.test:8443' }).Code | Should -Be 1
            $global:SetupFake.Calls.Count | Should -Be 0
        }
    }

    Describe 'Failures' {
        It 'stops when a step fails, says what was left behind, and still signs out' {
            $global:SetupFake.Routes['load.fake.test PUT /api/staff/noise/pool'] = @{ Status = 400; Body = [ordered]@{ detail = 'persona does not name a persona in this exercise.' } }
            $run = Invoke-Setup
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'The noise pool failed: PUT /api/staff/noise/pool -> 400 persona does not name'
            $run.Text | Should -Match 'Left behind: exercise'
            $run.Text | Should -Match 'Remove-LoadTestExercise.ps1 -ExerciseHost load.fake.test'
            $global:SetupFake.Calls[-1].Path | Should -Be '/api/auth/logout'
        }

        It 'a failure before the roster points to -Resume (teardown would refuse the unnamed exercise), and -Resume then finishes' {
            $global:SetupFake.Routes['load.fake.test PUT /api/staff/chrome-settings'] = @{ Status = 500; Body = $null }
            $run = Invoke-Setup
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'again with -Resume'
            $run.Text | Should -Not -Match 'Remove-LoadTestExercise.ps1'
            $global:SetupFake.Routes['load.fake.test PUT /api/staff/chrome-settings'] = @{ Status = 200; Body = [ordered]@{ watermarkEnabled = $true } }
            (Invoke-Setup -Extra @{ Resume = $true }).Code | Should -Be 0
        }

        It 'stops when Import-Roster.ps1 fails' {
            Mock Invoke-RosterImport { 1 }
            $run = Invoke-Setup
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'Import-Roster.ps1 exited 1'
            @(Get-Calls 'load.fake.test' PUT '/api/staff/noise/pool').Count | Should -Be 0
        }

        It 'a 404 from the bootstrap call says the secret was rejected, and nothing else is sent' {
            $global:SetupFake.Routes['load.fake.test POST /api/ops/bootstrap-exercise'] = @{ Status = 404; Body = $null }
            $run = Invoke-Setup
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'bootstrap secret was rejected'
            $run.Text | Should -Not -Match 'Left behind'
            @(Get-Calls 'load.fake.test' POST '/api/auth/staff/login').Count | Should -Be 0
        }
    }
}
