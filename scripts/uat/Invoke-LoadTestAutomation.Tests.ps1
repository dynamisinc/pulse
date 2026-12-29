#Requires -Version 7.4

<#
.SYNOPSIS
    Pester 5 tests for Invoke-LoadTestAutomation.ps1 (#1022). No Azure and no network: az and the API are fakes.

.EXAMPLE
    Invoke-Pester scripts/uat/Invoke-LoadTestAutomation.Tests.ps1 -Output Detailed
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'Invoke-LoadTestAutomation.ps1')
    $script:TestHost = 'pulse-loadtest9-api.cobrasoftware.com'

    function New-CpuPoints([double[]] $BySlot, [int] $Minutes = 180) {
        $start = [datetime]::new(2026, 12, 29, 12, 0, 0, [DateTimeKind]::Utc)
        foreach ($i in 0..($Minutes - 1)) { [pscustomobject]@{ At = $start.AddMinutes($i); Cpu = $BySlot[$i % 5] } }
    }
}

Describe 'The start moment' {
    It 'puts minute 2:30 to 4:30 of a 5-minute block under the burst when the rise is minute 3' {
        $now = [datetime]::new(2026, 12, 29, 16, 12, 10)
        $start = $now.AddSeconds((Get-StartDelay -Rise 3 -Now $now))
        ($start.Minute % 5) * 60 + $start.Second | Should -Be 270
        $burst = $start.AddMinutes(3)
        ($burst.Minute % 5) * 60 + $burst.Second | Should -Be 150
    }

    It 'never waits longer than 5 minutes (rise <_>)' -ForEach 0, 1, 2, 3, 4 {
        foreach ($second in 0..299) {
            $wait = Get-StartDelay -Rise $_ -Now ([datetime]::new(2026, 12, 29, 16, 0, 0).AddSeconds($second))
            $wait | Should -BeGreaterOrEqual 0
            $wait | Should -BeLessThan 300
        }
    }
}

Describe 'Finding the CPU rise' {
    It 'takes one off the minute Azure labels' {
        Find-CpuRise -Points (New-CpuPoints 2, 2, 3, 2, 7) | Should -Be 3
        Find-CpuRise -Points (New-CpuPoints 7, 2, 3, 2, 2) | Should -Be 4
    }
    It 'ignores one busy moment' {
        $points = New-CpuPoints 2, 2, 3, 2, 7
        $points[11].Cpu = 100
        Find-CpuRise -Points $points | Should -Be 3
    }
    It 'gives nothing when no minute stands out, or there is too little to go on' {
        Find-CpuRise -Points (New-CpuPoints 5, 5, 6, 5, 5) | Should -BeNullOrEmpty
        Find-CpuRise -Points (New-CpuPoints 2, 2, 3, 2, 7 -Minutes 20) | Should -BeNullOrEmpty
        Find-CpuRise -Points @() | Should -BeNullOrEmpty
    }
}

Describe 'Only a load-test address is ever touched' {
    It 'refuses <_>' -ForEach 'app-pulse-api-uat-dynamis.azurewebsites.net', 'pulse-uat.cobrasoftware.com', 'pulse-loadtest-api.cobrasoftware.com', 'pulse-loadtest3-api.cobrasoftware.com.example.org', "pulse-loadtest3-api.cobrasoftware.com`n", '' {
        Mock Invoke-Az { throw 'must not be called' }
        foreach ($step in 'AddAddress', 'RemoveAddress', 'Setup', 'Teardown', 'Run') {
            { Invoke-LoadTestAutomation -Step $step -ExerciseHost $_ } | Should -Throw '*not a load-test address*'
        }
        Should -Invoke Invoke-Az -Times 0
    }
}

