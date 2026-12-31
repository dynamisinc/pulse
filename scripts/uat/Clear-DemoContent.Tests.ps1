#Requires -Version 7.0

<#
.SYNOPSIS
    Pester 5 tests for Clear-DemoContent.ps1's run-sheet part (the items an MSEL import created) and its restore
    safety. No database: the script's two database seams, Open-DemoDatabase and Invoke-Sql, are mocked.

.DESCRIPTION
    Runs the real script (`& Clear-DemoContent.ps1 ...`). A Pester mock's alias wins over the function of the same
    name that the script defines when it runs, so the script itself is unchanged. Open-DemoDatabase returns a fake
    connection whose transaction records begin, commit and rollback; Invoke-Sql records every statement (its SQL,
    parameters and transaction) in the same log and answers from canned results.

    Covers:
      - every statement on InjectItems names this exercise and imported items only (ExternalRef IS NOT NULL), and
        every claim check matches the child post's exercise too;
      - the item archive soft-deletes as the console's Delete does (DeletedAt, UpdatedAt, Version + 1), locks the
        claim check (UPDLOCK, HOLDLOCK), skips an item mid-publish, and runs with the queue-token bump inside the
        post archive's transaction, before the commit; a failure rolls everything back and leaves no manifest; a
        failed commit keeps the manifest and says so;
      - the summary lists the imported items, the ones mid-publish, and a stuck claim (older than the lease);
        -WhatIf writes nothing;
      - the manifest records the database, and the drafts and items the UPDATEs changed (their OUTPUT);
      - -RestoreManifest with -WhatIf is refused before connecting (no read, no transaction, no write);
      - -RestoreManifest refuses another database, restores the items, warns about a restored firing item, skips
        and reports an item whose Inject # a live item holds (or that is no longer archived by that run), and an
        older manifest still restores posts and drafts;
      - -ConnectionString never reaches any output stream, the manifest or $Error;
      - news articles (the second Describe): the preview counts them by status; the archive is one pinned UPDATE
        on ContentItems, scoped to this exercise and the news channel, in the same transaction and with the same
        stamp as the posts; the manifest records the count; -WhatIf and -KeepNews write nothing to news; a restore
        un-archives only rows of this exercise, the news channel and that run's stamp, and an older manifest
        runs no news statement; the restore first counts the live news (a pinned SELECT in the transaction) and
        refuses the news part when any is live, leaving the rest of the restore as it is, unless
        -RestoreNewsOverLive;
      - Portal starter stories (#945): the preview lists them (archived already, or archived by this clear); the
        clear retags every archived one of this exercise and the news channel whose source is exactly
        pulse-filler-v1, in one pinned UPDATE after the news archive and in its transaction, and the manifest counts
        them; -KeepNews runs no starter statement; a failed retag rolls everything back. A restore reads first, then
        writes: it puts the source back on the rows it un-archives, and refuses the WHOLE restore before any write
        when a newer starter story holds the same reference (live with -RestoreNewsOverLive, or archived in the
        console so the news guard passes);
      - weather (the third Describe, #945): products and weather alerts, scoped to this exercise and the weather
        channel, in the same transaction, manifest and restore; no persona, account, outlet or zone statement;
      - evaluator notes (the last Describe, evaluator-tools 02): the preview counts them split at -Before; the archive
        is one pinned soft-delete UPDATE (DeletedAt only: no Version column), scoped to this exercise, in the posts'
        transaction and with their stamp; the manifest records the count; a restore un-archives that stamp only; an
        older manifest runs no note statement; without the EvaluatorNotes table the clear reports 0 and says why, and
        a restore warns and skips the notes (exit 0);
      - direct messages (the fourth Describe, direct-messages story 11): the preview counts them; the archive is one
        pinned soft-delete UPDATE on DmMessages, scoped to this exercise, in the posts' transaction and with their
        stamp; DmConversations and DmReadStates are never read or written; the manifest records the count; -WhatIf
        writes nothing; a restore un-archives only this exercise's rows of that run's stamp; a database without the
        DmMessages table (no DirectMessages migration) reports 0 and runs no DM statement, and a restore there warns
        and skips the messages.

.EXAMPLE
    Invoke-Pester scripts/uat/Clear-DemoContent.Tests.ps1 -Output Detailed
#>

BeforeAll {
    $script:ScriptFile = Join-Path $PSScriptRoot 'Clear-DemoContent.ps1'
    $script:ExerciseId = [guid] '6f1d2c3b-0a9e-4d8c-b7a6-5e4f3d2c1b0a'
    $script:Storyline = [guid] '0b5e7c1a-2d3f-4a6b-8c9d-1e2f3a4b5c6d'
    $script:Before = [DateTimeOffset]::Parse('2026-10-20T12:00:00Z')
    $script:ItemA = [guid] 'aaaaaaaa-0000-4000-8000-000000000001'
    $script:ItemB = [guid] 'bbbbbbbb-0000-4000-8000-000000000002'
    $script:ItemC = [guid] 'cccccccc-0000-4000-8000-000000000003'
    $script:LiveB = [guid] 'dddddddd-0000-4000-8000-000000000004'
    $script:DraftQueued = [guid] 'eeeeeeee-0000-4000-8000-000000000005'
    $script:DraftHeld = [guid] 'ffffffff-0000-4000-8000-000000000006'
    # The script's DM table check, exactly. Tests that set it aside compare with this (case-sensitive, whole string).
    $script:DmTableCheckSql = "SELECT CASE WHEN OBJECT_ID(N'dbo.DmMessages') IS NULL THEN 0 ELSE 1 END"
    $script:NotesTableCheckSql = "SELECT CASE WHEN OBJECT_ID(N'dbo.EvaluatorNotes') IS NULL THEN 0 ELSE 1 END"

    # Stand-ins for the script's own functions, so that Pester can mock them.
    function Open-DemoDatabase { }
    function Invoke-Sql { param([string] $Sql, [hashtable] $Parameters = @{}, $Transaction, [switch] $Scalar, [switch] $NonQuery) }

    function New-FakeDb {
        [pscustomobject]@{
            ExerciseId    = $script:ExerciseId
            Server        = 'sql-fake'
            Database      = 'sqldb-fake'
            OldPosts      = 3
            NewPosts      = 1
            # The preview's drafts, and the veto UPDATE's OUTPUT rows (the drafts it changed).
            Drafts        = @(
                [pscustomobject]@{ DraftId = $script:DraftQueued; Disposition = 0 }
                [pscustomobject]@{ DraftId = $script:DraftHeld; Disposition = 2 }
            )
            VetoedDrafts  = @(
                [pscustomobject]@{ DraftId = $script:DraftQueued; Disposition = 0 }
                [pscustomobject]@{ DraftId = $script:DraftHeld; Disposition = 2 }
            )
            # The preview (ImportedItemsSql): two to archive, one mid-publish, one created after -Before.
            ImportedItems = @(
                [pscustomobject]@{ Id = $script:ItemA; ExternalRef = 'INJ-001'; Status = 'pending'; CreatedBefore = 1; Publishing = 0; ClaimStuck = 0 }
                [pscustomobject]@{ Id = $script:ItemB; ExternalRef = 'INJ-002'; Status = 'fired'; CreatedBefore = 1; Publishing = 0; ClaimStuck = 0 }
                [pscustomobject]@{ Id = [guid]::NewGuid(); ExternalRef = 'INJ-003'; Status = 'firing'; CreatedBefore = 1; Publishing = 1; ClaimStuck = 0 }
                [pscustomobject]@{ Id = [guid]::NewGuid(); ExternalRef = 'INJ-004'; Status = 'pending'; CreatedBefore = 0; Publishing = 0; ClaimStuck = 0 }
            )
            # The archive UPDATE's OUTPUT rows.
            ArchivedItems = @(
                [pscustomobject]@{ Id = $script:ItemA; ExternalRef = 'INJ-001'; Status = 'pending' }
                [pscustomobject]@{ Id = $script:ItemB; ExternalRef = 'INJ-002'; Status = 'fired' }
            )
            # News (ContentItems, channel news): the preview's rows by status, and the count created after -Before.
            # None by default, so the run-sheet tests see exactly the statements they pin.
            News          = @()
            NewNews       = 0
            NewsRestored  = 0        # rows the news restore UPDATE reports
            LiveNews      = 0        # the restore guard's count: news articles live in the exercise now
            # Portal starter stories (#945): none by default, for the same reason.
            Starter       = @()      # the preview's rows { Headline; Status; Archived }
            StarterRetagged = -1     # rows the retag UPDATE reports (-1: as many as the preview listed)
            StarterTaken  = 0        # the restore's check: starter stories whose reference a newer row holds
            StarterBack   = 0        # rows the restore's source UPDATE reports
            # Weather (#945): none by default, for the same reason.
            Weather       = @()      # the preview's products { Status; Headline; CreatedBefore }
            WeatherAlerts = 0        # alerts to archive
            WeatherActive = 0        # ... of them not cleared yet
            NewsAlerts    = 0        # news alerts to archive (#1101)
            NewsActive    = 0
            NewsAlertsBack = 0
            WeatherBack   = @()      # the restore UPDATE's OUTPUT rows { Status }
            AlertsBack    = 0
            # The weather sample storm (weather-source 15): none by default, for the same reason.
            Sample        = @()      # the preview's rows { ExternalRef; Headline; Status; Archived }
            SampleRetagged = -1      # rows the retag UPDATE reports (-1: as many as the preview listed)
            SampleTaken   = 0        # the restore's check: storm items whose reference a newer row holds
            SampleBack    = 0        # rows the restore's source UPDATE reports
            # Direct messages (story 11): none by default, for the same reason.
            DmMessages    = 0        # live messages created before -Before (the preview's count and the archive's rows)
            DmConversations = 0      # ... in this many conversations
            DmKept        = 0        # live messages created since -Before
            DmBack        = 0        # rows the DM restore UPDATE reports
            DmTable       = $true    # whether the DmMessages table exists (the DirectMessages migration is applied)
            # Evaluator notes (evaluator-tools 02): none by default, for the same reason.
            Notes         = 0        # live notes created before -Before (the preview's count and the archive's rows)
            NotesKept     = 0        # live notes created since -Before
            NotesBack     = 0        # rows the notes restore UPDATE reports
            NotesTable    = $true    # whether the EvaluatorNotes table exists (its migration is applied)
            Restore       = @{}      # item id -> the status the restore UPDATE outputs (absent: it changes nothing)
            TakenBy       = @{}      # item id -> the live item holding its Inject #
            Fail          = $null    # a regex: the statement that throws
            CommitFails   = $false
            Calls         = [System.Collections.Generic.List[object]]::new()
            Log           = [System.Collections.Generic.List[string]]::new()
            Transaction   = $null
        }
    }

    function New-FakeConnection {
        $connection = [pscustomobject]@{ Name = 'fake' }
        $connection | Add-Member ScriptMethod BeginTransaction {
            $transaction = [pscustomobject]@{ Connection = $this }
            $transaction | Add-Member ScriptMethod Commit {
                if ($global:ClearFake.CommitFails) { $global:ClearFake.Log.Add('commit failed'); throw 'simulated commit failure' }
                $global:ClearFake.Log.Add('commit'); $this.Connection = $null
            }
            $transaction | Add-Member ScriptMethod Rollback { $global:ClearFake.Log.Add('rollback'); $this.Connection = $null }
            $global:ClearFake.Log.Add('begin')
            $global:ClearFake.Transaction = $transaction
            return $transaction
        }
        $connection | Add-Member ScriptMethod Close { $global:ClearFake.Log.Add('close') }
        return $connection
    }

    function Invoke-FakeSql {
        param([string] $Sql, [hashtable] $Parameters, $Transaction, [bool] $Scalar, [bool] $NonQuery)
        $fake = $global:ClearFake
        if (-not $Parameters) { $Parameters = @{} }     # a mock does not apply the stand-in's default
        $fake.Calls.Add([pscustomobject]@{ Sql = $Sql; Parameters = $Parameters.Clone(); Transaction = $Transaction; Scalar = $Scalar; NonQuery = $NonQuery })
        $fake.Log.Add(($Sql -split "`n")[0].Trim())
        if ($fake.Fail -and $Sql -match $fake.Fail) { throw 'simulated SQL failure' }
        switch -Regex ($Sql) {
            '^SELECT Id FROM Exercises WHERE Hostname' { return $fake.ExerciseId }
            '^SELECT @@SERVERNAME AS ServerName, DB_NAME\(\) AS DatabaseName$' { return [pscustomobject]@{ ServerName = $fake.Server; DatabaseName = $fake.Database } }
            '^SELECT COUNT\(\*\) FROM Posts .*CreatedWallClock < @before' { return $fake.OldPosts }
            '^SELECT COUNT\(\*\) FROM Posts .*CreatedWallClock >= @before' { return $fake.NewPosts }
            '^SELECT DraftId' { return $fake.Drafts }
            '^SELECT COUNT\(\*\) FROM EngineReviewItems' { return 0 }
            '^SELECT i\.Id, i\.ExternalRef' { return $fake.ImportedItems }
            '^UPDATE Posts SET DeletedAt = @stamp' { return $fake.OldPosts }
            '^UPDATE Posts SET DeletedAt = NULL' { return $fake.OldPosts }
            '^UPDATE EngineReviewItems SET Disposition = @vetoed OUTPUT' { return $fake.VetoedDrafts }
            '^UPDATE EngineReviewItems SET Disposition = @from' { return 1 }
            '^UPDATE i SET DeletedAt = @stamp' { return $fake.ArchivedItems }
            '^UPDATE i SET DeletedAt = NULL' {
                $status = $fake.Restore["$($Parameters['@id'])"]
                if ($status) { return [pscustomobject]@{ Status = $status } }
                return
            }
            '^SELECT TOP 1 live\.Id' { return $fake.TakenBy["$($Parameters['@id'])"] }
            '^UPDATE InjectQueueStates' { return 1 }
            '^SELECT Status, Headline,' { return $fake.Weather }
            '^SELECT COUNT\(\*\) AS Alerts' { if ($Parameters['@channel'] -ceq 'news') { return [pscustomobject]@{ Alerts = $fake.NewsAlerts; NotCleared = $fake.NewsActive } }; return [pscustomobject]@{ Alerts = $fake.WeatherAlerts; NotCleared = $fake.WeatherActive } }
            '^UPDATE a SET DeletedAt = @stamp' { return $(if ($Parameters['@channel'] -ceq 'news') { $fake.NewsAlerts } else { $fake.WeatherAlerts }) }
            '^UPDATE ChannelAlerts SET DeletedAt = NULL' { return $(if ($Parameters['@channel'] -ceq 'news') { $fake.NewsAlertsBack } else { $fake.AlertsBack }) }
            '^UPDATE ContentItems SET DeletedAt = NULL, Version = Version \+ 1 OUTPUT' { return $fake.WeatherBack }
            '^UPDATE ContentItems SET DeletedAt = @stamp' { if ($Parameters['@channel'] -ceq 'weather') { return @($fake.Weather | Where-Object CreatedBefore -eq 1).Count }; return [int] (($fake.News | Measure-Object -Property Items -Sum).Sum) }
            '^SELECT Status, COUNT\(\*\) AS Items\s+FROM ContentItems' { return $fake.News }
            '^SELECT COUNT\(\*\) FROM ContentItems .*CreatedWallClock >= @before' { return $fake.NewNews }
            '^UPDATE ContentItems SET DeletedAt = NULL, Version = Version \+ 1 WHERE' { return $fake.NewsRestored }
            '^SELECT COUNT\(\*\) FROM ContentItems WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt IS NULL$' { return $fake.LiveNews }
            '^SELECT ExternalRef, Headline, Status, CASE WHEN DeletedAt IS NULL' { return $fake.Sample }
            '^UPDATE ContentItems\s+SET ExternalSource = CONCAT\(@sample' { if ($fake.SampleRetagged -ge 0) { return $fake.SampleRetagged }; return @($fake.Sample).Count }
            '(?s)^SELECT COUNT\(\*\) FROM ContentItems AS r.*@sample' { return $fake.SampleTaken }
            '^UPDATE ContentItems SET ExternalSource = @sample' { return $fake.SampleBack }
            '^SELECT Headline, Status, CASE WHEN DeletedAt IS NULL' { return $fake.Starter }
            '^UPDATE ContentItems\s+SET ExternalSource = CONCAT' { if ($fake.StarterRetagged -ge 0) { return $fake.StarterRetagged }; return @($fake.Starter).Count }
            '^SELECT COUNT\(\*\) FROM ContentItems AS r' { return $fake.StarterTaken }
            '^UPDATE ContentItems SET ExternalSource = @starter' { return $fake.StarterBack }
            '^SELECT CASE WHEN OBJECT_ID\(N''dbo\.DmMessages''\) IS NULL THEN 0 ELSE 1 END$' { return $(if ($fake.DmTable) { 1 } else { 0 }) }
            # Without the table, SQL Server fails any statement on it; so does the fake.
            '\b(FROM|UPDATE) DmMessages\b' { if (-not $fake.DmTable) { throw "Invalid object name 'DmMessages'." } }
            '\bFROM DmMessages\b' { return [pscustomobject]@{ Messages = $fake.DmMessages; Conversations = $fake.DmConversations; Kept = $fake.DmKept } }
            '^UPDATE DmMessages SET DeletedAt = @stamp' { return $fake.DmMessages }
            '^UPDATE DmMessages SET DeletedAt = NULL' { return $fake.DmBack }
            '^SELECT CASE WHEN OBJECT_ID\(N''dbo\.EvaluatorNotes''\) IS NULL THEN 0 ELSE 1 END$' { return $(if ($fake.NotesTable) { 1 } else { 0 }) }
            '\b(FROM|UPDATE) EvaluatorNotes\b' { if (-not $fake.NotesTable) { throw "Invalid object name 'EvaluatorNotes'." } }
            '\bFROM EvaluatorNotes\b' { return [pscustomobject]@{ Notes = $fake.Notes; Kept = $fake.NotesKept } }
            '^UPDATE EvaluatorNotes SET DeletedAt = @stamp' { return $fake.Notes }
            '^UPDATE EvaluatorNotes SET DeletedAt = NULL' { return $fake.NotesBack }
            default { throw "Unexpected SQL: $Sql" }
        }
    }

    function Invoke-Clear {
        <#
            Runs the real script; returns { Records; Text; Error }. The output is collected as it streams, so a run
            that throws still shows what it printed. A throw is rethrown unless -AllowError.
        #>
        param([hashtable] $Arguments = @{}, [switch] $AllowError)
        $all = @{ ApiHost = 'fake.test'; KeepStorylineId = $script:Storyline; Before = $script:Before }
        foreach ($key in $Arguments.Keys) { $all[$key] = $Arguments[$key] }
        $records = [System.Collections.Generic.List[object]]::new()
        $failure = $null
        # The script ends without "exit" on its ordinary paths, which leaves $LASTEXITCODE as it was: 0 here.
        $global:LASTEXITCODE = 0
        try { & $script:ScriptFile @all *>&1 | ForEach-Object { $records.Add($_) } }
        catch { $failure = $_ }
        $code = $global:LASTEXITCODE
        if ($failure -and -not $AllowError) { throw $failure }
        [pscustomobject]@{ Records = $records; Text = ($records | ForEach-Object { "$_" }) -join "`n"; Error = $failure; Code = $code }
    }

    function Format-Sql([string] $Sql) { ($Sql -replace '\s+', ' ').Trim() }

    function Get-Call([string] $Pattern) { @($global:ClearFake.Calls | Where-Object { $_.Sql -match $Pattern }) }

    function Get-Manifest { @(Get-ChildItem -LiteralPath (Join-Path $TestDrive 'appdata') -Recurse -File -ErrorAction SilentlyContinue) }

    function New-RestoreManifest {
        param([object[]] $Items, [switch] $NoTarget, [string] $Database = 'sqldb-fake', [int] $News = -1, [int] $Weather = -1, [int] $WeatherAlerts = -1, [int] $Dm = -1, [int] $Starter = -1, [int] $Notes = -1, [int] $NewsAlerts = -1)
        $path = Join-Path $TestDrive 'restore-input.json'
        $manifest = [ordered]@{ exerciseId = "$script:ExerciseId" }
        if (-not $NoTarget) { $manifest['target'] = [ordered]@{ server = 'sql-fake'; database = $Database } }
        $manifest['archiveStamp'] = '2026-10-20T11:30:00.1230000+00:00'
        $manifest['postsArchived'] = 3
        $manifest['vetoedDrafts'] = @([ordered]@{ id = "$script:DraftQueued"; from = 0 })
        if ($null -ne $Items) { $manifest['importedItems'] = $Items }
        if ($News -ge 0) { $manifest['newsArchived'] = $News }
        if ($NewsAlerts -ge 0) { $manifest['newsAlertsArchived'] = $NewsAlerts }
        if ($Starter -ge 0) { $manifest['starterStoriesRetagged'] = $Starter }
        if ($Weather -ge 0) { $manifest['weatherArchived'] = $Weather }
        if ($WeatherAlerts -ge 0) { $manifest['weatherAlertsArchived'] = $WeatherAlerts }
        if ($Dm -ge 0) { $manifest['dmMessagesArchived'] = $Dm }
        if ($Notes -ge 0) { $manifest['evaluatorNotesArchived'] = $Notes }
        $manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $path
        return $path
    }
}

Describe 'Clear-DemoContent.ps1: imported run-sheet items' {
    BeforeEach {
        $global:ClearFake = New-FakeDb
        Mock Open-DemoDatabase { New-FakeConnection }
        Mock Invoke-Sql { Invoke-FakeSql -Sql $Sql -Parameters $Parameters -Transaction $Transaction -Scalar ([bool] $Scalar) -NonQuery ([bool] $NonQuery) }
        $script:SavedLocalAppData = $env:LOCALAPPDATA
        $env:LOCALAPPDATA = Join-Path $TestDrive 'appdata'
    }

    AfterEach {
        $env:LOCALAPPDATA = $script:SavedLocalAppData
        Get-ChildItem -LiteralPath $TestDrive -Recurse -File -ErrorAction SilentlyContinue | Remove-Item -Force
    }

    AfterAll {
        Remove-Variable -Name ClearFake -Scope Global -ErrorAction SilentlyContinue
    }

    Context 'Clear' {
        It 'archives the imported items and bumps the queue token inside the post archive''s transaction, then commits' {
            Invoke-Clear | Out-Null

            $fake = $global:ClearFake
            $fake.Transaction | Should -Not -BeNullOrEmpty
            $writes = @($fake.Calls | Where-Object Sql -Match '^UPDATE')
            $writes.Count | Should -Be 4
            foreach ($write in $writes) {
                [object]::ReferenceEquals($write.Transaction, $fake.Transaction) | Should -BeTrue -Because $write.Sql
            }
            @($fake.Log | Where-Object { $_ -match '^(begin|commit|rollback|close|UPDATE)' }) | Should -Be @(
                'begin'
                'UPDATE Posts SET DeletedAt = @stamp WHERE ExerciseId = @ex AND DeletedAt IS NULL AND CreatedWallClock < @before'
                'UPDATE EngineReviewItems SET Disposition = @vetoed OUTPUT deleted.DraftId, deleted.Disposition WHERE ExerciseId = @ex AND Disposition IN (0,2) AND StorylineId <> @current'
                'UPDATE i SET DeletedAt = @stamp, UpdatedAt = @stamp, Version = i.Version + 1'
                'UPDATE InjectQueueStates SET Version = Version + 1 WHERE ExerciseId = @ex'
                'commit'
                'close'
            )

            $posts = (Get-Call '^UPDATE Posts SET DeletedAt = @stamp')[0]
            $items = (Get-Call '^UPDATE i SET DeletedAt = @stamp')[0]
            $items.Parameters['@stamp'] | Should -Be $posts.Parameters['@stamp']
            $items.Parameters['@ex'] | Should -Be $script:ExerciseId
            $items.Parameters['@before'] | Should -Be $script:Before
            $items.Scalar | Should -BeFalse
            $items.NonQuery | Should -BeFalse -Because 'the OUTPUT rows are read, so the manifest names exactly what was archived'
            (Get-Call '^UPDATE InjectQueueStates')[0].Parameters['@ex'] | Should -Be $script:ExerciseId
        }

        It 'soft-deletes as the console''s Delete does, only live imported items of this exercise created before -Before, never one mid-publish' {
            Invoke-Clear | Out-Null

            # The whole statement, pinned: it was checked by hand against a real SQL Server (a scratch database with
            # the EF schema; that harness is not committed), so a change here needs that check again.
            $sql = (Get-Call '^UPDATE i SET DeletedAt = @stamp')[0].Sql
            Format-Sql $sql | Should -BeExactly (Format-Sql @'
UPDATE i SET DeletedAt = @stamp, UpdatedAt = @stamp, Version = i.Version + 1
OUTPUT inserted.Id, inserted.ExternalRef, inserted.Status
FROM InjectItems AS i
WHERE i.ExerciseId = @ex AND i.DeletedAt IS NULL AND i.ExternalRef IS NOT NULL AND i.CreatedAt < @before
  AND NOT EXISTS (SELECT 1 FROM InjectItemPosts AS p WITH (UPDLOCK, HOLDLOCK)
                  WHERE p.InjectItemId = i.Id AND p.ExerciseId = i.ExerciseId AND p.DeletedAt IS NULL AND p.ClaimedAt IS NOT NULL)
'@)
            ($sql -split 'WHERE', 2)[1] | Should -Not -Match 'Status' -Because 'every status is archived, fired included'
        }

        It 'the preview passes the claim lease and matches each claim check on the child''s exercise' {
            Invoke-Clear -Arguments @{ WhatIf = $true } | Out-Null

            $preview = (Get-Call '^SELECT i\.Id, i\.ExternalRef')[0]
            $preview.Parameters['@lease'] | Should -Be 60
            $preview.Sql | Should -Match 'CASE WHEN c\.OldestClaim < DATEADD\(SECOND, -@lease, SYSDATETIMEOFFSET\(\)\) THEN 1 ELSE 0 END AS ClaimStuck'
            $preview.Sql | Should -Match 'WHERE p\.InjectItemId = i\.Id AND p\.ExerciseId = i\.ExerciseId AND p\.DeletedAt IS NULL AND p\.ClaimedAt IS NOT NULL'
        }

        It 'every statement on InjectItems names this exercise and imported items only' {
            Invoke-Clear | Out-Null
            $global:ClearFake.Restore["$script:ItemA"] = 'pending'
            $global:ClearFake.TakenBy["$script:ItemB"] = $script:LiveB
            Invoke-Clear @{ RestoreManifest = (New-RestoreManifest -Items @(
                        [ordered]@{ id = "$script:ItemA"; externalRef = 'INJ-001'; status = 'pending' }
                        [ordered]@{ id = "$script:ItemB"; externalRef = 'INJ-002'; status = 'fired' })) } | Out-Null

            $onItems = @($global:ClearFake.Calls | Where-Object Sql -Match '\bInjectItems\b')
            $onItems.Count | Should -Be 5      # preview, archive; then restore A, restore B, and who holds B's Inject #
            foreach ($call in $onItems) {
                $call.Sql | Should -Match 'i\.ExerciseId = @ex' -Because $call.Sql
                $call.Sql | Should -Match 'i\.ExternalRef IS NOT NULL' -Because $call.Sql
                $call.Parameters['@ex'] | Should -Be $script:ExerciseId
            }
            foreach ($call in $global:ClearFake.Calls | Where-Object Sql -Match '\bInjectItemPosts\b') {
                $call.Sql | Should -Match 'p\.ExerciseId = i\.ExerciseId' -Because $call.Sql
            }
        }

        It 'the summary lists the imported items to archive, the one left alone mid-publish, and the one kept' {
            $run = Invoke-Clear

            $run.Text | Should -Match 'Exercise 6f1d2c3b-0a9e-4d8c-b7a6-5e4f3d2c1b0a \(fake\.test\) on sql-fake/sqldb-fake;'
            $run.Text | Should -Match 'Imported run-sheet items to archive \(MSEL, any status\):\s+2\s+\(kept, created since: 1\)'
            $run.Text | Should -Match 'Inject # \(status\): INJ-001 \(pending\), INJ-002 \(fired\)'
            $run.Text | Should -Match 'PUBLISHING a post right now, left alone:\s+1\s+\(Inject # INJ-003; run again in a few seconds\)'
            $run.Text | Should -Not -Match 'claim stuck'
            $run.Text | Should -Match 'Archived 3 post\(s\) and 2 imported run-sheet item\(s\); vetoed 2 stale draft\(s\)\.'
        }

        It 'a claim older than the lease is reported as stuck, with what to do, instead of "run again in a few seconds"' {
            $global:ClearFake.ImportedItems[2].ClaimStuck = 1

            $run = Invoke-Clear -Arguments @{ WhatIf = $true }

            $run.Text | Should -Match 'with a STUCK claim, left alone:\s+1\s+\(Inject # INJ-003 \(firing\)\)'
            $run.Text | Should -Match 'claim stuck \(over 60 s\): Release/Retry it in the console, then run again\. A firing item settles by itself once PAUSE INJECTS and FREEZE are off\.'
            $run.Text | Should -Not -Match 'run again in a few seconds'
        }

        It 'warns that archiving a firing item stops its unreleased posts' {
            $global:ClearFake.ImportedItems[1].Status = 'firing'

            (Invoke-Clear -Arguments @{ WhatIf = $true }).Text | Should -Match '1 of them still FIRING: archiving stops the posts they have not released yet\.'
        }

        It 'the manifest records the database and exactly the drafts and items the UPDATEs changed (their OUTPUT)' {
            $global:ClearFake.ArchivedItems = @($global:ClearFake.ArchivedItems[1])    # the preview said two; one changed
            $global:ClearFake.VetoedDrafts = @($global:ClearFake.VetoedDrafts[1])      # a draft vetoed in the console meanwhile

            $run = Invoke-Clear

            $files = Get-Manifest
            $files.Count | Should -Be 1
            $manifest = Get-Content -LiteralPath $files[0].FullName -Raw | ConvertFrom-Json
            $manifest.exerciseId | Should -Be "$script:ExerciseId"
            $manifest.target.server | Should -Be 'sql-fake'
            $manifest.target.database | Should -Be 'sqldb-fake'
            @($manifest.importedItems).Count | Should -Be 1
            $manifest.importedItems[0].id | Should -Be "$script:ItemB"
            $manifest.importedItems[0].externalRef | Should -Be 'INJ-002'
            $manifest.importedItems[0].status | Should -Be 'fired'
            @($manifest.vetoedDrafts).Count | Should -Be 1
            $manifest.vetoedDrafts[0].id | Should -Be "$script:DraftHeld"
            $manifest.vetoedDrafts[0].from | Should -Be 2
            ([DateTimeOffset] $manifest.archiveStamp) | Should -Be (Get-Call '^UPDATE i SET DeletedAt = @stamp')[0].Parameters['@stamp']
            $run.Text | Should -Match 'Archived 3 post\(s\) and 1 imported run-sheet item\(s\); vetoed 1 stale draft\(s\)\.'
        }

        It 'the undo hint for a UAT run repeats the target parameters given, and never mentions -ConnectionString' {
            $run = Invoke-Clear -Arguments @{ ApiHost = 'app-pulse-api-uat-dynamis.azurewebsites.net' }

            $run.Text | Should -Match '(?m)^Undo with:  pwsh .*Clear-DemoContent\.ps1 -RestoreManifest ".*\.json" -ApiHost ''app-pulse-api-uat-dynamis\.azurewebsites\.net''$' -Because 'a bound -ApiHost is repeated'
            $run.Text | Should -Not -Match '-ConnectionString'
        }

        It '-WhatIf lists the imported items and writes nothing' {
            $run = Invoke-Clear -Arguments @{ WhatIf = $true }

            $run.Text | Should -Match 'Imported run-sheet items to archive \(MSEL, any status\):\s+2'
            $run.Text | Should -Match 'WhatIf: nothing changed\.'
            Get-Call '^UPDATE' | Should -BeNullOrEmpty
            $global:ClearFake.Log | Should -Not -Contain 'begin'
            Get-Manifest | Should -BeNullOrEmpty
        }

        It 'does not bump the queue token when no imported item was archived' {
            $global:ClearFake.ImportedItems = @()
            $global:ClearFake.ArchivedItems = @()

            $run = Invoke-Clear

            Get-Call '^UPDATE InjectQueueStates' | Should -BeNullOrEmpty
            @((Get-Content -LiteralPath (Get-Manifest)[0].FullName -Raw | ConvertFrom-Json).importedItems).Count | Should -Be 0
            $run.Text | Should -Match 'Archived 3 post\(s\) and 0 imported run-sheet item\(s\)'
        }

        It 'imported items alone are enough to clear' {
            $global:ClearFake.OldPosts = 0
            $global:ClearFake.Drafts = @()
            $global:ClearFake.VetoedDrafts = @()

            $run = Invoke-Clear

            $run.Text | Should -Not -Match 'Nothing to clear'
            Get-Call '^UPDATE i SET DeletedAt = @stamp' | Should -HaveCount 1
            $global:ClearFake.Log | Should -Contain 'commit'
        }

        It 'nothing to clear when there are no posts, drafts or imported items' {
            $global:ClearFake.OldPosts = 0
            $global:ClearFake.Drafts = @()
            $global:ClearFake.ImportedItems = @()

            (Invoke-Clear).Text | Should -Match 'Nothing to clear\.'
            $global:ClearFake.Log | Should -Not -Contain 'begin'
            Get-Call '^UPDATE' | Should -BeNullOrEmpty
        }

        It 'a failure archiving the items rolls back the post archive too and leaves no manifest' {
            $global:ClearFake.Fail = '^UPDATE i SET DeletedAt = @stamp'

            $run = Invoke-Clear -AllowError

            "$($run.Error)" | Should -Match 'simulated SQL failure'
            $global:ClearFake.Log | Should -Contain 'rollback'
            $global:ClearFake.Log | Should -Not -Contain 'commit'
            Get-Manifest | Should -BeNullOrEmpty
        }

        It 'a manifest write that fails part-way rolls back and removes the partial manifest' {
            Mock Set-Content { [System.IO.File]::WriteAllText($Path[0], '{ "exerciseId": '); throw 'simulated disk full' }

            $run = Invoke-Clear -AllowError

            "$($run.Error)" | Should -Match 'simulated disk full'
            $global:ClearFake.Log | Should -Contain 'rollback'
            $global:ClearFake.Log | Should -Not -Contain 'commit'
            Get-Manifest | Should -BeNullOrEmpty
        }

        It 'a commit that throws keeps the manifest (the outcome is unknown) and says so' {
            $global:ClearFake.CommitFails = $true

            $run = Invoke-Clear -AllowError

            "$($run.Error)" | Should -Match 'simulated commit failure'
            $files = Get-Manifest
            $files.Count | Should -Be 1
            $run.Text | Should -Match "The commit failed or its answer was lost, so whether this clear landed is unknown\. Kept the manifest: .*$([regex]::Escape($files[0].Name))"
            $run.Text | Should -Match 'Run -WhatIf to see what is still live before restoring from it\.'
            $run.Text | Should -Not -Match 'Undo with'
            $global:ClearFake.Log | Should -Contain 'commit failed'
        }
    }

    Context 'Restore' {
        It 'restores the items in the restore transaction, bumps the queue token, and skips and reports one whose Inject # is taken' {
            $global:ClearFake.Restore["$script:ItemA"] = 'pending'
            $global:ClearFake.TakenBy["$script:ItemB"] = $script:LiveB
            $path = New-RestoreManifest -Items @(
                [ordered]@{ id = "$script:ItemA"; externalRef = 'INJ-001'; status = 'pending' }
                [ordered]@{ id = "$script:ItemB"; externalRef = 'INJ-002'; status = 'fired' }
                [ordered]@{ id = "$script:ItemC"; externalRef = 'INJ-003'; status = 'held' }
            )

            $run = Invoke-Clear -Arguments @{ RestoreManifest = $path }

            $restores = Get-Call '^UPDATE i SET DeletedAt = NULL'
            $restores.Count | Should -Be 3
            @($restores | ForEach-Object { "$($_.Parameters['@id'])" }) | Should -Be @("$script:ItemA", "$script:ItemB", "$script:ItemC")
            foreach ($call in $restores) {
                $call.Parameters['@stamp'] | Should -Be ([DateTimeOffset] '2026-10-20T11:30:00.1230000+00:00')
                $call.NonQuery | Should -BeFalse -Because 'its OUTPUT says whether the item was firing'
                # Pinned whole, like the archive: never restore over a live item holding the same Inject #.
                Format-Sql $call.Sql | Should -BeExactly (Format-Sql @'
UPDATE i SET DeletedAt = NULL, UpdatedAt = @now, Version = i.Version + 1
OUTPUT inserted.Status
FROM InjectItems AS i
WHERE i.Id = @id AND i.ExerciseId = @ex AND i.DeletedAt = @stamp AND i.ExternalRef IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM InjectItems AS live WHERE live.ExerciseId = i.ExerciseId AND live.ExternalRef = i.ExternalRef AND live.DeletedAt IS NULL)
'@)
            }
            @(Get-Call '^SELECT TOP 1 live\.Id' | ForEach-Object { "$($_.Parameters['@id'])" }) | Should -Be @("$script:ItemB", "$script:ItemC")
            Get-Call '^UPDATE InjectQueueStates' | Should -HaveCount 1
            foreach ($call in $global:ClearFake.Calls | Where-Object Sql -Match '^UPDATE|^SELECT TOP 1 live') {
                [object]::ReferenceEquals($call.Transaction, $global:ClearFake.Transaction) | Should -BeTrue -Because $call.Sql
            }
            @($global:ClearFake.Log | Where-Object { $_ -in 'begin', 'commit', 'rollback' }) | Should -Be @('begin', 'commit')

            $run.Text | Should -Match 'Restored 3 post\(s\), 1 draft\(s\) and 1 imported run-sheet item\(s\)'
            $run.Text | Should -Match "Not restored: Inject # INJ-002 \(item $script:ItemB\): live item $script:LiveB \(a newer import\) holds that Inject #, so it stays archived\."
            $run.Text | Should -Match "Not restored: Inject # INJ-003 \(item $script:ItemC\): no longer archived by that run"
            $run.Text | Should -Not -Match 'Not restored: Inject # INJ-001'
            $run.Text | Should -Not -Match 'publishes its remaining posts'
        }

        It 'warns about each restored item that was firing' {
            $global:ClearFake.Restore["$script:ItemA"] = 'firing'
            $global:ClearFake.Restore["$script:ItemB"] = 'fired'
            $path = New-RestoreManifest -Items @(
                [ordered]@{ id = "$script:ItemA"; externalRef = 'INJ-001'; status = 'firing' }
                [ordered]@{ id = "$script:ItemB"; externalRef = 'INJ-002'; status = 'fired' }
            )

            $run = Invoke-Clear -Arguments @{ RestoreManifest = $path }

            $run.Text | Should -Match 'Restored 3 post\(s\), 1 draft\(s\) and 2 imported run-sheet item\(s\)'
            $warnings = @($run.Records | Where-Object { $_ -is [System.Management.Automation.InformationRecord] -and $_.MessageData.ForegroundColor -eq 'Yellow' } | ForEach-Object { "$($_.MessageData)" })
            $warnings | Should -Be @('  Inject # INJ-001 was firing when archived: Hold, then Release it in the console to resume its remaining posts (a SQL restore does not wake the burst runner).')
        }

        It 'refuses a manifest from another database and writes nothing' {
            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -Items @() -Database 'sqldb-scratch') } -AllowError

            "$($run.Error)" | Should -Match 'That manifest was written on sql-fake/sqldb-scratch, but this run is connected to sql-fake/sqldb-fake\. Restore it with the same connection as the run that wrote it'
            $global:ClearFake.Log | Should -Not -Contain 'begin'
            Get-Call '^UPDATE' | Should -BeNullOrEmpty
        }

        It 'an older manifest without a database proceeds as before, with a note' {
            $global:ClearFake.Restore["$script:ItemA"] = 'pending'

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -NoTarget -Items @([ordered]@{ id = "$script:ItemA"; externalRef = 'INJ-001'; status = 'pending' })) }

            $run.Text | Should -Match 'This manifest does not record its database \(it predates that check\); restoring into sql-fake/sqldb-fake\.'
            $run.Text | Should -Match 'Restored 3 post\(s\), 1 draft\(s\) and 1 imported run-sheet item\(s\)'
        }

        It 'does not bump the queue token when no item was restored' {
            $global:ClearFake.TakenBy["$script:ItemB"] = $script:LiveB

            Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -Items @([ordered]@{ id = "$script:ItemB"; externalRef = 'INJ-002'; status = 'fired' })) } | Out-Null

            Get-Call '^UPDATE InjectQueueStates' | Should -BeNullOrEmpty
            $global:ClearFake.Log | Should -Contain 'commit'
        }

        It 'an older manifest without importedItems restores posts and drafts and touches no inject item' {
            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -Items $null) }

            $run.Text | Should -Match 'Restored 3 post\(s\), 1 draft\(s\) and 0 imported run-sheet item\(s\)'
            Get-Call 'InjectItems|InjectQueueStates' | Should -BeNullOrEmpty
            $global:ClearFake.Log | Should -Contain 'commit'
        }

        It 'refuses a manifest for another exercise and writes nothing' {
            $global:ClearFake.ExerciseId = [guid]::NewGuid()

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -Items @()) } -AllowError

            "$($run.Error)" | Should -Match 'That manifest is for exercise'
            $global:ClearFake.Log | Should -Not -Contain 'begin'
            Get-Call '^UPDATE' | Should -BeNullOrEmpty
        }

        It '-WhatIf with -RestoreManifest is refused before connecting: no UPDATE, no begin, no commit' {
            $global:ClearFake.DmBack = 7

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 1 -Weather 2 -WeatherAlerts 3 -Dm 7); WhatIf = $true } -AllowError

            "$($run.Error)" | Should -Match '-WhatIf is not supported with -RestoreManifest; nothing was changed\.'
            Should -Invoke Open-DemoDatabase -Times 0 -Exactly
            $global:ClearFake.Calls | Should -BeNullOrEmpty
            $global:ClearFake.Log | Should -Not -Contain 'begin'
            $global:ClearFake.Log | Should -Not -Contain 'commit'
            Get-Call '^UPDATE' | Should -BeNullOrEmpty
        }
    }

    Context '-ConnectionString' {
        It 'is never printed: not in any stream (verbose and debug included), the undo hint, the manifest or $Error' {
            $marker = 'MARKER-' + [guid]::NewGuid().ToString('N')
            $connectionString = "Server=tcp:scratch.test,1433;Initial Catalog=scratch;User Id=sa;Password=$marker"
            $Error.Clear()

            $clear = Invoke-Clear -Arguments @{ ConnectionString = $connectionString; ApiHost = 'scratch.test'; Verbose = $true; Debug = $true }
            $manifestFile = (Get-Manifest)[0].FullName
            $global:ClearFake.Restore["$script:ItemA"] = 'firing'
            $restore = Invoke-Clear -Arguments @{ ConnectionString = $connectionString; ApiHost = 'scratch.test'; RestoreManifest = $manifestFile; Verbose = $true; Debug = $true }
            $global:ClearFake.Server = 'sql-elsewhere'
            $refused = Invoke-Clear -Arguments @{ ConnectionString = $connectionString; ApiHost = 'scratch.test'; RestoreManifest = $manifestFile; Verbose = $true; Debug = $true } -AllowError
            $global:ClearFake.Fail = '^UPDATE i SET DeletedAt = @stamp'
            $global:ClearFake.Server = 'sql-fake'
            $failed = Invoke-Clear -Arguments @{ ConnectionString = $connectionString; ApiHost = 'scratch.test'; Verbose = $true; Debug = $true } -AllowError

            $refused.Error | Should -Not -BeNullOrEmpty
            $failed.Error | Should -Not -BeNullOrEmpty
            $clear.Text | Should -Match "Undo with:  pwsh .*-RestoreManifest `".*\.json`" -ApiHost 'scratch\.test' -ConnectionString <the same -ConnectionString as this run>"
            foreach ($run in $clear, $restore, $refused, $failed) {
                $run.Text | Should -Not -Match $marker
                "$($run.Error)" | Should -Not -Match $marker
            }
            Get-Content -LiteralPath $manifestFile -Raw | Should -Not -Match $marker
            $everything = (@($Error) | ForEach-Object {
                    ($_ | Out-String) + ($_ | Get-Error | Out-String) + ($_ | Format-List * -Force | Out-String) + [string] $_.TargetObject
                    if ($_ -is [System.Management.Automation.ErrorRecord] -and $_.InvocationInfo) { ($_.InvocationInfo | Format-List * -Force | Out-String) + ($_.InvocationInfo.BoundParameters | Out-String) }
                }) -join "`n"
            $everything | Should -Not -Match $marker
            (Get-Error | Out-String) | Should -Not -Match $marker
            Should -Invoke Open-DemoDatabase -Times 4 -Exactly
        }
    }
}

