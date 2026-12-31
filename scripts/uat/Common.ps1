# Shared helpers for the scripts in scripts/uat. Dot-source it: . "$PSScriptRoot/Common.ps1"

function Invoke-Az {
    <#
    .SYNOPSIS
        Runs az and returns its stdout as one string. Throws with az's own error text when it fails.
    .DESCRIPTION
        The Windows az CLI prints a harmless "32-bit Python" cryptography UserWarning on stderr for many
        commands. It runs Python in isolated mode (-I), so PYTHONWARNINGS can't silence it; this drops that
        line and keeps any real error. Nothing here echoes stdout, so a command whose output is a secret
        stays unprinted.
    #>
    $stdout = [System.Collections.Generic.List[string]]::new()
    $stderr = [System.Collections.Generic.List[string]]::new()
    az @args --only-show-errors 2>&1 | ForEach-Object {
        if ($_ -is [System.Management.Automation.ErrorRecord]) {
            $line = $_.ToString()
            if ($line -notmatch 'cryptography|UserWarning|32-bit Python') { $stderr.Add($line) }
        }
        else {
            $stdout.Add([string] $_)
        }
    }
    if ($LASTEXITCODE -ne 0) {
        throw "az $($args[0]) $($args[1]) failed: $($stderr -join ' ') — check 'az login' and access to the subscription (UAT: Shared SandBox)."
    }
    return ($stdout -join "`n")
}

function Test-SampleStormStranded {
    <#
        A sample storm item an earlier load created but never got to schedule: a draft with no scheduled time, still at
        its creation version (1). The server's own rule (WeatherSampleSeedService.IsStranded; the staff list hides
        archived items): it schedules such a draft when the load runs again. A draft at a later version was unscheduled
        by someone (the reset's step 1, or the console) and is not scheduled again.
    #>
    param([AllowNull()] [object] $Item)
    return $Item -is [System.Collections.IDictionary] -and [string] $Item['status'] -eq 'draft' -and
        [string]::IsNullOrEmpty([string] $Item['scheduledScenarioTime']) -and $Item['version'] -is [ValueType] -and [int] $Item['version'] -eq 1
}
