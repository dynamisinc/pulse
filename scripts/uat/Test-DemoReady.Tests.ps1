#Requires -Version 7.0

<#
.SYNOPSIS
    Pester 5 tests for Test-DemoReady.ps1 (demo-feedback story 26, #544). No network: the API and the media host are
    an in-memory fake behind a mocked Invoke-WebRequest, and Start-Sleep is mocked.

.DESCRIPTION
    Covers:
      - a healthy exercise: every check PASSES, exit 0, and the run is read-only (only GETs, apart from the sign-in
        and the sign-out, which always runs);
      - check 12 (news): enabled, outlets, published pack articles matched by outlet and slug (with the server's
        -2 suffix), the featured lead, the correction / update / breaking text on the participant read, the
        retraction notice; each FAIL names what to do; -SkipNews; it stays read-only;
      - each check's PASS / WARN / FAIL with mocked responses (checks 1 to 10), each message naming the expected
        value; a 404 on GET /api/posts/{id}/edits is a WARN until Wave 4, not a FAIL;
      - the exit code of the real script: 1 on any FAIL, 0 with warnings only;
      - the set-up (#945, checks 13 to 17): check 15 passes on a clean exercise and fails on a leftover scheduled
        item in each channel, but lets Portal's starter stories (scheduled on purpose) through; check 17 counts the
        starter stories (none, seeded, a draft one, a refused list); the demo seeds and packs schedule nothing; the
        Auto-confirm line is a SKIP on its own and a PASS with -AutoConfirmApplied (the reset's word);
      - -Json writes the results (and nothing is written without it);
      - no secret, token or SAS link in any output stream or in the -Json file; the token never goes to the media
        host.

.EXAMPLE
    Invoke-Pester scripts/uat/Test-DemoReady.Tests.ps1 -Output Detailed
#>

BeforeAll {
    $script:ScriptFile = Join-Path $PSScriptRoot 'Test-DemoReady.ps1'
    . $script:ScriptFile

    $script:Secret = 'Sekr1t-' + [guid]::NewGuid().ToString('N')
    $script:SavedSecret = $env:PULSE_STAFF_SECRET
    $env:PULSE_STAFF_SECRET = $script:Secret

    # A small pack: p09 and p10 pinned; rs02 and rs03 seeded; rs01 left for the MSEL import (msel '4').
    $script:PackPath = Join-Path $TestDrive 'pack.json'
    [ordered]@{
        pins     = @('p09', 'p10')
        posts    = @(
            [ordered]@{ key = 'p01'; persona = 'mvega_fh'; text = 'Opening post one'; minutesBeforeAnchor = 355 }
            [ordered]@{ key = 'p09'; persona = 'KestrelCoEM'; text = 'Pinned advisory p09'; minutesBeforeAnchor = 270 }
            [ordered]@{ key = 'p10'; persona = 'FairhavenWater'; text = 'Pinned distribution p10'; minutesBeforeAnchor = 262 }
        )
        media    = @([ordered]@{ key = 'photo'; file = 'media/photo.jpg'; kind = 'image'; alt = 'The pack photo' })
        runSheet = [ordered]@{ items = @(
                [ordered]@{ key = 'rs01'; kind = 'post'; msel = '4'; title = 'Beat 2 · BREAKING video'; plannedMinute = 3 }
                [ordered]@{ key = 'rs02'; kind = 'burst'; title = 'Beat 2 · Residents react'; plannedMinute = 4 }
                [ordered]@{ key = 'rs03'; kind = 'post'; title = 'Beat 3 · Impersonator post'; plannedMinute = 6 }
            )
        }
    } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $script:PackPath

    # A small news pack: a featured lead and a corrected story on the paper; an updated, a breaking and a retracted
    # story on the station.
    $script:NewsPackPath = Join-Path $TestDrive 'news-pack.json'
    $newsBody = '<p>One.</p><p>Two.</p><p>Three.</p>'
    [ordered]@{
        schema   = 'pulse.demonewspack.v1'
        outlets  = @(
            [ordered]@{ slug = 'metro-desk-9'; name = 'Metro Desk 9'; skinKey = 'newsline7'; categories = @('Local') }
            [ordered]@{ slug = 'courier-ledger'; name = 'The Courier-Ledger'; skinKey = 'courier-ledger'; categories = @('Local') }
        )
        articles = @(
            [ordered]@{ key = 'a1'; outlet = 'courier-ledger'; category = 'Local'; headline = 'Lead story'; bodyHtml = $newsBody; featuredRank = 1 }
            [ordered]@{ key = 'a2'; outlet = 'courier-ledger'; category = 'Local'; headline = 'Corrected story'; bodyHtml = $newsBody; revision = [ordered]@{ kind = 'correction'; note = 'Fixed.'; fields = [ordered]@{ bodyHtml = $newsBody } } }
            [ordered]@{ key = 'a3'; outlet = 'metro-desk-9'; category = 'Local'; headline = 'Updated story'; bodyHtml = $newsBody; revision = [ordered]@{ kind = 'update'; note = 'More.'; fields = [ordered]@{ bodyHtml = $newsBody } } }
            [ordered]@{ key = 'a4'; outlet = 'metro-desk-9'; category = 'Local'; headline = 'Breaking story'; bodyHtml = $newsBody; featuredRank = 2; payload = [ordered]@{ breaking = [ordered]@{ text = 'Advisory in effect' } } }
            [ordered]@{ key = 'a5'; outlet = 'metro-desk-9'; category = 'Local'; headline = 'Withdrawn story'; bodyHtml = $newsBody; retract = $true }
        )
    } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $script:NewsPackPath

    function New-ReadyFake {
        <# The healthy exercise: every check passes. Tests change one part. #>
        $now = [DateTimeOffset]::UtcNow
        # The seed anchored 30 minutes ago: each pack post at anchor - minutesBeforeAnchor.
        $anchor = $now.AddMinutes(-30)
        $post = { param($Id, $Text, $Before, $Media) [ordered]@{ id = $Id; text = $Text; scenarioTime = $anchor.AddMinutes(-$Before).ToString('o'); media = @($Media); pinnedForAll = $false } }
        $fake = @{
            ExerciseId = '7e1c2f00-1111-4222-8333-444455556666'
            Token      = 'TOKEN-' + [guid]::NewGuid().ToString('N')
            Sas        = 'sig=SAS' + [guid]::NewGuid().ToString('N')
            Calls      = [System.Collections.Generic.List[object]]::new()
            Routes     = @{}
        }
        $p01 = 'aaaaaaaa-0000-4000-8000-000000000001'
        $p09 = 'aaaaaaaa-0000-4000-8000-000000000009'
        $p10 = 'aaaaaaaa-0000-4000-8000-000000000010'
        $fake.Routes['GET /health'] = @{ Status = 200; Body = 'Healthy'; Raw = $true }
        $fake.Routes['GET /health/ready'] = @{ Status = 200; Body = 'Healthy'; Raw = $true }
        $fake.Routes['GET /api/exercise-context'] = @{ Status = 200; Body = [ordered]@{ exerciseId = $fake.ExerciseId; exerciseName = 'Kestrel Demo'; timeZone = 'America/Chicago'; status = 'live' } }
        $fake.Routes['POST /api/auth/staff/login'] = @{ Status = 200; Body = [ordered]@{ token = $fake.Token; refreshToken = 'REFRESH-x'; session = [ordered]@{ actingHumanId = 'human-1' } } }
        $fake.Routes['POST /api/auth/logout'] = @{ Status = 204; Body = $null }
        $fake.Routes['GET /api/steering/pause-tier'] = @{ Status = 200; Body = [ordered]@{ tier = 'engine'; clockFrozen = $false; persisted = $true } }
        # The server's scenario clock (GET /api/clock): started and running, its scenario time now (30 minutes after
        # the seed anchor below).
        $fake.Routes['GET /api/clock'] = @{ Status = 200; Body = [ordered]@{ started = $true; frozen = $false; scenarioTime = $now.UtcDateTime.ToString('o'); serverTime = $now.UtcDateTime.ToString('o') } }
        $fake.Routes['GET /api/engine/review-queue'] = @{ Status = 200; Body = @() }
        $fake.Routes['GET /api/staff/exercise-lifecycle'] = @{ Status = 200; Body = [ordered]@{ exerciseId = $fake.ExerciseId; state = 'live'; storedStatus = 'live'; endLocked = $true } }
        $fake.Routes['GET /api/engine/settings'] = @{ Status = 200; Body = [ordered]@{ provider = 'Fake'; effectiveProvider = 'Fake'; providerCutToFake = $false; alreadyFake = $true } }
        $fake.Routes['GET /api/staff/noise'] = @{ Status = 200; Body = [ordered]@{ level = 'off'; poolSize = 40; running = $false } }
        $fake.Routes['GET /api/staff/chrome-settings'] = @{ Status = 200; Body = [ordered]@{ watermarkEnabled = $true; brandName = 'Kestrel' } }
        $fake.Routes['GET /api/feed/pinned'] = @{ Status = 200; Body = [ordered]@{ items = @(
                    [ordered]@{ reason = 'exercise'; post = [ordered]@{ id = $p10; text = 'Pinned distribution p10'; pinnedForAll = $true } }
                    [ordered]@{ reason = 'exercise'; post = [ordered]@{ id = $p09; text = 'Pinned advisory p09'; pinnedForAll = $true } }
                )
            }
        }
        $fake.Routes['GET /api/injects'] = @{ Status = 200; Body = [ordered]@{ pauseTier = 'engine'; items = @(
                    [ordered]@{ id = [guid]::NewGuid().ToString(); kind = 'burst'; title = 'Beat 2 · Residents react'; status = 'pending' }
                    [ordered]@{ id = [guid]::NewGuid().ToString(); kind = 'post'; title = 'Beat 3 · Impersonator post'; status = 'pending' }
                )
            }
        }
        $fake.Routes['GET /api/feed'] = @{ Status = 200; Body = @(
                (& $post $p10 'Pinned distribution p10' 262 ([ordered]@{ id = 'm1'; kind = 'image'; url = "https://media.fake.test/c/photo.jpg?$($fake.Sas)"; alt = 'a' }))
                (& $post $p09 'Pinned advisory p09' 270 ([ordered]@{ id = 'm2'; kind = 'video'; url = "https://media.fake.test/c/clip.mp4?$($fake.Sas)"; alt = 'b' }))
                (& $post $p01 'Opening post one' 355 $null)
            )
        }
        $fake.Routes["GET /api/posts/$p10/edits"] = @{ Status = 200; Body = [ordered]@{ postId = $p10; versions = @() } }
        # News (check 12). 'corrected-story-2' carries the suffix the server adds after a clear.
        # One id per story, shared by its participant rows and its staff item (the seed's mark is read by id).
        $newsIds = @{}
        $idOf = { param($Outlet, $Slug) if (-not $newsIds.ContainsKey("$Outlet/$Slug")) { $newsIds["$Outlet/$Slug"] = [guid]::NewGuid().ToString() }; $newsIds["$Outlet/$Slug"] }
        # A participant list row (ChannelContentSummaryDto): it carries payload, the participant projection.
        $summary = { param($Outlet, $Slug, [bool] $Featured, [string] $Breaking)
            $payload = if ($Breaking) { [ordered]@{ breaking = [ordered]@{ text = $Breaking } } } else { [ordered]@{ breaking = $null } }
            [ordered]@{ id = (& $idOf $Outlet $Slug); outlet = [ordered]@{ slug = $Outlet }; slug = $Slug; featured = $Featured; headline = $Slug; payload = $payload }
        }
        # A staff item (ChannelContentStaffDto): -Key gives it the seed's mark for that pack key; without it, a person's.
        $staffItem = { param($Outlet, $Slug, [string] $Status, [string] $Key)
            [ordered]@{
                id = (& $idOf $Outlet $Slug); outlet = [ordered]@{ slug = $Outlet }; slug = $Slug; status = $Status
                externalSource = $(if ($Key) { 'pulse-demo-news' } else { $null }); externalRef = $(if ($Key) { "$Key/0123456789abcdef0123456789abcdef" } else { $null })
            }
        }
        $fake.Routes['GET /api/staff/exercise-settings'] = @{ Status = 200; Body = [ordered]@{ name = 'Kestrel Demo'; channels = @(
                    [ordered]@{ id = 'social'; label = 'Social'; enabled = $true }
                    [ordered]@{ id = 'news'; label = 'News'; enabled = $true }
                    [ordered]@{ id = 'portal'; label = 'Portal'; enabled = $true }
                    [ordered]@{ id = 'press'; label = 'Press'; enabled = $false }
                    [ordered]@{ id = 'weather'; label = 'Weather'; enabled = $true }
                )
            }
        }
        # The set-up (checks 13 to 17, #945).
        $fake.Routes['GET /api/weather/zones/staff'] = @{ Status = 200; Body = [ordered]@{ canAuthor = $true; zones = @([ordered]@{ id = 'z1'; slug = 'kestrel-county'; name = 'Kestrel County'; kind = 'county' }) } }
        # The sample storm, loaded after the reset (weather-source 15): the forecast went out at its start, the watch and
        # the warning wait (+2 h, +3 h). Checks 14 and 15 let it be; check 18 reports it.
        $stormItem = { param($Ref, $Kind, $Headline, $Status, $At) [ordered]@{ id = "storm-$Ref"; channelId = 'weather'; kind = $Kind; headline = $Headline; status = $Status; externalSource = 'pulse-sample'; externalRef = "scripted-storm/$Ref"; scheduledScenarioTime = $At } }
        $forecast = & $stormItem 'forecast' 'forecast' 'Forecast for Kestrel County' 'published' $null
        # The watch 25 and the warning 85 scenario minutes after the fake clock's now (check 18 says when they publish).
        $watch = & $stormItem 'watch' 'weather_product' 'Severe Thunderstorm Watch' 'scheduled' $now.AddMinutes(25).ToString('o')
        $warning = & $stormItem 'warning' 'weather_product' 'Severe Thunderstorm Warning' 'scheduled' $now.AddMinutes(85).ToString('o')
        $forecast['publishedScenarioTime'] = $now.AddMinutes(-95).ToString('o')
        $fake.Routes['GET /api/content-items?channel=weather&limit=200'] = @{ Status = 200; Body = @($forecast, $watch, $warning) }
        $fake.Routes['GET /api/content-items?status=scheduled&limit=200'] = @{ Status = 200; Body = @($watch, $warning) }
        $fake.Routes['GET /api/alerts'] = @{ Status = 200; Body = [ordered]@{ alerts = @() } }
        $fake.Routes['GET /api/outlets/staff?channel=weather'] = @{ Status = 200; Body = @([ordered]@{ id = 'w1'; slug = 'weather-desk'; enabled = $true; pairedPersonaId = 'persona-weather' }) }
        $fake.Routes['GET /api/personas?includeArchived=true'] = @{ Status = 200; Body = @(
                [ordered]@{ id = 'p1'; handle = 'SampleAgency'; createdByStaff = $true; archived = $false; castable = $false }
                [ordered]@{ id = 'p2'; handle = 'SampleOutlet'; createdByStaff = $true; archived = $false; castable = $false }
                [ordered]@{ id = 'p3'; handle = 'tbrandt41'; createdByStaff = $false; archived = $false; castable = $true }
            )
        }
        $fake.Routes['GET /api/outlets/staff'] = @{ Status = 200; Body = @(
                [ordered]@{ id = 'bbbbbbbb-0000-4000-8000-000000000001'; slug = 'metro-desk-9'; enabled = $true }
                [ordered]@{ id = 'bbbbbbbb-0000-4000-8000-000000000002'; slug = 'courier-ledger'; enabled = $true }
            )
        }
        $fake.Routes['GET /api/channels/news/content?outlet=courier-ledger&featured=true&limit=50'] = @{ Status = 200; Body = [ordered]@{ nextCursor = $null; items = @(
                    (& $summary 'courier-ledger' 'lead-story' $true)
                    (& $summary 'courier-ledger' 'corrected-story-2' $false)
                    (& $summary 'courier-ledger' 'a-story-someone-wrote' $false)
                )
            }
        }
        $fake.Routes['GET /api/channels/news/content?outlet=metro-desk-9&featured=true&limit=50'] = @{ Status = 200; Body = [ordered]@{ nextCursor = $null; items = @(
                    (& $summary 'metro-desk-9' 'breaking-story' $true 'Advisory in effect')
                    (& $summary 'metro-desk-9' 'updated-story' $false)
                )
            }
        }
        # The outlet page's own read (no featured=, the first page): newest first. Here every story carries the same
        # time, as after a seed with the scenario clock stopped, so the featured story is NOT the first row.
        $fake.Routes['GET /api/channels/news/content?outlet=courier-ledger'] = @{ Status = 200; Body = [ordered]@{ nextCursor = $null; items = @(
                    (& $summary 'courier-ledger' 'a-story-someone-wrote' $false)
                    (& $summary 'courier-ledger' 'corrected-story-2' $false)
                    (& $summary 'courier-ledger' 'lead-story' $true)
                )
            }
        }
        $fake.Routes['GET /api/channels/news/content?outlet=metro-desk-9'] = @{ Status = 200; Body = [ordered]@{ nextCursor = $null; items = @(
                    (& $summary 'metro-desk-9' 'updated-story' $false)
                    (& $summary 'metro-desk-9' 'breaking-story' $true 'Advisory in effect')
                )
            }
        }
        # The staff list, any status: the seed's five articles carry its mark; the person's story carries none.
        $fake.Routes['GET /api/content-items?channel=news&limit=200'] = @{ Status = 200; Body = @(
                (& $staffItem 'courier-ledger' 'lead-story' 'published' 'a1')
                (& $staffItem 'courier-ledger' 'corrected-story-2' 'published' 'a2')
                (& $staffItem 'courier-ledger' 'a-story-someone-wrote' 'published')
                (& $staffItem 'metro-desk-9' 'updated-story' 'published' 'a3')
                (& $staffItem 'metro-desk-9' 'breaking-story' 'published' 'a4')
                (& $staffItem 'metro-desk-9' 'withdrawn-story' 'retracted' 'a5')
                # Portal's starter stories (seeded in Portal set-up): one published, one scheduled. Check 17 counts them.
                [ordered]@{ id = 'f1'; outlet = [ordered]@{ slug = 'metro-desk-9' }; slug = 'library-hours'; status = 'published'; externalSource = 'pulse-filler-v1'; externalRef = 'library-hours' }
                [ordered]@{ id = 'f2'; outlet = [ordered]@{ slug = 'metro-desk-9' }; slug = 'farmers-market'; status = 'scheduled'; externalSource = 'pulse-filler-v1'; externalRef = 'farmers-market'; scheduledScenarioTime = '2027-01-12T20:00:00+00:00' }
            )
        }
        $fake.Routes['GET /api/channels/news/content/courier-ledger/corrected-story-2'] = @{ Status = 200; Body = [ordered]@{ state = 'published'; headline = 'Corrected story'; updatedScenarioTime = $now.ToString('o'); revisions = @([ordered]@{ number = 1; kind = 'correction'; note = 'Fixed.' }); payload = [ordered]@{} } }
        $fake.Routes['GET /api/channels/news/content/metro-desk-9/updated-story'] = @{ Status = 200; Body = [ordered]@{ state = 'published'; headline = 'Updated story'; updatedScenarioTime = $now.ToString('o'); revisions = @([ordered]@{ number = 1; kind = 'update'; note = 'More.' }); payload = [ordered]@{} } }
        $fake.Routes['GET /api/channels/news/content/metro-desk-9/breaking-story'] = @{ Status = 200; Body = [ordered]@{ state = 'published'; headline = 'Breaking story'; updatedScenarioTime = $null; revisions = @(); payload = [ordered]@{ breaking = [ordered]@{ text = 'Advisory in effect' } } } }
        $fake.Routes['GET /api/content-items?channel=news&status=retracted&limit=200'] = @{ Status = 200; Body = @(
                (& $staffItem 'metro-desk-9' 'withdrawn-story' 'retracted' 'a5')
            )
        }
        $fake.Routes['GET /api/channels/news/content/metro-desk-9/withdrawn-story'] = @{ Status = 200; Body = [ordered]@{ id = 'x'; slug = 'withdrawn-story'; state = 'retracted'; retractedScenarioTime = $now.ToString('o') } }
        $fake.Routes['GET /c/photo.jpg'] = @{ Status = 206; Body = 'xx'; Raw = $true; ContentType = 'image/jpeg' }
        $fake.Routes['GET /c/clip.mp4'] = @{ Status = 206; Body = 'xx'; Raw = $true; ContentType = 'video/mp4' }
        return $fake
    }

    function Invoke-FakeWeb {
        param($Uri, $Method, $Headers, $Body)
        $fake = $global:ReadyFake
        $u = [Uri] [string] $Uri
        $m = if ($Method) { ([string] $Method).ToUpperInvariant() } else { 'GET' }
        $h = @{}
        if ($Headers) { foreach ($k in $Headers.Keys) { $h[$k] = [string] $Headers[$k] } }
        $text = if ($Body -is [byte[]]) { [Text.Encoding]::UTF8.GetString($Body) } elseif ($Body) { [string] $Body } else { '' }
        $fake.Calls.Add([pscustomobject]@{ Method = $m; Host = $u.Host; Path = $u.AbsolutePath; Query = $u.Query; Headers = $h; Body = $text })
        # A route keyed with its query string wins (the news lists differ only by ?outlet=); otherwise the path alone.
        $route = $fake.Routes["$m $($u.PathAndQuery)"]
        if (-not $route) { $route = $fake.Routes["$m $($u.AbsolutePath)"] }
        if (-not $route) { return [pscustomobject]@{ StatusCode = 404; Content = ''; Headers = @{} } }
        if ($u.Host -ne 'media.fake.test' -and $u.AbsolutePath -notlike '/health*' -and $u.AbsolutePath -notin '/api/exercise-context', '/api/auth/staff/login' -and $h['Authorization'] -cne "Bearer $($fake.Token)") {
            return [pscustomobject]@{ StatusCode = 401; Content = ''; Headers = @{} }
        }
        $content = if ($route.Raw) { [string] $route.Body } elseif ($null -eq $route.Body) { '' } else { ConvertTo-Json -InputObject $route.Body -Depth 10 -Compress }
        $type = if ($route.ContentType) { $route.ContentType } else { 'application/json; charset=utf-8' }
        return [pscustomobject]@{ StatusCode = $route.Status; Content = $content; Headers = @{ 'Content-Type' = @($type) } }
    }

    function Invoke-Ready {
        <# Runs the check (the function, as the script's last lines do); returns { Code; Text; Results }. #>
        param([hashtable] $Extra = @{})
        $arguments = @{ ApiHost = 'api.fake.test'; SiteUrl = 'https://site.fake.test'; StaffUsername = 'controller1'; PackPath = $script:PackPath; NewsPackPath = $script:NewsPackPath }
        foreach ($key in $Extra.Keys) { $arguments[$key] = $Extra[$key] }
        $code = $null
        $text = (& { $script:code = Invoke-DemoReadyCheck @arguments } *>&1 | Out-String)
        return [pscustomobject]@{ Code = $script:code; Text = $text; Results = @($script:ReadyResults) }
    }

    function Get-Result([object] $Run, [string] $Number, [string] $Check) {
        @($Run.Results | Where-Object { $_.number -eq $Number -and $_.check -like $Check })
    }
}

AfterAll {
    $env:PULSE_STAFF_SECRET = $script:SavedSecret
    Remove-Variable -Name ReadyFake -Scope Global -ErrorAction SilentlyContinue
}

Describe 'Test-DemoReady.ps1' {
    BeforeEach {
        $global:ReadyFake = New-ReadyFake
        Mock Invoke-WebRequest { Invoke-FakeWeb -Uri $Uri -Method $Method -Headers $Headers -Body $Body }
        Mock Start-Sleep { }
        Mock Invoke-Az { throw 'az must not be called while PULSE_STAFF_SECRET is set' }
    }

    Describe 'A demo-ready exercise' {
        It 'passes every check (1 to 18), each naming its expected value, and returns 0' {
            $run = Invoke-Ready
            $run.Code | Should -Be 0
            @($run.Results | Where-Object { $_.status -ne 'PASS' -and $_.check -notin 'Noise posts in the opening feed', 'Auto-confirm' }) | Should -BeNullOrEmpty
            @($run.Results.number | Sort-Object -Unique { [int] $_ }) | Should -Be @('1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16', '17', '18')
            foreach ($result in $run.Results) { $result.detail | Should -Match 'expected' }
            $run.Text | Should -Match 'READY — '
        }

        It 'is read-only: every request is a GET apart from the sign-in and the sign-out' {
            Invoke-Ready | Out-Null
            $writes = @($global:ReadyFake.Calls | Where-Object Method -ne 'GET' | ForEach-Object { "$($_.Method) $($_.Path)" })
            $writes | Should -Be @('POST /api/auth/staff/login', 'POST /api/auth/logout')
            $global:ReadyFake.Calls[-1].Path | Should -Be '/api/auth/logout'
        }

        It 'signs in as Import-Roster does: { username, secret, exerciseId } for the host''s exercise; -ExerciseId overrides it' {
            Invoke-Ready | Out-Null
            $login = $global:ReadyFake.Calls | Where-Object Path -eq '/api/auth/staff/login'
            $body = $login.Body | ConvertFrom-Json
            $body.username | Should -Be 'controller1'
            $body.secret | Should -Be $script:Secret
            $body.exerciseId | Should -Be $global:ReadyFake.ExerciseId

            $global:ReadyFake.Calls.Clear()
            $other = '11111111-2222-4333-8444-555555555555'
            Invoke-Ready -Extra @{ ExerciseId = $other } | Out-Null
            (($global:ReadyFake.Calls | Where-Object Path -eq '/api/auth/staff/login').Body | ConvertFrom-Json).exerciseId | Should -Be $other
        }

        It 'signs out even when a check throws (no answer from the API)' {
            Mock Invoke-WebRequest {
                if (([Uri] [string] $Uri).AbsolutePath -eq '/api/engine/settings') { throw [System.Net.Http.HttpRequestException]::new('connection reset') }
                Invoke-FakeWeb -Uri $Uri -Method $Method -Headers $Headers -Body $Body
            }
            $run = Invoke-Ready
            (Get-Result $run 4 'Generation provider').status | Should -Be 'FAIL'
            (Get-Result $run 4 'Generation provider').detail | Should -Match 'No answer from the API to GET /api/engine/settings'
            $run.Code | Should -Be 1
            $global:ReadyFake.Calls[-1].Path | Should -Be '/api/auth/logout'
            # The other checks still ran.
            (Get-Result $run 10 'Route /api/posts*').status | Should -Be 'PASS'
        }
    }

    Describe 'Check 12: news' {
        It 'a seeded, enabled news channel passes all six lines, each naming what it expected' {
            $run = Invoke-Ready
            $news = @($run.Results | Where-Object number -eq '12')
            @($news.check) | Should -Be @('News channel', 'News outlets', 'News articles', 'News lead', 'News article details', 'News retraction')
            @($news | Where-Object status -ne 'PASS') | Should -BeNullOrEmpty
            (Get-Result $run 12 'News articles').detail | Should -Match "expected at least 4 published pack article\(s\), each the seed's own; got 4, each with the seed's mark \(5 published in all"
            (Get-Result $run 12 'News lead').detail | Should -Match "expected each outlet's page to lead with its one featured pack article \(metro-desk-9: a4; courier-ledger: a1\); got metro-desk-9 leads with a4, with its breaking text on the page's row and on the article; courier-ledger leads with a1$"
            (Get-Result $run 12 'News article details').detail | Should -Match 'got a2 correction, a3 update, a4 breaking'
            (Get-Result $run 12 'News retraction').detail | Should -Match 'got state retracted for a5'
        }

        It 'is read-only and scoped: only GETs, on the news routes, each with the session token' {
            Invoke-Ready | Out-Null
            $calls = @($global:ReadyFake.Calls | Where-Object { $_.Path -like '/api/channels/news/*' -or ($_.Path -in '/api/staff/exercise-settings', '/api/outlets/staff', '/api/content-items' -and $_.Query -notmatch 'weather|status=scheduled') })
            $calls.Count | Should -Be 15       # the settings are read twice (here and check 13), the staff list twice (here and check 17)
            @($global:ReadyFake.Calls | Where-Object { $_.Path -eq '/api/channels/news/content' } | ForEach-Object Query) | Should -Be @(
                '?outlet=metro-desk-9&featured=true&limit=50', '?outlet=courier-ledger&featured=true&limit=50'
                '?outlet=metro-desk-9', '?outlet=courier-ledger'       # the outlet page's own read, for the lead
            )
            @($calls.Method | Select-Object -Unique) | Should -Be 'GET'
            foreach ($call in $calls) { $call.Headers['Authorization'] | Should -BeExactly "Bearer $($global:ReadyFake.Token)" }
            ($global:ReadyFake.Calls | Where-Object Path -eq '/api/outlets/staff')[0].Query | Should -Be '?channel=news'
            @(($global:ReadyFake.Calls | Where-Object { $_.Path -eq '/api/content-items' -and $_.Query -like '*channel=news*' }).Query) | Should -Be @('?channel=news&limit=200', '?channel=news&status=retracted&limit=200', '?channel=news&limit=200')
            @($global:ReadyFake.Calls | Where-Object Path -like '/api/content-items/*') | Should -BeNullOrEmpty -Because 'the staff list held every item, so none is read by id'
        }

        It 'news DISABLED: FAIL, exit 1, and the message says a planner turns it on (a controller cannot)' {
            $global:ReadyFake.Routes['GET /api/staff/exercise-settings'].Body.channels[1].enabled = $false
            $run = Invoke-Ready
            $result = Get-Result $run 12 'News channel'
            $result.status | Should -Be 'FAIL'
            $result.detail | Should -Match 'expected news enabled for participants; got DISABLED'
            $result.detail | Should -Match 'PLANNER .*Exercise Settings, Channels, tick News, Save \(a controller gets 403\)'
            $run.Code | Should -Be 1
            # The seeded content is still checked.
            (Get-Result $run 12 'News articles').status | Should -Be 'PASS'
        }

        It 'the settings read failing (<Status>): FAIL' -ForEach @(@{ Status = 403 }, @{ Status = 500 }) {
            $global:ReadyFake.Routes['GET /api/staff/exercise-settings'] = @{ Status = $Status; Body = $null }
            $run = Invoke-Ready
            (Get-Result $run 12 'News channel').status | Should -Be 'FAIL'
            (Get-Result $run 12 'News channel').detail | Should -Match "answered $Status"
        }

        It 'an outlet missing or disabled: FAIL naming it, and the seed' {
            $global:ReadyFake.Routes['GET /api/outlets/staff'].Body = @([ordered]@{ id = 'x'; slug = 'metro-desk-9'; enabled = $false })
            $run = Invoke-Ready
            $result = Get-Result $run 12 'News outlets'
            $result.status | Should -Be 'FAIL'
            $result.detail | Should -Match 'metro-desk-9 is disabled; courier-ledger is missing\. Run Seed-DemoNews\.ps1'
            (Get-Result $run 12 'News articles').status | Should -Be 'FAIL'
            $run.Code | Should -Be 1
        }

        It 'no news seeded: the articles, the lead, the details and the retraction all FAIL and name Seed-DemoNews.ps1' {
            foreach ($slug in 'courier-ledger', 'metro-desk-9') {
                $global:ReadyFake.Routes["GET /api/channels/news/content?outlet=$slug&featured=true&limit=50"].Body = [ordered]@{ items = @(); nextCursor = $null }
                $global:ReadyFake.Routes["GET /api/channels/news/content?outlet=$slug"].Body = [ordered]@{ items = @(); nextCursor = $null }
            }
            $global:ReadyFake.Routes['GET /api/content-items?channel=news&limit=200'].Body = @()
            $global:ReadyFake.Routes['GET /api/content-items?channel=news&status=retracted&limit=200'].Body = @()
            $run = Invoke-Ready
            foreach ($check in 'News articles', 'News lead', 'News article details', 'News retraction') {
                (Get-Result $run 12 $check).status | Should -Be 'FAIL' -Because $check
                (Get-Result $run 12 $check).detail | Should -Match 'Run Seed-DemoNews\.ps1' -Because $check
            }
            (Get-Result $run 12 'News articles').detail | Should -Match 'got 0: not published: a1, a2, a3, a4'
            (Get-Result $run 12 'News channel').status | Should -Be 'PASS'
            $run.Code | Should -Be 1
        }

        It 'an article is matched by outlet AND slug: the same slug in the other outlet does not count' {
            $list = $global:ReadyFake.Routes['GET /api/channels/news/content?outlet=metro-desk-9&featured=true&limit=50'].Body
            ($list.items | Where-Object slug -eq 'updated-story').outlet.slug = 'courier-ledger'
            $run = Invoke-Ready
            (Get-Result $run 12 'News articles').status | Should -Be 'FAIL'
            (Get-Result $run 12 'News articles').detail | Should -Match 'not published: a3'
        }

        It 'a slug that only starts like the pack''s is not a match (lead-story-extra, lead-story-2b)' {
            $list = $global:ReadyFake.Routes['GET /api/channels/news/content?outlet=courier-ledger&featured=true&limit=50'].Body
            $list.items[0].slug = 'lead-story-extra'
            $run = Invoke-Ready
            (Get-Result $run 12 'News articles').detail | Should -Match 'not published: a1'
            $list.items[0].slug = 'lead-story-2b'
            (Get-Result (Invoke-Ready) 12 'News articles').detail | Should -Match 'not published: a1'
            $list.items[0].slug = 'lead-story-3'
            (Get-Result (Invoke-Ready) 12 'News articles').status | Should -Be 'PASS'
        }

        It 'the lead is chosen as the outlet page chooses it: the one featured row leads wherever the tie-break puts it' {
            # Every arrangement of the rows a stopped clock could produce: the featured row first, in the middle, last.
            $list = $global:ReadyFake.Routes['GET /api/channels/news/content?outlet=courier-ledger'].Body
            $rows = @($list.items)
            foreach ($order in @(0, 1, 2), @(2, 0, 1), @(1, 2, 0), @(2, 1, 0)) {
                $list.items = @($order | ForEach-Object { $rows[$_] })
                $run = Invoke-Ready
                (Get-Result $run 12 'News lead').status | Should -Be 'PASS' -Because "order $($order -join ',')"
                (Get-Result $run 12 'News lead').detail | Should -Match 'courier-ledger leads with a1$'
            }
        }

        It 'reads each outlet page''s own list: no featured= and no limit, as the page does' {
            Invoke-Ready | Out-Null
            $reads = @($global:ReadyFake.Calls | Where-Object { $_.Path -eq '/api/channels/news/content' -and $_.Query -notmatch 'featured' })
            @($reads.Query) | Should -Be @('?outlet=metro-desk-9', '?outlet=courier-ledger')
        }

        It 'the pack''s lead not featured on the server: FAIL naming the story that leads instead' {
            $list = $global:ReadyFake.Routes['GET /api/channels/news/content?outlet=courier-ledger'].Body
            $list.items[2].featured = $false
            $run = Invoke-Ready
            (Get-Result $run 12 'News lead').status | Should -Be 'FAIL'
            (Get-Result $run 12 'News lead').detail | Should -Match "courier-ledger: leads with 'a-story-someone-wrote', not a1 \(no story on the first page is featured: a1 is not featured, or not published\)"
            (Get-Result $run 12 'News lead').detail | Should -Match 'Run Seed-DemoNews\.ps1'
            (Get-Result $run 12 'News articles').status | Should -Be 'PASS'
            $run.Code | Should -Be 1
        }

        It 'another featured story ahead of the pack''s lead (a person featured theirs): FAIL, and it says to unfeature it' {
            $list = $global:ReadyFake.Routes['GET /api/channels/news/content?outlet=courier-ledger'].Body
            $list.items[0].featured = $true
            $run = Invoke-Ready
            (Get-Result $run 12 'News lead').status | Should -Be 'FAIL'
            (Get-Result $run 12 'News lead').detail | Should -Match "courier-ledger: leads with 'a-story-someone-wrote', not a1 \(another featured story is newer, or sorts first at the same time: unfeature it in /staff/content\)"
            (Get-Result $run 12 'News lead').detail | Should -Not -Match 'metro-desk-9: leads with'
        }

        It 'a person''s article under a pack headline does not count: no seed mark, so "News articles" FAILS and says so' {
            # A person wrote "Corrected story" themselves: the same outlet and slug, published, but no mark.
            $staff = $global:ReadyFake.Routes['GET /api/content-items?channel=news&limit=200'].Body
            $item = $staff | Where-Object slug -eq 'corrected-story-2'
            $item.externalSource = $null; $item.externalRef = $null
            $run = Invoke-Ready
            (Get-Result $run 12 'News articles').status | Should -Be 'FAIL'
            (Get-Result $run 12 'News articles').detail | Should -Match "got 3: published under the pack's headline but NOT the seed's own \(no seed mark: a person wrote it\): a2 \('corrected-story-2'\)"
            (Get-Result $run 12 'News articles').detail | Should -Match 'Clear the news \(Clear-DemoContent\.ps1\) and run Seed-DemoNews\.ps1, or rename that article'
            (Get-Result $run 12 'News article details').detail | Should -Match "a2 is not published as the seed's own"
            $run.Code | Should -Be 1
        }

        It 'the mark must be this script''s and for THAT key: <Name>' -ForEach @(
            @{ Name = 'another source'; Source = 'cadence'; Ref = 'a2/1' }
            @{ Name = 'the source in another case'; Source = 'Pulse-Demo-News'; Ref = 'a2/1' }
            @{ Name = 'the mark of another pack key'; Source = 'pulse-demo-news'; Ref = 'a1/1' }
            @{ Name = 'a key that only starts the same'; Source = 'pulse-demo-news'; Ref = 'a20/1' }
            @{ Name = 'the key with no slash'; Source = 'pulse-demo-news'; Ref = 'a2' }
        ) {
            $item = $global:ReadyFake.Routes['GET /api/content-items?channel=news&limit=200'].Body | Where-Object slug -eq 'corrected-story-2'
            $item.externalSource = $Source; $item.externalRef = $Ref
            $run = Invoke-Ready
            (Get-Result $run 12 'News articles').status | Should -Be 'FAIL'
            (Get-Result $run 12 'News articles').detail | Should -Match "NOT the seed's own .*: a2 "
        }

        It 'a person''s copy beside the seed''s (slug and slug-2): the seed''s own one is the one that counts' {
            $list = $global:ReadyFake.Routes['GET /api/channels/news/content?outlet=courier-ledger&featured=true&limit=50'].Body
            $list.items = @([ordered]@{ id = [guid]::NewGuid().ToString(); outlet = [ordered]@{ slug = 'courier-ledger' }; slug = 'corrected-story'; featured = $false; headline = 'x'; payload = [ordered]@{} }) + @($list.items)
            $run = Invoke-Ready
            (Get-Result $run 12 'News articles').status | Should -Be 'PASS'
            (Get-Result $run 12 'News article details').detail | Should -Match 'got a2 correction'
            @($global:ReadyFake.Calls | Where-Object Path -eq '/api/channels/news/content/courier-ledger/corrected-story') | Should -BeNullOrEmpty -Because 'the unmarked copy is not read as the pack article'
        }

        It 'the lead being a person''s article under the lead''s headline: FAIL' {
            $item = $global:ReadyFake.Routes['GET /api/content-items?channel=news&limit=200'].Body | Where-Object slug -eq 'lead-story'
            $item.externalSource = $null; $item.externalRef = $null
            $run = Invoke-Ready
            (Get-Result $run 12 'News lead').status | Should -Be 'FAIL'
            (Get-Result $run 12 'News lead').detail | Should -Match "courier-ledger: leads with 'lead-story', which is not the seed's a1 \(no seed mark: a person wrote it under the same headline\)"
        }

        It 'the staff list not answering: "News articles" FAILS (the mark cannot be read) and the later news checks do not run' {
            $global:ReadyFake.Routes['GET /api/content-items?channel=news&limit=200'] = @{ Status = 500; Body = $null }
            $run = Invoke-Ready
            (Get-Result $run 12 'News articles').status | Should -Be 'FAIL'
            (Get-Result $run 12 'News articles').detail | Should -Match "GET /api/content-items answered 500, so the seed's mark could not be read"
            Get-Result $run 12 'News lead' | Should -BeNullOrEmpty
            $run.Code | Should -Be 1
        }

        It 'a staff list at its 200-item cap: an item it did not hold is read by its id, and its mark still counts' {
            $route = $global:ReadyFake.Routes['GET /api/content-items?channel=news&limit=200']
            $leads = @($route.Body | Where-Object { $_.slug -in 'lead-story', 'breaking-story' })
            $filler = 1..200 | ForEach-Object { [ordered]@{ id = [guid]::NewGuid().ToString(); outlet = [ordered]@{ slug = 'courier-ledger' }; slug = "filler-$_"; status = 'draft'; externalSource = $null; externalRef = $null } }
            $route.Body = @($filler)
            foreach ($lead in $leads) { $global:ReadyFake.Routes["GET /api/content-items/$($lead.id)"] = @{ Status = 200; Body = $lead } }
            $run = Invoke-Ready
            (Get-Result $run 12 'News lead').status | Should -Be 'PASS'
            foreach ($lead in $leads) { @($global:ReadyFake.Calls | Where-Object Path -eq "/api/content-items/$($lead.id)").Count | Should -Be 1 -Because 'read once, then remembered' }
            # The other two were neither in the capped list nor answered by id (404): not the seed's own.
            (Get-Result $run 12 'News articles').detail | Should -Match "got 2: published under the pack's headline but NOT the seed's own .*: a2 \('corrected-story-2'\), a3 \('updated-story'\)"
        }

        It 'the retracted article must carry the seed''s mark too' {
            $item = $global:ReadyFake.Routes['GET /api/content-items?channel=news&status=retracted&limit=200'].Body[0]
            $item.externalSource = $null; $item.externalRef = $null
            $run = Invoke-Ready
            (Get-Result $run 12 'News retraction').status | Should -Be 'FAIL'
            (Get-Result $run 12 'News retraction').detail | Should -Match "a5 is not retracted \(or not seeded: no retracted item carries the seed's mark for it\)"
        }

        It 'the lead''s breaking text is read from the LIST ROW (what the page draws its banner from): missing or different there is a FAIL' {
            $list = $global:ReadyFake.Routes['GET /api/channels/news/content?outlet=metro-desk-9'].Body
            $row = $list.items | Where-Object slug -eq 'breaking-story'
            $row.payload = [ordered]@{ breaking = $null }
            $run = Invoke-Ready
            (Get-Result $run 12 'News lead').status | Should -Be 'FAIL'
            (Get-Result $run 12 'News lead').detail | Should -Match 'metro-desk-9: its lead a4 has no \(or another\) breaking text on the list row the page reads, so the page shows no \(or another\) banner'

            $row.payload = [ordered]@{ breaking = [ordered]@{ text = 'Another text' } }
            (Get-Result (Invoke-Ready) 12 'News lead').status | Should -Be 'FAIL'

            $row.Remove('payload')          # a server that predates payload on list rows
            (Get-Result (Invoke-Ready) 12 'News lead').detail | Should -Match 'on the list row the page reads'

            $row['payload'] = [ordered]@{ breaking = [ordered]@{ text = 'Advisory in effect' } }
            (Get-Result (Invoke-Ready) 12 'News lead').status | Should -Be 'PASS'
        }

        It 'the Metro Desk 9 lead is checked too, and must carry its breaking text on the article read' {
            $list = $global:ReadyFake.Routes['GET /api/channels/news/content?outlet=metro-desk-9'].Body
            $list.items[1].featured = $false
            $run = Invoke-Ready
            (Get-Result $run 12 'News lead').status | Should -Be 'FAIL'
            (Get-Result $run 12 'News lead').detail | Should -Match "metro-desk-9: leads with 'updated-story', not a4"

            $list.items[1].featured = $true
            $global:ReadyFake.Routes['GET /api/channels/news/content/metro-desk-9/breaking-story'].Body.payload = [ordered]@{}
            $run = Invoke-Ready
            (Get-Result $run 12 'News lead').status | Should -Be 'FAIL'
            (Get-Result $run 12 'News lead').detail | Should -Match 'metro-desk-9: its lead a4 has no \(or another\) breaking text on its article read \(200\)'
        }

        It 'an outlet page list that does not answer: FAIL for that outlet' {
            $global:ReadyFake.Routes['GET /api/channels/news/content?outlet=metro-desk-9'] = @{ Status = 500; Body = $null }
            $run = Invoke-Ready
            (Get-Result $run 12 'News lead').status | Should -Be 'FAIL'
            (Get-Result $run 12 'News lead').detail | Should -Match 'metro-desk-9: the list answered 500'
        }

        It 'a pack that features no article (or two) in an outlet: WARN that its lead is not fixed' {
            $pack = ConvertFrom-Json -InputObject (Get-Content -LiteralPath $script:NewsPackPath -Raw) -AsHashtable -NoEnumerate
            ($pack['articles'] | Where-Object { $_['key'] -eq 'a4' }).Remove('featuredRank')
            $path = Join-Path $TestDrive 'news-pack-no-metro-lead.json'
            ConvertTo-Json -InputObject $pack -Depth 8 | Set-Content -LiteralPath $path
            $run = Invoke-Ready -Extra @{ NewsPackPath = $path }
            (Get-Result $run 12 'News lead').status | Should -Be 'WARN'
            (Get-Result $run 12 'News lead').detail | Should -Match 'the pack does not fix the lead of metro-desk-9 \(0 featured in the pack\): feature exactly one article per outlet'
            $run.Code | Should -Be 0

            ($pack['articles'] | Where-Object { $_['key'] -eq 'a2' })['featuredRank'] = 3
            ConvertTo-Json -InputObject $pack -Depth 8 | Set-Content -LiteralPath $path
            $run = Invoke-Ready -Extra @{ NewsPackPath = $path }
            (Get-Result $run 12 'News lead').detail | Should -Match 'metro-desk-9 \(0 featured in the pack\), courier-ledger \(2 featured in the pack\)'
        }

        It 'a correction that is not on the participant read, a missing Updated time, or another breaking text: FAIL naming the article' {
            $global:ReadyFake.Routes['GET /api/channels/news/content/courier-ledger/corrected-story-2'].Body.revisions = @()
            $global:ReadyFake.Routes['GET /api/channels/news/content/metro-desk-9/updated-story'].Body.updatedScenarioTime = $null
            $global:ReadyFake.Routes['GET /api/channels/news/content/metro-desk-9/breaking-story'].Body.payload.breaking.text = 'Something else'
            $run = Invoke-Ready
            $result = Get-Result $run 12 'News article details'
            $result.status | Should -Be 'FAIL'
            $result.detail | Should -Match 'a2 shows no correction; a3 has no Updated time; a4 has no \(or another\) breaking text'
        }

        It 'the retracted article still readable as a story (or 404): FAIL' {
            $global:ReadyFake.Routes['GET /api/channels/news/content/metro-desk-9/withdrawn-story'].Body = [ordered]@{ state = 'published'; headline = 'Withdrawn story' }
            (Get-Result (Invoke-Ready) 12 'News retraction').status | Should -Be 'FAIL'
            $global:ReadyFake.Routes.Remove('GET /api/channels/news/content/metro-desk-9/withdrawn-story')
            $run = Invoke-Ready
            (Get-Result $run 12 'News retraction').status | Should -Be 'FAIL'
            (Get-Result $run 12 'News retraction').detail | Should -Match 'a5 answered 404'
        }

        It 'a tombstone that still carries the headline is not a pass' {
            $global:ReadyFake.Routes['GET /api/channels/news/content/metro-desk-9/withdrawn-story'].Body = [ordered]@{ state = 'retracted'; headline = 'Withdrawn story' }
            (Get-Result (Invoke-Ready) 12 'News retraction').status | Should -Be 'FAIL'
        }

        It 'more than one page of articles and a pack article not on the first: WARN, not FAIL' {
            $list = $global:ReadyFake.Routes['GET /api/channels/news/content?outlet=metro-desk-9&featured=true&limit=50'].Body
            $list.items = @($list.items[0])
            $list.nextCursor = 'abc'
            $run = Invoke-Ready
            (Get-Result $run 12 'News articles').status | Should -Be 'WARN'
            (Get-Result $run 12 'News articles').detail | Should -Match 'a3 may be further down'
        }

        It 'an unreadable news pack: one FAIL that says so, and no outlet or article request' {
            $run = Invoke-Ready -Extra @{ NewsPackPath = (Join-Path $TestDrive 'no-such-news-pack.json') }
            (Get-Result $run 12 'News pack').status | Should -Be 'FAIL'
            (Get-Result $run 12 'News pack').detail | Should -Match 'expected a readable news pack; no file at'
            @($global:ReadyFake.Calls | Where-Object { $_.Path -like '/api/channels/news/*' -or ($_.Path -eq '/api/outlets/staff' -and $_.Query -like '*news*') }) | Should -BeNullOrEmpty
            $run.Code | Should -Be 1
        }

        It '-SkipNews with News off: one SKIP line for news (and one for the starter stories), no news request, and the run is still READY' {
            foreach ($key in @($global:ReadyFake.Routes.Keys | Where-Object { $_ -like '*news*' })) { $global:ReadyFake.Routes.Remove($key) }
            ($global:ReadyFake.Routes['GET /api/staff/exercise-settings'].Body.channels | Where-Object { $_.id -eq 'news' }).enabled = $false
            $run = Invoke-Ready -Extra @{ SkipNews = $true }
            $news = @($run.Results | Where-Object number -eq '12')
            $news.Count | Should -Be 1
            $news[0].status | Should -Be 'SKIP'
            $news[0].detail | Should -Match 'not checked \(-SkipNews\)'
            @($global:ReadyFake.Calls | Where-Object { $_.Path -like '/api/channels/*' -or $_.Query -like '*news*' }) | Should -BeNullOrEmpty
            $run.Code | Should -Be 0
        }

        It 'the real news pack loads and every article has a slug the check can match' {
            $pack = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../docs/demo/pack/news-pack.json') -Raw | ConvertFrom-Json -AsHashtable -NoEnumerate
            foreach ($article in $pack['articles']) {
                $slug = Get-NewsBaseSlug $article['headline']
                $slug | Should -Match '^[a-z0-9-]{1,70}$' -Because $article['key']
                @(Find-NewsItem -Article $article -Items @(@{ outlet = @{ slug = $article['outlet'] }; slug = "$slug-2" })).Count | Should -Be 1
            }
        }
    }

    Describe 'Checks 13 to 17: the exercise''s set-up (#945)' {
        BeforeAll {
            function New-WeatherItem([string] $Status, [string] $Headline) { [ordered]@{ id = [guid]::NewGuid().ToString(); channelId = 'weather'; kind = 'weather.product'; headline = $Headline; status = $Status } }
        }

        It '13: <Case> is a FAIL that names it' -ForEach @(
            @{ Case = 'Social off'; Id = 'social'; On = $false; Expected = 'OFF: social' }
            @{ Case = 'News off'; Id = 'news'; On = $false; Expected = 'OFF: news' }
            @{ Case = 'Weather off'; Id = 'weather'; On = $false; Expected = 'OFF: weather' }
            @{ Case = 'Portal off'; Id = 'portal'; On = $false; Expected = 'OFF: portal' }
            @{ Case = 'Press on'; Id = 'press'; On = $true; Expected = 'ON but not in this demo: press' }
        ) {
            ($global:ReadyFake.Routes['GET /api/staff/exercise-settings'].Body.channels | Where-Object { $_.id -eq $Id }).enabled = $On
            $run = Invoke-Ready
            $run.Code | Should -Be 1
            $result = Get-Result $run 13 'Channels'
            $result.status | Should -Be 'FAIL'
            $result.detail | Should -Match "$Expected\. Run Invoke-DemoReset\.ps1"
        }

        It '13: -SkipNews accepts News <State>, and still fails on Press, and on Portal off' -ForEach @(@{ State = 'off'; On = $false }, @{ State = 'on'; On = $true }) {
            $channels = $global:ReadyFake.Routes['GET /api/staff/exercise-settings'].Body.channels
            ($channels | Where-Object { $_.id -eq 'news' }).enabled = $On
            $result = Get-Result (Invoke-Ready -Extra @{ SkipNews = $true }) 13 'Channels'
            $result.status | Should -Be 'PASS'
            $result.detail | Should -Match '^expected exactly social, \(news not checked: -SkipNews\) weather, portal; got '
            ($channels | Where-Object { $_.id -eq 'press' }).enabled = $true
            (Get-Result (Invoke-Ready -Extra @{ SkipNews = $true }) 13 'Channels').detail | Should -Match 'ON but not in this demo: press\.'
            ($channels | Where-Object { $_.id -eq 'press' }).enabled = $false
            ($channels | Where-Object { $_.id -eq 'portal' }).enabled = $false
            (Get-Result (Invoke-Ready -Extra @{ SkipNews = $true }) 13 'Channels').detail | Should -Match 'OFF: portal\.'
        }

        It '13: the demo''s channels are a PASS that names them, and agree with Invoke-DemoReset.ps1''s step 1e' {
            $result = Get-Result (Invoke-Ready) 13 'Channels'
            $result.status | Should -Be 'PASS'
            $result.detail | Should -BeExactly 'expected exactly social, news, weather, portal; got social, news, portal, weather'
            $reset = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'Invoke-DemoReset.ps1'), [ref] $null, [ref] $null)
            $assignment = $reset.Find({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq '$DemoChannels' }, $true)
            @($assignment.Right.Extent.Text -split ',' | ForEach-Object { $_.Trim(" '") }) | Should -Be $script:DemoChannels
        }

        It '14: no weather zone is a FAIL that says who adds one and where' {
            $global:ReadyFake.Routes['GET /api/weather/zones/staff'].Body.zones = @()
            $run = Invoke-Ready
            $run.Code | Should -Be 1
            (Get-Result $run 14 'Weather zones').detail | Should -Match 'got none.*A CONTROLLER adds one: .*/staff/weather-zones'
        }

        It '14: a published product fails; a draft or a retracted one only warns; a scheduled one is left to check 15' {
            $route = $global:ReadyFake.Routes['GET /api/content-items?channel=weather&limit=200']
            $route.Body = @((New-WeatherItem 'published' 'Test warning'), (New-WeatherItem 'draft' 'Test draft'))
            $run = Invoke-Ready
            $run.Code | Should -Be 1
            (Get-Result $run 14 'Weather products').detail | Should -Match "participants can see 1 of 2: weather weather\.product 'Test warning' \(published\); weather weather\.product 'Test draft' \(draft\)"
            $route.Body = @((New-WeatherItem 'draft' 'Test draft'), (New-WeatherItem 'retracted' 'Old one'))
            $run = Invoke-Ready
            $run.Code | Should -Be 0
            (Get-Result $run 14 'Weather products').status | Should -Be 'WARN'
            $route.Body = @(New-WeatherItem 'scheduled' 'Later')
            (Get-Result (Invoke-Ready) 14 'Weather products').status | Should -Be 'PASS'
        }

        It '14: an active alert from <Source> is a <Status>' -ForEach @(@{ Source = 'weather'; Status = 'FAIL' }, @{ Source = 'news'; Status = 'WARN' }, @{ Source = $null; Status = 'WARN' }) {
            $global:ReadyFake.Routes['GET /api/alerts'].Body.alerts = @([ordered]@{ id = 'a'; severity = 'advisory'; message = 'Test alert'; sourceChannel = $Source })
            $result = Get-Result (Invoke-Ready) 14 'Weather alerts'
            $result.status | Should -Be $Status
            $result.detail | Should -Match "'Test alert' \($(if ($Source) { $Source } else { 'raised by hand' })\)"
        }

        It '14: a post by the weather outlet''s account is a FAIL' {
            $global:ReadyFake.Routes['GET /api/feed'].Body[2]['authorPersonaId'] = 'persona-weather'
            $run = Invoke-Ready
            $run.Code | Should -Be 1
            (Get-Result $run 14 'Weather posts').detail | Should -Match "got 1, the newest 'Opening post one'"
        }

        It '14: a feed that cannot be read is a FAIL for the weather posts, not a pass' {
            $global:ReadyFake.Routes['GET /api/feed'] = @{ Status = 500; Body = $null }
            (Get-Result (Invoke-Ready) 14 'Weather posts').status | Should -Be 'FAIL'
            $global:ReadyFake.Routes['GET /api/feed'] = @{ Status = 200; Body = @() }
            (Get-Result (Invoke-Ready) 14 'Weather posts').status | Should -Be 'PASS' -Because 'an empty feed was read'
        }

        It '15: scheduled items on any channel are a FAIL that lists channel, kind, headline and scheduled scenario time' {
            $global:ReadyFake.Routes['GET /api/content-items?status=scheduled&limit=200'].Body = @(
                [ordered]@{ id = 'i1'; channelId = 'press'; kind = 'press.release'; headline = 'Sample release'; status = 'scheduled'; scheduledScenarioTime = '2027-01-12T19:30:00+00:00' }
                [ordered]@{ id = 'i2'; channelId = 'news'; kind = 'article'; headline = 'Bridge reopens'; status = 'scheduled'; scheduledScenarioTime = '2027-01-12T14:00:00-06:00' }
            )
            $run = Invoke-Ready
            $run.Code | Should -Be 1
            (Get-Result $run 15 'Scheduled items').detail | Should -Match "got 2: press press\.release 'Sample release' at scenario time 2027-01-12 19:30 UTC; news article 'Bridge reopens' at scenario time 2027-01-12 20:00 UTC"
        }

        It '16: lists the staff-made personas only; <Case> is a WARN' -ForEach @(
            @{ Case = 'an archived one'; Change = { param($P) $P[1].archived = $true }; Expected = 'archived: @SampleOutlet' }
            @{ Case = 'one the AI may post as'; Change = { param($P) $P[0].castable = $true }; Expected = 'the AI may post as @SampleAgency' }
            @{ Case = 'none at all'; Change = { param($P) $P[0].createdByStaff = $false; $P[1].createdByStaff = $false }; Expected = 'got none' }
        ) {
            $result = Get-Result (Invoke-Ready) 16 'Customer personas'
            $result.status | Should -Be 'PASS'
            $result.detail | Should -Match 'got 2: @SampleAgency, @SampleOutlet\.'
            $result.detail | Should -Not -Match 'tbrandt41'
            & $Change $global:ReadyFake.Routes['GET /api/personas?includeArchived=true'].Body
            $run = Invoke-Ready
            $run.Code | Should -Be 0
            $result = Get-Result $run 16 'Customer personas'
            $result.status | Should -Be 'WARN'
            $result.detail | Should -Match $Expected
        }

        It 'a read that is refused is a FAIL, never a silent pass: <Route>' -ForEach @(
            @{ Route = 'GET /api/staff/exercise-settings'; Number = 13; Check = 'Channels' }
            @{ Route = 'GET /api/weather/zones/staff'; Number = 14; Check = 'Weather zones' }
            @{ Route = 'GET /api/content-items?channel=weather&limit=200'; Number = 14; Check = 'Weather products' }
            @{ Route = 'GET /api/alerts'; Number = 14; Check = 'Weather alerts' }
            @{ Route = 'GET /api/outlets/staff?channel=weather'; Number = 14; Check = 'Weather posts' }
            @{ Route = 'GET /api/content-items?status=scheduled&limit=200'; Number = 15; Check = 'Scheduled items' }
            @{ Route = 'GET /api/personas?includeArchived=true'; Number = 16; Check = 'Customer personas' }
        ) {
            $global:ReadyFake.Routes[$Route] = @{ Status = 403; Body = $null }
            $run = Invoke-Ready
            $run.Code | Should -Be 1
            (Get-Result $run $Number $Check).status | Should -Be 'FAIL'
            (Get-Result $run $Number $Check).detail | Should -Match '403'
        }

        It 'auto-confirm is a SKIP that says why, not a pass' {
            $result = Get-Result (Invoke-Ready) 4 'Auto-confirm'
            $result.status | Should -Be 'SKIP'
            $result.detail | Should -Match 'no route reports it'
        }

        It 'auto-confirm is a PASS on the reset''s word (-AutoConfirmApplied), naming step 2 as the evidence' {
            $run = Invoke-Ready -Extra @{ AutoConfirmApplied = $true }
            $run.Code | Should -Be 0
            $result = Get-Result $run 4 'Auto-confirm'
            $result.status | Should -Be 'PASS'
            $result.detail | Should -Match 'expected on'
            $result.detail | Should -Match "Invoke-DemoReset\.ps1's step 2 saw the server apply it in this run"
            $result.detail | Should -Match 'a later pre-flight on its own shows SKIP'
        }

        It 'the real script passes -AutoConfirmApplied through to the check (PASS with it, SKIP without)' {
            $with = & $script:ScriptFile -ApiHost api.fake.test -PackPath $script:PackPath -NewsPackPath $script:NewsPackPath -AutoConfirmApplied *>&1 | Out-String
            $LASTEXITCODE | Should -Be 0
            $with | Should -Match '\[PASS\] 4\. Auto-confirm'
            $without = & $script:ScriptFile -ApiHost api.fake.test -PackPath $script:PackPath -NewsPackPath $script:NewsPackPath *>&1 | Out-String
            $without | Should -Match '\[SKIP\] 4\. Auto-confirm'
        }

        It '-AutoConfirmApplied is kept out of tab completion (DontShow): it is the reset''s word, not for a person' {
            $ast = [System.Management.Automation.Language.Parser]::ParseFile($script:ScriptFile, [ref] $null, [ref] $null)
            $parameter = $ast.ParamBlock.Parameters | Where-Object { $_.Name.VariablePath.UserPath -eq 'AutoConfirmApplied' }
            ($parameter.Attributes | Where-Object { $_.TypeName.Name -eq 'Parameter' }).NamedArguments.ArgumentName | Should -Contain 'DontShow'
        }

        # The channels that hold content items (ChannelVocabulary.ContentChannelIds: news, press, weather) with their
        # real kinds. Portal has no items of its own: its setup's filler articles are news items, some scheduled.
        It '15: a clean exercise passes; a leftover <Case> is a FAIL naming its channel, kind and scheduled scenario time' -ForEach @(
            @{ Case = 'news article'; Channel = 'news'; Kind = 'article'; Headline = 'Bridge reopens' }
            @{ Case = 'weather product'; Channel = 'weather'; Kind = 'weather_product'; Headline = 'Flood warning' }
            @{ Case = 'press release (embargo)'; Channel = 'press'; Kind = 'release'; Headline = 'Sample release' }
            @{ Case = 'Portal filler article'; Channel = 'news'; Kind = 'article'; Headline = 'Library extends weekend hours' }
        ) {
            $result = Get-Result (Invoke-Ready) 15 'Scheduled items'
            $result.status | Should -Be 'PASS'
            $result.detail | Should -Match 'expected none on any channel; got none'

            $global:ReadyFake.Routes['GET /api/content-items?status=scheduled&limit=200'].Body = @(
                [ordered]@{ id = 'i1'; channelId = $Channel; kind = $Kind; headline = $Headline; status = 'scheduled'; scheduledScenarioTime = '2027-01-12T19:30:00+00:00' }
            )
            $run = Invoke-Ready
            $run.Code | Should -Be 1
            $result = Get-Result $run 15 'Scheduled items'
            $result.status | Should -Be 'FAIL'
            $result.detail | Should -Match ("got 1: {0} {1} '{2}' at scenario time 2027-01-12 19:30 UTC" -f [regex]::Escape($Channel), [regex]::Escape($Kind), [regex]::Escape($Headline))
        }

        It '15: Portal''s starter stories are scheduled on purpose: they pass, and are named as check 17''s' {
            $global:ReadyFake.Routes['GET /api/content-items?status=scheduled&limit=200'].Body = @(
                [ordered]@{ id = 'f5'; channelId = 'news'; kind = 'article'; headline = 'Library extends weekend hours'; status = 'scheduled'; externalSource = 'pulse-filler-v1'; scheduledScenarioTime = '2027-01-12T19:00:00+00:00' }
                [ordered]@{ id = 'f6'; channelId = 'news'; kind = 'article'; headline = 'Farmers market opens'; status = 'scheduled'; externalSource = 'pulse-filler-v1'; scheduledScenarioTime = '2027-01-12T20:00:00+00:00' }
            )
            $result = Get-Result (Invoke-Ready) 15 'Scheduled items'
            $result.status | Should -Be 'PASS'
            $result.detail | Should -Match 'got none \(2 Portal starter stories are scheduled on purpose: check 17\)'

            # A look-alike source (another pack, other case) is not a starter story: it still fails.
            $global:ReadyFake.Routes['GET /api/content-items?status=scheduled&limit=200'].Body += [ordered]@{ id = 'x1'; channelId = 'news'; kind = 'article'; headline = 'Not filler'; status = 'scheduled'; externalSource = 'PULSE-FILLER-V1'; scheduledScenarioTime = '2027-01-12T21:00:00+00:00' }
            $run = Invoke-Ready
            $run.Code | Should -Be 1
            $result = Get-Result $run 15 'Scheduled items'
            $result.status | Should -Be 'FAIL'
            $result.detail | Should -Match "got 1: news article 'Not filler'"
            $result.detail | Should -Match '2 Portal starter stories are scheduled on purpose'
        }

        Context 'Check 17: starter stories' {
            BeforeEach {
                $filler = { param($Id, $Status, $At) [ordered]@{ id = $Id; channelId = 'news'; kind = 'article'; outletSlug = 'metro-desk-9'; slug = "filler-$Id"; headline = "Filler $Id"; status = $Status; externalSource = 'pulse-filler-v1'; externalRef = $Id; scheduledScenarioTime = $At } }
                $script:Filler = $filler
            }

            It 'none: a WARN that says it is fine if they are seeded later, and to seed again after a reset' {
                $route = $global:ReadyFake.Routes['GET /api/content-items?channel=news&limit=200']
                $route.Body = @($route.Body | Where-Object { $_['externalSource'] -ne 'pulse-filler-v1' })
                $run = Invoke-Ready
                $run.Code | Should -Be 0
                $result = Get-Result $run 17 'Starter stories'
                $result.status | Should -Be 'WARN'
                $result.detail | Should -Match 'got none\. Fine if they are seeded later: after a reset, run Portal set-up''s Add starter stories again'
            }

            It 'seeded: a PASS counting published and scheduled, with the next one''s scenario time' {
                $route = $global:ReadyFake.Routes['GET /api/content-items?channel=news&limit=200']
                $route.Body = @($route.Body | Where-Object { $_['externalSource'] -ne 'pulse-filler-v1' })
                $route.Body += @(
                    (& $script:Filler 'f1' 'published' $null), (& $script:Filler 'f2' 'published' $null)
                    (& $script:Filler 'f3' 'scheduled' '2027-01-12T21:00:00+00:00'), (& $script:Filler 'f4' 'scheduled' '2027-01-12T20:00:00+00:00')
                )
                $run = Invoke-Ready
                $run.Code | Should -Be 0
                $result = Get-Result $run 17 'Starter stories'
                $result.status | Should -Be 'PASS'
                $result.detail | Should -Match 'got 4: 2 published, 2 scheduled \(the next at scenario time 2027-01-12 20:00 UTC\), 0 draft$'
            }

            It 'a draft starter story (a -SkipNews reset unscheduled and kept it) is a WARN: it never publishes by itself' {
                $route = $global:ReadyFake.Routes['GET /api/content-items?channel=news&limit=200']
                $route.Body = @($route.Body | Where-Object { $_['externalSource'] -ne 'pulse-filler-v1' })
                $route.Body += @(
                    (& $script:Filler 'f1' 'published' $null), (& $script:Filler 'f2' 'draft' $null)
                )
                $result = Get-Result (Invoke-Ready) 17 'Starter stories'
                $result.status | Should -Be 'WARN'
                $result.detail | Should -Match 'got 2: 1 published, 0 scheduled, 1 draft\. A draft starter story never publishes by itself\. A reset with -SkipNews leaves the ones it unscheduled as drafts'
            }

            It 'the demo-ready exercise: only the starter stories count, not the seed''s pack articles or a person''s story' {
                $result = Get-Result (Invoke-Ready) 17 'Starter stories'
                $result.status | Should -Be 'PASS'
                $result.detail | Should -Match 'got 2: 1 published, 1 scheduled \(the next at scenario time 2027-01-12 20:00 UTC\), 0 draft$'
            }

            It '-SkipNews with News off: a SKIP that says Portal shows none, and no news request' {
                ($global:ReadyFake.Routes['GET /api/staff/exercise-settings'].Body.channels | Where-Object { $_.id -eq 'news' }).enabled = $false
                $run = Invoke-Ready -Extra @{ SkipNews = $true }
                $result = Get-Result $run 17 'Starter stories'
                $result.status | Should -Be 'SKIP'
                $result.detail | Should -Match 'not checked \(-SkipNews, and News is off: they are news articles, and Portal shows its Top Stories only while News is on\)'
                @($global:ReadyFake.Calls | Where-Object { $_.Query -like '*channel=news*' }) | Should -BeNullOrEmpty
            }

            It '-SkipNews with News on: Portal shows them, so check 17 runs (check 12 is still a SKIP)' {
                $run = Invoke-Ready -Extra @{ SkipNews = $true }
                (Get-Result $run 12 'News channel').status | Should -Be 'SKIP'
                $result = Get-Result $run 17 'Starter stories'
                $result.status | Should -Be 'PASS'
                $result.detail | Should -Match 'got 2: 1 published, 1 scheduled'
                @($global:ReadyFake.Calls | Where-Object { $_.Path -like '/api/channels/*' }) | Should -BeNullOrEmpty -Because 'check 12 is skipped'
            }

            It '-SkipNews with News on and a draft starter story (left by a -SkipNews reset): the WARN' {
                $route = $global:ReadyFake.Routes['GET /api/content-items?channel=news&limit=200']
                $route.Body = @($route.Body | Where-Object { $_['externalSource'] -ne 'pulse-filler-v1' })
                $route.Body += @((& $script:Filler 'f1' 'published' $null), (& $script:Filler 'f2' 'draft' $null))
                $result = Get-Result (Invoke-Ready -Extra @{ SkipNews = $true }) 17 'Starter stories'
                $result.status | Should -Be 'WARN'
                $result.detail | Should -Match '1 draft\. A draft starter story never publishes by itself'
            }

            It '-SkipNews when check 13 cannot read the channels (<Status>): check 17 runs rather than guess' -ForEach @(@{ Status = 403 }, @{ Status = 500 }) {
                $global:ReadyFake.Routes['GET /api/staff/exercise-settings'] = @{ Status = $Status; Body = $null }
                $run = Invoke-Ready -Extra @{ SkipNews = $true }
                (Get-Result $run 13 'Channels').status | Should -Be 'FAIL'
                (Get-Result $run 17 'Starter stories').status | Should -Be 'PASS'
            }

            It 'without -SkipNews, News off does not skip it: check 13 fails and check 17 still runs' {
                ($global:ReadyFake.Routes['GET /api/staff/exercise-settings'].Body.channels | Where-Object { $_.id -eq 'news' }).enabled = $false
                $run = Invoke-Ready
                (Get-Result $run 13 'Channels').detail | Should -Match 'OFF: news'
                (Get-Result $run 17 'Starter stories').status | Should -Be 'PASS'
            }

            It '-SkipNews with no channel on: News is off, so a SKIP' {
                foreach ($channel in $global:ReadyFake.Routes['GET /api/staff/exercise-settings'].Body.channels) { $channel.enabled = $false }
                $run = Invoke-Ready -Extra @{ SkipNews = $true }
                (Get-Result $run 13 'Channels').status | Should -Be 'FAIL'
                (Get-Result $run 17 'Starter stories').status | Should -Be 'SKIP'
            }

            It 'none published or scheduled (all retracted, say) is a WARN, not a PASS, and the retracted ones are counted' {
                $route = $global:ReadyFake.Routes['GET /api/content-items?channel=news&limit=200']
                $route.Body = @($route.Body | Where-Object { $_['externalSource'] -ne 'pulse-filler-v1' })
                $route.Body += @((& $script:Filler 'f1' 'retracted' $null), (& $script:Filler 'f2' 'retracted' $null))
                $result = Get-Result (Invoke-Ready) 17 'Starter stories'
                $result.status | Should -Be 'WARN'
                $result.detail | Should -Match 'got 2: 0 published, 0 scheduled, 0 draft, 2 retracted\. None is published or scheduled, so Portal shows none\. Add starter stories skips a story that is still here .*: run the reset without -SkipNews'
            }

            It 'all drafts (a -SkipNews reset unscheduled them): the same WARN, pointing at the reset, not at a seed that would add nothing' {
                $route = $global:ReadyFake.Routes['GET /api/content-items?channel=news&limit=200']
                $route.Body = @($route.Body | Where-Object { $_['externalSource'] -ne 'pulse-filler-v1' })
                $route.Body += @((& $script:Filler 'f1' 'draft' $null), (& $script:Filler 'f2' 'draft' $null))
                $result = Get-Result (Invoke-Ready) 17 'Starter stories'
                $result.status | Should -Be 'WARN'
                $result.detail | Should -Match 'got 2: 0 published, 0 scheduled, 2 draft\. None is published or scheduled.*run the reset without -SkipNews \(it archives and frees them\), then seed again'
            }

            It 'a refused list is a FAIL, never a silent pass' {
                $global:ReadyFake.Routes['GET /api/content-items?channel=news&limit=200'] = @{ Status = 403; Body = $null }
                $run = Invoke-Ready
                $run.Code | Should -Be 1
                $result = Get-Result $run 17 'Starter stories'
                $result.status | Should -Be 'FAIL'
                $result.detail | Should -Match 'answered 403'
            }
        }

        Context 'Check 18: the sample storm (weather-source 15)' {
            BeforeEach {
                $script:StormAt = {
                    param([int] $Index, [string] $Field)
                    ([DateTimeOffset] $global:ReadyFake.Routes['GET /api/content-items?channel=weather&limit=200'].Body[$Index][$Field]).UtcDateTime.ToString('yyyy-MM-dd HH:mm', [cultureinfo]::InvariantCulture)
                }
            }

            It 'loaded and on its way: a PASS listing each step, when it published or when it publishes (from check 9''s clock reading)' {
                $run = Invoke-Ready
                $result = Get-Result $run 18 'Sample storm'
                $result.status | Should -Be 'PASS'
                $result.detail | Should -BeExactly ("expected the sample storm, for a demo that shows it (forecast, watch +2 h, warning +3 h); got forecast published at scenario time {0} UTC, watch scheduled at scenario time {1} UTC, publishes in 25 scenario min, warning scheduled at scenario time {2} UTC, publishes in 85 scenario min" -f (& $script:StormAt 0 'publishedScenarioTime'), (& $script:StormAt 1 'scheduledScenarioTime'), (& $script:StormAt 2 'scheduledScenarioTime'))
                @($global:ReadyFake.Calls | Where-Object Path -eq '/api/clock').Count | Should -Be 1 -Because 'check 18 reuses check 9''s reading, with no second request'
            }

            It 'a step whose time has passed is due now; with no started clock (check 9 FAILs) the times are given with no wait' {
                $items = $global:ReadyFake.Routes['GET /api/content-items?channel=weather&limit=200'].Body
                $items[1]['scheduledScenarioTime'] = ([DateTimeOffset]::UtcNow).AddMinutes(-3).ToString('o')
                (Get-Result (Invoke-Ready) 18 'Sample storm').detail | Should -Match 'watch scheduled at scenario time [0-9: -]+ UTC, due now \(it publishes on the scheduler''s next tick\)'
                $global:ReadyFake.Routes['GET /api/clock'].Body = [ordered]@{ started = $false; frozen = $false; scenarioTime = $null; serverTime = ([DateTimeOffset]::UtcNow).ToString('o') }
                $result = Get-Result (Invoke-Ready) 18 'Sample storm'
                $result.detail | Should -Match 'warning scheduled at scenario time [0-9: -]+ UTC$'
                $result.detail | Should -Not -Match 'publishes in|due now'
            }

            It 'an unfinished load (a draft never scheduled, version 1): a WARN that says to load again, not to reset' {
                $items = $global:ReadyFake.Routes['GET /api/content-items?channel=weather&limit=200'].Body
                $items[2]['status'] = 'draft'; $items[2]['scheduledScenarioTime'] = $null; $items[2]['version'] = 1
                $result = Get-Result (Invoke-Ready) 18 'Sample storm'
                $result.status | Should -Be 'WARN'
                $result.detail | Should -Match 'An earlier load stopped part way: warning was created but never scheduled\. Run Add-SampleStorm\.ps1 again: it schedules it \(if it says NOT SCHEDULED, run the reset, then load again\)$'
                $items[2]['version'] = 4
                (Get-Result (Invoke-Ready) 18 'Sample storm').detail | Should -Match 'A draft or retracted item never goes out by itself' -Because 'a draft someone unscheduled is held'
            }

            It 'played out (the warning already published): a WARN, since none of it is still to come' {
                $items = $global:ReadyFake.Routes['GET /api/content-items?channel=weather&limit=200'].Body
                foreach ($i in 1, 2) { $items[$i]['status'] = 'published'; $items[$i]['publishedScenarioTime'] = ([DateTimeOffset]::UtcNow).AddMinutes(-10).ToString('o') }
                $run = Invoke-Ready
                $result = Get-Result $run 18 'Sample storm'
                $result.status | Should -Be 'WARN'
                $result.detail | Should -Match 'warning published at scenario time .*\. It has played out: the warning is already out, so none of it is still to come in the demo\. For a demo that shows it, run the reset'
                $run.Code | Should -Be 0
                $items[2]['status'] = 'scheduled'
                (Get-Result (Invoke-Ready) 18 'Sample storm').status | Should -Be 'PASS' -Because 'the watch out and the warning to come is the demo itself'
            }

            It 'a step whose time has passed under a FROZEN clock waits for the clock, it is not due now' {
                $items = $global:ReadyFake.Routes['GET /api/content-items?channel=weather&limit=200'].Body
                $items[1]['scheduledScenarioTime'] = ([DateTimeOffset]::UtcNow).AddMinutes(-3).ToString('o')
                $global:ReadyFake.Routes['GET /api/clock'].Body.frozen = $true
                $result = Get-Result (Invoke-Ready) 18 'Sample storm'
                $result.detail | Should -Match 'watch scheduled at scenario time [0-9: -]+ UTC, due, but the world is FROZEN: it publishes when the clock runs again'
                $result.detail | Should -Not -Match 'due now'
                $result.status | Should -Be 'PASS'
            }

            It 'the exemptions match the storm''s exact identity: another source or another reference on the weather channel still FAILs 14 and 15' {
                $global:ReadyFake.Routes['GET /api/content-items?channel=weather&limit=200'].Body += @(
                    [ordered]@{ id = 'x1'; channelId = 'weather'; kind = 'forecast'; headline = 'Other forecast'; status = 'published'; externalSource = 'pulse-sample'; externalRef = 'scripted-storm/other' }
                )
                $global:ReadyFake.Routes['GET /api/content-items?status=scheduled&limit=200'].Body += @(
                    [ordered]@{ id = 'x2'; channelId = 'weather'; kind = 'weather_product'; headline = 'Other watch'; status = 'scheduled'; externalSource = 'pulse-sample-2'; externalRef = 'scripted-storm/watch'; scheduledScenarioTime = '2027-01-12T19:30:00+00:00' }
                    [ordered]@{ id = 'x3'; channelId = 'news'; kind = 'article'; headline = 'Not weather'; status = 'scheduled'; externalSource = 'pulse-sample'; externalRef = 'scripted-storm/watch'; scheduledScenarioTime = '2027-01-12T19:30:00+00:00' }
                )
                $run = Invoke-Ready
                $run.Code | Should -Be 1
                (Get-Result $run 14 'Weather products').status | Should -Be 'FAIL'
                (Get-Result $run 14 'Weather products').detail | Should -Match "participants can see 1 of 1: weather forecast 'Other forecast'.*the sample storm's 3 item\(s\) are loaded on purpose"
                (Get-Result $run 15 'Scheduled items').status | Should -Be 'FAIL'
                (Get-Result $run 15 'Scheduled items').detail | Should -Match "got 2: weather weather_product 'Other watch'.*; news article 'Not weather'.*2 sample storm item\(s\) scheduled on purpose"
            }

            It 'the storm''s own alert and post (the watch is out) pass check 14; another weather alert or post still FAILs' {
                $items = $global:ReadyFake.Routes['GET /api/content-items?channel=weather&limit=200'].Body
                $items[1]['status'] = 'published'; $items[1]['pairedPostId'] = 'post-watch'
                $global:ReadyFake.Routes['GET /api/content-items?status=scheduled&limit=200'].Body = @($items[2])
                $global:ReadyFake.Routes['GET /api/alerts'].Body.alerts = @([ordered]@{ id = 'a1'; severity = 'advisory'; message = 'Severe Thunderstorm Watch'; sourceChannel = 'weather'; contentId = 'storm-watch' })
                $feed = $global:ReadyFake.Routes['GET /api/feed'].Body
                $feed[2]['authorPersonaId'] = 'persona-weather'; $feed[2]['id'] = 'post-watch'
                $run = Invoke-Ready
                $run.Code | Should -Be 0
                (Get-Result $run 14 'Weather alerts').status | Should -Be 'PASS'
                (Get-Result $run 14 'Weather alerts').detail | Should -Match "got none \(the sample storm's own 1 alert\(s\) are up on purpose: check 18\)"
                (Get-Result $run 14 'Weather posts').status | Should -Be 'PASS'
                (Get-Result $run 14 'Weather posts').detail | Should -Match "got none \(the sample storm's own 1 post\(s\) are on purpose: check 18\)"

                $global:ReadyFake.Routes['GET /api/alerts'].Body.alerts += [ordered]@{ id = 'a2'; severity = 'warning'; message = 'Test alert'; sourceChannel = 'weather'; contentId = 'other-item' }
                $feed[1]['authorPersonaId'] = 'persona-weather'
                $run = Invoke-Ready
                $run.Code | Should -Be 1
                (Get-Result $run 14 'Weather alerts').status | Should -Be 'FAIL'
                (Get-Result $run 14 'Weather alerts').detail | Should -Match "participants see 'Test alert' \(weather\)"
                (Get-Result $run 14 'Weather alerts').detail | Should -Not -Match 'Severe Thunderstorm Watch'
                (Get-Result $run 14 'Weather posts').status | Should -Be 'FAIL'
                (Get-Result $run 14 'Weather posts').detail | Should -Match 'got 1,'
            }

            It 'an alert naming a storm item is NOT exempt when the weather list cannot be read (no identity to match)' {
                $global:ReadyFake.Routes['GET /api/content-items?channel=weather&limit=200'] = @{ Status = 500; Body = $null }
                $global:ReadyFake.Routes['GET /api/alerts'].Body.alerts = @([ordered]@{ id = 'a1'; severity = 'advisory'; message = 'Severe Thunderstorm Watch'; sourceChannel = 'weather'; contentId = 'storm-watch' })
                (Get-Result (Invoke-Ready) 14 'Weather alerts').status | Should -Be 'FAIL'
            }

            It 'checks 14 and 15 let a loaded storm be, and say it is check 18''s' {
                $run = Invoke-Ready
                $run.Code | Should -Be 0
                (Get-Result $run 14 'Weather products').status | Should -Be 'PASS' -Because 'the published forecast is the storm''s'
                (Get-Result $run 14 'Weather products').detail | Should -Match 'got none \(the sample storm''s 3 item\(s\) are loaded on purpose: check 18\)'
                (Get-Result $run 15 'Scheduled items').status | Should -Be 'PASS'
                (Get-Result $run 15 'Scheduled items').detail | Should -Match 'got none \(2 sample storm item\(s\) scheduled on purpose: check 18\)'
            }

            It 'with starter stories scheduled too, check 15 names both' {
                $global:ReadyFake.Routes['GET /api/content-items?status=scheduled&limit=200'].Body += [ordered]@{ id = 'f5'; channelId = 'news'; kind = 'article'; headline = 'Library extends weekend hours'; status = 'scheduled'; externalSource = 'pulse-filler-v1'; scheduledScenarioTime = '2027-01-12T19:00:00+00:00' }
                (Get-Result (Invoke-Ready) 15 'Scheduled items').detail | Should -Match 'got none \(1 Portal starter story is scheduled on purpose: check 17; 2 sample storm item\(s\) scheduled on purpose: check 18\)'
            }

            It 'none loaded: a WARN, never a FAIL, and the exit code stays 0' {
                $global:ReadyFake.Routes['GET /api/content-items?channel=weather&limit=200'].Body = @()
                $global:ReadyFake.Routes['GET /api/content-items?status=scheduled&limit=200'].Body = @()
                $run = Invoke-Ready
                $run.Code | Should -Be 0
                $result = Get-Result $run 18 'Sample storm'
                $result.status | Should -Be 'WARN'
                $result.detail | Should -Match 'got none\. Fine for a demo that does not show it\. To show it, load it after the last reset \(README-seed\.md, The sample storm\)'
            }

            It 'a draft (the reset''s step 1 unscheduled it): a WARN that says to reset, then load again' {
                $items = $global:ReadyFake.Routes['GET /api/content-items?channel=weather&limit=200'].Body
                $items[1]['status'] = 'draft'; $items[1]['scheduledScenarioTime'] = $null
                $items[2]['status'] = 'draft'; $items[2]['scheduledScenarioTime'] = $null
                $global:ReadyFake.Routes['GET /api/content-items?status=scheduled&limit=200'].Body = @()
                $run = Invoke-Ready
                $run.Code | Should -Be 0
                $result = Get-Result $run 18 'Sample storm'
                $result.status | Should -Be 'WARN'
                $result.detail | Should -Match 'got forecast published at scenario time [0-9: -]+ UTC, watch draft, warning draft\. A draft or retracted item never goes out by itself: .*Run the reset \(it archives the storm and frees it\), then load it again'
                (Get-Result $run 14 'Weather products').status | Should -Be 'PASS' -Because 'the storm''s drafts are check 18''s, not leftovers'
            }

            It 'a step missing (the warning''s hour had passed when it was loaded): a WARN naming it' {
                $route = $global:ReadyFake.Routes['GET /api/content-items?channel=weather&limit=200']
                $route.Body = @($route.Body[0], $route.Body[1])
                $result = Get-Result (Invoke-Ready) 18 'Sample storm'
                $result.status | Should -Be 'WARN'
                $result.detail | Should -Match 'got forecast published at scenario time [0-9: -]+ UTC, watch scheduled at scenario time [0-9: -]+ UTC, publishes in 25 scenario min, warning missing\. A step left out does not come back by itself.*Run the reset, then load it again'
            }

            It 'a look-alike source is not the storm: check 14 counts it as a leftover, check 18 finds none' {
                $global:ReadyFake.Routes['GET /api/content-items?channel=weather&limit=200'].Body = @(
                    [ordered]@{ id = 'x1'; channelId = 'weather'; kind = 'forecast'; headline = 'Not the storm'; status = 'published'; externalSource = 'PULSE-SAMPLE'; externalRef = 'scripted-storm/forecast' }
                )
                $global:ReadyFake.Routes['GET /api/content-items?status=scheduled&limit=200'].Body = @()
                $run = Invoke-Ready
                $run.Code | Should -Be 1
                (Get-Result $run 14 'Weather products').status | Should -Be 'FAIL'
                (Get-Result $run 18 'Sample storm').detail | Should -Match 'got none'
            }

            It 'a refused list is a WARN for check 18 (check 14 still FAILs on the same read)' {
                $global:ReadyFake.Routes['GET /api/content-items?channel=weather&limit=200'] = @{ Status = 403; Body = $null }
                $run = Invoke-Ready
                $result = Get-Result $run 18 'Sample storm'
                $result.status | Should -Be 'WARN'
                $result.detail | Should -Match 'answered 403, so it could not be seen'
                (Get-Result $run 14 'Weather products').status | Should -Be 'FAIL'
            }

            It 'no answer at all (the request throws): still a WARN, never a FAIL' {
                Mock Invoke-WebRequest {
                    if ([string] $Uri -like '*/api/content-items?channel=weather*') { throw [System.Net.Http.HttpRequestException]::new('connection reset') }
                    Invoke-FakeWeb -Uri $Uri -Method $Method -Headers $Headers -Body $Body
                }
                $run = Invoke-Ready
                $result = Get-Result $run 18 'Sample storm'
                $result.status | Should -Be 'WARN'
                $result.detail | Should -Match 'it could not be read: .*connection reset'
                @($run.Results | Where-Object { $_.number -eq '18' }).Count | Should -Be 1
            }

            It 'anything else that throws inside the check is a WARN too, never a FAIL' {
                Mock Test-SampleStormCore { throw 'unexpected shape' }
                $run = Invoke-Ready
                $result = @($run.Results | Where-Object { $_.number -eq '18' })
                $result.Count | Should -Be 1
                $result[0].status | Should -Be 'WARN'
                $result[0].detail | Should -Match 'the check stopped: unexpected shape'
                $run.Code | Should -Be 0
            }
        }

        It '15: the demo''s starter content schedules nothing, so a freshly seeded exercise never trips it' {
            # The seeds the reset runs (steps 2, 4 and 5) never call the schedule route, and the packs hold no scheduled item.
            foreach ($name in 'Reset-DemoState.ps1', 'Seed-DemoContent.ps1', 'Seed-DemoNews.ps1') {
                (Get-Content -LiteralPath (Join-Path $PSScriptRoot $name) -Raw) | Should -Not -Match '/schedule\b' -Because "$name must not schedule content"
            }
            foreach ($pack in 'pack.json', 'news-pack.json' | ForEach-Object { Join-Path $PSScriptRoot "../../docs/demo/pack/$_" }) {
                Test-Path -LiteralPath $pack | Should -BeTrue
                (Get-Content -LiteralPath $pack -Raw) | Should -Not -Match '(?i)"status"\s*:\s*"scheduled"|scheduledScenarioTime' -Because "$pack must hold no scheduled item"
            }
        }
    }

    Describe 'Check 1: health, wake time and schema' {
        It 'reports the serverless SQL wake time' {
            $run = Invoke-Ready
            (Get-Result $run 1 'API health').detail | Should -Match 'database answering after \d+ s .*wakes serverless SQL'
        }

        It '/health down: FAIL, no sign-in, exit 1' {
            $global:ReadyFake.Routes['GET /health'] = @{ Status = 503; Body = ''; Raw = $true }
            $run = Invoke-Ready
            (Get-Result $run 1 'API health').status | Should -Be 'FAIL'
            (Get-Result $run 1 'API health').detail | Should -Match 'expected /health 200; got 503'
            @($global:ReadyFake.Calls | Where-Object Path -eq '/api/auth/staff/login') | Should -BeNullOrEmpty
            $run.Code | Should -Be 1
        }

        It '/health/ready slow to wake: retried, then PASS' {
            $script:readyCalls = 0
            Mock Invoke-WebRequest {
                if (([Uri] [string] $Uri).AbsolutePath -eq '/health/ready' -and $script:readyCalls++ -lt 2) { return [pscustomobject]@{ StatusCode = 503; Content = ''; Headers = @{} } }
                Invoke-FakeWeb -Uri $Uri -Method $Method -Headers $Headers -Body $Body
            }
            $run = Invoke-Ready
            (Get-Result $run 1 'API health').status | Should -Be 'PASS'
            Should -Invoke Start-Sleep -Times 2 -Exactly
        }

        It 'a 5xx from exercise-context (code and schema disagree): FAIL' {
            $global:ReadyFake.Routes['GET /api/exercise-context'] = @{ Status = 500; Body = ''; Raw = $true }
            $run = Invoke-Ready
            (Get-Result $run 1 'Schema matches code').status | Should -Be 'FAIL'
            (Get-Result $run 1 'Schema matches code').detail | Should -Match 'expected /api/exercise-context 200; got 500'
            $run.Code | Should -Be 1
        }

        It 'Wave 4 schema: <Name>' -ForEach @(
            @{ Name = 'persisted true (17 deployed) is PASS'; Persisted = $true; Status = 'PASS'; Pattern = 'DemoFeedbackWave4RuntimeAndEdits.*deployed' }
            @{ Name = 'no persisted field (before 17) is WARN'; Persisted = 'absent'; Status = 'WARN'; Pattern = 'DemoFeedbackWave4RuntimeAndEdits.*not deployed yet' }
            @{ Name = 'persisted false (write-through failed) is WARN'; Persisted = $false; Status = 'WARN'; Pattern = 'persisted = false' }
        ) {
            $tier = [ordered]@{ tier = 'engine'; clockFrozen = $false }
            if ('absent' -ne $Persisted) { $tier['persisted'] = $Persisted }
            $global:ReadyFake.Routes['GET /api/steering/pause-tier'] = @{ Status = 200; Body = $tier }
            $run = Invoke-Ready
            (Get-Result $run 1 'Wave 4 schema').status | Should -Be $Status
            (Get-Result $run 1 'Wave 4 schema').detail | Should -Match $Pattern
            $run.Code | Should -Be 0
        }
    }

    Describe 'Check 2: pause tier' {
        It '<Tier> is <Status>' -ForEach @(
            @{ Tier = 'engine'; Status = 'PASS'; Pattern = 'expected engine \(DF-38\); got engine' }
            @{ Tier = 'running'; Status = 'FAIL'; Pattern = 'expected engine; got running' }
            @{ Tier = 'injects'; Status = 'FAIL'; Pattern = 'expected engine; got injects' }
            @{ Tier = 'freeze'; Status = 'FAIL'; Pattern = 'expected engine; got freeze\. Never leave FROZEN' }
        ) {
            $global:ReadyFake.Routes['GET /api/steering/pause-tier'] = @{ Status = 200; Body = [ordered]@{ tier = $Tier; clockFrozen = ($Tier -eq 'freeze'); persisted = $true } }
            $run = Invoke-Ready
            (Get-Result $run 2 'Pause tier').status | Should -Be $Status
            (Get-Result $run 2 'Pause tier').detail | Should -Match $Pattern
            $run.Code | Should -Be ([int] ($Status -eq 'FAIL'))
        }
    }

    Describe 'Check 3: engine review queue' {
        It 'a response that is not a JSON array is FAIL "unexpected shape" (L-2)' {
            $global:ReadyFake.Routes['GET /api/engine/review-queue'] = @{ Status = 200; Body = [ordered]@{ items = @() } }
            $run = Invoke-Ready
            (Get-Result $run 3 'Engine review queue').status | Should -Be 'FAIL'
            (Get-Result $run 3 'Engine review queue').detail | Should -Match 'unexpected shape'
        }

        It '<Count> pending draft(s) is <Status>' -ForEach @(
            @{ Count = 0; Status = 'PASS' }
            @{ Count = 1; Status = 'WARN' }
            @{ Count = 5; Status = 'WARN' }
            @{ Count = 6; Status = 'FAIL' }
        ) {
            $dispositions = 'queued', 'counting-down', 'held'
            $items = @(for ($i = 0; $i -lt $Count; $i++) { [ordered]@{ draftId = [guid]::NewGuid().ToString(); disposition = $dispositions[$i % 3] } })
            $global:ReadyFake.Routes['GET /api/engine/review-queue'] = @{ Status = 200; Body = $items }
            $run = Invoke-Ready
            (Get-Result $run 3 'Engine review queue').status | Should -Be $Status
            (Get-Result $run 3 'Engine review queue').detail | Should -Match "expected 0 pending drafts; got $Count"
            $run.Code | Should -Be ([int] ($Status -eq 'FAIL'))
        }
    }

    Describe 'Check 4: generation provider (DF-38)' {
        It 'the effective provider decides: <Name>' -ForEach @(
            @{ Name = 'Fake is PASS'; Provider = 'Fake'; Effective = 'Fake'; Status = 'PASS' }
            @{ Name = 'AzureOpenAI is FAIL'; Provider = 'AzureOpenAI'; Effective = 'AzureOpenAI'; Status = 'FAIL' }
            @{ Name = 'AzureOpenAI cut to Fake is PASS'; Provider = 'AzureOpenAI'; Effective = 'Fake'; Status = 'PASS' }
        ) {
            $global:ReadyFake.Routes['GET /api/engine/settings'] = @{ Status = 200; Body = [ordered]@{ provider = $Provider; effectiveProvider = $Effective } }
            $run = Invoke-Ready
            (Get-Result $run 4 'Generation provider').status | Should -Be $Status
            (Get-Result $run 4 'Generation provider').detail | Should -Match "expected Fake \(DF-38\); got $Effective"
        }

        It 'without -AllowLiveProvider, a live provider FAIL names the switch' {
            $global:ReadyFake.Routes['GET /api/engine/settings'] = @{ Status = 200; Body = [ordered]@{ provider = 'AzureOpenAI'; effectiveProvider = 'AzureOpenAI' } }
            $run = Invoke-Ready
            (Get-Result $run 4 'Generation provider').detail | Should -Match '-AllowLiveProvider'
            $run.Code | Should -Be 1
        }

        It 'with -AllowLiveProvider: <Name>' -ForEach @(
            @{ Name = 'AzureOpenAI is PASS'; Provider = 'AzureOpenAI'; Effective = 'AzureOpenAI'; Status = 'PASS'; Detail = 'got AzureOpenAI, the live AI' }
            @{ Name = 'Fake is PASS'; Provider = 'Fake'; Effective = 'Fake'; Status = 'PASS'; Detail = 'got Fake$' }
            @{ Name = 'AzureOpenAI cut to Fake is WARN'; Provider = 'AzureOpenAI'; Effective = 'Fake'; Status = 'WARN'; Detail = 'cut to Fake, so the live AI will not answer' }
            @{ Name = 'no effective provider is FAIL'; Provider = 'AzureOpenAI'; Effective = ''; Status = 'FAIL'; Detail = 'got no effective provider' }
            @{ Name = 'ClaudeFoundry is PASS'; Provider = 'ClaudeFoundry'; Effective = 'ClaudeFoundry'; Status = 'PASS'; Detail = 'got ClaudeFoundry, the live AI' }
            @{ Name = 'whitespace only is FAIL'; Provider = 'AzureOpenAI'; Effective = '   '; Status = 'FAIL'; Detail = 'got no effective provider' }
            @{ Name = 'an unknown provider is FAIL'; Provider = 'Mystery'; Effective = 'Mystery'; Status = 'FAIL'; Detail = "got 'Mystery', which is neither Fake nor a live provider" }
            @{ Name = 'wrong letter case is FAIL (the server emits exact casing)'; Provider = 'azureopenai'; Effective = 'azureopenai'; Status = 'FAIL'; Detail = "got 'azureopenai', which is neither Fake nor a live provider" }
            @{ Name = 'an empty configured provider on Fake is PASS, not WARN'; Provider = ''; Effective = 'Fake'; Status = 'PASS'; Detail = 'got Fake$' }
        ) {
            $global:ReadyFake.Routes['GET /api/engine/settings'] = @{ Status = 200; Body = [ordered]@{ provider = $Provider; effectiveProvider = $Effective } }
            $run = Invoke-Ready -Extra @{ AllowLiveProvider = $true }
            $result = Get-Result $run 4 'Generation provider'
            $result.status | Should -Be $Status
            $result.detail | Should -Match 'expected Fake or a live provider \(-AllowLiveProvider\)'
            $result.detail | Should -Match $Detail
        }

        It 'with -AllowLiveProvider and an otherwise ready exercise, a live provider leaves the run READY (exit 0)' {
            $global:ReadyFake.Routes['GET /api/engine/settings'] = @{ Status = 200; Body = [ordered]@{ provider = 'AzureOpenAI'; effectiveProvider = 'AzureOpenAI' } }
            $baseline = Invoke-Ready
            @($baseline.Results | Where-Object { $_.status -eq 'FAIL' -and $_.number -ne '4' }) | Should -BeNullOrEmpty
            (Invoke-Ready -Extra @{ AllowLiveProvider = $true }).Code | Should -Be 0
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

    Describe 'Check 5: white noise and media marking' {
        It 'noise not off is FAIL' {
            $global:ReadyFake.Routes['GET /api/staff/noise'] = @{ Status = 200; Body = [ordered]@{ level = 'low'; poolSize = 40 } }
            $run = Invoke-Ready
            (Get-Result $run 5 'White noise').status | Should -Be 'FAIL'
            (Get-Result $run 5 'White noise').detail | Should -Match 'expected off; got low'
            $run.Code | Should -Be 1
        }

        It 'noise posts in the opening feed: SKIP (the feed has no origin field), with the noise count and last time; no effect on the exit code' {
            $global:ReadyFake.Routes['GET /api/staff/noise'] = @{ Status = 200; Body = [ordered]@{ level = 'off'; poolSize = 40; postedCount = 7; lastPostedAt = '2026-10-20T13:55:00.0000000+00:00'; running = $false } }
            $run = Invoke-Ready
            $result = Get-Result $run 5 'Noise posts in the opening feed'
            $result.status | Should -Be 'SKIP'
            $result.detail | Should -Match 'does not expose a post''s origin'
            $result.detail | Should -Match 'published 7 post\(s\), the last at scenario time 2026-10-20 13:55 UTC'
            $run.Code | Should -Be 0
        }

        It 'media marking off is FAIL' {
            $global:ReadyFake.Routes['GET /api/staff/chrome-settings'] = @{ Status = 200; Body = [ordered]@{ watermarkEnabled = $false } }
            $run = Invoke-Ready
            (Get-Result $run 5 'Media marking').status | Should -Be 'FAIL'
            (Get-Result $run 5 'Media marking').detail | Should -Match 'expected watermarkEnabled on; got off'
        }
    }

    Describe 'Check 6: exercise pins' {
        It 'a pack pin missing from the pinned feed is FAIL, naming it' {
            $global:ReadyFake.Routes['GET /api/feed/pinned'].Body.items = @($global:ReadyFake.Routes['GET /api/feed/pinned'].Body.items[1])
            $run = Invoke-Ready
            (Get-Result $run 6 'Exercise pins').status | Should -Be 'FAIL'
            (Get-Result $run 6 'Exercise pins').detail | Should -Match 'expected p09, p10 pinned for everyone; missing p10'
        }

        It 'a personal pin (reason "own") does not count' {
            $global:ReadyFake.Routes['GET /api/feed/pinned'].Body.items[0].reason = 'own'
            (Get-Result (Invoke-Ready) 6 'Exercise pins').status | Should -Be 'FAIL'
        }
    }

    Describe 'Check 7: run sheet (DF-16)' {
        It 'two pending copies of one seeded item is WARN, naming it (L-6)' {
            $global:ReadyFake.Routes['GET /api/injects'].Body.items += [ordered]@{ id = 'dup'; kind = 'burst'; title = 'Beat 2 · Residents react'; status = 'pending' }
            $run = Invoke-Ready
            (Get-Result $run 7 'Run sheet').status | Should -Be 'WARN'
            (Get-Result $run 7 'Run sheet').detail | Should -Match 'duplicate pending copies of a seeded item: rs02 \(2 pending\)'
            $run.Code | Should -Be 0
        }

        It 'a seeded item that is not pending is FAIL' {
            $global:ReadyFake.Routes['GET /api/injects'].Body.items[0].status = 'fired'
            $run = Invoke-Ready
            (Get-Result $run 7 'Run sheet').status | Should -Be 'FAIL'
            (Get-Result $run 7 'Run sheet').detail | Should -Match 'expected the 2 seeded items pending.*rs02 \(fired\)'
        }

        It 'a seeded item missing is FAIL' {
            $global:ReadyFake.Routes['GET /api/injects'].Body.items = @($global:ReadyFake.Routes['GET /api/injects'].Body.items[0])
            (Get-Result (Invoke-Ready) 7 'Run sheet').detail | Should -Match 'rs03 \(not in the queue\)'
        }

        It 'a pending item the seed did not load (an MSEL import) is FAIL' {
            $global:ReadyFake.Routes['GET /api/injects'].Body.items += [ordered]@{ id = 'x'; kind = 'post'; title = 'Metro Desk 9 breaking video: second main break on Mill Road'; status = 'pending' }
            $run = Invoke-Ready
            (Get-Result $run 7 'Run sheet').status | Should -Be 'FAIL'
            (Get-Result $run 7 'Run sheet').detail | Should -Match 'an MSEL import or a console item.*Clear-DemoContent'
        }

        It 'an armable seeded copy of an msel item is FAIL (the import would add a second one)' {
            $global:ReadyFake.Routes['GET /api/injects'].Body.items += [ordered]@{ id = 'y'; kind = 'post'; title = 'Beat 2 · BREAKING video'; status = 'held' }
            (Get-Result (Invoke-Ready) 7 'Run sheet').detail | Should -Match 'seeded copy of an msel item still armable'
        }

        It 'a spent item the seed did not load is WARN, not FAIL' {
            $global:ReadyFake.Routes['GET /api/injects'].Body.items += [ordered]@{ id = 'z'; kind = 'post'; title = 'Utility crew reports a second leak'; status = 'fired' }
            $run = Invoke-Ready
            (Get-Result $run 7 'Run sheet').status | Should -Be 'WARN'
            $run.Code | Should -Be 0
        }

        It 'spent earlier copies of seeded items are fine while a pending copy exists' {
            $global:ReadyFake.Routes['GET /api/injects'].Body.items += [ordered]@{ id = 'old'; kind = 'burst'; title = 'Beat 2 · Residents react'; status = 'fired' }
            (Get-Result (Invoke-Ready) 7 'Run sheet').status | Should -Be 'PASS'
        }
    }

    Describe 'The demo pack (PR #548 review)' {
        It 'a pack that cannot be loaded (<Name>) is a FAIL, and the checks that need it FAIL instead of SKIP' -ForEach @(
            @{ Name = 'missing file'; Content = $null; Reason = 'no file at' }
            @{ Name = 'invalid JSON'; Content = '{ "pins": [ "p09", '; Reason = 'is not valid JSON' }
            @{ Name = 'not an object'; Content = '[1, 2]'; Reason = 'not a JSON object' }
            @{ Name = 'single-object array'; Content = '[{}]'; Reason = 'not a JSON object' }
        ) {
            $path = Join-Path $TestDrive "pack-$([guid]::NewGuid().ToString('N')).json"
            if ($null -ne $Content) { Set-Content -LiteralPath $path -Value $Content }
            $run = Invoke-Ready -Extra @{ PackPath = $path }
            $run.Code | Should -Be 1
            (Get-Result $run 0 'Demo pack').status | Should -Be 'FAIL'
            (Get-Result $run 0 'Demo pack').detail | Should -Match "demo pack could not be loaded: .*$Reason"
            foreach ($dependent in @(@(6, 'Exercise pins'), @(7, 'Run sheet'), @(9, 'Scenario clock'), @(10, 'Route /api/posts*'))) {
                $result = Get-Result $run $dependent[0] $dependent[1]
                $result.status | Should -Be 'FAIL'
                $result.detail | Should -Match 'demo pack could not be loaded'
            }
            @($run.Results | Where-Object status -eq 'SKIP' | Where-Object check -notin 'Noise posts in the opening feed', 'Auto-confirm') | Should -BeNullOrEmpty
            $run.Text | Should -Match 'NOT READY'
        }
    }

    Describe 'Check 11: exercise lifecycle' {
        It '<State> is <Status>' -ForEach @(
            @{ State = 'live'; Status = 'PASS'; Pattern = 'expected live; got live' }
            @{ State = 'staged'; Status = 'WARN'; Pattern = 'participants see the pre-start page until StartEx' }
            @{ State = 'paused'; Status = 'FAIL'; Pattern = 'expected live \(or staged\); got paused' }
            @{ State = 'completed'; Status = 'FAIL'; Pattern = 'got completed' }
            @{ State = 'build'; Status = 'FAIL'; Pattern = 'got build' }
        ) {
            $global:ReadyFake.Routes['GET /api/staff/exercise-lifecycle'].Body.state = $State
            $run = Invoke-Ready
            (Get-Result $run 11 'Exercise lifecycle').status | Should -Be $Status
            (Get-Result $run 11 'Exercise lifecycle').detail | Should -Match $Pattern
            $run.Code | Should -Be ([int] ($Status -eq 'FAIL'))
        }

        It 'End locked (#941): <Case> is <Status>' -ForEach @(
            @{ Case = 'true'; Value = $true; Remove = $false; Status = 'PASS'; Pattern = 'expected End turned off; it is$' }
            @{ Case = 'false'; Value = $false; Remove = $false; Status = 'FAIL'; Pattern = 'it is ON.*Lifecycle__EndLockedExerciseIds' }
            @{ Case = 'absent'; Value = $null; Remove = $true; Status = 'FAIL'; Pattern = 'does not report it.*Lifecycle__EndLockedExerciseIds' }
            @{ Case = 'a string'; Value = 'true'; Remove = $false; Status = 'FAIL'; Pattern = 'does not report it' }
        ) {
            $body = $global:ReadyFake.Routes['GET /api/staff/exercise-lifecycle'].Body
            if ($Remove) { $body.Remove('endLocked') } else { $body['endLocked'] = $Value }
            $run = Invoke-Ready
            (Get-Result $run 11 'End locked').status | Should -Be $Status
            (Get-Result $run 11 'End locked').detail | Should -Match $Pattern
            (Get-Result $run 11 'Exercise lifecycle').status | Should -Be 'PASS' -Because 'the lock is its own line; the state check is unchanged'
            $run.Code | Should -Be ([int] ($Status -eq 'FAIL'))
        }

        It 'is read with the signed-in session (so -ExerciseId is honoured)' {
            Invoke-Ready | Out-Null
            ($global:ReadyFake.Calls | Where-Object Path -eq '/api/staff/exercise-lifecycle').Headers['Authorization'] | Should -Be "Bearer $($global:ReadyFake.Token)"
        }
    }

    Describe '-ApiHost is normalized before any request (PR #548 review)' {
        It '<Value> is read as the bare host api.fake.test' -ForEach @(
            @{ Value = 'https://api.fake.test' }
            @{ Value = 'https://api.fake.test/' }
            @{ Value = 'api.fake.test/' }
            @{ Value = 'https://API.fake.test/swagger/index.html?x=1' }
        ) {
            $path = Join-Path $TestDrive "host-$([guid]::NewGuid().ToString('N')).json"
            $run = Invoke-Ready -Extra @{ ApiHost = $Value; Json = $true; JsonPath = $path }
            $run.Code | Should -Be 0
            @($global:ReadyFake.Calls | Where-Object Host -ne 'media.fake.test' | ForEach-Object Host | Select-Object -Unique) | Should -Be 'api.fake.test'
            (Get-Content -LiteralPath $path -Raw | ConvertFrom-Json).apiHost | Should -Be 'api.fake.test'
        }

        It '<Value> is refused before anything is sent' -ForEach @(
            @{ Value = 'ftp://api.fake.test' }
            @{ Value = 'not a host' }
            @{ Value = 'https://user:pw@api.fake.test' }
            @{ Value = 'http://api.fake.test' }
            @{ Value = 'http://localhost:5000' }
            @{ Value = 'https://api.fake.test:8443' }
            @{ Value = 'https://api.fake.test:443/' }
            @{ Value = '   ' }
        ) {
            $run = Invoke-Ready -Extra @{ ApiHost = $Value }
            $run.Code | Should -Be 1
            $global:ReadyFake.Calls | Should -BeNullOrEmpty
            $run.Text | Should -Match 'Nothing was sent'
        }
    }

    Describe 'Check 8: media (SAS reachable)' {
        It 'prefers a pack image (by file name or alt) over a newer non-pack one, and falls back to any (L-6)' {
            $other = [ordered]@{ id = 'bbbbbbbb-0000-4000-8000-000000000001'; text = 'A participant photo'; scenarioTime = [DateTimeOffset]::UtcNow.ToString('o'); media = @([ordered]@{ id = 'm9'; kind = 'image'; url = "https://media.fake.test/c/other.jpg?$($global:ReadyFake.Sas)"; alt = 'x' }) }
            $global:ReadyFake.Routes['GET /api/feed'].Body = @($other) + @($global:ReadyFake.Routes['GET /api/feed'].Body)
            $global:ReadyFake.Routes['GET /c/other.jpg'] = @{ Status = 206; Body = 'xx'; Raw = $true; ContentType = 'image/jpeg' }
            Invoke-Ready | Out-Null
            @($global:ReadyFake.Calls | Where-Object { $_.Host -eq 'media.fake.test' -and $_.Path -like '*.jpg' }).Path | Should -Be '/c/photo.jpg'

            # Matched by alt alone too.
            $global:ReadyFake.Calls.Clear()
            $global:ReadyFake.Routes['GET /api/feed'].Body[1].media[0].url = "https://media.fake.test/c/renamed.jpg?$($global:ReadyFake.Sas)"
            $global:ReadyFake.Routes['GET /api/feed'].Body[1].media[0].alt = 'The pack photo'
            $global:ReadyFake.Routes['GET /c/renamed.jpg'] = @{ Status = 206; Body = 'xx'; Raw = $true; ContentType = 'image/jpeg' }
            Invoke-Ready | Out-Null
            @($global:ReadyFake.Calls | Where-Object { $_.Host -eq 'media.fake.test' -and $_.Path -like '*.jpg' }).Path | Should -Be '/c/renamed.jpg'

            # No pack image in the feed: the first image of any kind.
            $global:ReadyFake.Calls.Clear()
            $global:ReadyFake.Routes['GET /api/feed'].Body[1].media[0].alt = 'not the pack'
            $run = Invoke-Ready
            @($global:ReadyFake.Calls | Where-Object { $_.Host -eq 'media.fake.test' -and $_.Path -like '*.jpg' }).Path | Should -Be '/c/other.jpg'
            (Get-Result $run 8 'Media (image)').status | Should -Be 'PASS'
        }

        It 'probes one image and one video with a ranged GET and WITHOUT the session token' {
            Invoke-Ready | Out-Null
            $media = @($global:ReadyFake.Calls | Where-Object Host -eq 'media.fake.test')
            $media.Path | Should -Be @('/c/photo.jpg', '/c/clip.mp4')
            foreach ($call in $media) {
                $call.Headers['Range'] | Should -Be 'bytes=0-1'
                $call.Headers.ContainsKey('Authorization') | Should -BeFalse
            }
        }

        It '<Name> is FAIL' -ForEach @(
            @{ Name = 'a 403 (expired SAS)'; Status = 403; Type = 'application/xml' }
            @{ Name = 'a wrong content type'; Status = 200; Type = 'text/html' }
        ) {
            $global:ReadyFake.Routes['GET /c/photo.jpg'] = @{ Status = $Status; Body = 'x'; Raw = $true; ContentType = $Type }
            $run = Invoke-Ready
            (Get-Result $run 8 'Media (image)').status | Should -Be 'FAIL'
            (Get-Result $run 8 'Media (image)').detail | Should -Match "expected 200 with image/\*; got $Status"
            (Get-Result $run 8 'Media (video)').status | Should -Be 'PASS'
        }

        It 'a feed without a video is FAIL' {
            $global:ReadyFake.Routes['GET /api/feed'].Body[1].media = @()
            (Get-Result (Invoke-Ready) 8 'Media (video)').detail | Should -Match 'the feed has no video'
        }
    }

    Describe 'Check 9: scenario clock (GET /api/clock)' {
        BeforeAll {
            function Set-Clock([bool] $Started, [bool] $Frozen = $false, [AllowNull()] [object] $At = [DateTimeOffset]::UtcNow) {
                $global:ReadyFake.Routes['GET /api/clock'].Body = [ordered]@{
                    started = $Started; frozen = $Frozen
                    scenarioTime = $(if ($Started) { ([DateTimeOffset] $At).UtcDateTime.ToString('o') } else { $null })
                    serverTime = [DateTimeOffset]::UtcNow.UtcDateTime.ToString('o')
                }
            }
        }

        It 'started: reads the clock once, with the session token, and a minute inside the pack''s window is PASS' {
            $run = Invoke-Ready
            $result = Get-Result $run 9 'Scenario clock'
            $result.status | Should -Be 'PASS'
            $result.detail | Should -Match 'got minute (29|30) \(from the server''s scenario clock\)'
            $result.detail | Should -Not -Match 'no read route|wall clock'
            $reads = @($global:ReadyFake.Calls | Where-Object Path -eq '/api/clock')
            $reads.Count | Should -Be 1
            $reads[0].Method | Should -Be 'GET'
            $reads[0].Headers['Authorization'] | Should -BeExactly "Bearer $($global:ReadyFake.Token)"
            Should -Invoke Start-Sleep -Times 0 -Exactly -ParameterFilter { $Seconds -eq 5 }
        }

        It 'judges the window from the server''s scenario time, not the wall clock' {
            # The wall clock is 30 minutes after the anchor; the server's scenario clock is 14 hours after it.
            Set-Clock -Started $true -At ([DateTimeOffset]::UtcNow.AddHours(13).AddMinutes(30))
            $run = Invoke-Ready
            (Get-Result $run 9 'Scenario clock').status | Should -Be 'WARN'
            (Get-Result $run 9 'Scenario clock').detail | Should -Match 'got minute 8(39|40) \(from the server''s scenario clock\): the opening feed would not trend'

            # And the other way: a wall clock 13 hours on, with the server's clock still inside the window.
            $global:ReadyFake = New-ReadyFake
            foreach ($post in $global:ReadyFake.Routes['GET /api/feed'].Body) { $post.scenarioTime = ([DateTimeOffset] $post.scenarioTime).AddHours(-13).ToString('o') }
            Set-Clock -Started $true -At ([DateTimeOffset]::UtcNow.AddHours(-13))
            (Get-Result (Invoke-Ready) 9 'Scenario clock').status | Should -Be 'PASS'
        }

        It 'prints the anchor in UTC (L-5)' {
            $p10 = $global:ReadyFake.Routes['GET /api/feed'].Body[0]
            $anchor = ([DateTimeOffset] $p10.scenarioTime).AddMinutes(262).UtcDateTime.ToString('yyyy-MM-dd HH:mm')
            (Get-Result (Invoke-Ready) 9 'Scenario clock').detail | Should -Match ([regex]::Escape("seed anchor $anchor UTC"))
        }

        It 'a seed older than the window (13 h) is WARN' {
            foreach ($post in $global:ReadyFake.Routes['GET /api/feed'].Body) { $post.scenarioTime = ([DateTimeOffset] $post.scenarioTime).AddHours(-13).ToString('o') }
            $run = Invoke-Ready
            (Get-Result $run 9 'Scenario clock').status | Should -Be 'WARN'
            (Get-Result $run 9 'Scenario clock').detail | Should -Match 'expected a minute inside the pack''s window \(0 to 720'
            $run.Code | Should -Be 0
        }

        It 'frozen is WARN (not FAIL), read from GET /api/clock, with the minute and how to unfreeze' {
            Set-Clock -Started $true -Frozen $true
            $run = Invoke-Ready
            $result = Get-Result $run 9 'Scenario clock'
            $result.status | Should -Be 'WARN'
            $result.detail | Should -Match 'got minute (29|30), but the server''s clock is FROZEN'
            $result.detail | Should -Match 'Pause engine, Change'
            # The pause tier's clockFrozen is no longer what check 9 reads.
            $global:ReadyFake = New-ReadyFake
            $global:ReadyFake.Routes['GET /api/steering/pause-tier'].Body.clockFrozen = $true
            (Get-Result (Invoke-Ready) 9 'Scenario clock').status | Should -Be 'PASS'
        }

        It 'not started: reads again every 5 s, 7 reads in all (30 s), then FAIL saying what to do, and the run fails' {
            Set-Clock -Started $false
            $run = Invoke-Ready
            $result = Get-Result $run 9 'Scenario clock'
            $result.status | Should -Be 'FAIL'
            $result.detail | Should -Match '^expected the server''s scenario clock started; got not started after 30s of waiting between reads\.'
            $result.detail | Should -Match 'Freeze world and confirms, then chooses Pause engine and presses Change'
            $result.detail | Should -Not -Match 'Freeze is refused' -Because 'the exercise is live (check 11)'
            @($global:ReadyFake.Calls | Where-Object Path -eq '/api/clock').Count | Should -Be 7
            Should -Invoke Start-Sleep -Times 6 -Exactly -ParameterFilter { $Seconds -eq 5 }
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'NOT READY'
        }

        It 'not started on a STAGED exercise: WARN, read once with no wait, saying StartEx starts it (a Freeze is refused there)' {
            Set-Clock -Started $false
            $global:ReadyFake.Routes['GET /api/staff/exercise-lifecycle'].Body.state = 'staged'
            $run = Invoke-Ready
            $result = Get-Result $run 9 'Scenario clock'
            $result.status | Should -Be 'WARN'
            $result.detail | Should -Match 'got not started, and the exercise is staged \(check 11\): its clock does not run until StartEx, and going live starts it'
            $result.detail | Should -Not -Match 'Freeze world'
            @($global:ReadyFake.Calls | Where-Object Path -eq '/api/clock').Count | Should -Be 1
            Should -Invoke Start-Sleep -Times 0 -Exactly -ParameterFilter { $Seconds -eq 5 }
        }

        It 'a STAGED exercise whose clock is started is judged like a live one' {
            $global:ReadyFake.Routes['GET /api/staff/exercise-lifecycle'].Body.state = 'staged'
            (Get-Result (Invoke-Ready) 9 'Scenario clock').status | Should -Be 'PASS'
        }

        It 'not started when check 11 could not read the lifecycle: FAIL after the wait, and says a Freeze needs a live exercise' {
            Set-Clock -Started $false
            $global:ReadyFake.Routes['GET /api/staff/exercise-lifecycle'] = @{ Status = 500; Body = $null }
            $result = Get-Result (Invoke-Ready) 9 'Scenario clock'
            $result.status | Should -Be 'FAIL'
            $result.detail | Should -Match 'Freeze is refused unless the exercise is live: check 11'
            @($global:ReadyFake.Calls | Where-Object Path -eq '/api/clock').Count | Should -Be 7
        }

        It 'frozen is reported on every path: <Name>' -ForEach @(
            @{ Name = 'no pack post in the feed'; Status = 'WARN'; Setup = { $global:ReadyFake.Routes['GET /api/feed'].Body = @() }; Extra = @{} }
            @{ Name = 'the pack did not load'; Status = 'FAIL'; Setup = { }; Extra = @{ PackPath = 'missing' } }
            @{ Name = 'the nearest pack post has no readable time (WARN, not SKIP)'; Status = 'WARN'; Setup = { $global:ReadyFake.Routes['GET /api/feed'].Body[0].scenarioTime = 'not-a-date' }; Extra = @{} }
        ) {
            Set-Clock -Started $true -Frozen $true
            & $Setup
            $arguments = @{}
            if ($Extra.PackPath) { $arguments['PackPath'] = Join-Path $TestDrive 'missing-pack.json' }
            $result = Get-Result (Invoke-Ready -Extra $arguments) 9 'Scenario clock'
            $result.status | Should -Be $Status
            $result.detail | Should -Match 'the server''s clock is FROZEN'
        }

        It 'the nearest pack post has no readable time and the clock runs: SKIP' {
            $global:ReadyFake.Routes['GET /api/feed'].Body[0].scenarioTime = 'not-a-date'
            $result = Get-Result (Invoke-Ready) 9 'Scenario clock'
            $result.status | Should -Be 'SKIP'
            $result.detail | Should -Match 'has no readable scenarioTime'
            $result.detail | Should -Not -Match 'FROZEN'
        }

        It 'not started, then started during the wait: PASS after the reads it took, and no more' {
            Set-Clock -Started $false
            $global:ClockReadsSeen = 0
            Mock Invoke-WebRequest {
                if (([Uri] [string] $Uri).AbsolutePath -eq '/api/clock') {
                    $global:ClockReadsSeen++
                    if ($global:ClockReadsSeen -eq 3) { Set-Clock -Started $true }
                }
                Invoke-FakeWeb -Uri $Uri -Method $Method -Headers $Headers -Body $Body
            }
            try {
                $run = Invoke-Ready
                (Get-Result $run 9 'Scenario clock').status | Should -Be 'PASS'
                $global:ClockReadsSeen | Should -Be 3
                Should -Invoke Start-Sleep -Times 2 -Exactly -ParameterFilter { $Seconds -eq 5 }
                $run.Text | Should -Match 'GET /api/clock: not started yet \(read 1/7\)'
                $run.Code | Should -Be 0
            }
            finally { Remove-Variable -Name ClockReadsSeen -Scope Global -ErrorAction SilentlyContinue }
        }

        It 'the route failing is FAIL, read once (no wait): <Name>' -ForEach @(
            @{ Name = 'a 404 (an API without the route)'; Status = 404; Body = $null; Reason = 'GET /api/clock answered 404' }
            @{ Name = 'a 500'; Status = 500; Body = $null; Reason = 'GET /api/clock answered 500' }
            @{ Name = 'a 401'; Status = 401; Body = $null; Reason = 'GET /api/clock answered 401' }
            @{ Name = 'no started flag'; Status = 200; Body = [ordered]@{ frozen = $false }; Reason = 'unexpected shape' }
            @{ Name = 'started with no scenario time'; Status = 200; Body = [ordered]@{ started = $true; frozen = $false; scenarioTime = $null }; Reason = 'scenarioTime is not readable' }
        ) {
            $global:ReadyFake.Routes['GET /api/clock'] = @{ Status = $Status; Body = $Body }
            $run = Invoke-Ready
            $result = Get-Result $run 9 'Scenario clock'
            $result.status | Should -Be 'FAIL'
            $result.detail | Should -Match ([regex]::Escape($Reason))
            @($global:ReadyFake.Calls | Where-Object Path -eq '/api/clock').Count | Should -Be 1
            $run.Code | Should -Be 1
            # The other checks still run.
            (Get-Result $run 10 'Route /api/feed/pinned').status | Should -Be 'PASS'
        }

        It 'no answer from the route is check 9''s FAIL, and the run goes on' {
            Mock Invoke-WebRequest {
                if (([Uri] [string] $Uri).AbsolutePath -eq '/api/clock') { throw [System.Net.Http.HttpRequestException]::new('connection reset') }
                Invoke-FakeWeb -Uri $Uri -Method $Method -Headers $Headers -Body $Body
            }
            $run = Invoke-Ready
            (Get-Result $run 9 'Scenario clock').status | Should -Be 'FAIL'
            (Get-Result $run 9 'Scenario clock').detail | Should -Match 'No answer from the API to GET /api/clock'
            @(Get-Result $run 12 'News channel').Count | Should -BeGreaterThan 0
        }

        It 'a pack that did not load is still FAIL, after the clock is read' {
            $path = Join-Path $TestDrive 'missing-pack.json'
            $result = Get-Result (Invoke-Ready -Extra @{ PackPath = $path }) 9 'Scenario clock'
            $result.status | Should -Be 'FAIL'
            $result.detail | Should -Match 'demo pack could not be loaded'
        }
    }

    Describe 'Check 10: Wave 3/4 routes' {
        It 'a pinned read that threw (no status) is FAIL, never PASS (L-1)' {
            Mock Invoke-WebRequest {
                if (([Uri] [string] $Uri).AbsolutePath -eq '/api/feed/pinned') { throw [System.Net.Http.HttpRequestException]::new('connection reset') }
                Invoke-FakeWeb -Uri $Uri -Method $Method -Headers $Headers -Body $Body
            }
            $run = Invoke-Ready
            (Get-Result $run 10 'Route /api/feed/pinned').status | Should -Be 'FAIL'
            (Get-Result $run 10 'Route /api/feed/pinned').detail | Should -Match 'no answer'
        }

        It 'GET /api/posts/{id}/edits 404 is a WARN until Wave 4 deploys, not a FAIL' {
            $global:ReadyFake.Routes.Remove(($global:ReadyFake.Routes.Keys | Where-Object { $_ -like '*/edits' }))
            $run = Invoke-Ready
            (Get-Result $run 10 'Route /api/posts*').status | Should -Be 'WARN'
            (Get-Result $run 10 'Route /api/posts*').detail | Should -Match 'Wave 4 \(story 19\) is not deployed yet'
            $run.Code | Should -Be 0
        }

        It 'asks about a seeded post (the pack post nearest the anchor)' {
            Invoke-Ready | Out-Null
            @($global:ReadyFake.Calls | Where-Object Path -like '/api/posts/*/edits').Path | Should -Be '/api/posts/aaaaaaaa-0000-4000-8000-000000000010/edits'
        }

        It 'GET /api/feed/pinned 404 is FAIL' {
            $global:ReadyFake.Routes.Remove('GET /api/feed/pinned')
            $run = Invoke-Ready
            (Get-Result $run 10 'Route /api/feed/pinned').status | Should -Be 'FAIL'
            $run.Code | Should -Be 1
        }
    }

    Describe 'Exit code, -Json and secrets (the real script)' {
        It 'exits 1 on any FAIL and 0 with warnings only' {
            $global:ReadyFake.Routes['GET /api/steering/pause-tier'].Body.tier = 'running'
            & $script:ScriptFile -ApiHost api.fake.test -PackPath $script:PackPath -NewsPackPath $script:NewsPackPath *>&1 | Out-Null
            $LASTEXITCODE | Should -Be 1

            $global:ReadyFake = New-ReadyFake
            $global:ReadyFake.Routes['GET /api/engine/review-queue'].Body = @([ordered]@{ draftId = 'd'; disposition = 'queued' })
            & $script:ScriptFile -ApiHost api.fake.test -PackPath $script:PackPath -NewsPackPath $script:NewsPackPath *>&1 | Out-Null
            $LASTEXITCODE | Should -Be 0
        }

        It '-Json writes every result, the counts and ready; without -Json nothing is written' {
            $path = Join-Path $TestDrive 'logs/ready.json'
            & $script:ScriptFile -ApiHost api.fake.test -PackPath $script:PackPath -NewsPackPath $script:NewsPackPath -Json -JsonPath $path *>&1 | Out-Null
            $doc = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
            $doc.ready | Should -BeTrue
            $doc.exerciseId | Should -Be $global:ReadyFake.ExerciseId
            $doc.counts.fail | Should -Be 0
            @($doc.results).Count | Should -BeGreaterThan 10
            @($doc.results | Where-Object { $_.status -ne 'PASS' -and $_.check -notin 'Noise posts in the opening feed', 'Auto-confirm' }) | Should -BeNullOrEmpty

            Mock Write-ReadyJson { }
            Invoke-Ready | Out-Null
            Should -Invoke Write-ReadyJson -Times 0 -Exactly
        }

        It 'never shows the secret, the token or a SAS link, in any stream or the -Json file (with -Verbose -Debug)' {
            $path = Join-Path $TestDrive 'secret-check.json'
            $global:ReadyFake.Routes['GET /api/engine/settings'] = @{ Status = 500; Body = ''; Raw = $true }
            $text = & $script:ScriptFile -ApiHost api.fake.test -PackPath $script:PackPath -NewsPackPath $script:NewsPackPath -Json -JsonPath $path -Verbose -Debug *>&1 | Out-String
            $file = Get-Content -LiteralPath $path -Raw
            foreach ($needle in $script:Secret, $global:ReadyFake.Token, $global:ReadyFake.Sas) {
                $text | Should -Not -Match ([regex]::Escape($needle))
                $file | Should -Not -Match ([regex]::Escape($needle))
                ($global:Error | Out-String) | Should -Not -Match ([regex]::Escape($needle))
            }
            # The secret goes only in the sign-in body; the token only to the API host.
            @($global:ReadyFake.Calls | Where-Object { $_.Body -match [regex]::Escape($script:Secret) }).Path | Should -Be '/api/auth/staff/login'
            @($global:ReadyFake.Calls | Where-Object { $_.Headers['Authorization'] } | Where-Object Host -ne 'api.fake.test') | Should -BeNullOrEmpty
        }
    }
}