Describe 'Clear-DemoContent.ps1: news articles' {
    BeforeEach {
        $global:ClearFake = New-FakeDb
        $global:ClearFake.News = @(
            [pscustomobject]@{ Status = 'draft'; Items = 1 }
            [pscustomobject]@{ Status = 'published'; Items = 7 }
            [pscustomobject]@{ Status = 'retracted'; Items = 1 }
        )
        $global:ClearFake.NewNews = 2
        Mock Open-DemoDatabase { New-FakeConnection }
        Mock Invoke-Sql { Invoke-FakeSql -Sql $Sql -Parameters $Parameters -Transaction $Transaction -Scalar ([bool] $Scalar) -NonQuery ([bool] $NonQuery) }
        $script:SavedLocalAppData = $env:LOCALAPPDATA
        $env:LOCALAPPDATA = Join-Path $TestDrive 'appdata'
    }

    AfterEach {
        $env:LOCALAPPDATA = $script:SavedLocalAppData
        Get-ChildItem -LiteralPath $TestDrive -Recurse -File -ErrorAction SilentlyContinue | Remove-Item -Force
    }

    AfterAll {
        Remove-Variable -Name ClearFake -Scope Global -ErrorAction SilentlyContinue
    }

    Context 'Clear' {
        It 'the preview counts the news articles to archive by status, and the ones kept' {
            $run = Invoke-Clear -Arguments @{ WhatIf = $true }

            $run.Text | Should -Match 'News articles to archive \(channel news, any status\):\s+9\s+\(kept, created since: 2\)'
            $run.Text | Should -Match 'by status: draft 1, published 7, retracted 1'
            $counts = (Get-Call '^SELECT Status, COUNT')[0]
            $counts.Parameters['@ex'] | Should -Be $script:ExerciseId
            $counts.Parameters['@channel'] | Should -BeExactly 'news'
            $counts.Parameters['@before'] | Should -Be $script:Before
        }

        It '-WhatIf writes nothing: no UPDATE, no transaction, no manifest' {
            $run = Invoke-Clear -Arguments @{ WhatIf = $true }

            $run.Text | Should -Match 'WhatIf: nothing changed\.'
            Get-Call '^UPDATE' | Should -BeNullOrEmpty
            $global:ClearFake.Log | Should -Not -Contain 'begin'
            Get-Manifest | Should -BeNullOrEmpty
        }

        It 'archives the news inside the post archive''s transaction, with the same stamp, before the commit' {
            Invoke-Clear | Out-Null

            $fake = $global:ClearFake
            $writes = @($fake.Calls | Where-Object Sql -Match '^UPDATE')
            $writes.Count | Should -Be 5
            foreach ($write in $writes) { [object]::ReferenceEquals($write.Transaction, $fake.Transaction) | Should -BeTrue -Because $write.Sql }
            @($fake.Log | Where-Object { $_ -match '^(begin|commit|rollback|close|UPDATE)' }) | Should -Be @(
                'begin'
                'UPDATE Posts SET DeletedAt = @stamp WHERE ExerciseId = @ex AND DeletedAt IS NULL AND CreatedWallClock < @before'
                'UPDATE EngineReviewItems SET Disposition = @vetoed OUTPUT deleted.DraftId, deleted.Disposition WHERE ExerciseId = @ex AND Disposition IN (0,2) AND StorylineId <> @current'
                'UPDATE i SET DeletedAt = @stamp, UpdatedAt = @stamp, Version = i.Version + 1'
                'UPDATE InjectQueueStates SET Version = Version + 1 WHERE ExerciseId = @ex'
                'UPDATE ContentItems SET DeletedAt = @stamp, Version = Version + 1 WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt IS NULL AND CreatedWallClock < @before'
                'commit'
                'close'
            )
            $news = (Get-Call '^UPDATE ContentItems SET DeletedAt = @stamp')[0]
            $news.Parameters['@stamp'] | Should -Be (Get-Call '^UPDATE Posts SET DeletedAt = @stamp')[0].Parameters['@stamp']
            $news.Parameters['@ex'] | Should -Be $script:ExerciseId
            $news.Parameters['@channel'] | Should -BeExactly 'news'
            $news.Parameters['@before'] | Should -Be $script:Before
            $news.NonQuery | Should -BeTrue
        }

        It 'soft-deletes as the staff page''s Delete does (DeletedAt, Version + 1), whatever the status' {
            Invoke-Clear | Out-Null

            # The whole statement, pinned. Checked by hand against a real SQL Server (a scratch LocalDB with the EF
            # schema, #945; that harness is not committed), so a change here needs that check again.
            $sql = (Get-Call '^UPDATE ContentItems SET DeletedAt = @stamp')[0].Sql
            Format-Sql $sql | Should -BeExactly 'UPDATE ContentItems SET DeletedAt = @stamp, Version = Version + 1 WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt IS NULL AND CreatedWallClock < @before'
            $sql | Should -Not -Match 'Status' -Because 'every status is archived: drafts, scheduled, published and retracted'
        }

        It 'every statement on ContentItems names this exercise and the news channel, and no other content table is touched' {
            Invoke-Clear | Out-Null
            $global:ClearFake.NewsRestored = 9
            Invoke-Clear @{ RestoreManifest = (New-RestoreManifest -News 9) } | Out-Null

            $onContent = @($global:ClearFake.Calls | Where-Object { $_.Sql -match '\bContentItems\b' -and $_.Sql -notmatch '\bChannelAlerts\b' -and $_.Parameters['@channel'] -cne 'weather' })
            $onContent.Count | Should -Be 8      # counts by status, kept, starter stories, archive; then the restore's guard read, starter check, restore, starter source
            foreach ($call in $onContent) {
                $call.Sql | Should -Match 'ExerciseId = @ex AND (r\.)?ChannelId = @channel' -Because $call.Sql
                $call.Parameters['@ex'] | Should -Be $script:ExerciseId
                $call.Parameters['@channel'] | Should -BeExactly 'news'
            }
            @($global:ClearFake.Calls | Where-Object Sql -Match '\b(Outlets|ContentItemRevisions|ContentItemMedia)\b') | Should -BeNullOrEmpty
            @($global:ClearFake.Calls | Where-Object Sql -Match '\bDELETE\b') | Should -BeNullOrEmpty -Because 'nothing is ever deleted'
        }

        It 'the manifest records how many news articles the UPDATE archived, and the summary says so' {
            $run = Invoke-Clear

            $manifest = Get-Content -LiteralPath (Get-Manifest)[0].FullName -Raw | ConvertFrom-Json
            $manifest.newsArchived | Should -Be 9
            $run.Text | Should -Match 'Archived 9 news article\(s\) and 0 news alert\(s\)\. Seed them again with Seed-DemoNews\.ps1\.'
        }

        It 'news alone is enough to clear' {
            $global:ClearFake.OldPosts = 0
            $global:ClearFake.Drafts = @()
            $global:ClearFake.VetoedDrafts = @()
            $global:ClearFake.ImportedItems = @()
            $global:ClearFake.ArchivedItems = @()

            $run = Invoke-Clear

            $run.Text | Should -Not -Match 'Nothing to clear'
            Get-Call '^UPDATE ContentItems SET DeletedAt = @stamp' | Should -Not -BeNullOrEmpty
            $global:ClearFake.Log | Should -Contain 'commit'
        }

        It 'no news to archive: no UPDATE on ContentItems, and the manifest records 0' {
            $global:ClearFake.News = @()

            $run = Invoke-Clear

            $run.Text | Should -Match 'News articles to archive \(channel news, any status\):\s+0\s'
            Get-Call '^UPDATE ContentItems' | Should -BeNullOrEmpty
            (Get-Content -LiteralPath (Get-Manifest)[0].FullName -Raw | ConvertFrom-Json).newsArchived | Should -Be 0
        }

        It '-KeepNews runs no statement on ContentItems at all, and says news was left alone' {
            $run = Invoke-Clear -Arguments @{ KeepNews = $true }

            @($global:ClearFake.Calls | Where-Object { $_.Sql -match '\bContentItems\b' -and $_.Parameters['@channel'] -cne 'weather' }) | Should -BeNullOrEmpty
            $run.Text | Should -Match 'News articles: left alone \(-KeepNews\)'
            $run.Text | Should -Not -Match 'Archived \d+ news article'
            (Get-Content -LiteralPath (Get-Manifest)[0].FullName -Raw | ConvertFrom-Json).newsArchived | Should -Be 0
            $run.Text | Should -Match 'Archived 3 post\(s\)'
        }

        It 'a failing news archive rolls the whole clear back and leaves no manifest' {
            $global:ClearFake.Fail = '^UPDATE ContentItems SET DeletedAt = @stamp'

            $run = Invoke-Clear -AllowError

            $run.Error | Should -Not -BeNullOrEmpty
            $global:ClearFake.Log | Should -Contain 'rollback'
            $global:ClearFake.Log | Should -Not -Contain 'commit'
            Get-Manifest | Should -BeNullOrEmpty
        }
    }

    Context 'Restore' {
        It 'un-archives the news of this exercise, the news channel and that run''s stamp, inside the restore''s transaction' {
            $global:ClearFake.NewsRestored = 9

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 9) }

            $restore = (Get-Call '^UPDATE ContentItems SET DeletedAt = NULL')[0]
            Format-Sql $restore.Sql | Should -BeExactly 'UPDATE ContentItems SET DeletedAt = NULL, Version = Version + 1 WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt = @stamp'
            $restore.Parameters['@ex'] | Should -Be $script:ExerciseId
            $restore.Parameters['@channel'] | Should -BeExactly 'news'
            $restore.Parameters['@stamp'] | Should -Be ([DateTimeOffset] '2026-10-20T11:30:00.1230000+00:00')
            [object]::ReferenceEquals($restore.Transaction, $global:ClearFake.Transaction) | Should -BeTrue
            $restore.NonQuery | Should -BeTrue
            $run.Text | Should -Match 'Restored 9 of 9 news article\(s\)\.'
            $global:ClearFake.Log | Should -Contain 'commit'
        }

        It 'says so when fewer articles come back than the run archived' {
            $global:ClearFake.NewsRestored = 7

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 9) }

            $run.Text | Should -Match 'Restored 7 of 9 news article\(s\)\.'
        }

        It 'a manifest without newsArchived (an older one), or with 0, runs no news statement' {
            Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest) } | Out-Null
            Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 0) } | Out-Null

            @($global:ClearFake.Calls | Where-Object { $_.Sql -match '\bContentItems\b' -and $_.Parameters['@channel'] -cne 'weather' }) | Should -BeNullOrEmpty
        }

        It '-KeepNews on a restore leaves the news archived and says so' {
            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 9); KeepNews = $true }

            @($global:ClearFake.Calls | Where-Object { $_.Sql -match '\bContentItems\b' -and $_.Parameters['@channel'] -cne 'weather' }) | Should -BeNullOrEmpty
            $run.Text | Should -Match 'left archived \(-KeepNews\)'
        }
    }

    Context 'Restore guard: live news' {
        It 'counts the live news of this exercise and channel first: a pinned SELECT, in the transaction, before the restore' {
            $global:ClearFake.NewsRestored = 9

            Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 9) } | Out-Null

            $guard = @(Get-Call '^SELECT COUNT\(\*\) FROM ContentItems WHERE')
            $guard.Count | Should -Be 1
            Format-Sql $guard[0].Sql | Should -BeExactly 'SELECT COUNT(*) FROM ContentItems WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt IS NULL'
            $guard[0].Parameters.Count | Should -Be 2
            $guard[0].Parameters['@ex'] | Should -Be $script:ExerciseId
            $guard[0].Parameters['@channel'] | Should -BeExactly 'news'
            $guard[0].Scalar | Should -BeTrue
            [object]::ReferenceEquals($guard[0].Transaction, $global:ClearFake.Transaction) | Should -BeTrue
            $log = @($global:ClearFake.Log)
            $log.IndexOf('SELECT COUNT(*) FROM ContentItems WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt IS NULL') | Should -BeLessThan ($log.IndexOf(($log -like 'UPDATE ContentItems SET DeletedAt = NULL*')[0]))
            ($log -like 'UPDATE ContentItems SET DeletedAt = NULL*').Count | Should -Be 1 -Because 'no live news: the restore goes ahead'
        }

        It 'live news in the exercise: the news part is refused (no UPDATE on ContentItems) and the message says why and what to do' {
            $global:ClearFake.LiveNews = 9
            $global:ClearFake.NewsRestored = 9

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 9) }

            Get-Call '^UPDATE ContentItems' | Should -BeNullOrEmpty
            $run.Text | Should -Match 'News: NOT restored\. The manifest archived 9 article\(s\), but 9 news article\(s\) are live in this exercise now \(seeded or written since that clear\)\. Restoring over them would leave two copies of each story live'
            $run.Text | Should -Match 'delete the live articles in /staff/content \(retract a published one first\), then run this same restore again'
            $run.Text | Should -Match 'Or pass -RestoreNewsOverLive'
            $run.Text | Should -Not -Match 'Restored \d+ of 9 news'
        }

        It 'a refused news restore ends with exit code 2 and says the restore is incomplete, after the commit and with the connection closed' {
            $global:ClearFake.LiveNews = 9

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 9) }

            $run.Code | Should -Be 2
            $run.Error | Should -BeNullOrEmpty -Because 'it is an exit code, not a thrown error'
            $run.Text | Should -Match 'RESTORE INCOMPLETE: the news was not restored \(exit code 2\)\. Everything else above was restored and committed\.'
            $log = @($global:ClearFake.Log)
            $log | Should -Contain 'commit'
            $log | Should -Not -Contain 'rollback'
            $log[-1] | Should -Be 'close' -Because 'the finally block still closes the connection'
        }

        It 'every restore that is not refused keeps exit code 0: no live news, -RestoreNewsOverLive, -KeepNews, a manifest with no news' {
            $global:ClearFake.NewsRestored = 9
            (Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 9) }).Code | Should -Be 0
            $global:ClearFake.LiveNews = 9
            (Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 9); RestoreNewsOverLive = $true }).Code | Should -Be 0
            (Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 9); KeepNews = $true }).Code | Should -Be 0
            (Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 0) }).Code | Should -Be 0
            (Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest) }).Code | Should -Be 0
        }

        It 'a refused news restore leaves the rest of the restore exactly as it is: posts and run-sheet items restored, committed' {
            $global:ClearFake.LiveNews = 1
            $global:ClearFake.Restore = @{ "$script:ItemA" = 'pending' }

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 9 -Items @([ordered]@{ id = "$script:ItemA"; externalRef = 'INJ-001'; status = 'pending' })) }

            Get-Call '^UPDATE Posts SET DeletedAt = NULL' | Should -Not -BeNullOrEmpty
            Get-Call '^UPDATE i SET DeletedAt = NULL' | Should -Not -BeNullOrEmpty
            $run.Text | Should -Match 'Restored 3 post\(s\), 1 draft\(s\) and 1 imported run-sheet item\(s\)'
            $global:ClearFake.Log | Should -Contain 'commit'
            $global:ClearFake.Log | Should -Not -Contain 'rollback'
            $run.Error | Should -BeNullOrEmpty
        }

        It '-RestoreNewsOverLive restores the news anyway (the same pinned UPDATE) and warns that a story may be live twice' {
            $global:ClearFake.LiveNews = 9
            $global:ClearFake.NewsRestored = 9

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 9); RestoreNewsOverLive = $true }

            $restore = @(Get-Call '^UPDATE ContentItems SET DeletedAt = NULL')
            $restore.Count | Should -Be 1
            Format-Sql $restore[0].Sql | Should -BeExactly 'UPDATE ContentItems SET DeletedAt = NULL, Version = Version + 1 WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt = @stamp'
            @(Get-Call '^SELECT COUNT\(\*\) FROM ContentItems WHERE').Count | Should -Be 1 -Because 'the count is still read, to say how many were live'
            $run.Text | Should -Match 'Restored 9 of 9 news article\(s\)\.'
            $run.Text | Should -Match '9 news article\(s\) were already live \(-RestoreNewsOverLive\): a story may now be live twice'
        }

        It '-RestoreNewsOverLive with no live news is an ordinary restore, with no warning' {
            $global:ClearFake.NewsRestored = 9

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 9); RestoreNewsOverLive = $true }

            $run.Text | Should -Match 'Restored 9 of 9 news article\(s\)\.'
            $run.Text | Should -Not -Match 'live twice'
        }

        It 'a manifest with no news runs neither the guard nor the restore, whatever is live' {
            $global:ClearFake.LiveNews = 5

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 0) }

            @($global:ClearFake.Calls | Where-Object { $_.Sql -match '\bContentItems\b' -and $_.Parameters['@channel'] -cne 'weather' }) | Should -BeNullOrEmpty
            $run.Text | Should -Not -Match 'News:'
        }

        It 'the guard read failing rolls the whole restore back: nothing is committed' {
            $global:ClearFake.Fail = '^SELECT COUNT\(\*\) FROM ContentItems WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt IS NULL$'

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 9) } -AllowError

            $run.Error | Should -Not -BeNullOrEmpty
            $global:ClearFake.Log | Should -Contain 'rollback'
            $global:ClearFake.Log | Should -Not -Contain 'commit'
            Get-Call '^UPDATE ContentItems' | Should -BeNullOrEmpty
        }

        It 'a clear (not a restore) never runs the guard' {
            $global:ClearFake.News = @([pscustomobject]@{ Status = 'published'; Items = 2 })

            Invoke-Clear | Out-Null

            Get-Call 'DeletedAt IS NULL$' | Where-Object Sql -Match '^SELECT COUNT\(\*\) FROM ContentItems WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt IS NULL$' | Should -BeNullOrEmpty
        }
    }
}

