#Requires -Version 7.0

<#
.SYNOPSIS
    Pester 5 tests for Seed-DemoNews.ps1. No network: the API is an in-memory fake behind a mocked
    Invoke-WebRequest, and Start-Sleep is mocked.

.DESCRIPTION
    The fake keeps outlets and content items the way the server does where it matters to the seed: it makes the
    slug from the headline, keeps an archived item's slug taken (so the next copy gets -2), bumps the version on
    every write, refuses a stale version with 409 and the current item, lets only a controller write, and answers
    the participant read with the story or a retraction notice.

    Covers:
      - the real news pack (docs/demo/pack/news-pack.json) is valid and holds what the demo needs: a featured
        lead, a breaking text, a correction, an update, a retraction, 3 to 6 paragraphs each, real sections;
      - pack validation: each server rule and each pack rule refuses a bad pack with a readable line;
      - the slug mirror (Get-NewsBaseSlug) and the match by outlet + slug, with the server's -2 suffix;
      - the plan: what one article still needs from each server state (Get-NewsNextAction, Get-NewsArticlePlan);
      - the request bodies: create, publish (empty options), revise (kind, note, full fields, version), feature,
        retract, and the outlet create;
      - -WhatIf: the plan, and NO network I/O, no sign-in, no secret read, no transcript; a bad pack exits 1;
      - a live run on an empty exercise, a second run that writes nothing (idempotent), a re-run after a failure
        that resumes, and a re-seed after a clear (the -2 slugs);
      - outlets: created only when missing, never edited; a disabled one or a missing section stops the run;
      - errors name the article and carry the API's answer; 401/403 stop the run; 429 waits Retry-After; a stale
        version is retried once;
      - the secret and the token never reach any output stream, the transcript or $Error; https only.

.EXAMPLE
    Invoke-Pester scripts/uat/Seed-DemoNews.Tests.ps1 -Output Detailed
#>

BeforeAll {
    $script:ScriptFile = Join-Path $PSScriptRoot 'Seed-DemoNews.ps1'
    . $script:ScriptFile

    $script:RealPackPath = Join-Path $PSScriptRoot '../../docs/demo/pack/news-pack.json'
    $script:Secret = 'Sekr1t-' + [guid]::NewGuid().ToString('N')
    $script:SavedSecret = $env:PULSE_STAFF_SECRET
    $env:PULSE_STAFF_SECRET = $script:Secret

    function Get-RealPack {
        <# A fresh copy of the real pack, safe to change. #>
        ConvertFrom-Json -InputObject (Get-Content -LiteralPath $script:RealPackPath -Raw) -AsHashtable -NoEnumerate
    }

    function Get-PackArticle([System.Collections.IDictionary] $Pack, [string] $Key) { $Pack['articles'] | Where-Object { $_['key'] -eq $Key } }

    function Save-Pack([System.Collections.IDictionary] $Pack) {
        $path = Join-Path $TestDrive ("pack-{0}.json" -f [guid]::NewGuid().ToString('N'))
        ConvertTo-Json -InputObject $Pack -Depth 12 | Set-Content -LiteralPath $path
        return $path
    }

    function New-NewsFake {
        $fake = @{
            ExerciseId  = '7e1c2f00-1111-4222-8333-444455556666'
            Token       = 'TOKEN-' + [guid]::NewGuid().ToString('N')
            LoginStatus = 200
            Role        = 'controller'            # anything else: every write answers 403
            NewsEnabled = $true
            Personas    = @([ordered]@{ id = 'cccccccc-0000-4000-8000-000000000009'; handle = 'MetroDesk9' })
            Outlets     = [System.Collections.Generic.List[object]]::new()
            Items       = [System.Collections.Generic.List[object]]::new()      # live and archived (Deleted) items
            FailOnce    = @{}                     # action -> @{ Status; Body; Headers }, answered once then removed
            FailAlways  = @{}                     # action -> @{ Status; Body }
            ListCount   = 0                       # > 0: the staff list answers this many filler items
            Calls       = [System.Collections.Generic.List[object]]::new()
        }
        return $fake
    }

    function Add-FakeOutlet {
        param([string] $Slug, [bool] $Enabled = $true, [string[]] $Categories, [string] $SkinKey = 'newsline7')
        $outlet = [ordered]@{ id = [guid]::NewGuid().ToString(); channelId = 'news'; slug = $Slug; name = $Slug; skinKey = $SkinKey; categories = @($Categories); enabled = $Enabled; version = 1 }
        $global:NewsFake.Outlets.Add($outlet)
        return $outlet
    }

    function Get-FakeItem([string] $Key) {
        <# The live item for a real-pack article key, by its outlet and slug stem. #>
        $article = Get-PackArticle (Get-RealPack) $Key
        $pattern = "^$([regex]::Escape((Get-NewsBaseSlug $article['headline'])))(-\d+)?$"
        $global:NewsFake.Items | Where-Object { -not $_.Deleted -and $_.Dto['outlet']['slug'] -eq $article['outlet'] -and $_.Dto['slug'] -match $pattern }
    }

    function Invoke-FakeNewsWeb {
        param($Uri, $Method, $Headers, $Body)
        $fake = $global:NewsFake
        $u = [Uri] [string] $Uri
        $m = if ($Method) { ([string] $Method).ToUpperInvariant() } else { 'GET' }
        $h = @{}
        if ($Headers) { foreach ($k in $Headers.Keys) { $h[$k] = [string] $Headers[$k] } }
        $text = if ($Body -is [byte[]]) { [Text.Encoding]::UTF8.GetString($Body) } elseif ($Body) { [string] $Body } else { '' }
        $fake.Calls.Add([pscustomobject]@{ Method = $m; Host = $u.Host; Scheme = $u.Scheme; Path = $u.AbsolutePath; Query = $u.Query; Headers = $h; Body = $text })
        $reply = {
            param([int] $Status, $Json, $ReplyHeaders)
            $content = if ($null -ne $Json) { ConvertTo-Json -InputObject $Json -Depth 14 -Compress } else { '' }
            [pscustomobject]@{ StatusCode = $Status; Content = $content; Headers = $(if ($ReplyHeaders) { $ReplyHeaders } else { @{} }) }
        }
        $problem = { param([int] $Status, [string] $Detail, $Item) $body = [ordered]@{ status = $Status; detail = $Detail; errors = @($Detail) }; if ($Item) { $body['item'] = $Item }; & $reply $Status $body }
        $path = $u.AbsolutePath

        if ("$m $path" -eq 'GET /api/exercise-context') { return & $reply 200 ([ordered]@{ exerciseId = $fake.ExerciseId; exerciseName = 'Kestrel Demo' }) }
        if ("$m $path" -eq 'POST /api/auth/staff/login') {
            if ($fake.LoginStatus -ne 200) { return & $reply $fake.LoginStatus $null }
            return & $reply 200 ([ordered]@{ token = $fake.Token; session = [ordered]@{ actingHumanId = 'human-1' } })
        }
        if ($h['Authorization'] -cne "Bearer $($fake.Token)") { return & $reply 401 $null }
        if ("$m $path" -eq 'POST /api/auth/logout') { return & $reply 204 $null }
        if ("$m $path" -eq 'GET /api/staff/exercise-settings') {
            return & $reply 200 ([ordered]@{ name = 'Kestrel Demo'; channels = @([ordered]@{ id = 'social'; enabled = $true }, [ordered]@{ id = 'news'; enabled = $fake.NewsEnabled }) })
        }
        if ("$m $path" -eq 'GET /api/personas') { return & $reply 200 @($fake.Personas) }
        if ("$m $path" -eq 'GET /api/outlets/staff') { return & $reply 200 @($fake.Outlets) }

        # The action a request is, for FailOnce / FailAlways and the role check.
        $action = $null
        $id = $null
        if ("$m $path" -eq 'POST /api/outlets') { $action = 'outlet' }
        elseif ("$m $path" -eq 'POST /api/content-items') { $action = 'create' }
        elseif ($m -eq 'POST' -and $path -match '^/api/content-items/(?<id>[0-9a-f-]{36})/(?<verb>publish|revise|feature|retract)$') { $action = $Matches['verb']; $id = $Matches['id'] }
        elseif ("$m $path" -eq 'GET /api/content-items') { $action = 'list' }
        elseif ($m -eq 'GET' -and $path -match '^/api/channels/news/content/(?<outlet>[a-z0-9-]+)/(?<slug>[a-z0-9-]+)$') { $action = 'read' }
        if (-not $action) { return & $reply 404 $null }

        if ($fake.FailOnce.ContainsKey($action)) {
            $failure = $fake.FailOnce[$action]
            $fake.FailOnce.Remove($action)
            if ($failure.Body -is [string]) { return & $problem $failure.Status $failure.Body }
            return & $reply $failure.Status $failure.Body $failure.Headers
        }
        if ($fake.FailAlways.ContainsKey($action)) { return & $problem $fake.FailAlways[$action].Status ([string] $fake.FailAlways[$action].Body) }
        if ($action -notin 'list', 'read' -and $fake.Role -ne 'controller') { return & $reply 403 $null }

        $request = if ($text) { ConvertFrom-Json -InputObject $text -AsHashtable -NoEnumerate } else { $null }
        switch ($action) {
            'outlet' {
                if ($fake.Outlets | Where-Object { $_['slug'] -eq $request['slug'] }) { return & $problem 409 'An outlet with that slug already exists.' }
                $outlet = [ordered]@{ id = [guid]::NewGuid().ToString(); channelId = $request['channelId']; slug = $request['slug']; name = $request['name']; tagline = $request['tagline']; pairedPersonaId = $request['pairedPersonaId']; skinKey = $request['skinKey']; categories = @($request['categories']); enabled = ($request['enabled'] -ne $false); version = 1 }
                $fake.Outlets.Add($outlet)
                return & $reply 201 $outlet
            }
            'list' {
                if ($fake.ListCount -gt 0) { return & $reply 200 @(1..$fake.ListCount | ForEach-Object { [ordered]@{ id = [guid]::NewGuid().ToString(); slug = "filler-$_"; outlet = [ordered]@{ slug = 'x' }; status = 'published' } }) }
                $outletId = [regex]::Match($u.Query, 'outlet=([0-9a-f-]{36})').Groups[1].Value
                return & $reply 200 @($fake.Items | Where-Object { -not $_.Deleted -and $_.Dto['outlet']['id'] -eq $outletId } | ForEach-Object { $_.Dto })
            }
            'read' {
                $entry = $fake.Items | Where-Object { -not $_.Deleted -and $_.Dto['outlet']['slug'] -eq $Matches['outlet'] -and $_.Dto['slug'] -eq $Matches['slug'] } | Select-Object -First 1
                $outlet = $fake.Outlets | Where-Object { $_['slug'] -eq $Matches['outlet'] }
                if (-not $entry -or -not $outlet -or -not $outlet['enabled']) { return & $reply 404 $null }
                if ($entry.Dto['status'] -eq 'published') { return & $reply 200 ([ordered]@{ id = $entry.Dto['id']; slug = $entry.Dto['slug']; state = 'published'; headline = $entry.Dto['headline'] }) }
                if ($entry.Dto['status'] -eq 'retracted') { return & $reply 200 ([ordered]@{ id = $entry.Dto['id']; slug = $entry.Dto['slug']; state = 'retracted'; retractedScenarioTime = '2026-12-18T15:00:00Z' }) }
                return & $reply 404 $null
            }
            'create' {
                $outlet = $fake.Outlets | Where-Object { $_['id'] -eq $request['outletId'] }
                if (-not $outlet) { return & $problem 400 'outletId is not an outlet of this channel.' }
                if (-not $request['headline']) { return & $problem 400 'headline is required.' }
                # As the server: the headline's slug, then -2, -3 ... counting ARCHIVED items too.
                $base = Get-NewsBaseSlug $request['headline']
                $taken = @($fake.Items | Where-Object { $_.Dto['outlet']['id'] -eq $outlet['id'] } | ForEach-Object { $_.Dto['slug'] })
                $slug = $base
                for ($n = 2; $slug -in $taken; $n++) { $slug = "$base-$n" }
                $dto = [ordered]@{
                    id = [guid]::NewGuid().ToString(); channelId = 'news'; kind = $request['kind']
                    outlet = [ordered]@{ id = $outlet['id']; slug = $outlet['slug'] }; slug = $slug; status = 'draft'
                    headline = $request['headline']; dek = $request['dek']; kicker = $request['kicker']; category = $request['category']
                    byline = [ordered]@{ name = $request['bylineName'] }; bodyHtml = $request['bodyHtml']; payload = $request['payload']
                    featuredRank = $request['featuredRank']; revisionLog = @(); version = 1
                }
                $fake.Items.Add([pscustomobject]@{ Dto = $dto; Deleted = $false })
                return & $reply 201 $dto
            }
            default {
                $entry = $fake.Items | Where-Object { -not $_.Deleted -and $_.Dto['id'] -eq $id } | Select-Object -First 1
                if (-not $entry) { return & $problem 404 'Content item not found.' }
                $dto = $entry.Dto
                switch ($action) {
                    'publish' {
                        if ($dto['status'] -ne 'draft') { return & $problem 409 "A $($dto['status']) item cannot be published." }
                        $dto['status'] = 'published'; $dto['version']++
                        return & $reply 200 ([ordered]@{ item = $dto; sideEffectWarnings = @() })
                    }
                    'revise' {
                        if ($dto['status'] -ne 'published') { return & $problem 409 'Only a published item can be revised.' }
                        if ($request['kind'] -notin 'update', 'correction', 'silent_rewrite') { return & $problem 400 'A published item is revised as update, correction or silent_rewrite; edit is for drafts.' }
                        if ($request['fields']['version'] -ne $dto['version']) { return & $problem 409 'Changed by someone else. Refresh to see the latest version.' $dto }
                        foreach ($name in 'headline', 'dek', 'kicker', 'category', 'bodyHtml', 'payload') { $dto[$name] = $request['fields'][$name] }
                        $dto['revisionLog'] = @($dto['revisionLog']) + @([ordered]@{ number = @($dto['revisionLog']).Count + 1; kind = $request['kind']; note = $request['note'] })
                        $dto['version']++
                        return & $reply 200 $dto
                    }
                    'feature' {
                        if ($dto['status'] -ne 'published') { return & $problem 409 'Only a published item can be featured.' }
                        # As the server: already so is no change; otherwise the rank is set and the version bumped.
                        if ($dto['featuredRank'] -ne $request['rank']) { $dto['featuredRank'] = $request['rank']; $dto['version']++ }
                        return & $reply 200 $dto
                    }
                    'retract' {
                        if ($dto['status'] -ne 'published') { return & $problem 409 'Only a published item can be retracted.' }
                        $dto['status'] = 'retracted'; $dto['version']++
                        return & $reply 200 $dto
                    }
                }
            }
        }
    }

    function Invoke-Seed {
        <# Runs the seed (the function, as the script's last lines do); returns { Code; Text }. #>
        param([hashtable] $Extra = @{})
        $arguments = @{ ApiHost = 'api.fake.test'; SiteUrl = 'https://site.fake.test'; StaffUsername = 'controller1'; PackPath = $script:RealPackPath; NoTranscript = $true; LogDirectory = (Join-Path $TestDrive 'logs') }
        foreach ($key in $Extra.Keys) { $arguments[$key] = $Extra[$key] }
        $text = (& { $script:code = Invoke-DemoNewsSeed @arguments } *>&1 | Out-String)
        return [pscustomobject]@{ Code = $script:code; Text = $text }
    }

    function Get-Writes {
        <# Every request that is not a GET, apart from the sign-in and the sign-out, as "METHOD /path". #>
        @($global:NewsFake.Calls | Where-Object { $_.Method -ne 'GET' -and $_.Path -notin '/api/auth/staff/login', '/api/auth/logout' } | ForEach-Object { "$($_.Method) $($_.Path -replace '[0-9a-f]{8}-[0-9a-f-]{27}', '{id}')" })
    }

    function Get-Bodies([string] $PathPattern) {
        @($global:NewsFake.Calls | Where-Object { $_.Method -eq 'POST' -and $_.Path -match $PathPattern } | ForEach-Object { ConvertFrom-Json -InputObject $_.Body -AsHashtable -NoEnumerate })
    }
}