Describe 'Adding and removing the address' {
    BeforeEach {
        $script:Azure = @{}
        $script:Calls = [System.Collections.Generic.List[string]]::new()
        Mock Start-Sleep { }
        Mock Invoke-PulseApi { [pscustomobject]@{ Status = 200; Json = $null; Text = '' } }
        Mock Invoke-Arm {
            $kind = if ($Path -like '*/certificates/*') { 'certificate' } elseif ($Path -like '*/hostNameBindings/*') { 'binding' } else { 'site' }
            if ($Method -ne 'GET') { $script:Calls.Add("$Method $kind") }
            if ($kind -eq 'site') { return @{ location = 'centralus'; properties = @{ serverFarmId = '/plan' } } }
            switch ($Method) {
                'GET' { return $script:Azure[$kind] }
                'PUT' {
                    $script:Azure[$kind] = @{ properties = $Body['properties'].Clone() }
                    if ($kind -eq 'certificate') { $script:Azure[$kind]['properties']['thumbprint'] = 'ABC' }
                }
                'DELETE' { $script:Azure.Remove($kind) }
            }
        }
    }

    It 'adds the name, waits for the certificate and binds it' {
        Add-LoadAddress $script:TestHost | Should -Be 0
        $script:Calls | Should -Be 'PUT binding', 'PUT certificate', 'PUT binding'
        $script:Azure['binding']['properties']['sslState'] | Should -Be 'SniEnabled'
        $script:Azure['binding']['properties']['thumbprint'] | Should -Be 'ABC'
    }

    It 'removes everything it added' {
        Mock Get-ExerciseContext { [pscustomobject]@{ HttpStatus = 200; Id = 'x'; Lifecycle = 'archived' } }
        Add-LoadAddress $script:TestHost | Out-Null
        Remove-LoadAddress $script:TestHost | Should -Be 0
        $script:Azure.Count | Should -Be 0
    }

    It 'keeps the address while a load-test exercise is still live on it' {
        Mock Get-ExerciseContext { [pscustomobject]@{ HttpStatus = 200; Id = 'x'; Lifecycle = 'live' } }
        Add-LoadAddress $script:TestHost | Out-Null
        { Remove-LoadAddress $script:TestHost } | Should -Throw '*address was kept*'
        $script:Azure.Count | Should -Be 2
    }

    It 'keeps the address when the exercise lookup fails with <_>' -ForEach 500, 503 {
        $status = $_
        Mock Get-ExerciseContext { [pscustomobject]@{ HttpStatus = $status; Id = $null; Lifecycle = $null } }
        Add-LoadAddress $script:TestHost | Out-Null
        { Remove-LoadAddress $script:TestHost } | Should -Throw '*address was kept*'
        $script:Azure.Count | Should -Be 2
    }

    It 'removes the address when no exercise was made on it (404)' {
        Mock Get-ExerciseContext { [pscustomobject]@{ HttpStatus = 404; Id = $null; Lifecycle = $null } }
        Add-LoadAddress $script:TestHost | Out-Null
        Remove-LoadAddress $script:TestHost | Should -Be 0
        $script:Azure.Count | Should -Be 0
    }

    It 'has nothing to do when the address was never added' {
        Remove-LoadAddress $script:TestHost | Should -Be 0
        Invoke-Teardown $script:TestHost | Should -Be 0
        $script:Calls.Count | Should -Be 0
    }
}

Describe 'Secrets' {
    BeforeEach {
        Mock Invoke-Az {
            $all = $args -join ' '
            if ($all -match 'ends_with') { return '[{"name":"Authentication__StaffIdentity__Accounts__0__Username","value":"planner1"},{"name":"Authentication__StaffIdentity__Accounts__4__Username","value":"Controller1"}]' }
            if ($all -match "name == '([^']+)'") { return "`"value-of-$($Matches[1])`"" }
            throw 'unexpected'
        }
    }
    AfterEach { Clear-RunSecrets; $env:GITHUB_ACTIONS = $script:SavedActions }
    BeforeAll { $script:SavedActions = $env:GITHUB_ACTIONS }

    It 'reads each login by its own number, and prints nothing outside GitHub' {
        $env:GITHUB_ACTIONS = $null
        $printed = Import-RunSecrets -Bootstrap 6>&1
        $printed | Should -BeNullOrEmpty
        $env:PULSE_STAFF_SECRET | Should -Be 'value-of-Authentication__StaffIdentity__Accounts__4__Secret'
        $env:PULSE_PLANNER_SECRET | Should -Be 'value-of-Authentication__StaffIdentity__Accounts__0__Secret'
        $env:PULSE_BOOTSTRAP_SECRET | Should -Be 'value-of-Authentication__Bootstrap__Secret'
    }

    It 'on GitHub, prints each one only as a mask command' {
        $env:GITHUB_ACTIONS = 'true'
        $printed = @(Import-RunSecrets -Bootstrap 6>&1 | ForEach-Object { [string] $_ })
        $printed.Count | Should -Be 3
        $printed | ForEach-Object { $_ | Should -BeLike '::add-mask::*' }
    }

    It 'leaves none behind after a step, even a failed one' {
        Mock Invoke-Setup { Import-RunSecrets -Bootstrap; throw 'stopped' }
        { Invoke-LoadTestAutomation -Step Setup -ExerciseHost $script:TestHost } | Should -Throw 'stopped'
        $env:PULSE_STAFF_SECRET | Should -BeNullOrEmpty
        $env:PULSE_PLANNER_SECRET | Should -BeNullOrEmpty
        $env:PULSE_BOOTSTRAP_SECRET | Should -BeNullOrEmpty
    }
}