Describe 'Clear-DemoContent.ps1: Portal starter stories (#945)' {
    BeforeEach {
        $global:ClearFake = New-FakeDb
        # Seed, rehearse, clear: 4 published and 10 scheduled stories are archived now; 2 were archived by an older clear.
        $global:ClearFake.News = @([pscustomobject]@{ Status = 'draft'; Items = 10 }, [pscustomobject]@{ Status = 'published'; Items = 4 })
        $global:ClearFake.Starter = @(
            [pscustomobject]@{ Headline = 'Library extends weekend hours'; Status = 'published'; Archived = 1 }
            [pscustomobject]@{ Headline = 'Farmers market opens'; Status = 'draft'; Archived = 1 }
            [pscustomobject]@{ Headline = 'Bridge painting begins'; Status = 'published'; Archived = 0 }
            [pscustomobject]@{ Headline = "Ferry`u{202E}timetable"; Status = 'draft'; Archived = 0 }
        )
        Mock Open-DemoDatabase { New-FakeConnection }
        Mock Invoke-Sql { Invoke-FakeSql -Sql $Sql -Parameters $Parameters -Transaction $Transaction -Scalar ([bool] $Scalar) -NonQuery ([bool] $NonQuery) }
        $script:SavedLocalAppData = $env:LOCALAPPDATA
        $env:LOCALAPPDATA = Join-Path $TestDrive 'appdata'
        $script:Tag = 'pulse-filler-v1@20261020T113000Z'      # New-RestoreManifest's archiveStamp, as a tag
    }

    AfterEach {
        $env:LOCALAPPDATA = $script:SavedLocalAppData
        Get-ChildItem -LiteralPath $TestDrive -Recurse -File -ErrorAction SilentlyContinue | Remove-Item -Force
    }

    AfterAll {
        Remove-Variable -Name ClearFake -Scope Global -ErrorAction SilentlyContinue
    }

    Context 'Clear' {
        It '-WhatIf lists the starter stories it would free (archived already, and the ones this clear archives) and writes nothing' {
            $run = Invoke-Clear -Arguments @{ WhatIf = $true }

            $run.Text | Should -Match 'Portal starter stories to free for Portal set-up:\s+4\s+\(archived already: 2; the rest are in the news above\)'
            $run.Text | Should -Match 'archived: Library extends weekend hours'
            $run.Text | Should -Match 'published: Bridge painting begins'
            $run.Text | Should -Match 'draft: Ferry timetable' -Because 'control and format characters in a headline are blanked'
            Get-Call '^UPDATE' | Should -BeNullOrEmpty
            $global:ClearFake.Log | Should -Not -Contain 'begin'
            Get-Manifest | Should -BeNullOrEmpty
        }

        It 'the preview reads only this exercise''s news, the exact source, archived or about to be' {
            Invoke-Clear -Arguments @{ WhatIf = $true } | Out-Null

            $read = @(Get-Call '^SELECT Headline, Status, CASE WHEN DeletedAt IS NULL')
            $read.Count | Should -Be 1
            Format-Sql $read[0].Sql | Should -BeExactly 'SELECT Headline, Status, CASE WHEN DeletedAt IS NULL THEN 0 ELSE 1 END AS Archived FROM ContentItems WHERE ExerciseId = @ex AND ChannelId = @channel AND ExternalSource COLLATE Latin1_General_BIN2 = @starter AND (DeletedAt IS NOT NULL OR CreatedWallClock < @before) ORDER BY Archived DESC, CreatedWallClock'
            $read[0].Parameters['@ex'] | Should -Be $script:ExerciseId
            $read[0].Parameters['@channel'] | Should -BeExactly 'news'
            $read[0].Parameters['@starter'] | Should -BeExactly 'pulse-filler-v1'
            $read[0].Parameters['@before'] | Should -Be $script:Before
        }

        It 'retags after the news archive, in its transaction and before the commit: a pinned UPDATE on archived rows only' {
            Invoke-Clear | Out-Null

            $fake = $global:ClearFake
            @($fake.Log | Where-Object { $_ -match '^(begin|commit|UPDATE ContentItems)' }) | Should -Be @(
                'begin'
                'UPDATE ContentItems SET DeletedAt = @stamp, Version = Version + 1 WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt IS NULL AND CreatedWallClock < @before'
                'UPDATE ContentItems'
                'commit'
            )
            $retag = @(Get-Call '^UPDATE ContentItems\s+SET ExternalSource = CONCAT')
            $retag.Count | Should -Be 1
            # The whole statement, pinned. Checked against a real SQL Server (LocalDB with the EF schema: seed, reset,
            # seed, reset, seed), so a change here needs that check again.
            Format-Sql $retag[0].Sql | Should -BeExactly "UPDATE ContentItems SET ExternalSource = CONCAT(@starter, N'@', REPLACE(REPLACE(CONVERT(nvarchar(19), SWITCHOFFSET(DeletedAt, '+00:00'), 126), N'-', N''), N':', N''), N'Z'), Version = Version + 1 WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt IS NOT NULL AND ExternalSource COLLATE Latin1_General_BIN2 = @starter"
            $retag[0].Parameters.Count | Should -Be 3
            $retag[0].Parameters['@ex'] | Should -Be $script:ExerciseId
            $retag[0].Parameters['@channel'] | Should -BeExactly 'news'
            $retag[0].Parameters['@starter'] | Should -BeExactly 'pulse-filler-v1'
            [object]::ReferenceEquals($retag[0].Transaction, $fake.Transaction) | Should -BeTrue
            $retag[0].NonQuery | Should -BeTrue
        }

        It 'the manifest records how many were freed, and the summary says Portal set-up adds a fresh set' {
            $run = Invoke-Clear

            (Get-Content -LiteralPath (Get-Manifest)[0].FullName -Raw | ConvertFrom-Json).starterStoriesRetagged | Should -Be 4
            $run.Text | Should -Match 'Freed 4 archived Portal starter stories \(source retagged\): Portal set-up''s Add starter stories adds a fresh set, timed from the clock when it runs\.'
        }

        It 'no starter story: no retag statement, the manifest records 0 and the summary says nothing of them' {
            $global:ClearFake.Starter = @()

            $run = Invoke-Clear

            Get-Call 'SET ExternalSource' | Should -BeNullOrEmpty
            (Get-Content -LiteralPath (Get-Manifest)[0].FullName -Raw | ConvertFrom-Json).starterStoriesRetagged | Should -Be 0
            $run.Text | Should -Not -Match 'Freed'
        }

        It 'starter stories archived by an earlier clear are enough to clear: they are freed even with nothing else to archive' {
            $global:ClearFake.OldPosts = 0
            $global:ClearFake.Drafts = @(); $global:ClearFake.VetoedDrafts = @()
            $global:ClearFake.ImportedItems = @(); $global:ClearFake.ArchivedItems = @()
            $global:ClearFake.News = @()
            $global:ClearFake.Starter = @([pscustomobject]@{ Headline = 'Library extends weekend hours'; Status = 'published'; Archived = 1 })

            $run = Invoke-Clear

            $run.Text | Should -Not -Match 'Nothing to clear'
            Get-Call '^UPDATE ContentItems SET DeletedAt = @stamp' | Should -BeNullOrEmpty
            @(Get-Call '^UPDATE ContentItems\s+SET ExternalSource = CONCAT').Count | Should -Be 1
            $global:ClearFake.Log | Should -Contain 'commit'
        }

        It '-KeepNews runs no starter statement at all, neither the read nor the retag' {
            Invoke-Clear -Arguments @{ KeepNews = $true } | Out-Null

            Get-Call '^SELECT Headline, Status, CASE' | Should -BeNullOrEmpty
            Get-Call 'SET ExternalSource' | Should -BeNullOrEmpty
            (Get-Content -LiteralPath (Get-Manifest)[0].FullName -Raw | ConvertFrom-Json).starterStoriesRetagged | Should -Be 0
        }

        It 'a failing retag rolls the whole clear back (the news archive too) and leaves no manifest' {
            $global:ClearFake.Fail = 'SET ExternalSource = CONCAT'

            $run = Invoke-Clear -AllowError

            $run.Error | Should -Not -BeNullOrEmpty
            $global:ClearFake.Log | Should -Contain 'rollback'
            $global:ClearFake.Log | Should -Not -Contain 'commit'
            Get-Manifest | Should -BeNullOrEmpty
        }
    }

    Context 'Restore' {
        It 'puts the source back on the rows it un-archives (its own stamp and tag): after the reads, before the news restore' {
            $global:ClearFake.NewsRestored = 14
            $global:ClearFake.StarterBack = 14

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 14 -Starter 14) }

            $back = @(Get-Call '^UPDATE ContentItems SET ExternalSource = @starter')
            $back.Count | Should -Be 1
            Format-Sql $back[0].Sql | Should -BeExactly 'UPDATE ContentItems SET ExternalSource = @starter WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt = @stamp AND ExternalSource COLLATE Latin1_General_BIN2 = @tag'
            $back[0].Parameters['@ex'] | Should -Be $script:ExerciseId
            $back[0].Parameters['@channel'] | Should -BeExactly 'news'
            $back[0].Parameters['@starter'] | Should -BeExactly 'pulse-filler-v1'
            $back[0].Parameters['@tag'] | Should -BeExactly $script:Tag
            $back[0].Parameters['@stamp'] | Should -Be ([DateTimeOffset] '2026-10-20T11:30:00.1230000+00:00')
            [object]::ReferenceEquals($back[0].Transaction, $global:ClearFake.Transaction) | Should -BeTrue
            $log = @($global:ClearFake.Log)
            $firstWrite = ($log | Select-String -Pattern '^UPDATE' | Select-Object -First 1).LineNumber - 1
            $log.IndexOf('SELECT COUNT(*) FROM ContentItems AS r') | Should -BeLessThan $firstWrite -Because 'every read comes before any write'
            # It finds its rows by DeletedAt = the stamp, which the news restore clears: so it must run first (a LocalDB
            # run caught the other order restoring the news with the tag left on).
            $log.IndexOf('UPDATE ContentItems SET ExternalSource = @starter WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt = @stamp AND ExternalSource COLLATE Latin1_General_BIN2 = @tag') | Should -BeLessThan $log.IndexOf(($log -like 'UPDATE ContentItems SET DeletedAt = NULL*')[0])
            $run.Text | Should -Match '14 of them are Portal starter stories: their source is pulse-filler-v1 again'
            $global:ClearFake.Log | Should -Contain 'commit'
        }

        It 'the check for a newer set is pinned: same exercise, any row (archived too) holding the reference under the real source' {
            Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 14 -Starter 14) } | Out-Null

            $check = @(Get-Call '^SELECT COUNT\(\*\) FROM ContentItems AS r')
            $check.Count | Should -Be 1
            Format-Sql $check[0].Sql | Should -BeExactly 'SELECT COUNT(*) FROM ContentItems AS r WHERE r.ExerciseId = @ex AND r.ChannelId = @channel AND r.DeletedAt = @stamp AND r.ExternalSource COLLATE Latin1_General_BIN2 = @tag AND EXISTS (SELECT 1 FROM ContentItems AS o WHERE o.ExerciseId = r.ExerciseId AND o.Id <> r.Id AND o.ExternalSource = @starter AND o.ExternalRef = r.ExternalRef)'
            $check[0].Sql | Should -Not -Match 'o\.DeletedAt' -Because 'the unique index covers archived rows: an archived newer story blocks too'
            $check[0].Parameters['@tag'] | Should -BeExactly $script:Tag
            $check[0].Scalar | Should -BeTrue
            [object]::ReferenceEquals($check[0].Transaction, $global:ClearFake.Transaction) | Should -BeTrue
        }

        It 'a newer set holds the references and no news is live (it was archived in the console): refused before any write, nothing changed' {
            $global:ClearFake.StarterTaken = 14
            $global:ClearFake.Restore = @{ "$script:ItemA" = 'pending' }

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 14 -Starter 14 -Items @([ordered]@{ id = "$script:ItemA"; externalRef = 'INJ-001'; status = 'pending' })) } -AllowError

            $run.Error | Should -Not -BeNullOrEmpty
            "$($run.Error)" | Should -Match 'RESTORE REFUSED, nothing was changed: 14 Portal starter stories in this manifest share a reference with a starter story seeded since that clear'
            "$($run.Error)" | Should -Match 'run this restore again with -KeepNews'
            Get-Call '^UPDATE' | Should -BeNullOrEmpty -Because 'posts, drafts, run-sheet items and news all stay as they are'
            $global:ClearFake.Log | Should -Contain 'rollback'
            $global:ClearFake.Log | Should -Not -Contain 'commit'
        }

        It 'a newer set is live and -RestoreNewsOverLive is passed: still refused before any write' {
            $global:ClearFake.LiveNews = 14
            $global:ClearFake.StarterTaken = 14

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 14 -Starter 14); RestoreNewsOverLive = $true } -AllowError

            "$($run.Error)" | Should -Match 'RESTORE REFUSED, nothing was changed'
            Get-Call '^UPDATE' | Should -BeNullOrEmpty
            $global:ClearFake.Log | Should -Not -Contain 'commit'
        }

        It 'a newer set is live and no -RestoreNewsOverLive: refused whole, before the live-news guard could commit a partial restore' {
            # Without this, the guard would restore the rest, refuse the news and say "delete the live articles and run
            # again"; deleting them in the console does not free their references, so the second run would be refused
            # after the first had already committed half.
            $global:ClearFake.LiveNews = 14
            $global:ClearFake.StarterTaken = 14

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 14 -Starter 14) } -AllowError

            "$($run.Error)" | Should -Match 'RESTORE REFUSED, nothing was changed: 14 Portal starter stories'
            "$($run.Error)" | Should -Match 'deleting them in the console does not change that'
            Get-Call '^UPDATE' | Should -BeNullOrEmpty
            $global:ClearFake.Log | Should -Not -Contain 'commit'
        }

        It 'live news that is not a newer starter set: the news guard refuses the news as before (exit 2); the starter source is left alone' {
            $global:ClearFake.LiveNews = 9

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 14 -Starter 14) }

            $run.Code | Should -Be 2
            @(Get-Call '^SELECT COUNT\(\*\) FROM ContentItems AS r').Count | Should -Be 1 -Because 'the starter check runs whenever there is news to restore'
            Get-Call 'SET ExternalSource' | Should -BeNullOrEmpty -Because 'the starter stories stay archived, so they stay freed'
            $run.Text | Should -Match 'News: NOT restored'
        }

        It '-KeepNews on a restore runs no starter statement: they stay archived and freed' {
            $global:ClearFake.StarterTaken = 14

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 14 -Starter 14); KeepNews = $true }

            $run.Error | Should -BeNullOrEmpty
            Get-Call 'ContentItems AS r' | Should -BeNullOrEmpty
            Get-Call 'SET ExternalSource' | Should -BeNullOrEmpty
            $global:ClearFake.Log | Should -Contain 'commit'
        }

        It 'an older manifest (no starterStoriesRetagged) restores as before: the check finds no tagged row and the source UPDATE changes none' {
            $global:ClearFake.NewsRestored = 9

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 9) }

            $run.Error | Should -BeNullOrEmpty
            $run.Text | Should -Match 'Restored 9 of 9 news article\(s\)\.'
            $run.Text | Should -Not -Match 'Portal starter'
        }
    }
}