AfterAll {
    $env:PULSE_STAFF_SECRET = $script:SavedSecret
    Remove-Variable -Name NewsFake -Scope Global -ErrorAction SilentlyContinue
}

Describe 'Seed-DemoNews.ps1' {
    BeforeEach {
        $global:NewsFake = New-NewsFake
        Mock Invoke-WebRequest { Invoke-FakeNewsWeb -Uri $Uri -Method $Method -Headers $Headers -Body $Body }
        Mock Start-Sleep { }
    }

    Describe 'The real news pack' {
        It 'is valid: Test-NewsPack finds nothing' {
            $read = Read-NewsPack -Path $script:RealPackPath
            $read.Errors | Should -BeNullOrEmpty
            $read.Pack['schema'] | Should -BeExactly 'pulse.demonewspack.v1'
        }

        It 'holds about 8 articles over both skinned outlets, and every outlet section an article names exists' {
            $pack = Get-RealPack
            @($pack['articles']).Count | Should -BeIn 8, 9, 10
            @($pack['outlets'] | ForEach-Object { "$($_['slug']):$($_['skinKey'])" }) | Should -Be @('metro-desk-9:newsline7', 'courier-ledger:courier-ledger')
            foreach ($outlet in $pack['outlets']) { @($pack['articles'] | Where-Object { $_['outlet'] -eq $outlet['slug'] }).Count | Should -BeGreaterThan 2 }
            @($pack['articles'] | ForEach-Object { $_['category'] } | Sort-Object -Unique).Count | Should -BeGreaterThan 5
        }

        It 'has one featured lead, one breaking text, one correction, one update and one retraction' {
            $articles = @((Get-RealPack)['articles'])
            @($articles | Where-Object { $null -ne $_['featuredRank'] }).Count | Should -Be 1
            @($articles | Where-Object { $_['payload'] -and $_['payload']['breaking'] }).Count | Should -Be 1
            @($articles | Where-Object { $_['revision'] -and $_['revision']['kind'] -eq 'correction' }).Count | Should -Be 1
            @($articles | Where-Object { $_['revision'] -and $_['revision']['kind'] -eq 'update' }).Count | Should -Be 1
            @($articles | Where-Object { $_['retract'] -eq $true }).Count | Should -Be 1
        }

        It 'every body (and revised body) is 3 to 6 paragraphs of allowed elements only, with no link, image, media or attribute' {
            foreach ($article in (Get-RealPack)['articles']) {
                $bodies = @($article['bodyHtml'])
                if ($article['revision'] -and $article['revision']['fields']['bodyHtml']) { $bodies += $article['revision']['fields']['bodyHtml'] }
                foreach ($body in $bodies) {
                    ([regex]::Matches($body, '<p>')).Count | Should -BeIn 3, 4, 5, 6 -Because $article['key']
                    @([regex]::Matches($body, '</?([a-z0-9]+)') | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique | Where-Object { $_ -notin 'p', 'strong', 'em', 'ul', 'li' }) | Should -BeNullOrEmpty -Because $article['key']
                    $body | Should -Not -Match '<[a-z0-9]+\s' -Because "$($article['key']) carries no attribute"
                }
            }
        }

        It 'the correction changes the body and says what was wrong; the breaking article is the last (newest) of its outlet' {
            $pack = Get-RealPack
            $corrected = $pack['articles'] | Where-Object { $_['revision'] -and $_['revision']['kind'] -eq 'correction' }
            $corrected['revision']['fields']['bodyHtml'] | Should -Not -Be $corrected['bodyHtml']
            $corrected['revision']['note'] | Should -Match 'earlier version'
            $breaking = $pack['articles'] | Where-Object { $_['payload'] -and $_['payload']['breaking'] }
            (@($pack['articles'] | Where-Object { $_['outlet'] -eq $breaking['outlet'] }))[-1]['key'] | Should -Be $breaking['key']
        }

        It 'the outlets are the server''s own defaults (slug, name, skin, sections), so POST /api/outlets/defaults would agree' {
            $pack = Get-RealPack
            $catalog = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../src/Pulse.WebApi/Features/Channels/Outlets/OutletDefaultsCatalog.cs') -Raw
            foreach ($outlet in $pack['outlets']) {
                $catalog | Should -Match ([regex]::Escape("`"$($outlet['slug'])`"")) -Because 'the slug'
                $catalog | Should -Match ([regex]::Escape("`"$($outlet['name'])`"")) -Because 'the name'
                foreach ($category in $outlet['categories']) { $catalog | Should -Match ([regex]::Escape("`"$category`"")) }
            }
        }
    }

    Describe 'Pack validation' {
        It 'refuses: <Name>' -ForEach @(
            @{ Name = 'another schema'; Change = { param($p) $p['schema'] = 'pulse.demopack.v1' }; Expect = "schema: must be 'pulse.demonewspack.v1'" }
            @{ Name = 'an unknown top-level key'; Change = { param($p) $p['posts'] = @() }; Expect = 'posts: unknown key' }
            @{ Name = 'no outlets'; Change = { param($p) $p['outlets'] = @() }; Expect = 'outlets: at least one outlet is required' }
            @{ Name = 'no articles'; Change = { param($p) $p['articles'] = @() }; Expect = 'articles: at least one article is required' }
            @{ Name = 'an outlet slug with capitals'; Change = { param($p) $p['outlets'][0]['slug'] = 'Metro-Desk' }; Expect = 'outlets\[0\]\.slug: must be 1 to 80 of a-z, 0-9 and hyphen' }
            @{ Name = 'the reserved outlet slug staff'; Change = { param($p) $p['outlets'][0]['slug'] = 'staff' }; Expect = "not 'staff'" }
            @{ Name = 'an outlet listed twice'; Change = { param($p) $p['outlets'][1]['slug'] = 'metro-desk-9' }; Expect = "outlet 'metro-desk-9': listed twice" }
            @{ Name = 'an outlet without a name'; Change = { param($p) $p['outlets'][0].Remove('name') }; Expect = "outlet 'metro-desk-9'\.name: required" }
            @{ Name = 'an outlet skin key that is not a slug'; Change = { param($p) $p['outlets'][0]['skinKey'] = 'News Line 7' }; Expect = 'skinKey: must be 1 to 64' }
            @{ Name = 'an outlet with a section twice, ignoring case'; Change = { param($p) $p['outlets'][0]['categories'] = @('Local', 'local') }; Expect = "'local' is listed twice \(ignoring case\)" }
            @{ Name = 'an unknown outlet key'; Change = { param($p) $p['outlets'][0]['enabled'] = $false }; Expect = 'outlets\[0\]\.enabled: unknown key' }
            @{ Name = 'an article without a key'; Change = { param($p) $p['articles'][0].Remove('key') }; Expect = 'articles\[0\]\.key: must be 1 to 40' }
            @{ Name = 'a key used twice, ignoring case'; Change = { param($p) $p['articles'][1]['key'] = 'N01' }; Expect = "article 'N01': key used twice \(ignoring case\)" }
            @{ Name = 'an unknown article key (a typo)'; Change = { param($p) $p['articles'][0]['byline'] = 'x' }; Expect = "article 'n01'\.byline: unknown key" }
            @{ Name = 'an outlet the pack does not hold'; Change = { param($p) $p['articles'][0]['outlet'] = 'the-scoop' }; Expect = "article 'n01'\.outlet: 'the-scoop' is not an outlet of this pack" }
            @{ Name = 'a section the outlet does not have'; Change = { param($p) $p['articles'][0]['category'] = 'Weather' }; Expect = "article 'n01'\.category: 'Weather' is not a section of outlet 'courier-ledger'" }
            @{ Name = 'a section in another case'; Change = { param($p) $p['articles'][0]['category'] = 'local' }; Expect = "'local' is not a section of outlet 'courier-ledger' \(exact spelling and case" }
            @{ Name = 'no headline'; Change = { param($p) $p['articles'][0].Remove('headline') }; Expect = "article 'n01'\.headline: required" }
            @{ Name = 'a headline over 300 characters'; Change = { param($p) $p['articles'][0]['headline'] = 'x' * 301 }; Expect = "article 'n01'\.headline: is 301 characters; the server allows 300" }
            @{ Name = 'markup in a headline'; Change = { param($p) $p['articles'][0]['headline'] = 'Water <b>now</b>' }; Expect = "article 'n01'\.headline: holds < or >" }
            @{ Name = 'a line break in a dek'; Change = { param($p) $p['articles'][0]['dek'] = "one`ntwo" }; Expect = "article 'n01'\.dek: holds a line break" }
            @{ Name = 'a kicker over 80 characters'; Change = { param($p) $p['articles'][0]['kicker'] = 'k' * 81 }; Expect = "article 'n01'\.kicker: is 81 characters; the server allows 80" }
            @{ Name = 'a byline over 160 characters'; Change = { param($p) $p['articles'][0]['bylineName'] = 'b' * 161 }; Expect = "bylineName: is 161 characters; the server allows 160" }
            @{ Name = 'no body'; Change = { param($p) $p['articles'][0].Remove('bodyHtml') }; Expect = "article 'n01'\.bodyHtml: required" }
            @{ Name = 'a script element'; Change = { param($p) $p['articles'][0]['bodyHtml'] = '<p>a</p><p>b</p><p>c</p><script>alert(1)</script>' }; Expect = '<script> is not allowed' }
            @{ Name = 'a link (the pack may not carry one)'; Change = { param($p) $p['articles'][0]['bodyHtml'] = '<p><a href="https://example.test">a</a></p><p>b</p><p>c</p>' }; Expect = '<a> is not allowed' }
            @{ Name = 'an image'; Change = { param($p) $p['articles'][0]['bodyHtml'] = '<p>a</p><p>b</p><p>c</p><img src="x">' }; Expect = '<img> is not allowed' }
            @{ Name = 'a figure (it needs a server media id)'; Change = { param($p) $p['articles'][0]['bodyHtml'] = '<p>a</p><p>b</p><p>c</p><figure></figure>' }; Expect = '<figure> is not allowed' }
            @{ Name = 'an attribute'; Change = { param($p) $p['articles'][0]['bodyHtml'] = '<p style="color:red">a</p><p>b</p><p>c</p>' }; Expect = 'carries an attribute' }
            @{ Name = 'an event handler attribute'; Change = { param($p) $p['articles'][0]['bodyHtml'] = '<p onclick="x()">a</p><p>b</p><p>c</p>' }; Expect = 'carries an attribute' }
            @{ Name = 'an upper-case tag'; Change = { param($p) $p['articles'][0]['bodyHtml'] = '<P>a</P><p>b</p><p>c</p><p>d</p>' }; Expect = 'is not a tag the pack may use' }
            @{ Name = 'an element never closed'; Change = { param($p) $p['articles'][0]['bodyHtml'] = '<p>a</p><p>b</p><p>c' }; Expect = '<p> is never closed' }
            @{ Name = 'tags closed out of order'; Change = { param($p) $p['articles'][0]['bodyHtml'] = '<p><strong>a</p></strong><p>b</p><p>c</p>' }; Expect = 'closes nothing, or closes out of order' }
            @{ Name = 'a stray less-than sign'; Change = { param($p) $p['articles'][0]['bodyHtml'] = '<p>a < b</p><p>b</p><p>c</p>' }; Expect = 'a stray < or >' }
            @{ Name = 'text outside any element'; Change = { param($p) $p['articles'][0]['bodyHtml'] = 'hello<p>a</p><p>b</p><p>c</p>' }; Expect = 'text outside any element' }
            @{ Name = 'two paragraphs only'; Change = { param($p) $p['articles'][0]['bodyHtml'] = '<p>a</p><p>b</p>' }; Expect = 'has 2 paragraph\(s\); a pack article has 3 to 6' }
            @{ Name = 'seven paragraphs'; Change = { param($p) $p['articles'][0]['bodyHtml'] = '<p>a</p>' * 7 }; Expect = 'has 7 paragraph\(s\)' }
            @{ Name = 'a line break inside the body text'; Change = { param($p) $p['articles'][0]['bodyHtml'] = "<p>a</p>`n<p>b</p><p>c</p>" }; Expect = 'Write the body on one line' }
            @{ Name = 'an unknown payload key'; Change = { param($p) $p['articles'][0]['payload']['priority'] = 1 }; Expect = "article 'n01'\.payload\.priority: unknown key; the server refuses it" }
            @{ Name = 'a breaking text over 120 characters'; Change = { param($p) $p['articles'][0]['payload']['breaking'] = @{ text = 'b' * 121 } }; Expect = 'payload\.breaking\.text: is 121 characters; the server allows 120' }
            @{ Name = 'breaking as true (the server wants { text })'; Change = { param($p) $p['articles'][0]['payload']['breaking'] = $true }; Expect = 'payload\.breaking: must be an object \{ text \} or null' }
            @{ Name = 'an empty breaking text'; Change = { param($p) $p['articles'][0]['payload']['breaking'] = @{ text = '' } }; Expect = 'payload\.breaking\.text: required' }
            @{ Name = 'a dateline without a place'; Change = { param($p) $p['articles'][0]['payload']['dateline'] = @{ agency = 'AP' } }; Expect = 'payload\.dateline\.place: required' }
            @{ Name = 'an unknown story type'; Change = { param($p) $p['articles'][0]['payload']['storyType'] = 'opinion' }; Expect = 'payload\.storyType: must be one of breaking_hard_news, follow_up, human_interest, press_conference_recap' }
            @{ Name = 'a featured rank of 0'; Change = { param($p) $p['articles'][0]['featuredRank'] = 0 }; Expect = "article 'n01'\.featuredRank: must be a whole number from 1" }
            @{ Name = 'a featured rank used twice'; Change = { param($p) $p['articles'][1]['featuredRank'] = 1 }; Expect = "rank 1 is already used by article 'n01'" }
            @{ Name = 'an article both featured and retracted'; Change = { param($p) $p['articles'][0]['retract'] = $true }; Expect = "article 'n01': is both featured and retracted" }
            @{ Name = 'retract that is not true or false'; Change = { param($p) $p['articles'][1]['retract'] = 'yes' }; Expect = "article 'n02'\.retract: must be true or false" }
            @{ Name = 'a revision kind the server keeps for drafts (edit)'; Change = { param($p) $p['articles'][2]['revision']['kind'] = 'edit' }; Expect = "article 'n03'\.revision\.kind: must be one of update, correction, silent_rewrite" }
            @{ Name = 'a correction without a note'; Change = { param($p) $p['articles'][2]['revision'].Remove('note') }; Expect = "article 'n03'\.revision\.note: required" }
            @{ Name = 'a revision that changes nothing'; Change = { param($p) $p['articles'][2]['revision']['fields'] = @{} }; Expect = "article 'n03'\.revision\.fields: must name at least one changed field" }
            @{ Name = 'a revision that moves the article to another outlet'; Change = { param($p) $p['articles'][2]['revision']['fields']['outlet'] = 'metro-desk-9' }; Expect = "revision\.fields\.outlet: cannot be revised from the pack" }
            @{ Name = 'a revised body with a link'; Change = { param($p) $p['articles'][2]['revision']['fields']['bodyHtml'] = '<p><a href="x">a</a></p><p>b</p><p>c</p>' }; Expect = "article 'n03'\.revision\.fields\.bodyHtml: <a> is not allowed" }
            @{ Name = 'a revised section the outlet does not have'; Change = { param($p) $p['articles'][2]['revision']['fields']['category'] = 'Weather' }; Expect = "revision\.fields\.category: 'Weather' is not a section of outlet 'courier-ledger'" }
            @{ Name = 'a headline whose slug is over 70 characters'; Change = { param($p) $p['articles'][0]['headline'] = ('word ' * 15).Trim() }; Expect = "is 74 characters; keep it to 70" }
            @{ Name = 'two articles in one outlet with the same headline'; Change = { param($p) $p['articles'][2]['headline'] = $p['articles'][0]['headline'] }; Expect = "would be confused with article 'n01'" }
            @{ Name = 'a headline that reads as another one''s re-seeded copy (X and X 2)'; Change = { param($p) $p['articles'][2]['headline'] = "$($p['articles'][0]['headline']) 2" }; Expect = "would be confused with article 'n01'" }
        ) {
            $pack = Get-RealPack
            & $Change $pack
            $errors = @(Test-NewsPack -Pack $pack)
            $errors | Should -Not -BeNullOrEmpty
            ($errors -join "`n") | Should -Match $Expect
        }

        It 'accepts: <Name>' -ForEach @(
            @{ Name = 'the same headline in two different outlets'; Change = { param($p) $p['articles'][1]['headline'] = $p['articles'][0]['headline'] } }
            @{ Name = 'a pull quote, a list, a subheading, br and emphasis'; Change = { param($p) $p['articles'][0]['bodyHtml'] = '<h2>Head</h2><p>a<br>b <strong>c</strong> <em>d</em></p><blockquote class="pull-quote"><p>q</p><cite>who</cite></blockquote><ol><li>x</li></ol><p>z &lt; y &amp; w</p>' } }
            @{ Name = 'a silent rewrite without a note'; Change = { param($p) $p['articles'][2]['revision'] = @{ kind = 'silent_rewrite'; fields = @{ dek = 'A quieter dek.' } } } }
            @{ Name = 'breaking set to null and no dateline'; Change = { param($p) $p['articles'][0]['payload'] = @{ breaking = $null } } }
            @{ Name = 'an article with no payload, dek, kicker or byline'; Change = { param($p) foreach ($name in 'payload', 'dek', 'kicker', 'bylineName') { $p['articles'][1].Remove($name) } } }
        ) {
            $pack = Get-RealPack
            & $Change $pack
            Test-NewsPack -Pack $pack | Should -BeNullOrEmpty
        }

        It 'a file that is missing, not JSON, or not an object is one clear error' {
            (Read-NewsPack -Path (Join-Path $TestDrive 'nope.json')).Errors[0] | Should -Match 'could not be loaded: no file at'
            $bad = Join-Path $TestDrive 'bad.json'; Set-Content -LiteralPath $bad -Value '{ not json'
            (Read-NewsPack -Path $bad).Errors[0] | Should -Match 'is not valid JSON'
            $list = Join-Path $TestDrive 'list.json'; Set-Content -LiteralPath $list -Value '[1, 2]'
            (Read-NewsPack -Path $list).Errors | Should -Be @('The pack is not a JSON object.')
        }
    }

    Describe 'The slug mirror and the match' {
        It 'Get-NewsBaseSlug gives the server''s slug for <Headline>' -ForEach @(
            @{ Headline = 'Boil water advisory covers Fairhaven''s east side after main break'; Slug = 'boil-water-advisory-covers-fairhaven-s-east-side-after-main-break' }
            @{ Headline = 'Viewers report $5 charge for water at east side sites'; Slug = 'viewers-report-5-charge-for-water-at-east-side-sites' }
            @{ Headline = 'Crews isolate Elm Street break; repairs could run into tomorrow'; Slug = 'crews-isolate-elm-street-break-repairs-could-run-into-tomorrow' }
            @{ Headline = '  Café  Crème — déjà vu!  '; Slug = 'cafe-creme-deja-vu' }
            @{ Headline = 'ÀÉÎÕÜ ñ ç'; Slug = 'aeiou-n-c' }
            @{ Headline = '!!!'; Slug = 'item' }
            @{ Headline = ''; Slug = 'item' }
            @{ Headline = 'Zone 2: 100% back'; Slug = 'zone-2-100-back' }
            @{ Headline = '日本語 news'; Slug = 'news' }
        ) {
            Get-NewsBaseSlug $Headline | Should -BeExactly $Slug
        }

        It 'stops at 80 characters and never ends in a hyphen' {
            $slug = Get-NewsBaseSlug (('abcdefghi ' * 12).Trim())
            $slug.Length | Should -BeLessOrEqual 80
            $slug | Should -Match '^[a-z0-9-]+[a-z0-9]$'
        }

        It 'matches by outlet and slug: the plain slug and the server''s -2, -10 suffix; nothing else' {
            $article = @{ outlet = 'metro-desk-9'; headline = 'Lead story' }
            $item = { param($Outlet, $Slug) @{ outlet = @{ slug = $Outlet }; slug = $Slug } }
            @(Find-NewsArticleMatch -Article $article -Items @((& $item 'metro-desk-9' 'lead-story'))).Count | Should -Be 1
            @(Find-NewsArticleMatch -Article $article -Items @((& $item 'metro-desk-9' 'lead-story-2'))).Count | Should -Be 1
            @(Find-NewsArticleMatch -Article $article -Items @((& $item 'metro-desk-9' 'lead-story-10'))).Count | Should -Be 1
            foreach ($other in 'lead-story-extra', 'lead-story-2b', 'the-lead-story', 'lead-story-', 'Lead-Story', 'lead') {
                Find-NewsArticleMatch -Article $article -Items @((& $item 'metro-desk-9' $other)) | Should -BeNullOrEmpty -Because $other
            }
            Find-NewsArticleMatch -Article $article -Items @((& $item 'courier-ledger' 'lead-story')) | Should -BeNullOrEmpty -Because 'another outlet'
            Find-NewsArticleMatch -Article $article -Items @() | Should -BeNullOrEmpty
            @(Find-NewsArticleMatch -Article $article -Items @((& $item 'metro-desk-9' 'lead-story'), (& $item 'metro-desk-9' 'lead-story-2'))).Count | Should -Be 2
        }
    }

    Describe 'The plan for one article' {
        BeforeAll {
            $script:Plain = @{ key = 'a'; outlet = 'o'; headline = 'Plain' }
            $script:Lead = @{ key = 'b'; outlet = 'o'; headline = 'Lead'; featuredRank = 1 }
            $script:Corrected = @{ key = 'c'; outlet = 'o'; headline = 'Corrected'; revision = @{ kind = 'correction'; note = 'n'; fields = @{ dek = 'd' } } }
            $script:Withdrawn = @{ key = 'd'; outlet = 'o'; headline = 'Withdrawn'; retract = $true }
            $script:Both = @{ key = 'e'; outlet = 'o'; headline = 'Both'; retract = $true; revision = @{ kind = 'update'; note = 'n'; fields = @{ dek = 'd' } } }
        }

        It 'from nothing: <Name> -> <Expect>' -ForEach @(
            @{ Name = 'Plain'; Expect = 'create,publish' }
            @{ Name = 'Lead'; Expect = 'create,publish' }
            @{ Name = 'Corrected'; Expect = 'create,publish,revise' }
            @{ Name = 'Withdrawn'; Expect = 'create,publish,retract' }
            @{ Name = 'Both'; Expect = 'create,publish,revise,retract' }
        ) {
            $article = Get-Variable -Name $Name -Scope Script -ValueOnly
            ((Get-NewsArticlePlan -Article $article -Live $null).Actions -join ',') | Should -Be $Expect
        }

        It 'the lead''s rank travels in the create body, so no feature call is planned' {
            (New-NewsWriteBody -Article $script:Lead -OutletId 'x')['featuredRank'] | Should -Be 1
            (Get-NewsArticlePlan -Article $script:Lead -Live $null).Actions | Should -Not -Contain 'feature'
        }

        It 'from a draft it publishes; from a published item it only does what is missing' {
            ((Get-NewsArticlePlan -Article $script:Corrected -Live @{ status = 'draft'; revisionLog = @() }).Actions -join ',') | Should -Be 'publish,revise'
            ((Get-NewsArticlePlan -Article $script:Corrected -Live @{ status = 'published'; revisionLog = @() }).Actions -join ',') | Should -Be 'revise'
            (Get-NewsArticlePlan -Article $script:Corrected -Live @{ status = 'published'; revisionLog = @(@{ kind = 'correction' }) }).Actions | Should -BeNullOrEmpty
            (Get-NewsArticlePlan -Article $script:Plain -Live @{ status = 'published'; revisionLog = @() }).Actions | Should -BeNullOrEmpty
        }

        It 'a revision of another kind does not count as the pack''s' {
            ((Get-NewsArticlePlan -Article $script:Corrected -Live @{ status = 'published'; revisionLog = @(@{ kind = 'update' }, @{ kind = 'silent_rewrite' }) }).Actions -join ',') | Should -Be 'revise'
        }

        It 'sets the rank when it differs, and unfeatures an article the pack does not feature' {
            ((Get-NewsArticlePlan -Article $script:Lead -Live @{ status = 'published'; featuredRank = $null; revisionLog = @() }).Actions -join ',') | Should -Be 'feature'
            ((Get-NewsArticlePlan -Article $script:Lead -Live @{ status = 'published'; featuredRank = 3; revisionLog = @() }).Actions -join ',') | Should -Be 'feature'
            (Get-NewsArticlePlan -Article $script:Lead -Live @{ status = 'published'; featuredRank = 1; revisionLog = @() }).Actions | Should -BeNullOrEmpty
            ((Get-NewsArticlePlan -Article $script:Plain -Live @{ status = 'published'; featuredRank = 2; revisionLog = @() }).Actions -join ',') | Should -Be 'feature'
            Format-NewsActions -Actions @('feature') -Article $script:Plain | Should -Be 'unfeature'
            Format-NewsActions -Actions @('feature') -Article $script:Lead | Should -Be 'feature at rank 1'
        }

        It 'revises before it retracts (a retracted item cannot be revised), and a retracted one is done' {
            ((Get-NewsArticlePlan -Article $script:Both -Live @{ status = 'published'; revisionLog = @() }).Actions -join ',') | Should -Be 'revise,retract'
            $done = Get-NewsArticlePlan -Article $script:Withdrawn -Live @{ status = 'retracted'; revisionLog = @() }
            $done.Actions | Should -BeNullOrEmpty
            $done.Warning | Should -BeNullOrEmpty
        }

        It 'leaves alone, with a warning, what a person changed: retracted (the pack publishes it), scheduled, an unknown status' {
            $retracted = Get-NewsArticlePlan -Article $script:Plain -Live @{ status = 'retracted'; revisionLog = @() }
            $retracted.Actions | Should -BeNullOrEmpty
            $retracted.Warning | Should -Match 'RETRACTED on the server but the pack publishes it; left alone'
            (Get-NewsArticlePlan -Article $script:Plain -Live @{ status = 'scheduled' }).Warning | Should -Match 'SCHEDULED on the server .*left alone'
            (Get-NewsArticlePlan -Article $script:Plain -Live @{ status = 'archived' }).Warning | Should -Match "status 'archived', which this script does not know"
        }
    }

    Describe 'Request bodies' {
        It 'create: kind, the outlet''s server id, every pack field, an object payload, background false, the rank; no version, no slug, no external ref' {
            $article = Get-PackArticle (Get-RealPack) 'n01'
            $body = New-NewsWriteBody -Article $article -OutletId 'aaaaaaaa-0000-4000-8000-000000000001'
            @($body.Keys) | Should -Be @('kind', 'outletId', 'headline', 'dek', 'kicker', 'category', 'bylineName', 'bodyHtml', 'payload', 'background', 'featuredRank')
            $body['kind'] | Should -BeExactly 'article'
            $body['outletId'] | Should -Be 'aaaaaaaa-0000-4000-8000-000000000001'
            $body['headline'] | Should -Be $article['headline']
            $body['category'] | Should -BeExactly 'Local'
            $body['background'] | Should -BeFalse
            $body['featuredRank'] | Should -Be 1
            $json = ConvertTo-Json -InputObject $body -Depth 12 -Compress
            $json | Should -Match '"payload":\{"dateline":\{"place":"FAIRHAVEN"\},"storyType":"breaking_hard_news"\}'
            $json | Should -Not -Match '"(slug|version|externalSource|externalRef|heroMediaId|media|scheduledScenarioTime)"'
        }

        It 'create without a payload sends an empty object, and without a rank sends none' {
            $body = New-NewsWriteBody -Article @{ key = 'x'; outlet = 'o'; headline = 'H'; category = 'Local'; bodyHtml = '<p>a</p>' } -OutletId 'id'
            (ConvertTo-Json -InputObject $body -Compress) | Should -Match '"payload":\{\}'
            $body.Contains('featuredRank') | Should -BeFalse
        }

        It 'revise fields: the WHOLE article with the revision''s changes on top, and the version; never a rank' {
            $article = Get-PackArticle (Get-RealPack) 'n03'
            $fields = New-NewsWriteBody -Article $article -OutletId 'oid' -Revised -Version 2
            $fields['bodyHtml'] | Should -Be $article['revision']['fields']['bodyHtml']
            $fields['bodyHtml'] | Should -Match 'limit of two jugs per household'
            $fields['headline'] | Should -Be $article['headline'] -Because 'a revise is a full replace: an unsent field would be cleared'
            $fields['dek'] | Should -Be $article['dek']
            $fields['category'] | Should -Be 'Government'
            $fields['version'] | Should -Be 2
            $fields.Contains('featuredRank') | Should -BeFalse

            $lead = Get-PackArticle (Get-RealPack) 'n01'
            $lead['revision'] = @{ kind = 'update'; note = 'n'; fields = @{ dek = 'New dek.' } }
            (New-NewsWriteBody -Article $lead -OutletId 'oid' -Revised -Version 5).Contains('featuredRank') | Should -BeFalse
        }

        It 'outlet create: the news channel, the pack''s fields, enabled, and the persona only when one was found' {
            $outlet = (Get-RealPack)['outlets'][0]
            $body = New-NewsOutletBody -Outlet $outlet -PairedPersonaId 'pid'
            (ConvertTo-Json -InputObject $body -Compress) | Should -BeExactly '{"channelId":"news","slug":"metro-desk-9","name":"Metro Desk 9","tagline":"Local news, weather and traffic, around the clock.","pairedPersonaId":"pid","categories":["Local","Weather","Traffic","Community"],"skinKey":"newsline7","enabled":true}'
            (New-NewsOutletBody -Outlet $outlet -PairedPersonaId $null).Contains('pairedPersonaId') | Should -BeFalse
        }
    }

    Describe '-WhatIf' {
        BeforeEach {
            Mock Invoke-WebRequest { throw 'no network call may be made under -WhatIf' }
            Mock Read-Host { throw 'no secret may be asked for under -WhatIf' }
            Mock Start-Transcript { throw 'no transcript under -WhatIf' }
        }

        It 'checks the pack and prints the plan, with NO network call, no sign-in, no secret read and no transcript' {
            $saved = $env:PULSE_STAFF_SECRET
            $env:PULSE_STAFF_SECRET = $null
            try { $run = Invoke-Seed -Extra @{ WhatIf = $true; NoTranscript = $false } }
            finally { $env:PULSE_STAFF_SECRET = $saved }
            $run.Code | Should -Be 0
            Should -Invoke Invoke-WebRequest -Times 0 -Exactly
            Should -Invoke Read-Host -Times 0 -Exactly
            Should -Invoke Start-Transcript -Times 0 -Exactly
            $global:NewsFake.Calls | Should -BeNullOrEmpty
            Test-Path -LiteralPath (Join-Path $TestDrive 'logs') | Should -BeFalse
            $run.Text | Should -Match 'WHATIF: the pack is checked and the plan printed; nothing is sent'
            $run.Text | Should -Match 'WhatIf: nothing was sent or written\. No sign-in and no request was made\.'
        }

        It 'the plan names each outlet and each article with its slug, section and steps' {
            $run = Invoke-Seed -Extra @{ WhatIf = $true }
            $run.Text | Should -Match "metro-desk-9: 'Metro Desk 9', skin newsline7, sections Local, Weather, Traffic, Community, paired with @MetroDesk9"
            $run.Text | Should -Match "courier-ledger: 'The Courier-Ledger', skin courier-ledger, sections Local, Government, Business, Opinion"
            $run.Text | Should -Match 'n01\s+courier-ledger/boil-water-advisory-covers-fairhaven-s-east-side-after-main-break\s+\[Local\]'
            $run.Text | Should -Match 'create the draft \(featured at rank 1\), publish'
            $run.Text | Should -Match 'create the draft, publish, revise \(correction\)'
            $run.Text | Should -Match 'create the draft, publish, revise \(update\)'
            $run.Text | Should -Match 'create the draft, publish, retract'
            foreach ($article in (Get-RealPack)['articles']) { $run.Text | Should -Match "(?m)^\s+$($article['key'])\s+$($article['outlet'])/" }
        }

        It 'a bad pack: every problem is printed, nothing is sent, exit 1' {
            $pack = Get-RealPack
            $pack['articles'][0]['category'] = 'Sports'
            $pack['articles'][1]['bodyHtml'] = '<p>only one</p>'
            $run = Invoke-Seed -Extra @{ WhatIf = $true; PackPath = (Save-Pack $pack) }
            $run.Code | Should -Be 1
            $run.Text | Should -Match "\[FAIL\] article 'n01'\.category: 'Sports' is not a section"
            $run.Text | Should -Match "\[FAIL\] article 'n02'\.bodyHtml: has 1 paragraph"
            $run.Text | Should -Match 'The news pack has 2 problem\(s\)\. Nothing was sent\.'
            Should -Invoke Invoke-WebRequest -Times 0 -Exactly
        }

        It 'the real script file: -WhatIf exits 0, a missing pack exits 1, and neither touches the network' {
            & $script:ScriptFile -WhatIf -ApiHost api.fake.test *>&1 | Out-Null
            $LASTEXITCODE | Should -Be 0
            & $script:ScriptFile -WhatIf -ApiHost api.fake.test -PackPath (Join-Path $TestDrive 'missing.json') *>&1 | Out-Null
            $LASTEXITCODE | Should -Be 1
            Should -Invoke Invoke-WebRequest -Times 0 -Exactly
        }

        It '<Value> is refused before anything else: no request, exit 1' -ForEach @(
            @{ Value = 'http://api.fake.test'; Why = 'plain http' }
            @{ Value = 'https://api.fake.test:8443'; Why = 'names a port' }
            @{ Value = 'https://user:pw@api.fake.test'; Why = 'is not a host name' }
            @{ Value = 'ftp://api.fake.test'; Why = 'is not a host name' }
        ) {
            $run = Invoke-Seed -Extra @{ ApiHost = $Value }
            $run.Code | Should -Be 1
            $run.Text | Should -Match $Why
            Should -Invoke Invoke-WebRequest -Times 0 -Exactly
        }
    }

    Describe 'A live run on an empty exercise' {
        It 'creates both outlets and all nine articles in the pack''s state, reads them back, and exits 0' {
            $run = Invoke-Seed
            $run.Code | Should -Be 0
            $run.Text | Should -Match 'NEWS SEEDED — 9 article\(s\): 9 changed by this run, 0 already as the pack says, 0 left alone with a warning; 2 outlet\(s\) created\.'
            @($global:NewsFake.Outlets | ForEach-Object { $_['slug'] }) | Should -Be @('metro-desk-9', 'courier-ledger')
            $global:NewsFake.Items.Count | Should -Be 9
            @($global:NewsFake.Items | Where-Object { $_.Dto['status'] -eq 'published' }).Count | Should -Be 8
            (Get-FakeItem 'n06').Dto['status'] | Should -Be 'retracted'
            (Get-FakeItem 'n01').Dto['featuredRank'] | Should -Be 1
            @($global:NewsFake.Items | Where-Object { $null -ne $_.Dto['featuredRank'] }).Count | Should -Be 1
            @((Get-FakeItem 'n03').Dto['revisionLog'] | ForEach-Object { $_['kind'] }) | Should -Be @('correction')
            (Get-FakeItem 'n03').Dto['bodyHtml'] | Should -Match 'limit of two jugs per household'
            @((Get-FakeItem 'n08').Dto['revisionLog'] | ForEach-Object { $_['kind'] }) | Should -Be @('update')
            (Get-FakeItem 'n09').Dto['payload']['breaking']['text'] | Should -Be 'Boil water advisory in effect for Fairhaven Zones 2, 3 and 4'
            $run.Text | Should -Match '9 of 9 article\(s\) answer the participant read as the pack says'
            $run.Text | Should -Match 'Reader: https://site\.fake\.test/news/metro-desk-9'
            $run.Text | Should -Match 'Staff:  https://site\.fake\.test/staff/content'
        }

        It 'publishes in pack order, so the last article of the pack is the newest' {
            Invoke-Seed | Out-Null
            $published = @($global:NewsFake.Calls | Where-Object { $_.Path -like '*/publish' } | ForEach-Object { ($_.Path -split '/')[3] })
            $expected = @((Get-RealPack)['articles'] | ForEach-Object { (Get-FakeItem $_['key']).Dto['id'] })
            $published | Should -Be $expected
        }

        It 'writes only with POST, only to the outlet and content-item routes, each exactly as often as the pack needs' {
            Invoke-Seed | Out-Null
            @($global:NewsFake.Calls.Method | Select-Object -Unique | Sort-Object) | Should -Be @('GET', 'POST')
            $writes = Get-Writes
            @($writes | Group-Object | Sort-Object Name | ForEach-Object { "$($_.Count) x $($_.Name)" }) | Should -Be @(
                '9 x POST /api/content-items'
                '9 x POST /api/content-items/{id}/publish'
                '1 x POST /api/content-items/{id}/retract'
                '2 x POST /api/content-items/{id}/revise'
                '2 x POST /api/outlets'
            )
            @($global:NewsFake.Calls | Where-Object { $_.Path -like '*exercise-settings*' -and $_.Method -ne 'GET' }) | Should -BeNullOrEmpty -Because 'the seed never enables a channel'
        }

        It 'publish sends empty options (no paired post, no alert); retract sends no body; revise sends kind, note, full fields and the version' {
            Invoke-Seed | Out-Null
            @($global:NewsFake.Calls | Where-Object { $_.Path -like '*/publish' } | ForEach-Object Body | Select-Object -Unique) | Should -Be '{}'
            ($global:NewsFake.Calls | Where-Object { $_.Path -like '*/retract' }).Body | Should -BeNullOrEmpty
            $revise = Get-Bodies '/revise$' | Where-Object { $_['kind'] -eq 'correction' }
            @($revise.Keys) | Should -Be @('kind', 'note', 'fields')
            $revise['note'] | Should -Be 'An earlier version of this story gave the wrong limit. It is two jugs per household, not four.'
            $revise['fields']['version'] | Should -Be 2 -Because 'created at 1, published to 2'
            $revise['fields']['headline'] | Should -Be 'County opens two free bottled water sites for east side residents'
            $revise['fields']['kind'] | Should -Be 'article'
            $revise['fields']['outletId'] | Should -Be ($global:NewsFake.Outlets | Where-Object { $_['slug'] -eq 'courier-ledger' })['id']
        }

        It 'signs in for the host''s exercise with { username, secret, exerciseId }, sends the token on every later call, and signs out last' {
            Invoke-Seed | Out-Null
            $calls = $global:NewsFake.Calls
            "$($calls[0].Method) $($calls[0].Path)" | Should -Be 'GET /api/exercise-context'
            $calls[0].Headers.ContainsKey('Authorization') | Should -BeFalse
            $calls[1].Path | Should -Be '/api/auth/staff/login'
            $login = $calls[1].Body | ConvertFrom-Json
            $login.username | Should -Be 'controller1'
            $login.secret | Should -Be $script:Secret
            $login.exerciseId | Should -Be $global:NewsFake.ExerciseId
            foreach ($call in @($calls | Select-Object -Skip 2)) { $call.Headers['Authorization'] | Should -BeExactly "Bearer $($global:NewsFake.Token)" }
            @($calls | ForEach-Object { "$($_.Scheme)://$($_.Host)" } | Select-Object -Unique) | Should -Be 'https://api.fake.test'
            $calls[-1].Path | Should -Be '/api/auth/logout'
        }

        It 'pairs the outlet with the persona the pack names; without that persona it warns and creates it unpaired' {
            Invoke-Seed | Out-Null
            ($global:NewsFake.Outlets | Where-Object { $_['slug'] -eq 'metro-desk-9' })['pairedPersonaId'] | Should -Be 'cccccccc-0000-4000-8000-000000000009'
            ($global:NewsFake.Outlets | Where-Object { $_['slug'] -eq 'courier-ledger' })['pairedPersonaId'] | Should -BeNullOrEmpty

            $global:NewsFake = New-NewsFake
            $global:NewsFake.Personas = @()
            $run = Invoke-Seed
            $run.Code | Should -Be 0
            $run.Text | Should -Match "\[WARN\] outlet 'metro-desk-9': no persona @MetroDesk9 in this exercise; the outlet is created without a paired account"
            ($global:NewsFake.Outlets | Where-Object { $_['slug'] -eq 'metro-desk-9' })['pairedPersonaId'] | Should -BeNullOrEmpty
        }
    }

    Describe 'Idempotent, resumable, and safe after a clear' {
        It 'a second run writes nothing at all and says so' {
            Invoke-Seed | Out-Null
            $global:NewsFake.Calls.Clear()
            $run = Invoke-Seed
            $run.Code | Should -Be 0
            Get-Writes | Should -BeNullOrEmpty
            $global:NewsFake.Items.Count | Should -Be 9
            $global:NewsFake.Outlets.Count | Should -Be 2
            $run.Text | Should -Match 'NEWS SEEDED — 9 article\(s\): 0 changed by this run, 9 already as the pack says'
            @([regex]::Matches($run.Text, 'already in the pack''s state; nothing sent')).Count | Should -Be 9
            $run.Text | Should -Match "outlet 'metro-desk-9' exists and is enabled"
        }

        It 'a run that failed half way resumes: the re-run does only what is missing and creates nothing twice' {
            $global:NewsFake.FailOnce['revise'] = @{ Status = 500; Body = 'The database is waking up.' }
            $first = Invoke-Seed
            $first.Code | Should -Be 1
            $first.Text | Should -Match "\[FAIL\] article 'n03' \('County opens two free bottled water sites for east side residents'\): could not revise\. The API answered HTTP 500: The database is waking up\."
            $first.Text | Should -Match 'NEWS NOT SEEDED — 1 problem\(s\) above\. Fix the cause and run the same command again: it resumes'
            $global:NewsFake.Items.Count | Should -Be 9 -Because 'the other articles were still seeded'

            $global:NewsFake.Calls.Clear()
            $second = Invoke-Seed
            $second.Code | Should -Be 0
            Get-Writes | Should -Be @('POST /api/content-items/{id}/revise')
            $global:NewsFake.Items.Count | Should -Be 9
            $second.Text | Should -Match 'n03  courier-ledger/county-opens-two-free-bottled-water-sites-for-east-side-residents: revise \(correction\)'
        }

        It 'a draft left by a stopped run is published, not created again' {
            $global:NewsFake.FailOnce['publish'] = @{ Status = 503; Body = 'Service unavailable.' }
            (Invoke-Seed).Code | Should -Be 1
            (Get-FakeItem 'n01').Dto['status'] | Should -Be 'draft'
            $global:NewsFake.Calls.Clear()
            (Invoke-Seed).Code | Should -Be 0
            Get-Writes | Should -Be @('POST /api/content-items/{id}/publish')
            (Get-FakeItem 'n01').Dto['status'] | Should -Be 'published'
        }

        It 'after a clear (the old items archived, their slugs still taken) it seeds fresh copies with -2 slugs, and the next run matches those' {
            Invoke-Seed | Out-Null
            foreach ($entry in $global:NewsFake.Items) { $entry.Deleted = $true }
            $run = Invoke-Seed
            $run.Code | Should -Be 0
            $live = @($global:NewsFake.Items | Where-Object { -not $_.Deleted })
            $live.Count | Should -Be 9
            foreach ($entry in $live) { $entry.Dto['slug'] | Should -Match '-2$' }
            $run.Text | Should -Match 'n01  courier-ledger/boil-water-advisory-covers-fairhaven-s-east-side-after-main-break-2: create the draft'
            $global:NewsFake.Outlets.Count | Should -Be 2 -Because 'the outlets are not archived by a clear and are not created twice'

            $global:NewsFake.Calls.Clear()
            (Invoke-Seed).Code | Should -Be 0
            Get-Writes | Should -BeNullOrEmpty
        }

        It 'an article a person retracted is left alone and reported; the run still passes' {
            Invoke-Seed | Out-Null
            (Get-FakeItem 'n02').Dto['status'] = 'retracted'
            $global:NewsFake.Calls.Clear()
            $run = Invoke-Seed
            $run.Code | Should -Be 0
            Get-Writes | Should -BeNullOrEmpty
            $run.Text | Should -Match '\[WARN\] n02  metro-desk-9/elm-street-closed-between-main-street-and-the-river-while-crews-dig: is RETRACTED on the server but the pack publishes it; left alone'
            $run.Text | Should -Match '1 left alone with a warning'
        }

        It 'a featured rank a person changed is put back to the pack''s; an article they featured is unfeatured' {
            Invoke-Seed | Out-Null
            (Get-FakeItem 'n01').Dto['featuredRank'] = $null
            (Get-FakeItem 'n05').Dto['featuredRank'] = 1
            $global:NewsFake.Calls.Clear()
            (Invoke-Seed).Code | Should -Be 0
            Get-Writes | Should -Be @('POST /api/content-items/{id}/feature', 'POST /api/content-items/{id}/feature')
            @(Get-Bodies '/feature$' | ForEach-Object { ConvertTo-Json -InputObject $_ -Compress }) | Should -Be @('{"rank":1}', '{"rank":null}')
            (Get-FakeItem 'n01').Dto['featuredRank'] | Should -Be 1
            (Get-FakeItem 'n05').Dto['featuredRank'] | Should -BeNullOrEmpty
        }

        It 'two live items matching one article: that article fails with both slugs named, nothing is written for it, the others are seeded' {
            Invoke-Seed | Out-Null
            $copy = Get-FakeItem 'n04'
            $twin = [ordered]@{}; foreach ($key in $copy.Dto.Keys) { $twin[$key] = $copy.Dto[$key] }
            $twin['id'] = [guid]::NewGuid().ToString(); $twin['slug'] = "$($copy.Dto['slug'])-2"
            $global:NewsFake.Items.Add([pscustomobject]@{ Dto = $twin; Deleted = $false })
            $global:NewsFake.Calls.Clear()
            $run = Invoke-Seed
            $run.Code | Should -Be 1
            $run.Text | Should -Match "\[FAIL\] article 'n04' .*: 2 live items in 'metro-desk-9' match it \(dry-skies-expected-for-crews-at-the-elm-street-break, dry-skies-expected-for-crews-at-the-elm-street-break-2\)"
            Get-Writes | Should -BeNullOrEmpty
        }
    }

    Describe 'Outlets that already exist' {
        It 'are used as they are: not created again, never edited' {
            Add-FakeOutlet -Slug 'metro-desk-9' -Categories 'Local', 'Weather', 'Traffic', 'Community', 'Sports' | Out-Null
            Add-FakeOutlet -Slug 'courier-ledger' -Categories 'Local', 'Government', 'Business', 'Opinion' -SkinKey 'courier-ledger' | Out-Null
            $run = Invoke-Seed
            $run.Code | Should -Be 0
            @(Get-Writes | Where-Object { $_ -like '*outlets*' }) | Should -BeNullOrEmpty
            @($global:NewsFake.Calls | Where-Object { $_.Path -eq '/api/personas' }) | Should -BeNullOrEmpty -Because 'no outlet had to be created'
            $run.Text | Should -Match '0 outlet\(s\) created'
        }

        It 'another skin on an existing outlet is a warning, left as it is' {
            Add-FakeOutlet -Slug 'metro-desk-9' -Categories 'Local', 'Weather', 'Traffic', 'Community' -SkinKey 'national-wire' | Out-Null
            $run = Invoke-Seed
            $run.Code | Should -Be 0
            $run.Text | Should -Match "\[WARN\] outlet 'metro-desk-9' exists and is enabled \(its skin is 'national-wire', the pack says 'newsline7'; left as it is\)"
            ($global:NewsFake.Outlets | Where-Object { $_['slug'] -eq 'metro-desk-9' })['skinKey'] | Should -Be 'national-wire'
        }

        It 'a DISABLED outlet stops the run before any article is written' {
            Add-FakeOutlet -Slug 'metro-desk-9' -Enabled $false -Categories 'Local', 'Weather', 'Traffic', 'Community' | Out-Null
            $run = Invoke-Seed
            $run.Code | Should -Be 1
            $run.Text | Should -Match "\[FAIL\] outlet 'metro-desk-9' exists, but it is DISABLED, so participants cannot read it\. This script never edits an existing outlet"
            $run.Text | Should -Match 'STOPPED at the outlets\. No article was written'
            @(Get-Writes | Where-Object { $_ -like '*content-items*' }) | Should -BeNullOrEmpty
            $global:NewsFake.Calls[-1].Path | Should -Be '/api/auth/logout'
        }

        It 'an outlet without a section an article needs stops the run and names the section' {
            Add-FakeOutlet -Slug 'metro-desk-9' -Categories 'Local', 'Weather' | Out-Null
            $run = Invoke-Seed
            $run.Code | Should -Be 1
            $run.Text | Should -Match "outlet 'metro-desk-9' exists, but it has no section named 'Community', 'Traffic' \(its sections: Local, Weather\)"
            @(Get-Writes | Where-Object { $_ -like '*content-items*' }) | Should -BeNullOrEmpty
        }

        It 'an outlet the API refuses to create stops the run with the API''s answer' {
            $global:NewsFake.FailAlways['outlet'] = @{ Status = 400; Body = 'skinKey is not a registered skin.' }
            $run = Invoke-Seed
            $run.Code | Should -Be 1
            $run.Text | Should -Match "\[FAIL\] outlet 'metro-desk-9' could not be created: POST /api/outlets answered HTTP 400: skinKey is not a registered skin\."
            @(Get-Writes | Where-Object { $_ -like '*content-items*' }) | Should -BeNullOrEmpty
        }
    }

    Describe 'News off, refusals and errors' {
        It 'news DISABLED for participants: a warning that says a planner turns it on; the seed still runs and passes' {
            $global:NewsFake.NewsEnabled = $false
            $run = Invoke-Seed
            $run.Code | Should -Be 0
            $run.Text | Should -Match '\[WARN\] the news channel is OFF for this exercise'
            $run.Text | Should -Match 'a PLANNER signs in at /staff/login, opens Exercise Settings, then Channels, ticks News and saves\. A controller cannot \(403\)'
            $global:NewsFake.Items.Count | Should -Be 9
        }

        It 'news enabled: says so' {
            (Invoke-Seed).Text | Should -Match '\[PASS\] the news channel is enabled for participants'
        }

        It 'a staff login that is not a controller (403): stops at the first write, says why, tries no other article' {
            $global:NewsFake.Role = 'planner'
            Add-FakeOutlet -Slug 'metro-desk-9' -Categories 'Local', 'Weather', 'Traffic', 'Community' | Out-Null
            Add-FakeOutlet -Slug 'courier-ledger' -Categories 'Local', 'Government', 'Business', 'Opinion' | Out-Null
            $run = Invoke-Seed
            $run.Code | Should -Be 1
            $run.Text | Should -Match "article 'n01' .*could not create\. The API answered HTTP 403 \(this staff login is not a CONTROLLER of the exercise; only a controller may write content\)"
            $run.Text | Should -Match 'STOPPED: the API refused this staff login\. The remaining articles were not tried\.'
            Get-Writes | Should -Be @('POST /api/content-items')
            $global:NewsFake.Calls[-1].Path | Should -Be '/api/auth/logout'
        }

        It 'a refusal (400) names the article and shows the API''s own words; the other articles go on' {
            $global:NewsFake.FailOnce['create'] = @{ Status = 400; Body = 'payload.breaking.text must be at most 120 characters.' }
            $run = Invoke-Seed
            $run.Code | Should -Be 1
            $run.Text | Should -Match "\[FAIL\] article 'n01' \('Boil water advisory covers Fairhaven's east side after main break'\): could not create\. The API answered HTTP 400: payload\.breaking\.text must be at most 120 characters\."
            $global:NewsFake.Items.Count | Should -Be 8
        }

        It 'sign-in refused (<Status>): exit 1, nothing written, the reason shown' -ForEach @(
            @{ Status = 401; Why = 'Sign-in was refused \(401\)' }
            @{ Status = 403; Why = 'is not assigned to exercise' }
            @{ Status = 429; Why = 'too many sign-in attempts' }
        ) {
            $global:NewsFake.LoginStatus = $Status
            $run = Invoke-Seed
            $run.Code | Should -Be 1
            $run.Text | Should -Match $Why
            $run.Text | Should -Match 'Nothing was written\.'
            Get-Writes | Should -BeNullOrEmpty
        }

        It 'no secret given (empty prompt): exit 1 before any sign-in' {
            $saved = $env:PULSE_STAFF_SECRET
            $env:PULSE_STAFF_SECRET = $null
            Mock Read-Host { [System.Security.SecureString]::new() }
            try { $run = Invoke-Seed } finally { $env:PULSE_STAFF_SECRET = $saved }
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'No secret given\. Nothing was written\.'
            Should -Invoke Read-Host -Times 1 -Exactly -ParameterFilter { $AsSecureString }
            @($global:NewsFake.Calls | Where-Object Path -eq '/api/auth/staff/login') | Should -BeNullOrEmpty
        }

        It 'a 429 waits the Retry-After and goes on' {
            $global:NewsFake.FailOnce['publish'] = @{ Status = 429; Body = $null; Headers = @{ 'Retry-After' = @('7') } }
            $run = Invoke-Seed
            $run.Code | Should -Be 0
            Should -Invoke Start-Sleep -Times 1 -Exactly -ParameterFilter { $Seconds -eq 7 }
            $run.Text | Should -Match '429 on POST /api/content-items/.*/publish: waiting 7s \(Retry-After\), retry 1/5'
            @($global:NewsFake.Items | Where-Object { $_.Dto['status'] -eq 'draft' }) | Should -BeNullOrEmpty
        }

        It 'a stale version on the revise (409 with the current item) is retried once with the server''s version' {
            $global:NewsFake.FailOnce['revise'] = @{ Status = 409; Body = [ordered]@{ status = 409; detail = 'Changed by someone else. Refresh to see the latest version.'; item = [ordered]@{ id = 'placeholder' } } }
            Mock Invoke-WebRequest {
                $fake = $global:NewsFake
                $path = ([Uri] [string] $Uri).AbsolutePath
                if ($path -like '*/revise' -and $fake.FailOnce.ContainsKey('revise')) {
                    # Someone edited the item meanwhile: the 409 carries the item at its new version.
                    $id = ($path -split '/')[3]
                    $entry = $fake.Items | Where-Object { $_.Dto['id'] -eq $id }
                    $entry.Dto['version'] = 7
                    $fake.FailOnce['revise'].Body['item'] = $entry.Dto
                }
                Invoke-FakeNewsWeb -Uri $Uri -Method $Method -Headers $Headers -Body $Body
            }
            $run = Invoke-Seed
            $run.Code | Should -Be 0
            $revises = Get-Bodies '/revise$' | Where-Object { $_['kind'] -eq 'correction' }
            @($revises | ForEach-Object { $_['fields']['version'] }) | Should -Be @(2, 7)
            @((Get-FakeItem 'n03').Dto['revisionLog']).Count | Should -Be 1
        }

        It 'an outlet holding 200 or more live items stops the run: a copy could be missed' {
            $global:NewsFake.ListCount = 200
            $run = Invoke-Seed
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'holds 200 or more live items, more than one read returns, so an existing copy of an article could be missed\. Clear the news first'
            @(Get-Writes | Where-Object { $_ -like '*content-items*' }) | Should -BeNullOrEmpty
            @($global:NewsFake.Calls | Where-Object { $_.Path -eq '/api/content-items' -and $_.Method -eq 'GET' } | ForEach-Object Query | Select-Object -First 1) | Should -Match '^\?channel=news&outlet=[0-9a-f-]{36}&limit=200$'
        }

        It 'no answer from the API: exit 1, a readable line, and it still tries to sign out' {
            Mock Invoke-WebRequest {
                if (([Uri] [string] $Uri).AbsolutePath -eq '/api/outlets/staff') { throw [System.Net.Http.HttpRequestException]::new('connection reset') }
                Invoke-FakeNewsWeb -Uri $Uri -Method $Method -Headers $Headers -Body $Body
            }
            $run = Invoke-Seed
            $run.Code | Should -Be 1
            $run.Text | Should -Match '\[FAIL\] No answer from the API to GET /api/outlets/staff: connection reset'
            $global:NewsFake.Calls[-1].Path | Should -Be '/api/auth/logout'
        }

        It 'no exercise bound to the host: exit 1 before the sign-in' {
            Mock Invoke-WebRequest { [pscustomobject]@{ StatusCode = 404; Content = ''; Headers = @{} } }
            $run = Invoke-Seed
            $run.Code | Should -Be 1
            $run.Text | Should -Match 'no exercise is bound to api\.fake\.test: GET /api/exercise-context answered 404'
            Should -Invoke Invoke-WebRequest -Times 1 -Exactly
        }

        It 'an article that does not read back as the pack says fails the run' {
            $global:NewsFake.FailAlways['read'] = @{ Status = 404; Body = 'Not found.' }
            $run = Invoke-Seed
            $run.Code | Should -Be 1
            $run.Text | Should -Match "article 'n01': the participant read \(GET /api/channels/news/content/courier-ledger/boil-water-advisory-covers-fairhaven-s-east-side-after-main-break\) should answer 200 with state published; got 404"
            $run.Text | Should -Match '0 of 9 article\(s\) answer the participant read'
        }
    }

    Describe 'Transcript and secrets' {
        It 'a live run writes demo-news-<timestamp>.log in the log folder; -NoTranscript writes none' {
            $logs = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
            (Invoke-Seed -Extra @{ NoTranscript = $false; LogDirectory = $logs }).Code | Should -Be 0
            $file = Get-ChildItem -LiteralPath $logs -Filter 'demo-news-*.log'
            @($file).Count | Should -Be 1
            $file.Name | Should -Match '^demo-news-\d{8}-\d{6}\.log$'
            $text = Get-Content -LiteralPath $file.FullName -Raw
            $text | Should -Match 'NEWS SEEDED'
            $text | Should -Not -Match ([regex]::Escape($script:Secret))
            $text | Should -Not -Match ([regex]::Escape($global:NewsFake.Token))

            $other = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
            Invoke-Seed -Extra @{ NoTranscript = $true; LogDirectory = $other } | Out-Null
            Test-Path -LiteralPath $other | Should -BeFalse
        }

        It 'never shows the secret or the token, in any stream or in $Error (with -Verbose -Debug, on success and on failure)' {
            $logs = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
            $texts = @(& $script:ScriptFile -ApiHost api.fake.test -NoTranscript -LogDirectory $logs -Verbose -Debug *>&1 | Out-String)
            $LASTEXITCODE | Should -Be 0
            $global:NewsFake.FailAlways['revise'] = @{ Status = 500; Body = 'boom' }
            foreach ($entry in $global:NewsFake.Items) { $entry.Deleted = $true }
            $texts += (& $script:ScriptFile -ApiHost api.fake.test -NoTranscript -LogDirectory $logs -Verbose -Debug *>&1 | Out-String)
            $LASTEXITCODE | Should -Be 1
            foreach ($needle in $script:Secret, $global:NewsFake.Token) {
                foreach ($text in $texts) { $text | Should -Not -Match ([regex]::Escape($needle)) }
                ($global:Error | Out-String) | Should -Not -Match ([regex]::Escape($needle))
            }
            # The secret goes only in the sign-in body.
            @($global:NewsFake.Calls | Where-Object { $_.Body -match [regex]::Escape($script:Secret) } | ForEach-Object Path | Select-Object -Unique) | Should -Be '/api/auth/staff/login'
        }

        It 'takes no secret parameter, and the script-level run splat carries every parameter' {
            $ast = [System.Management.Automation.Language.Parser]::ParseFile($script:ScriptFile, [ref] $null, [ref] $null)
            $parameters = @($ast.ParamBlock.Parameters | ForEach-Object { $_.Name.VariablePath.UserPath })
            $parameters | Should -Be @('PackPath', 'ApiHost', 'SiteUrl', 'StaffUsername', 'WhatIf', 'LogDirectory', 'NoTranscript')
            $splat = $ast.EndBlock.Statements |
                Where-Object { $_ -is [System.Management.Automation.Language.AssignmentStatementAst] -and $_.Left.VariablePath.UserPath -eq 'runArguments' } |
                Select-Object -First 1
            $keys = @($splat.Right.Expression.KeyValuePairs | ForEach-Object { $_.Item1.Value })
            foreach ($name in $parameters) { $keys | Should -Contain $name }
        }

        It 'the script holds no PUT, PATCH or DELETE: Invoke-PulseApi accepts GET and POST only' {
            { Invoke-PulseApi -BaseUrl 'https://api.fake.test' -Method DELETE -Path '/api/content-items/x' } | Should -Throw
            { Invoke-PulseApi -BaseUrl 'https://api.fake.test' -Method PUT -Path '/api/staff/exercise-settings' } | Should -Throw
            $global:NewsFake.Calls | Should -BeNullOrEmpty
            (Get-Content -LiteralPath $script:ScriptFile -Raw) | Should -Not -Match '(?i)azurewebsites\.net/|Authorization\s*=\s*"Bearer [A-Za-z0-9]'
        }
    }
}