Describe 'Clear-DemoContent.ps1: the weather sample storm (weather-source 15)' {
    BeforeEach {
        $global:ClearFake = New-FakeDb
        # Load, rehearse, clear: the forecast went out and the watch and warning were unscheduled by the reset's step 1
        # (drafts now); an older clear archived a forecast before this script freed the storm.
        $global:ClearFake.Weather = @(
            [pscustomobject]@{ Status = 'published'; Headline = 'Partly cloudy'; CreatedBefore = 1 }
            [pscustomobject]@{ Status = 'draft'; Headline = 'Severe Thunderstorm Watch'; CreatedBefore = 1 }
            [pscustomobject]@{ Status = 'draft'; Headline = 'Severe Thunderstorm Warning'; CreatedBefore = 1 }
        )
        $global:ClearFake.Sample = @(
            [pscustomobject]@{ ExternalRef = 'scripted-storm/forecast'; Headline = 'Partly cloudy'; Status = 'published'; Archived = 1 }
            [pscustomobject]@{ ExternalRef = 'scripted-storm/forecast'; Headline = 'Partly cloudy'; Status = 'published'; Archived = 0 }
            [pscustomobject]@{ ExternalRef = "scripted-storm/watch`u{202E}"; Headline = 'Severe Thunderstorm Watch'; Status = 'draft'; Archived = 0 }
            [pscustomobject]@{ ExternalRef = 'scripted-storm/warning'; Headline = 'Severe Thunderstorm Warning'; Status = 'draft'; Archived = 0 }
        )
        Mock Open-DemoDatabase { New-FakeConnection }
        Mock Invoke-Sql { Invoke-FakeSql -Sql $Sql -Parameters $Parameters -Transaction $Transaction -Scalar ([bool] $Scalar) -NonQuery ([bool] $NonQuery) }
        $script:SavedLocalAppData = $env:LOCALAPPDATA
        $env:LOCALAPPDATA = Join-Path $TestDrive 'appdata'
        $script:SampleTag = 'pulse-sample@20261020T113000Z'      # New-RestoreManifest's archiveStamp, as a tag
    }

    AfterEach {
        $env:LOCALAPPDATA = $script:SavedLocalAppData
        Get-ChildItem -LiteralPath $TestDrive -Recurse -File -ErrorAction SilentlyContinue | Remove-Item -Force
    }

    AfterAll {
        Remove-Variable -Name ClearFake -Scope Global -ErrorAction SilentlyContinue
    }

    Context 'Clear' {
        It '-WhatIf lists the storm items it would free (archived already, and the ones this clear archives) and writes nothing' {
            $run = Invoke-Clear -Arguments @{ WhatIf = $true }

            $run.Text | Should -Match 'Sample storm items to free for the sample load:\s+4\s+\(archived already: 1; the rest are in the weather above\)'
            $run.Text | Should -Match 'archived: scripted-storm/forecast'
            $run.Text | Should -Match 'published: scripted-storm/forecast'
            $run.Text | Should -Match 'draft: scripted-storm/watch ' -Because 'control and format characters in a reference are blanked'
            Get-Call '^UPDATE' | Should -BeNullOrEmpty
            $global:ClearFake.Log | Should -Not -Contain 'begin'
            Get-Manifest | Should -BeNullOrEmpty
        }

        It 'the preview reads only this exercise''s weather, the exact source, archived or about to be' {
            Invoke-Clear -Arguments @{ WhatIf = $true } | Out-Null

            $read = @(Get-Call '^SELECT ExternalRef, Headline, Status, CASE WHEN DeletedAt IS NULL')
            $read.Count | Should -Be 1
            Format-Sql $read[0].Sql | Should -BeExactly 'SELECT ExternalRef, Headline, Status, CASE WHEN DeletedAt IS NULL THEN 0 ELSE 1 END AS Archived FROM ContentItems WHERE ExerciseId = @ex AND ChannelId = @channel AND ExternalSource COLLATE Latin1_General_BIN2 = @sample AND (DeletedAt IS NOT NULL OR CreatedWallClock < @before) ORDER BY Archived DESC, ExternalRef'
            $read[0].Parameters['@ex'] | Should -Be $script:ExerciseId
            $read[0].Parameters['@channel'] | Should -BeExactly 'weather'
            $read[0].Parameters['@sample'] | Should -BeExactly 'pulse-sample'
            $read[0].Parameters['@before'] | Should -Be $script:Before
        }

        It 'retags after the weather archive, in its transaction and before the commit: a pinned UPDATE on archived rows only' {
            Invoke-Clear | Out-Null

            $fake = $global:ClearFake
            @($fake.Log | Where-Object { $_ -match '^(begin|commit|UPDATE ContentItems|UPDATE a SET)' }) | Should -Be @(
                'begin'
                'UPDATE ContentItems SET DeletedAt = @stamp, Version = Version + 1 WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt IS NULL AND CreatedWallClock < @before'
                'UPDATE ContentItems'
                'commit'
            )
            $retag = @(Get-Call '^UPDATE ContentItems\s+SET ExternalSource = CONCAT')
            $retag.Count | Should -Be 1
            # The whole statement, pinned. Checked against a real SQL Server (LocalDB with the EF schema and a local API:
            # load, clear, load, clear, load, restore), so a change here needs that check again.
            Format-Sql $retag[0].Sql | Should -BeExactly "UPDATE ContentItems SET ExternalSource = CONCAT(@sample, N'@', REPLACE(REPLACE(CONVERT(nvarchar(19), SWITCHOFFSET(DeletedAt, '+00:00'), 126), N'-', N''), N':', N''), N'Z'), Version = Version + 1 WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt IS NOT NULL AND ExternalSource COLLATE Latin1_General_BIN2 = @sample"
            $retag[0].Parameters.Count | Should -Be 3
            $retag[0].Parameters['@ex'] | Should -Be $script:ExerciseId
            $retag[0].Parameters['@channel'] | Should -BeExactly 'weather'
            $retag[0].Parameters['@sample'] | Should -BeExactly 'pulse-sample'
            [object]::ReferenceEquals($retag[0].Transaction, $fake.Transaction) | Should -BeTrue
            $retag[0].NonQuery | Should -BeTrue
            $archive = $fake.Log.IndexOf(($fake.Log -like 'UPDATE ContentItems SET DeletedAt = @stamp*')[0])
            $fake.Log.IndexOf('UPDATE ContentItems') | Should -BeGreaterThan $archive -Because 'it frees this clear''s rows too, so it runs after they are archived'
        }

        It 'the manifest records how many were freed, and the summary says the next load lays out a fresh storm' {
            $run = Invoke-Clear

            (Get-Content -LiteralPath (Get-Manifest)[0].FullName -Raw | ConvertFrom-Json).sampleStormRetagged | Should -Be 4
            $run.Text | Should -Match 'Freed 4 archived sample storm item\(s\) \(source retagged\): the next sample load lays out a fresh storm, timed from the scenario clock when it runs\.'
        }

        It 'no storm item: no retag statement, the manifest records 0 and the summary says nothing of it' {
            $global:ClearFake.Sample = @()

            $run = Invoke-Clear

            Get-Call 'SET ExternalSource' | Should -BeNullOrEmpty
            (Get-Content -LiteralPath (Get-Manifest)[0].FullName -Raw | ConvertFrom-Json).sampleStormRetagged | Should -Be 0
            $run.Text | Should -Not -Match 'Freed .*sample storm'
        }

        It 'storm items archived by an earlier clear (UAT''s case today) are enough to clear: they are freed with nothing else to archive' {
            $global:ClearFake.OldPosts = 0
            $global:ClearFake.Drafts = @(); $global:ClearFake.VetoedDrafts = @()
            $global:ClearFake.ImportedItems = @(); $global:ClearFake.ArchivedItems = @()
            $global:ClearFake.Weather = @()
            $global:ClearFake.Sample = @([pscustomobject]@{ ExternalRef = 'scripted-storm/forecast'; Headline = 'Partly cloudy'; Status = 'published'; Archived = 1 })

            $run = Invoke-Clear

            $run.Text | Should -Not -Match 'Nothing to clear'
            Get-Call '^UPDATE ContentItems SET DeletedAt = @stamp' | Should -BeNullOrEmpty
            @(Get-Call '^UPDATE ContentItems\s+SET ExternalSource = CONCAT\(@sample').Count | Should -Be 1
            $global:ClearFake.Log | Should -Contain 'commit'
        }

        It '-KeepNews does not keep the storm: it is weather, freed as before' {
            $run = Invoke-Clear -Arguments @{ KeepNews = $true }

            @(Get-Call '^UPDATE ContentItems\s+SET ExternalSource = CONCAT\(@sample').Count | Should -Be 1
            (Get-Content -LiteralPath (Get-Manifest)[0].FullName -Raw | ConvertFrom-Json).sampleStormRetagged | Should -Be 4
        }

        It 'a failing retag rolls the whole clear back (the weather archive too) and leaves no manifest' {
            $global:ClearFake.Fail = 'SET ExternalSource = CONCAT\(@sample'

            $run = Invoke-Clear -AllowError

            $run.Error | Should -Not -BeNullOrEmpty
            $global:ClearFake.Log | Should -Contain 'rollback'
            $global:ClearFake.Log | Should -Not -Contain 'commit'
            Get-Manifest | Should -BeNullOrEmpty
        }
    }

    Context 'Restore' {
        It 'puts the source back on the rows it un-archives (its own stamp and tag): after every read, before the weather restore' {
            $global:ClearFake.WeatherBack = @([pscustomobject]@{ Status = 'published' }, [pscustomobject]@{ Status = 'draft' }, [pscustomobject]@{ Status = 'draft' })
            $global:ClearFake.SampleBack = 3

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -Weather 3 -WeatherAlerts 0) }

            $back = @(Get-Call '^UPDATE ContentItems SET ExternalSource = @sample')
            $back.Count | Should -Be 1
            Format-Sql $back[0].Sql | Should -BeExactly 'UPDATE ContentItems SET ExternalSource = @sample WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt = @stamp AND ExternalSource COLLATE Latin1_General_BIN2 = @tag'
            $back[0].Parameters['@ex'] | Should -Be $script:ExerciseId
            $back[0].Parameters['@channel'] | Should -BeExactly 'weather'
            $back[0].Parameters['@sample'] | Should -BeExactly 'pulse-sample'
            $back[0].Parameters['@tag'] | Should -BeExactly $script:SampleTag
            $back[0].Parameters['@stamp'] | Should -Be ([DateTimeOffset] '2026-10-20T11:30:00.1230000+00:00')
            [object]::ReferenceEquals($back[0].Transaction, $global:ClearFake.Transaction) | Should -BeTrue
            $log = @($global:ClearFake.Log)
            $firstWrite = ($log | Select-String -Pattern '^UPDATE' | Select-Object -First 1).LineNumber - 1
            $log.IndexOf('SELECT COUNT(*) FROM ContentItems AS r') | Should -BeLessThan $firstWrite -Because 'every read comes before any write'
            # It finds its rows by DeletedAt = the stamp, which the weather restore clears: so it must run first.
            $log.IndexOf('UPDATE ContentItems SET ExternalSource = @sample WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt = @stamp AND ExternalSource COLLATE Latin1_General_BIN2 = @tag') | Should -BeLessThan $log.IndexOf(($log -like 'UPDATE ContentItems SET DeletedAt = NULL, Version = Version + 1 OUTPUT*')[0])
            $run.Text | Should -Match '3 of them are sample storm items: their source is pulse-sample again'
            $global:ClearFake.Log | Should -Contain 'commit'
        }

        It 'the check for a newer storm is pinned: same exercise, any row (archived too) holding the reference under the real source' {
            Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -Weather 3) } | Out-Null

            $check = @(Get-Call '(?s)^SELECT COUNT\(\*\) FROM ContentItems AS r.*@sample')
            $check.Count | Should -Be 1
            Format-Sql $check[0].Sql | Should -BeExactly 'SELECT COUNT(*) FROM ContentItems AS r WHERE r.ExerciseId = @ex AND r.ChannelId = @channel AND r.DeletedAt = @stamp AND r.ExternalSource COLLATE Latin1_General_BIN2 = @tag AND EXISTS (SELECT 1 FROM ContentItems AS o WHERE o.ExerciseId = r.ExerciseId AND o.Id <> r.Id AND o.ExternalSource = @sample AND o.ExternalRef = r.ExternalRef)'
            $check[0].Sql | Should -Not -Match 'o\.DeletedAt' -Because 'the unique index covers archived rows: an archived newer storm blocks too'
            $check[0].Parameters['@channel'] | Should -BeExactly 'weather'
            $check[0].Parameters['@tag'] | Should -BeExactly $script:SampleTag
            $check[0].Scalar | Should -BeTrue
            [object]::ReferenceEquals($check[0].Transaction, $global:ClearFake.Transaction) | Should -BeTrue
        }

        It 'a storm loaded since that clear holds the references: refused before any write, nothing changed' {
            $global:ClearFake.SampleTaken = 3
            $global:ClearFake.Restore = @{ "$script:ItemA" = 'pending' }

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -Weather 3 -WeatherAlerts 1 -Items @([ordered]@{ id = "$script:ItemA"; externalRef = 'INJ-001'; status = 'pending' })) } -AllowError

            $run.Error | Should -Not -BeNullOrEmpty
            "$($run.Error)" | Should -Match 'RESTORE REFUSED, nothing was changed: 3 sample storm item\(s\) in this manifest share a reference with a sample storm loaded since that clear'
            "$($run.Error)" | Should -Match 'Clear first .* then restore this manifest'
            Get-Call '^UPDATE' | Should -BeNullOrEmpty -Because 'posts, drafts, run-sheet items and weather all stay as they are'
            $global:ClearFake.Log | Should -Contain 'rollback'
            $global:ClearFake.Log | Should -Not -Contain 'commit'
        }

        It 'a manifest with no weather runs no storm statement' {
            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 0) }

            $run.Error | Should -BeNullOrEmpty
            Get-Call '@sample' | Should -BeNullOrEmpty
        }

        It 'an older manifest (weather, no sampleStormRetagged) restores as before: the check finds no tagged row and the source UPDATE changes none' {
            $global:ClearFake.WeatherBack = @([pscustomobject]@{ Status = 'published' })

            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -Weather 1) }

            $run.Error | Should -BeNullOrEmpty
            $run.Text | Should -Match 'Restored 1 of 1 weather product'
            $run.Text | Should -Not -Match 'sample storm'
        }
    }
}

Describe 'Clear-DemoContent.ps1: weather (#945)' {
    BeforeEach {
        $global:ClearFake = New-FakeDb
        $global:ClearFake.Weather = @(
            [pscustomobject]@{ Status = 'draft'; Headline = 'Prepared draft'; CreatedBefore = 1 }
            [pscustomobject]@{ Status = 'published'; Headline = "Test`nwarning"; CreatedBefore = 1 }
            [pscustomobject]@{ Status = 'published'; Headline = 'Made since'; CreatedBefore = 0 }
        )
        $global:ClearFake.WeatherAlerts = 3
        $global:ClearFake.WeatherActive = 1
        Mock Open-DemoDatabase { New-FakeConnection }
        Mock Invoke-Sql { Invoke-FakeSql -Sql $Sql -Parameters $Parameters -Transaction $Transaction -Scalar ([bool] $Scalar) -NonQuery ([bool] $NonQuery) }
        $script:SavedLocalAppData = $env:LOCALAPPDATA
        $env:LOCALAPPDATA = Join-Path $TestDrive 'appdata'
    }

    AfterEach {
        $env:LOCALAPPDATA = $script:SavedLocalAppData
        Get-ChildItem -LiteralPath $TestDrive -Recurse -File -ErrorAction SilentlyContinue | Remove-Item -Force
    }

    AfterAll { Remove-Variable -Name ClearFake -Scope Global -ErrorAction SilentlyContinue }

    It '-WhatIf names every product to archive and counts the alerts, and writes nothing' {
        $run = Invoke-Clear -Arguments @{ WhatIf = $true }

        $run.Text | Should -Match 'Weather products to archive \(any status, drafts too\):\s+2\s+\(kept, created since: 1\)'
        $run.Text | Should -Match '(?m)^    draft: Prepared draft$'
        $run.Text | Should -Match '(?m)^    published: Test warning$' -Because 'control characters in a headline never reach the console'
        $run.Text | Should -Match 'Weather alerts to archive:\s+3\s+\(not cleared yet: 1\)'
        Get-Call '^UPDATE' | Should -BeNullOrEmpty
        Get-Manifest | Should -BeNullOrEmpty
    }

    It 'archives products and alerts with pinned statements, in the posts'' transaction and with their stamp' {
        $run = Invoke-Clear

        $fake = $global:ClearFake
        $products = @(Get-Call '^UPDATE ContentItems SET DeletedAt = @stamp')
        $alerts = @(Get-Call '^UPDATE a SET DeletedAt = @stamp')
        $products.Count | Should -Be 1
        $alerts.Count | Should -Be 1
        Format-Sql $products[0].Sql | Should -BeExactly 'UPDATE ContentItems SET DeletedAt = @stamp, Version = Version + 1 WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt IS NULL AND CreatedWallClock < @before'
        # Pinned whole: an alert goes unless a live product created since -Before raised it.
        Format-Sql $alerts[0].Sql | Should -BeExactly (Format-Sql @'
UPDATE a SET DeletedAt = @stamp, Version = a.Version + 1
FROM ChannelAlerts AS a
WHERE a.ExerciseId = @ex AND a.SourceChannel = @channel AND a.DeletedAt IS NULL
  AND NOT EXISTS (SELECT 1 FROM ContentItems AS c
                  WHERE c.Id = a.SourceContentId AND c.ExerciseId = a.ExerciseId AND c.DeletedAt IS NULL AND c.CreatedWallClock >= @before)
'@)
        $stamp = (Get-Call '^UPDATE Posts SET DeletedAt = @stamp')[0].Parameters['@stamp']
        foreach ($write in $products[0], $alerts[0]) {
            $write.Parameters['@ex'] | Should -Be $script:ExerciseId
            $write.Parameters['@channel'] | Should -BeExactly 'weather'
            $write.Parameters['@stamp'] | Should -Be $stamp
            $write.Parameters['@before'] | Should -Be $script:Before
            [object]::ReferenceEquals($write.Transaction, $fake.Transaction) | Should -BeTrue
        }
        $manifest = Get-Content -LiteralPath (Get-Manifest)[0].FullName -Raw | ConvertFrom-Json
        $manifest.weatherArchived | Should -Be 2
        $manifest.weatherAlertsArchived | Should -Be 3
        $run.Text | Should -Match 'Archived 2 weather product\(s\) and 3 weather alert\(s\)\.'
    }

    It 'every statement of a clear and a restore names this exercise, and none touches a persona, account, outlet or zone' {
        Invoke-Clear | Out-Null
        Invoke-Clear @{ RestoreManifest = (New-RestoreManifest -News 1 -Weather 2 -WeatherAlerts 3) } | Out-Null

        # The DM and evaluator-notes table checks (catalog reads, no rows) are the other statements that name no exercise.
        foreach ($call in $global:ClearFake.Calls | Where-Object { $_.Sql -notmatch '^SELECT (@@SERVERNAME|Id FROM Exercises)' -and $_.Sql -cne $script:DmTableCheckSql -and $_.Sql -cne $script:NotesTableCheckSql }) {
            $call.Sql | Should -Match 'ExerciseId = @ex' -Because $call.Sql
            $call.Parameters['@ex'] | Should -Be $script:ExerciseId -Because $call.Sql
        }
        @($global:ClearFake.Calls | Where-Object Sql -Match '\b(Personas|Accounts|Enrollments|Outlets|WeatherZones|MediaAssets)\b') | Should -BeNullOrEmpty
        @($global:ClearFake.Calls | Where-Object Sql -Match '\bDELETE\b') | Should -BeNullOrEmpty
        @($global:ClearFake.Calls | Where-Object { $_.Sql -match '\bChannelAlerts\b' -and $_.Parameters['@channel'] -cnotin 'weather', 'news' }) | Should -BeNullOrEmpty
    }

    It 'archives the news alerts like the weather ones, on their own too, and records them for the undo (#1101)' {
        $fake = $global:ClearFake
        $fake.News = @(); $fake.Weather = @(); $fake.WeatherAlerts = 0
        $fake.OldPosts = 0; $fake.Drafts = @(); $fake.VetoedDrafts = @(); $fake.ImportedItems = @(); $fake.ArchivedItems = @()
        $fake.NewsAlerts = 2; $fake.NewsActive = 1

        (Invoke-Clear -Arguments @{ WhatIf = $true }).Text | Should -Match 'News alerts to archive:\s+2\s+\(not cleared yet: 1\)'
        Get-Call '^UPDATE' | Should -BeNullOrEmpty
        $run = Invoke-Clear

        $alerts = @(Get-Call '^UPDATE a SET DeletedAt = @stamp')
        $alerts.Count | Should -Be 1
        $alerts[0].Parameters['@channel'] | Should -BeExactly 'news'
        $alerts[0].Parameters['@ex'] | Should -Be $script:ExerciseId
        $alerts[0].Parameters['@before'] | Should -Be $script:Before
        [object]::ReferenceEquals($alerts[0].Transaction, $fake.Transaction) | Should -BeTrue
        (Get-Content -LiteralPath (Get-Manifest)[0].FullName -Raw | ConvertFrom-Json).newsAlertsArchived | Should -Be 2
        $run.Text | Should -Match 'Archived 0 news article\(s\) and 2 news alert\(s\)\.'
    }

    It '-KeepNews leaves the news alerts alone' {
        $global:ClearFake.NewsAlerts = 2
        Invoke-Clear -Arguments @{ KeepNews = $true } | Out-Null
        @($global:ClearFake.Calls | Where-Object { $_.Sql -match '\bChannelAlerts\b' -and $_.Parameters['@channel'] -ceq 'news' }) | Should -BeNullOrEmpty
    }

    It 'a restore with <Live> live article(s) brings back <Back> of 2 news alerts' -ForEach @(@{ Live = 0; Back = 2 }, @{ Live = 1; Back = 0 }) {
        $global:ClearFake.LiveNews = $Live; $global:ClearFake.NewsRestored = 1; $global:ClearFake.NewsAlertsBack = 2
        $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -News 1 -NewsAlerts 2) } -AllowError

        @(Get-Call '^UPDATE ChannelAlerts SET DeletedAt = NULL').Count | Should -Be $(if ($Back) { 1 } else { 0 })
        $run.Text | Should -Match "Restored $Back of 2 news alert\(s\)\."
    }

    It '<What> alone is enough to clear, and a second run then finds nothing' -ForEach @(@{ What = 'a weather product'; Products = 1; Alerts = 0 }, @{ What = 'a weather alert'; Products = 0; Alerts = 1 }) {
        $fake = $global:ClearFake
        $fake.OldPosts = 0; $fake.Drafts = @(); $fake.VetoedDrafts = @(); $fake.ImportedItems = @(); $fake.ArchivedItems = @()
        $fake.Weather = @(if ($Products) { $fake.Weather[0] })
        $fake.WeatherAlerts = $Alerts

        (Invoke-Clear).Text | Should -Match "Archived $Products weather product\(s\) and $Alerts weather alert\(s\)"
        $fake.Weather = @(); $fake.WeatherAlerts = 0; $fake.Calls.Clear()
        (Invoke-Clear).Text | Should -Match 'Nothing to clear\.'
        Get-Call '^UPDATE' | Should -BeNullOrEmpty
    }

    It 'a failing alert archive rolls the whole clear back and leaves no manifest' {
        $global:ClearFake.Fail = '^UPDATE a SET DeletedAt = @stamp'

        (Invoke-Clear -AllowError).Error | Should -Not -BeNullOrEmpty
        $global:ClearFake.Log | Should -Contain 'rollback'
        $global:ClearFake.Log | Should -Not -Contain 'commit'
        Get-Manifest | Should -BeNullOrEmpty
    }

    It 'a restore brings back that run''s products and alerts, and warns about a scheduled one' {
        $global:ClearFake.WeatherBack = @([pscustomobject]@{ Status = 'draft' }, [pscustomobject]@{ Status = 'scheduled' })
        $global:ClearFake.AlertsBack = 3

        $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -Weather 2 -WeatherAlerts 3) }

        foreach ($pattern in '^UPDATE ContentItems SET DeletedAt = NULL', '^UPDATE ChannelAlerts SET DeletedAt = NULL') {
            $call = @(Get-Call $pattern)
            $call.Count | Should -Be 1
            $call[0].Sql | Should -Match '(ChannelId|SourceChannel) = @channel AND DeletedAt = @stamp$'
            $call[0].Parameters['@channel'] | Should -BeExactly 'weather'
            $call[0].Parameters['@stamp'] | Should -Be ([DateTimeOffset] '2026-10-20T11:30:00.1230000+00:00')
            [object]::ReferenceEquals($call[0].Transaction, $global:ClearFake.Transaction) | Should -BeTrue
        }
        $run.Text | Should -Match 'Restored 2 of 2 weather product\(s\) and 3 of 3 weather alert\(s\)\.'
        $run.Text | Should -Match '1 restored weather product\(s\) are SCHEDULED'
    }

    It 'an older manifest without weather counts runs no weather statement' {
        Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest) } | Out-Null

        @($global:ClearFake.Calls | Where-Object { $_.Parameters['@channel'] -ceq 'weather' }) | Should -BeNullOrEmpty
    }
}

Describe 'Clear-DemoContent.ps1: direct messages (story 11)' {
    BeforeEach {
        $global:ClearFake = New-FakeDb
        $global:ClearFake.DmMessages = 7
        $global:ClearFake.DmConversations = 3
        $global:ClearFake.DmKept = 2
        Mock Open-DemoDatabase { New-FakeConnection }
        Mock Invoke-Sql { Invoke-FakeSql -Sql $Sql -Parameters $Parameters -Transaction $Transaction -Scalar ([bool] $Scalar) -NonQuery ([bool] $NonQuery) }
        $script:SavedLocalAppData = $env:LOCALAPPDATA
        $env:LOCALAPPDATA = Join-Path $TestDrive 'appdata'
    }

    AfterEach {
        $env:LOCALAPPDATA = $script:SavedLocalAppData
        Get-ChildItem -LiteralPath $TestDrive -Recurse -File -ErrorAction SilentlyContinue | Remove-Item -Force
    }

    AfterAll { Remove-Variable -Name ClearFake -Scope Global -ErrorAction SilentlyContinue }

    It '-WhatIf reports the count, the conversations and the ones kept, and changes nothing' {
        $run = Invoke-Clear -Arguments @{ WhatIf = $true }

        $run.Text | Should -Match 'Direct messages to archive:\s+7\s+\(in 3 conversation\(s\); kept, created since: 2\)'
        $run.Text | Should -Match 'WhatIf: nothing changed\.'
        Get-Call '^UPDATE' | Should -BeNullOrEmpty
        $global:ClearFake.Log | Should -Not -Contain 'begin'
        Get-Manifest | Should -BeNullOrEmpty
    }

    It 'the preview is one pinned read of this exercise''s live messages, split at -Before' {
        Invoke-Clear -Arguments @{ WhatIf = $true } | Out-Null

        $preview = @(Get-Call '\bFROM DmMessages\b')
        $preview.Count | Should -Be 1
        Format-Sql $preview[0].Sql | Should -BeExactly (Format-Sql @'
SELECT COALESCE(SUM(CASE WHEN CreatedWallClock < @before THEN 1 ELSE 0 END), 0) AS Messages,
       COUNT(DISTINCT CASE WHEN CreatedWallClock < @before THEN ConversationId END) AS Conversations,
       COALESCE(SUM(CASE WHEN CreatedWallClock >= @before THEN 1 ELSE 0 END), 0) AS Kept
FROM DmMessages
WHERE ExerciseId = @ex AND DeletedAt IS NULL
'@)
        $preview[0].Parameters['@ex'] | Should -Be $script:ExerciseId
        $preview[0].Parameters['@before'] | Should -Be $script:Before
    }

    It 'soft-deletes the messages with a pinned UPDATE, in the posts'' transaction and with their stamp, before the commit' {
        $run = Invoke-Clear

        $fake = $global:ClearFake
        $archive = @(Get-Call '^UPDATE DmMessages')
        $archive.Count | Should -Be 1
        Format-Sql $archive[0].Sql | Should -BeExactly 'UPDATE DmMessages SET DeletedAt = @stamp WHERE ExerciseId = @ex AND DeletedAt IS NULL AND CreatedWallClock < @before'
        $archive[0].NonQuery | Should -BeTrue -Because 'the count is the statement''s own rows affected'
        $archive[0].Parameters['@ex'] | Should -Be $script:ExerciseId
        $archive[0].Parameters['@before'] | Should -Be $script:Before
        $archive[0].Parameters['@stamp'] | Should -Be (Get-Call '^UPDATE Posts SET DeletedAt = @stamp')[0].Parameters['@stamp']
        [object]::ReferenceEquals($archive[0].Transaction, $fake.Transaction) | Should -BeTrue
        $log = @($fake.Log)
        [array]::IndexOf($log, ($log | Where-Object { $_ -match '^UPDATE DmMessages' })) | Should -BeLessThan ([array]::IndexOf($log, 'commit'))

        $manifest = Get-Content -LiteralPath (Get-Manifest)[0].FullName -Raw | ConvertFrom-Json
        $manifest.dmMessagesArchived | Should -Be 7
        $run.Text | Should -Match 'Archived 7 direct message\(s\)\.'
    }

    It 'only DmMessages of this exercise is touched: no conversation or read-marker statement, and no DELETE' {
        Invoke-Clear | Out-Null
        $global:ClearFake.DmBack = 7
        Invoke-Clear @{ RestoreManifest = (New-RestoreManifest -Dm 7) } | Out-Null

        # The table check (a catalog read, pinned in its own test) aside.
        $onDm = @($global:ClearFake.Calls | Where-Object { $_.Sql -match '\bDm\w+' -and $_.Sql -cne $script:DmTableCheckSql })
        $onDm.Count | Should -Be 3      # preview, archive; then the restore
        foreach ($call in $onDm) {
            $call.Sql | Should -Match '\bDmMessages\b' -Because $call.Sql
            $call.Sql | Should -Match 'WHERE ExerciseId = @ex AND' -Because $call.Sql
            $call.Parameters['@ex'] | Should -Be $script:ExerciseId -Because $call.Sql
        }
        @($global:ClearFake.Calls | Where-Object Sql -Match '\b(DmConversations|DmReadStates)\b') | Should -BeNullOrEmpty
        @($global:ClearFake.Calls | Where-Object Sql -Match '\bDELETE\b') | Should -BeNullOrEmpty
    }

    It 'direct messages alone are enough to clear, and a second run then finds nothing' {
        $fake = $global:ClearFake
        $fake.OldPosts = 0; $fake.Drafts = @(); $fake.VetoedDrafts = @(); $fake.ImportedItems = @(); $fake.ArchivedItems = @()

        (Invoke-Clear).Text | Should -Match 'Archived 7 direct message\(s\)\.'
        $fake.DmMessages = 0; $fake.DmConversations = 0; $fake.Calls.Clear()
        (Invoke-Clear).Text | Should -Match 'Nothing to clear\.'
        Get-Call '^UPDATE' | Should -BeNullOrEmpty
    }

    It 'no messages to archive: no UPDATE on DmMessages, and the manifest records 0' {
        $global:ClearFake.DmMessages = 0
        $global:ClearFake.DmConversations = 0

        (Invoke-Clear).Text | Should -Match 'Archived 0 direct message\(s\)\.'
        Get-Call '^UPDATE DmMessages' | Should -BeNullOrEmpty
        (Get-Content -LiteralPath (Get-Manifest)[0].FullName -Raw | ConvertFrom-Json).dmMessagesArchived | Should -Be 0
    }

    It 'a failing message archive rolls the whole clear back and leaves no manifest' {
        $global:ClearFake.Fail = '^UPDATE DmMessages SET DeletedAt = @stamp'

        (Invoke-Clear -AllowError).Error | Should -Not -BeNullOrEmpty
        $global:ClearFake.Log | Should -Contain 'rollback'
        $global:ClearFake.Log | Should -Not -Contain 'commit'
        Get-Manifest | Should -BeNullOrEmpty
    }

    It 'a restore un-archives this exercise''s messages of that run''s stamp, inside the restore''s transaction' {
        $global:ClearFake.DmBack = 7

        $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -Dm 7) }

        $restore = @(Get-Call '^UPDATE DmMessages SET DeletedAt = NULL')
        $restore.Count | Should -Be 1
        Format-Sql $restore[0].Sql | Should -BeExactly 'UPDATE DmMessages SET DeletedAt = NULL WHERE ExerciseId = @ex AND DeletedAt = @stamp'
        $restore[0].Parameters['@ex'] | Should -Be $script:ExerciseId
        $restore[0].Parameters['@stamp'] | Should -Be ([DateTimeOffset] '2026-10-20T11:30:00.1230000+00:00')
        [object]::ReferenceEquals($restore[0].Transaction, $global:ClearFake.Transaction) | Should -BeTrue
        $global:ClearFake.Log | Should -Contain 'commit'
        $run.Text | Should -Match 'Restored 7 of 7 direct message\(s\)\.'
    }

    It 'says so when fewer messages come back than the run archived' {
        $global:ClearFake.DmBack = 5

        (Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -Dm 7) }).Text | Should -Match 'Restored 5 of 7 direct message\(s\)\.'
    }

    It 'a manifest without dmMessagesArchived (an older one), or with 0, runs no DM statement' -ForEach @(@{ Dm = -1 }, @{ Dm = 0 }) {
        $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -Dm $Dm) }

        Get-Call '\bDmMessages\b' | Should -BeNullOrEmpty
        $run.Text | Should -Not -Match 'direct message'
    }

    Context 'No DmMessages table (the DirectMessages migration is not applied)' {
        BeforeEach { $global:ClearFake.DmTable = $false }

        It 'the clear first asks for the table with a pinned catalog read, outside the transaction' {
            Invoke-Clear -Arguments @{ WhatIf = $true } | Out-Null

            $check = @(Get-Call 'OBJECT_ID\(N''dbo\.DmMessages''\)')
            $check.Count | Should -Be 1
            $check[0].Sql | Should -BeExactly $script:DmTableCheckSql
            $check[0].Scalar | Should -BeTrue
        }

        It '-WhatIf reports 0 direct messages and says why, runs no DM statement, and still previews the rest' {
            $run = Invoke-Clear -Arguments @{ WhatIf = $true }

            $run.Text | Should -Match 'Direct messages to archive:\s+0\s+\(no DmMessages table visible to this login: the DirectMessages migration may not be applied\)'
            $run.Text | Should -Match 'Posts to archive'
            $run.Text | Should -Match 'WhatIf: nothing changed\.'
            Get-Call '\bDmMessages\b' | Where-Object Sql -CNE $script:DmTableCheckSql | Should -BeNullOrEmpty
        }

        It 'a clear archives the rest, commits, runs no DM statement and records 0 in the manifest' {
            $run = Invoke-Clear

            Get-Call '\bDmMessages\b' | Where-Object Sql -CNE $script:DmTableCheckSql | Should -BeNullOrEmpty
            $global:ClearFake.Log | Should -Contain 'commit'
            (Get-Call '^UPDATE Posts SET DeletedAt = @stamp').Count | Should -Be 1
            (Get-Content -LiteralPath (Get-Manifest)[0].FullName -Raw | ConvertFrom-Json).dmMessagesArchived | Should -Be 0
            $run.Text | Should -Match 'Archived 0 direct message\(s\)\.'
        }

        It 'a restore whose manifest archived messages warns and skips them, and restores and commits the rest (exit 0)' {
            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -Dm 7) }

            $run.Error | Should -BeNullOrEmpty
            $run.Code | Should -Be 0
            $check = @(Get-Call 'OBJECT_ID\(N''dbo\.DmMessages''\)')
            $check.Count | Should -Be 1
            [object]::ReferenceEquals($check[0].Transaction, $global:ClearFake.Transaction) | Should -BeTrue
            Get-Call '^UPDATE DmMessages' | Should -BeNullOrEmpty
            (Get-Call '^UPDATE Posts SET DeletedAt = NULL').Count | Should -Be 1
            $global:ClearFake.Log | Should -Contain 'commit'
            $global:ClearFake.Log | Should -Not -Contain 'rollback'
            $run.Text | Should -Match 'Direct messages: NOT restored\. The manifest archived 7 message\(s\), but no DmMessages table is visible to this login \(the DirectMessages migration may not be applied\)\. Skipped; the rest of the restore is done\.'
            $run.Text | Should -Not -Match 'Restored \d+ of 7 direct message'
        }

        It 'a restore whose manifest archived no messages does not even ask for the table' {
            Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -Dm 0) } | Out-Null

            Get-Call 'OBJECT_ID\(N''dbo\.DmMessages''\)' | Should -BeNullOrEmpty
        }
    }
}

Describe 'Clear-DemoContent.ps1: evaluator notes (evaluator-tools 02)' {
    BeforeEach {
        $global:ClearFake = New-FakeDb
        $global:ClearFake.Notes = 5
        $global:ClearFake.NotesKept = 2
        Mock Open-DemoDatabase { New-FakeConnection }
        Mock Invoke-Sql { Invoke-FakeSql -Sql $Sql -Parameters $Parameters -Transaction $Transaction -Scalar ([bool] $Scalar) -NonQuery ([bool] $NonQuery) }
        $script:SavedLocalAppData = $env:LOCALAPPDATA
        $env:LOCALAPPDATA = Join-Path $TestDrive 'appdata'
    }

    AfterEach {
        $env:LOCALAPPDATA = $script:SavedLocalAppData
        Get-ChildItem -LiteralPath $TestDrive -Recurse -File -ErrorAction SilentlyContinue | Remove-Item -Force
    }

    AfterAll { Remove-Variable -Name ClearFake -Scope Global -ErrorAction SilentlyContinue }

    It '-WhatIf reports the notes to archive and the ones kept (created since -Before), and changes nothing' {
        $run = Invoke-Clear -Arguments @{ WhatIf = $true }

        $run.Text | Should -Match 'Evaluator notes to archive:\s+5\s+\(kept, created since: 2\)'
        $run.Text | Should -Match 'WhatIf: nothing changed\.'
        Get-Call '^UPDATE' | Should -BeNullOrEmpty
        $global:ClearFake.Log | Should -Not -Contain 'begin'
        Get-Manifest | Should -BeNullOrEmpty
    }

    It 'the preview is one pinned read of this exercise''s live notes, split at -Before (the cut-off)' {
        Invoke-Clear -Arguments @{ WhatIf = $true } | Out-Null

        $preview = @(Get-Call '\bFROM EvaluatorNotes\b')
        $preview.Count | Should -Be 1
        Format-Sql $preview[0].Sql | Should -BeExactly (Format-Sql @'
SELECT COALESCE(SUM(CASE WHEN CreatedWallClock < @before THEN 1 ELSE 0 END), 0) AS Notes,
       COALESCE(SUM(CASE WHEN CreatedWallClock >= @before THEN 1 ELSE 0 END), 0) AS Kept
FROM EvaluatorNotes
WHERE ExerciseId = @ex AND DeletedAt IS NULL
'@)
        $preview[0].Parameters.Count | Should -Be 2
        $preview[0].Parameters['@ex'] | Should -Be $script:ExerciseId
        $preview[0].Parameters['@before'] | Should -Be $script:Before
    }

    It 'archives with a pinned UPDATE (this exercise, live, created before -Before), in the posts'' transaction and with their stamp, before the commit' {
        $run = Invoke-Clear

        $fake = $global:ClearFake
        $archive = @(Get-Call '^UPDATE EvaluatorNotes')
        $archive.Count | Should -Be 1
        Format-Sql $archive[0].Sql | Should -BeExactly 'UPDATE EvaluatorNotes SET DeletedAt = @stamp WHERE ExerciseId = @ex AND DeletedAt IS NULL AND CreatedWallClock < @before'
        $archive[0].Sql | Should -Not -Match 'Version' -Because 'EvaluatorNote has no Version column: the archive stamps DeletedAt only'
        $archive[0].NonQuery | Should -BeTrue
        $archive[0].Parameters.Count | Should -Be 3
        $archive[0].Parameters['@ex'] | Should -Be $script:ExerciseId
        $archive[0].Parameters['@before'] | Should -Be $script:Before
        $archive[0].Parameters['@stamp'] | Should -Be (Get-Call '^UPDATE Posts SET DeletedAt = @stamp')[0].Parameters['@stamp']
        [object]::ReferenceEquals($archive[0].Transaction, $fake.Transaction) | Should -BeTrue
        $log = @($fake.Log)
        [array]::IndexOf($log, ($log | Where-Object { $_ -match '^UPDATE EvaluatorNotes' })) | Should -BeLessThan ([array]::IndexOf($log, 'commit'))

        (Get-Content -LiteralPath (Get-Manifest)[0].FullName -Raw | ConvertFrom-Json).evaluatorNotesArchived | Should -Be 5
        $run.Text | Should -Match 'Archived 5 evaluator note\(s\)\.'
    }

    It 'this exercise only: every statement on EvaluatorNotes names this exercise, and none is a DELETE' {
        Invoke-Clear | Out-Null
        $global:ClearFake.NotesBack = 5
        Invoke-Clear @{ RestoreManifest = (New-RestoreManifest -Notes 5) } | Out-Null

        $onNotes = @($global:ClearFake.Calls | Where-Object { $_.Sql -match '\bEvaluatorNotes\b' -and $_.Sql -cne $script:NotesTableCheckSql })
        $onNotes.Count | Should -Be 3      # preview, archive; then the restore
        foreach ($call in $onNotes) {
            $call.Sql | Should -Match 'WHERE ExerciseId = @ex AND' -Because $call.Sql
            $call.Parameters['@ex'] | Should -Be $script:ExerciseId -Because $call.Sql
        }
        @($global:ClearFake.Calls | Where-Object Sql -Match '\bDELETE\b') | Should -BeNullOrEmpty
    }

    It 'notes alone are enough to clear, and a second run then finds nothing' {
        $fake = $global:ClearFake
        $fake.OldPosts = 0; $fake.Drafts = @(); $fake.VetoedDrafts = @(); $fake.ImportedItems = @(); $fake.ArchivedItems = @()

        (Invoke-Clear).Text | Should -Match 'Archived 5 evaluator note\(s\)\.'
        $fake.Notes = 0; $fake.Calls.Clear()
        (Invoke-Clear).Text | Should -Match 'Nothing to clear\.'
        Get-Call '^UPDATE' | Should -BeNullOrEmpty
    }

    It 'only notes created since -Before (kept): no UPDATE on EvaluatorNotes, and the manifest records 0' {
        $global:ClearFake.Notes = 0

        $run = Invoke-Clear

        $run.Text | Should -Match 'Evaluator notes to archive:\s+0\s+\(kept, created since: 2\)'
        Get-Call '^UPDATE EvaluatorNotes' | Should -BeNullOrEmpty
        (Get-Content -LiteralPath (Get-Manifest)[0].FullName -Raw | ConvertFrom-Json).evaluatorNotesArchived | Should -Be 0
    }

    It 'a failing note archive rolls the whole clear back and leaves no manifest' {
        $global:ClearFake.Fail = '^UPDATE EvaluatorNotes SET DeletedAt = @stamp'

        (Invoke-Clear -AllowError).Error | Should -Not -BeNullOrEmpty
        $global:ClearFake.Log | Should -Contain 'rollback'
        $global:ClearFake.Log | Should -Not -Contain 'commit'
        Get-Manifest | Should -BeNullOrEmpty
    }

    It 'a restore un-archives this exercise''s notes of that run''s stamp (DeletedAt = @stamp back to NULL), in the restore''s transaction' {
        $global:ClearFake.NotesBack = 5

        $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -Notes 5) }

        $restore = @(Get-Call '^UPDATE EvaluatorNotes SET DeletedAt = NULL')
        $restore.Count | Should -Be 1
        Format-Sql $restore[0].Sql | Should -BeExactly 'UPDATE EvaluatorNotes SET DeletedAt = NULL WHERE ExerciseId = @ex AND DeletedAt = @stamp'
        $restore[0].Parameters['@ex'] | Should -Be $script:ExerciseId
        $restore[0].Parameters['@stamp'] | Should -Be ([DateTimeOffset] '2026-10-20T11:30:00.1230000+00:00')
        [object]::ReferenceEquals($restore[0].Transaction, $global:ClearFake.Transaction) | Should -BeTrue
        $global:ClearFake.Log | Should -Contain 'commit'
        $run.Text | Should -Match 'Restored 5 of 5 evaluator note\(s\)\.'
    }

    It 'says so when fewer notes come back than the run archived' {
        $global:ClearFake.NotesBack = 3

        (Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -Notes 5) }).Text | Should -Match 'Restored 3 of 5 evaluator note\(s\)\.'
    }

    It 'a manifest without evaluatorNotesArchived (an older one), or with 0, runs no note statement and does not ask for the table' -ForEach @(@{ Notes = -1 }, @{ Notes = 0 }) {
        $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -Notes $Notes) }

        Get-Call '\bEvaluatorNotes\b' | Should -BeNullOrEmpty
        $run.Text | Should -Not -Match 'evaluator note'
    }

    Context 'No EvaluatorNotes table (the migration is not applied yet)' {
        BeforeEach { $global:ClearFake.NotesTable = $false }

        It 'the clear first asks for the table with a pinned catalog read, outside the transaction' {
            Invoke-Clear -Arguments @{ WhatIf = $true } | Out-Null

            $check = @(Get-Call 'OBJECT_ID\(N''dbo\.EvaluatorNotes''\)')
            $check.Count | Should -Be 1
            $check[0].Sql | Should -BeExactly $script:NotesTableCheckSql
            $check[0].Scalar | Should -BeTrue
            $check[0].Transaction | Should -BeNullOrEmpty
        }

        It '-WhatIf reports 0 evaluator notes and says why, runs no note statement, and still previews the rest' {
            $run = Invoke-Clear -Arguments @{ WhatIf = $true }

            $run.Text | Should -Match 'Evaluator notes to archive:\s+0\s+\(no EvaluatorNotes table visible to this login: the evaluator-notes migration may not be applied yet\)'
            $run.Text | Should -Match 'Direct messages to archive'
            $run.Text | Should -Match 'WhatIf: nothing changed\.'
            Get-Call '\bEvaluatorNotes\b' | Where-Object Sql -CNE $script:NotesTableCheckSql | Should -BeNullOrEmpty
        }

        It 'a clear archives the rest, commits, runs no note statement, records 0 and says why (does not fail)' {
            $run = Invoke-Clear

            $run.Error | Should -BeNullOrEmpty
            Get-Call '\bEvaluatorNotes\b' | Where-Object Sql -CNE $script:NotesTableCheckSql | Should -BeNullOrEmpty
            $global:ClearFake.Log | Should -Contain 'commit'
            (Get-Call '^UPDATE Posts SET DeletedAt = @stamp').Count | Should -Be 1
            (Get-Content -LiteralPath (Get-Manifest)[0].FullName -Raw | ConvertFrom-Json).evaluatorNotesArchived | Should -Be 0
            $run.Text | Should -Match 'Archived 0 evaluator notes \(no EvaluatorNotes table visible to this login: the evaluator-notes migration may not be applied yet\)\.'
        }

        It 'a restore whose manifest archived notes warns and skips them, and restores and commits the rest (exit 0)' {
            $run = Invoke-Clear -Arguments @{ RestoreManifest = (New-RestoreManifest -Notes 5) }

            $run.Error | Should -BeNullOrEmpty
            $run.Code | Should -Be 0
            $check = @(Get-Call 'OBJECT_ID\(N''dbo\.EvaluatorNotes''\)')
            $check.Count | Should -Be 1
            [object]::ReferenceEquals($check[0].Transaction, $global:ClearFake.Transaction) | Should -BeTrue
            Get-Call '^UPDATE EvaluatorNotes' | Should -BeNullOrEmpty
            (Get-Call '^UPDATE Posts SET DeletedAt = NULL').Count | Should -Be 1
            $global:ClearFake.Log | Should -Contain 'commit'
            $run.Text | Should -Match 'Evaluator notes: NOT restored\. The manifest archived 5 note\(s\), but there is no EvaluatorNotes table visible to this login: the evaluator-notes migration may not be applied yet\. Skipped; the rest of the restore is done\.'
        }
    }
}
