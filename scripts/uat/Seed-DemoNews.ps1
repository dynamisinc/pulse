#Requires -Version 7.0

<#
.SYNOPSIS
    Seeds the NEWS channel of the Pulse UAT demo exercise from the news pack: the two news outlets and their
    opening articles (published, one featured lead per outlet, one breaking, one corrected, one updated, one
    retracted).

.DESCRIPTION
    Reads docs/demo/pack/news-pack.json (pulse.demonewspack.v1), checks it against the server's own rules before
    anything is sent, then, as a staff CONTROLLER:

      1. Makes sure each outlet in the pack exists (GET /api/outlets/staff?channel=news). A missing outlet is
         created (POST /api/outlets), enabled, with the pack's name, tagline, skin and sections, and paired with
         the persona the pack names when that handle exists in the exercise. An outlet that already exists is
         never edited: if it is disabled, or lacks a section an article needs, the run stops and says so.
      2. For each article, in pack order: creates the draft (POST /api/content-items, marked as this script's
         own), publishes it (POST .../publish with empty options: no paired post, no alert),
         applies the pack's revision (POST .../revise: update, correction or silent_rewrite), sets or clears the
         featured rank (POST .../feature), and retracts it when the pack says so (POST .../retract).
      3. Reads every article back the way a participant's page does (GET /api/channels/news/content/{outlet}/{slug}).

    IDEMPOTENT. The server makes an article's slug from its headline and the client cannot set it, so an article
    is matched by its outlet and that slug: a live item in the same outlet whose slug is the headline's slug, or
    that slug with the server's -2, -3 ... suffix (which the server adds when an archived item still holds the
    plain one). Each run reads the server first and only does what is still missing, so running the same command
    again after a failure resumes where it stopped, and a run against a fully seeded exercise writes nothing.
    There is no -Resume switch: a re-run IS the resume. An article that a human retracted or scheduled is left
    alone and reported. Two live items matching one pack article stop that article with an error.

    ONLY ITS OWN ARTICLES. Every draft this script creates carries a mark the staff page never sets and keeps
    through later edits: externalSource 'pulse-demo-news' and an externalRef that starts with the pack key. A
    live item with a pack article's slug is taken up only when it carries that mark for that key AND still reads
    as the pack says (the pack's text, or the pack's revised text; compared by their words, so the server's own
    tidying of spaces and markup is not mistaken for an edit). Anything else stops that article with an error
    and nothing is written to it: an article a person wrote under the same headline is never revised, re-ranked
    or retracted, and a draft this script did not create is never published. Clear the news first
    (Clear-DemoContent.ps1), or rename or delete that article, then run again.

    SCENARIO TIME AND ORDER. The server stamps a publish with the scenario clock's time when the clock runs;
    with the clock stopped it uses the exercise's stored scenario time, the SAME instant for every article
    (wall-clock UTC only when the exercise has none). A demo reset clears the clock, and the engine loop
    starts it again within seconds, from the moment of the reset or the exercise's stored scenario time (#1018),
    so in the reset's own order the clock is running by the time this script seeds. The client cannot backdate
    an article. So nothing here relies on time:
      - The LEAD of each outlet's page is its newest FEATURED story, else its newest story. The pack features
        exactly one article per outlet (the pack check enforces it), so the lead is the same whatever the clock.
      - The order of the OTHER stories is newest first. With the clock stopped they all carry one time and the
        server breaks the tie by item id: stable from one read to the next, but arbitrary, and different after
        each seed. The run says so when it happens. For a natural newest-first order (pack order, last = newest),
        seed while the scenario clock is running.

    LIFECYCLE. The lifecycle gate (ExerciseLifecycleGatingMiddleware) covers a fixed list of participant routes.
    The staff content and outlet routes this script writes to are not on it, and the gate lets a staff session
    through on the routes that are (/api/personas, which this script reads). So no lifecycle state blocks the
    seed: staged, live and paused (the states a demo reset can meet) all take every write.

    -WhatIf checks the pack and prints the plan. It makes NO network call of any kind: no sign-in, no request.

    NOT DONE HERE. Turning the news channel on for participants is a PLANNER action (Exercise Settings →
    Channels → News); a controller cannot do it. This script only warns when news is off. It never enables a
    channel, never edits an existing outlet, and never deletes anything: Clear-DemoContent.ps1 archives news.

    SECRETS. The staff secret comes from $env:PULSE_STAFF_SECRET if set. Otherwise the script asks for it with a
    hidden prompt. It is never a parameter, never printed and never written to the transcript; the session token
    stays in memory and the session is signed out at the end.

    A transcript of a live run goes to scripts/uat/logs/demo-news-<yyyyMMdd-HHmmss>.log (git-ignored), unless
    -NoTranscript (Invoke-DemoReset.ps1 passes it: its own transcript already holds this output).

.PARAMETER PackPath
    The news pack. Default docs/demo/pack/news-pack.json.

.PARAMETER ApiHost
    The API's host name, which the exercise is bound to. An https URL is accepted and reduced to its host; http://
    and an explicit port are refused before anything is sent (https on 443 only).

.PARAMETER SiteUrl
    The participant site, used only to print the reader links.

.PARAMETER StaffUsername
    A staff CONTROLLER of the exercise (a planner or an evaluator gets 403 on every write).

.PARAMETER WhatIf
    Check the pack and print the plan. No network call, no sign-in, nothing written.

.PARAMETER LogDirectory
    Where the transcript goes. Default scripts/uat/logs.

.PARAMETER NoTranscript
    Do not write a transcript.

.EXAMPLE
    pwsh scripts/uat/Seed-DemoNews.ps1 -WhatIf

.EXAMPLE
    pwsh scripts/uat/Seed-DemoNews.ps1

.EXAMPLE
    $env:PULSE_STAFF_SECRET = Get-Clipboard; pwsh scripts/uat/Seed-DemoNews.ps1; $env:PULSE_STAFF_SECRET = $null
#>
[CmdletBinding()]
param(
    [string] $PackPath = (Join-Path $PSScriptRoot '../../docs/demo/pack/news-pack.json'),
    # UAT defaults, the same as the other UAT scripts. The exercise is bound to the API's own host.
    [ValidateNotNullOrEmpty()] [string] $ApiHost = 'app-pulse-api-uat-dynamis.azurewebsites.net',
    [string] $SiteUrl = 'https://pulse-uat.cobrasoftware.com',
    [ValidateNotNullOrEmpty()] [string] $StaffUsername = 'controller1',
    [switch] $WhatIf,
    [string] $LogDirectory = (Join-Path $PSScriptRoot 'logs'),
    [switch] $NoTranscript
)

$ErrorActionPreference = 'Stop'
$PSDefaultParameterValues = @{}

# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
# The server's rules, mirrored so a bad pack is refused before anything is sent
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════

$script:NewsPackSchema = 'pulse.demonewspack.v1'
$script:NewsChannel = 'news'
# ContentWriteRequest limits (Features/Channels/Contracts/ChannelContentDtos.cs) and Outlet limits
# (Data/Entities/Outlet.cs, Features/Channels/Outlets/OutletWriteValidator.cs).
$script:NewsLimits = @{
    Headline = 300; Dek = 600; Kicker = 80; Category = 80; BylineName = 160; Note = 1000; BodyHtml = 400000
    OutletName = 120; OutletTagline = 200; OutletSkinKey = 64; OutletCategories = 20; OutletCategory = 40
    BreakingText = 120; DatelinePlace = 80; DatelineAgency = 40; SlugCode = 48
    # The server's slug is at most 80 characters and gains -2, -3 ... after a clear. 70 leaves that suffix room
    # without the server cutting the stem, so a re-seeded article is still matched by its slug.
    SlugStem = 70
    MinParagraphs = 3; MaxParagraphs = 6
}
# The article-rich body profile (Features/News/ArticleBodyProfile.cs) also allows a, figure, figcaption and
# pulse-post. Those need a link policy or a server id (media, post), so the pack may not use them.
$script:NewsBodyElements = @('p', 'br', 'strong', 'em', 'h2', 'h3', 'ul', 'ol', 'li', 'blockquote', 'cite')
$script:NewsStoryTypes = @('breaking_hard_news', 'follow_up', 'human_interest', 'press_conference_recap')
$script:NewsRevisionKinds = @('update', 'correction', 'silent_rewrite')
$script:NewsPayloadKeys = @('breaking', 'dateline', 'slugCode', 'storyType')
$script:NewsRevisionFields = @('headline', 'dek', 'kicker', 'category', 'bylineName', 'bodyHtml', 'payload')
$script:NewsOutletKeys = @('slug', 'name', 'tagline', 'skinKey', 'pairedHandle', 'categories')
$script:NewsArticleKeys = @('key', 'outlet', 'category', 'kicker', 'headline', 'dek', 'bylineName', 'bodyHtml', 'payload', 'featuredRank', 'revision', 'retract')
# The staff list answers at most 200 items (StaffContentService.MaxListLimit) and has no cursor.
$script:NewsListLimit = 200
# The mark on every item this script creates. ContentWriteRequest.externalSource / externalRef are staff-only,
# set together, at most 32 and 128 characters, unique per exercise INCLUDING archived rows (so the ref ends in a
# fresh id each time), and a later edit that sends neither keeps the stored pair
# (ContentPublishService.Fields.cs: "omitting BOTH keeps the stored pair"). The staff page never sets them.
$script:NewsSeedSource = 'pulse-demo-news'
# What is compared to tell an edited article from the pack's own: the fields a participant reads.
$script:NewsComparedFields = @('headline', 'dek', 'kicker', 'category', 'bylineName', 'bodyHtml', 'breaking')
$script:MaxRateLimitRetries = 5

function Write-NewsLine {
    param([Parameter(Mandatory)] [ValidateSet('PASS', 'WARN', 'FAIL', 'INFO', 'SKIP')] [string] $Status, [Parameter(Mandatory)] [string] $Text)
    $color = @{ PASS = 'Green'; WARN = 'Yellow'; FAIL = 'Red'; INFO = 'Gray'; SKIP = 'DarkGray' }[$Status]
    Write-Host ('  [{0}] {1}' -f $Status, $Text) -ForegroundColor $color
}

function Get-PrintableText {
    <# Server text made safe for the console: control and format characters removed, cut to -Max characters. #>
    param([AllowNull()] [object] $Value, [int] $Max = 0)
    $text = ([string] $Value) -replace '[\t\r\n]', ' ' -replace '[\p{Cc}\p{Cf}]', ''
    if ($Max -gt 1 -and $text.Length -gt $Max) { $text = $text.Substring(0, $Max - 1) + '…' }
    return $text
}

function Get-JsonList {
    <# The elements of a JSON array, one per pipeline item; nothing for an empty or missing one. Wrap the call in @(). #>
    param([AllowNull()] [object] $Value)
    if ($null -eq $Value) { return }
    foreach ($element in @($Value)) { if ($null -ne $element) { $element } }
}

function Get-CodePointCount {
    <# Length in Unicode code points (the article payload's limits count them). #>
    param([AllowNull()] [string] $Text)
    $count = 0
    if ($Text) { foreach ($rune in $Text.EnumerateRunes()) { $count++ } }
    return $count
}

function Get-NewsBaseSlug {
    <#
    .SYNOPSIS
        The slug the server derives from a headline (ContentPublishService.BaseSlug): diacritics folded, ASCII
        letters and digits lower-cased, every other run of characters one hyphen, at most 80, "item" when empty.
    #>
    param([AllowNull()] [string] $Headline)
    $builder = [System.Text.StringBuilder]::new()
    foreach ($c in ([string] $Headline).Normalize([System.Text.NormalizationForm]::FormD).ToCharArray()) {
        if ([System.Globalization.CharUnicodeInfo]::GetUnicodeCategory($c) -eq [System.Globalization.UnicodeCategory]::NonSpacingMark) { continue }
        if ([char]::IsAsciiLetterOrDigit($c)) { [void] $builder.Append([char]::ToLowerInvariant($c)) }
        elseif ($builder.Length -gt 0 -and $builder[$builder.Length - 1] -ne '-') { [void] $builder.Append('-') }
        if ($builder.Length -ge 80) { break }
    }
    $slug = $builder.ToString().Trim('-')
    if ($slug.Length -eq 0) { return 'item' }
    return $slug
}

function Get-NewsTextError {
    <# One plain-text field: a string, single line, no markup, no invisible characters, within its length. $null when fine. #>
    param([string] $Where, [AllowNull()] [object] $Value, [int] $Max, [switch] $Required, [switch] $CodePoints)
    if ($null -eq $Value) {
        if ($Required) { return "${Where}: required." }
        return $null
    }
    if ($Value -isnot [string]) { return "${Where}: must be text." }
    $text = $Value.Trim()
    if ($text.Length -eq 0) {
        if ($Required) { return "${Where}: required (it is empty)." }
        return "${Where}: is empty; leave the field out instead."
    }
    if ($text -ne $Value) { return "${Where}: starts or ends with a space." }
    if ($text -match '[<>]') { return "${Where}: holds < or >. The server strips markup from this field, so the pack may not carry any." }
    if ($text -match '[\p{Cc}\p{Cf}]') { return "${Where}: holds a line break, a tab or an invisible character. It must be one line of plain text." }
    $length = if ($CodePoints) { Get-CodePointCount $text } else { $text.Length }
    if ($length -gt $Max) { return "${Where}: is $length characters; the server allows $Max." }
    return $null
}

function Get-NewsBodyErrors {
    <#
    .SYNOPSIS
        The problems in one article body. The server's sanitizer silently strips what its profile does not allow
        (Features/News/ArticleBodyProfile.cs), so a body the pack author did not intend would publish without an
        error. This refuses it instead: only the listed elements, lower-case, properly nested, no attributes (but
        blockquote class="pull-quote"), no stray < or >, and 3 to 6 paragraphs.
    #>
    param([string] $Where, [AllowNull()] [object] $Html)
    if ($Html -isnot [string] -or -not $Html.Trim()) { return @("${Where}: required.") }
    $errors = [System.Collections.Generic.List[string]]::new()
    if ($Html.Length -gt $script:NewsLimits.BodyHtml) { $errors.Add("${Where}: is $($Html.Length) characters; the server allows $($script:NewsLimits.BodyHtml).") }
    if ($Html -match '[\p{Cc}\p{Cf}]') { $errors.Add("${Where}: holds a line break, a tab or an invisible character. Write the body on one line.") }
    $stack = [System.Collections.Generic.Stack[string]]::new()
    $paragraphs = 0
    $position = 0
    foreach ($match in [regex]::Matches($Html, '<[^<>]*>')) {
        $between = $Html.Substring($position, $match.Index - $position)
        if ($between -match '[<>]') { $errors.Add("${Where}: a stray < or > near '$(Get-PrintableText $between -Max 40)'. Write &lt; or &gt;."); break }
        if ($between.Trim() -and $stack.Count -eq 0) { $errors.Add("${Where}: text outside any element near '$(Get-PrintableText $between.Trim() -Max 40)'. Put it in a <p>.") }
        $position = $match.Index + $match.Length
        $tag = $match.Value
        if ($tag -cnotmatch '^<(?<close>/?)(?<name>[a-z][a-z0-9-]*)(?<attributes>(?:\s[^<>]*?)?)\s*(?<self>/?)>$') { $errors.Add("${Where}: '$tag' is not a tag the pack may use (lower-case element names only)."); continue }
        $name = $Matches['name']
        $attributes = $Matches['attributes'].Trim()
        if ($name -notin $script:NewsBodyElements) { $errors.Add("${Where}: <$name> is not allowed. Use only: $($script:NewsBodyElements -join ', ')."); continue }
        if ($Matches['close']) {
            if ($attributes -or $Matches['self']) { $errors.Add("${Where}: '$tag' is not a valid closing tag.") }
            if ($stack.Count -eq 0 -or $stack.Peek() -ne $name) { $errors.Add("${Where}: '$tag' closes nothing, or closes out of order."); continue }
            [void] $stack.Pop()
            continue
        }
        if ($attributes -and -not ($name -eq 'blockquote' -and $attributes -ceq 'class="pull-quote"')) { $errors.Add("${Where}: '$tag' carries an attribute. Only <blockquote class=`"pull-quote`"> may.") }
        if ($name -eq 'p') {
            if ($stack.Count -gt 0 -and $stack.Contains('p')) { $errors.Add("${Where}: a <p> inside another <p>.") }
            $paragraphs++
        }
        if ($name -eq 'br') { continue }
        if ($Matches['self']) { $errors.Add("${Where}: '$tag' is self-closing; only <br> may be."); continue }
        $stack.Push($name)
    }
    $rest = $Html.Substring($position)
    if ($rest -match '[<>]') { $errors.Add("${Where}: a stray < or > near '$(Get-PrintableText $rest -Max 40)'.") }
    elseif ($rest.Trim()) { $errors.Add("${Where}: text after the last element near '$(Get-PrintableText $rest.Trim() -Max 40)'.") }
    if ($stack.Count -gt 0) { $errors.Add("${Where}: <$($stack.Peek())> is never closed.") }
    if ($paragraphs -lt $script:NewsLimits.MinParagraphs -or $paragraphs -gt $script:NewsLimits.MaxParagraphs) {
        $errors.Add("${Where}: has $paragraphs paragraph(s); a pack article has $($script:NewsLimits.MinParagraphs) to $($script:NewsLimits.MaxParagraphs) short ones.")
    }
    return @($errors)
}

function Get-NewsPayloadErrors {
    <# The article payload's rules (Features/News/ArticlePayloadReader.cs): known keys only, plain one-line text. #>
    param([string] $Where, [AllowNull()] [object] $Payload)
    if ($null -eq $Payload) { return @() }
    if ($Payload -isnot [System.Collections.IDictionary]) { return @("${Where}: must be an object.") }
    $errors = [System.Collections.Generic.List[string]]::new()
    foreach ($key in $Payload.Keys) { if ($key -cnotin $script:NewsPayloadKeys) { $errors.Add("${Where}.${key}: unknown key; the server refuses it. Known: $($script:NewsPayloadKeys -join ', ').") } }
    $add = { param($problem) if ($problem) { $errors.Add($problem) } }
    if ($Payload.Contains('breaking') -and $null -ne $Payload['breaking']) {
        $breaking = $Payload['breaking']
        if ($breaking -isnot [System.Collections.IDictionary]) { $errors.Add("${Where}.breaking: must be an object { text } or null.") }
        else {
            foreach ($key in $breaking.Keys) { if ($key -cne 'text') { $errors.Add("${Where}.breaking.${key}: unknown key.") } }
            & $add (Get-NewsTextError "${Where}.breaking.text" $breaking['text'] $script:NewsLimits.BreakingText -Required -CodePoints)
        }
    }
    if ($Payload.Contains('dateline') -and $null -ne $Payload['dateline']) {
        $dateline = $Payload['dateline']
        if ($dateline -isnot [System.Collections.IDictionary]) { $errors.Add("${Where}.dateline: must be an object { place, agency } or null.") }
        else {
            foreach ($key in $dateline.Keys) { if ($key -cnotin 'place', 'agency') { $errors.Add("${Where}.dateline.${key}: unknown key.") } }
            & $add (Get-NewsTextError "${Where}.dateline.place" $dateline['place'] $script:NewsLimits.DatelinePlace -Required -CodePoints)
            & $add (Get-NewsTextError "${Where}.dateline.agency" $dateline['agency'] $script:NewsLimits.DatelineAgency -CodePoints)
        }
    }
    if ($Payload.Contains('slugCode')) { & $add (Get-NewsTextError "${Where}.slugCode" $Payload['slugCode'] $script:NewsLimits.SlugCode -Required -CodePoints) }
    if ($Payload.Contains('storyType') -and $Payload['storyType'] -cnotin $script:NewsStoryTypes) {
        $errors.Add("${Where}.storyType: must be one of $($script:NewsStoryTypes -join ', ').")
    }
    return @($errors)
}

function Get-NewsFieldErrors {
    <# The write fields of one article (or of a revision's fields): the text limits, the body and the payload. #>
    param([string] $Where, [System.Collections.IDictionary] $Fields, [switch] $Complete)
    $errors = [System.Collections.Generic.List[string]]::new()
    $limits = $script:NewsLimits
    $add = { param($problem) if ($problem) { $errors.Add($problem) } }
    if ($Complete -or $Fields.Contains('headline')) { & $add (Get-NewsTextError "$Where.headline" $Fields['headline'] $limits.Headline -Required) }
    if ($Complete -or $Fields.Contains('category')) { & $add (Get-NewsTextError "$Where.category" $Fields['category'] $limits.Category -Required) }
    if ($Fields.Contains('dek')) { & $add (Get-NewsTextError "$Where.dek" $Fields['dek'] $limits.Dek) }
    if ($Fields.Contains('kicker')) { & $add (Get-NewsTextError "$Where.kicker" $Fields['kicker'] $limits.Kicker) }
    if ($Fields.Contains('bylineName')) { & $add (Get-NewsTextError "$Where.bylineName" $Fields['bylineName'] $limits.BylineName) }
    if ($Complete -or $Fields.Contains('bodyHtml')) { foreach ($problem in @(Get-NewsBodyErrors "$Where.bodyHtml" $Fields['bodyHtml'])) { $errors.Add($problem) } }
    if ($Fields.Contains('payload')) { foreach ($problem in @(Get-NewsPayloadErrors "$Where.payload" $Fields['payload'])) { $errors.Add($problem) } }
    return @($errors)
}

function Test-NewsPack {
    <#
    .SYNOPSIS
        Every problem in a news pack, as readable lines; none when the pack is fit to send. Offline: it reads only
        the pack. It mirrors the server's rules (so a refusal is caught here) and adds the pack's own: unique keys,
        an article's section must be one of its outlet's, slugs must stay matchable, a retracted article cannot
        be featured, and each outlet features exactly one article (its lead, whatever the clock).
    #>
    param([AllowNull()] [object] $Pack)
    $errors = [System.Collections.Generic.List[string]]::new()
    if ($Pack -isnot [System.Collections.IDictionary]) { return @('The pack is not a JSON object.') }
    if ($Pack['schema'] -cne $script:NewsPackSchema) { $errors.Add("schema: must be '$($script:NewsPackSchema)'.") }
    foreach ($key in $Pack.Keys) { if ($key -cnotin '$schema', 'schema', 'county', 'outlets', 'articles') { $errors.Add("${key}: unknown key.") } }
    $limits = $script:NewsLimits

    $outlets = @{}
    $outletList = @(Get-JsonList $Pack['outlets'])
    if ($outletList.Count -eq 0) { $errors.Add('outlets: at least one outlet is required.') }
    for ($i = 0; $i -lt $outletList.Count; $i++) {
        $outlet = $outletList[$i]
        $where = "outlets[$i]"
        if ($outlet -isnot [System.Collections.IDictionary]) { $errors.Add("${where}: must be an object."); continue }
        foreach ($key in $outlet.Keys) { if ($key -cnotin $script:NewsOutletKeys) { $errors.Add("$where.${key}: unknown key.") } }
        $slug = $outlet['slug']
        if ($slug -isnot [string] -or $slug -cnotmatch '^[a-z0-9-]{1,80}$' -or $slug -ceq 'staff') { $errors.Add("$where.slug: must be 1 to 80 of a-z, 0-9 and hyphen, and not 'staff'."); continue }
        $where = "outlet '$slug'"
        if ($outlets.ContainsKey($slug)) { $errors.Add("${where}: listed twice."); continue }
        $outlets[$slug] = $outlet
        foreach ($problem in @(
                (Get-NewsTextError "$where.name" $outlet['name'] $limits.OutletName -Required)
                (Get-NewsTextError "$where.tagline" $outlet['tagline'] $limits.OutletTagline)
                (Get-NewsTextError "$where.pairedHandle" $outlet['pairedHandle'] 64)
            )) { if ($problem) { $errors.Add($problem) } }
        if ($outlet['skinKey'] -isnot [string] -or $outlet['skinKey'] -cnotmatch "^[a-z0-9-]{1,$($limits.OutletSkinKey)}$") { $errors.Add("$where.skinKey: must be 1 to $($limits.OutletSkinKey) of a-z, 0-9 and hyphen.") }
        $categories = @(Get-JsonList $outlet['categories'])
        if ($categories.Count -eq 0 -or $categories.Count -gt $limits.OutletCategories) { $errors.Add("$where.categories: 1 to $($limits.OutletCategories) sections are required.") }
        $seen = @{}
        foreach ($category in $categories) {
            $problem = Get-NewsTextError "$where.categories" $category $limits.OutletCategory -Required
            if ($problem) { $errors.Add($problem); continue }
            if ($seen.ContainsKey($category.ToLowerInvariant())) { $errors.Add("$where.categories: '$category' is listed twice (ignoring case).") }
            $seen[$category.ToLowerInvariant()] = $true
        }
    }

    $keys = @{}
    $ranks = @{}
    $slugs = @{}      # outlet slug -> list of @{ Key; Slug }
    $leads = @{}      # outlet slug -> the key of its one featured article
    $readable = @{}   # outlet slug -> it has an article that stays published
    $articleList = @(Get-JsonList $Pack['articles'])
    if ($articleList.Count -eq 0) { $errors.Add('articles: at least one article is required.') }
    for ($i = 0; $i -lt $articleList.Count; $i++) {
        $article = $articleList[$i]
        $where = "articles[$i]"
        if ($article -isnot [System.Collections.IDictionary]) { $errors.Add("${where}: must be an object."); continue }
        $key = $article['key']
        if ($key -isnot [string] -or $key -notmatch '^[A-Za-z0-9_-]{1,40}$') { $errors.Add("$where.key: must be 1 to 40 letters, digits, _ or -."); continue }
        $where = "article '$key'"
        if ($keys.ContainsKey($key.ToLowerInvariant())) { $errors.Add("${where}: key used twice (ignoring case)."); continue }
        $keys[$key.ToLowerInvariant()] = $true
        foreach ($name in $article.Keys) { if ($name -cnotin $script:NewsArticleKeys) { $errors.Add("$where.${name}: unknown key.") } }
        foreach ($problem in @(Get-NewsFieldErrors $where $article -Complete)) { $errors.Add($problem) }

        $outlet = $outlets[[string] $article['outlet']]
        if (-not $outlet) { $errors.Add("$where.outlet: '$(Get-PrintableText $article['outlet'] -Max 60)' is not an outlet of this pack.") }
        elseif ($article['category'] -is [string] -and $article['category'] -cnotin @(Get-JsonList $outlet['categories'])) {
            $errors.Add("$where.category: '$($article['category'])' is not a section of outlet '$($article['outlet'])' (exact spelling and case: the section page filters on it).")
        }

        if ($article.Contains('featuredRank') -and $null -ne $article['featuredRank']) {
            $rank = $article['featuredRank']
            if (($rank -isnot [int] -and $rank -isnot [long]) -or $rank -lt 1 -or $rank -gt 1000) { $errors.Add("$where.featuredRank: must be a whole number from 1.") }
            elseif ($ranks.ContainsKey([long] $rank)) { $errors.Add("$where.featuredRank: rank $rank is already used by article '$($ranks[[long] $rank])'.") }
            else { $ranks[[long] $rank] = $key }
            if ($article['retract'] -eq $true) { $errors.Add("${where}: is both featured and retracted. A retracted article cannot be featured.") }
            elseif ($outlet) {
                # The outlet page leads with its NEWEST featured story. Two featured stories would make the lead
                # depend on publish time, which is one instant for every article while the clock is stopped.
                if ($leads.ContainsKey([string] $article['outlet'])) { $errors.Add("$where.featuredRank: outlet '$($article['outlet'])' already features article '$($leads[[string] $article['outlet']])'. Feature one article per outlet: its page leads with the newest featured story, and with the scenario clock stopped every seeded story carries the same time.") }
                else { $leads[[string] $article['outlet']] = $key }
            }
        }
        if ($outlet -and $article['retract'] -ne $true) { $readable[[string] $article['outlet']] = $true }
        if ($article.Contains('retract') -and $article['retract'] -isnot [bool]) { $errors.Add("$where.retract: must be true or false.") }

        if ($article.Contains('revision') -and $null -ne $article['revision']) {
            $revision = $article['revision']
            if ($revision -isnot [System.Collections.IDictionary]) { $errors.Add("$where.revision: must be an object { kind, note, fields }.") }
            else {
                foreach ($name in $revision.Keys) { if ($name -cnotin 'kind', 'note', 'fields') { $errors.Add("$where.revision.${name}: unknown key.") } }
                $kind = $revision['kind']
                if ($kind -cnotin $script:NewsRevisionKinds) { $errors.Add("$where.revision.kind: must be one of $($script:NewsRevisionKinds -join ', ').") }
                # The server takes a revise without a note; the staff page requires one for an update or a correction
                # (participants read it), and so does the pack.
                $problem = Get-NewsTextError "$where.revision.note" $revision['note'] $limits.Note -Required:($kind -cin 'update', 'correction')
                if ($problem) { $errors.Add($problem) }
                $fields = $revision['fields']
                if ($fields -isnot [System.Collections.IDictionary] -or $fields.Count -eq 0) { $errors.Add("$where.revision.fields: must name at least one changed field ($($script:NewsRevisionFields -join ', ')).") }
                else {
                    foreach ($name in $fields.Keys) { if ($name -cnotin $script:NewsRevisionFields) { $errors.Add("$where.revision.fields.${name}: cannot be revised from the pack. Use: $($script:NewsRevisionFields -join ', ').") } }
                    foreach ($problem in @(Get-NewsFieldErrors "$where.revision.fields" $fields)) { $errors.Add($problem) }
                    if ($outlet -and $fields['category'] -is [string] -and $fields['category'] -cnotin @(Get-JsonList $outlet['categories'])) {
                        $errors.Add("$where.revision.fields.category: '$($fields['category'])' is not a section of outlet '$($article['outlet'])'.")
                    }
                }
            }
        }

        if ($article['headline'] -is [string] -and $outlet) {
            $slug = Get-NewsBaseSlug $article['headline']
            if ($slug.Length -gt $limits.SlugStem) { $errors.Add("$where.headline: its slug '$slug' is $($slug.Length) characters; keep it to $($limits.SlugStem) so a re-seeded copy (slug-2, slug-3 ...) is still matched. Shorten the headline.") }
            if (-not $slugs.ContainsKey($article['outlet'])) { $slugs[$article['outlet']] = [System.Collections.Generic.List[object]]::new() }
            foreach ($other in $slugs[$article['outlet']]) {
                if ($slug -match "^$([regex]::Escape($other.Slug))(-\d+)?$" -or $other.Slug -match "^$([regex]::Escape($slug))(-\d+)?$") {
                    $errors.Add("$where.headline: its slug '$slug' would be confused with article '$($other.Key)' ('$($other.Slug)') in the same outlet. Articles are matched by outlet and slug; change one headline.")
                }
            }
            $slugs[$article['outlet']].Add([pscustomobject]@{ Key = $key; Slug = $slug })
        }
    }
    foreach ($slug in $outlets.Keys) {
        if ($readable.ContainsKey($slug) -and -not $leads.ContainsKey($slug)) { $errors.Add("outlet '$slug': none of its articles is featured. Give one a featuredRank: without a featured story the page leads with the newest one, which is arbitrary while the scenario clock is stopped.") }
    }
    return @($errors)
}

function Read-NewsPack {
    <# Loads and checks the pack. Returns @{ Pack; Errors } (Pack is $null when the file cannot be read). #>
    param([string] $Path)
    try {
        if (-not $Path) { throw 'no -PackPath given' }
        if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw "no file at '$Path'" }
        $text = Get-Content -LiteralPath $Path -Raw -ErrorAction Stop
        try { $pack = ConvertFrom-Json -InputObject $text -AsHashtable -NoEnumerate -Depth 20 -ErrorAction Stop } catch { throw "'$Path' is not valid JSON" }
    }
    catch { return [pscustomobject]@{ Pack = $null; Errors = @("The news pack could not be loaded: $(Get-PrintableText $_.Exception.Message -Max 300).") } }
    return [pscustomobject]@{ Pack = $pack; Errors = @(Test-NewsPack -Pack $pack) }
}

# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
# The plan: what one article still needs, from what the server holds
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════

function Get-NewsRank {
    <# A featured rank as [int], or $null. #>
    param([AllowNull()] [object] $Value)
    if ($null -eq $Value) { return $null }
    return [int] $Value
}

function Find-NewsArticleMatch {
    <#
    .SYNOPSIS
        The live items that ARE this pack article: same outlet, and a slug equal to the headline's slug or to that
        slug with the server's -2, -3 ... suffix. -Items is the staff list (ChannelContentStaffDto).
    #>
    param([Parameter(Mandatory)] [System.Collections.IDictionary] $Article, [AllowEmptyCollection()] [object[]] $Items = @())
    $pattern = "^$([regex]::Escape((Get-NewsBaseSlug $Article['headline'])))(-\d+)?$"
    return @($Items | Where-Object {
            $_ -is [System.Collections.IDictionary] -and $_['outlet'] -is [System.Collections.IDictionary] -and
            [string] $_['outlet']['slug'] -ceq [string] $Article['outlet'] -and [string] $_['slug'] -cmatch $pattern
        })
}

function Get-NewsWords {
    <#
    .SYNOPSIS
        The words of a text or an HTML body: tags dropped, entities decoded, then only letters and digits kept.
        Two texts with the same words are the same article to this script, so the server's own tidying (spaces,
        quotes, entities, markup) is never read as a person's edit.
    #>
    param([AllowNull()] [object] $Value)
    $untagged = ([string] $Value) -replace '<[^>]*>', ' '
    $text = [System.Net.WebUtility]::HtmlDecode($untagged)
    return ($text -replace '[^\p{L}\p{Nd}]', '')
}

function Get-NewsComparable {
    <# The compared fields of a pack article (-Revised: with its revision applied) or of a server item (-Live), as words. #>
    param([Parameter(Mandatory)] [System.Collections.IDictionary] $Source, [switch] $Revised, [switch] $Live)
    $fields = @{}
    foreach ($name in 'headline', 'dek', 'kicker', 'category', 'bodyHtml', 'payload') { $fields[$name] = $Source[$name] }
    if ($Live) { $fields['bylineName'] = if ($Source['byline'] -is [System.Collections.IDictionary]) { $Source['byline']['name'] } else { $null } }
    else {
        $fields['bylineName'] = $Source['bylineName']
        if ($Revised -and $Source['revision'] -is [System.Collections.IDictionary] -and $Source['revision']['fields'] -is [System.Collections.IDictionary]) {
            foreach ($name in $Source['revision']['fields'].Keys) { $fields[$name] = $Source['revision']['fields'][$name] }
        }
    }
    $payload = $fields['payload']
    $fields['breaking'] = if ($payload -is [System.Collections.IDictionary] -and $payload['breaking'] -is [System.Collections.IDictionary]) { $payload['breaking']['text'] } else { $null }
    $words = @{}
    foreach ($name in $script:NewsComparedFields) { $words[$name] = Get-NewsWords $fields[$name] }
    return $words
}

function Get-NewsAdoptionProblem {
    <#
    .SYNOPSIS
        Why a live item with a pack article's slug must NOT be taken up by the seed, or $null when it may be.
        It may be only when it carries this script's mark for this article's key (so this script created it, in
        this or an earlier run) and still reads as the pack says: the pack's text, or the pack's revised text.
        Anything else is a person's work: nothing is written to it.
    #>
    param([Parameter(Mandatory)] [System.Collections.IDictionary] $Article, [Parameter(Mandatory)] [System.Collections.IDictionary] $Live)
    $advice = 'Nothing was written to it. Clear the news first (Clear-DemoContent.ps1), or rename or delete that article in /staff/content, then run again'
    $marked = [string] $Live['externalSource'] -ceq $script:NewsSeedSource -and ([string] $Live['externalRef']).StartsWith("$($Article['key'])/", [System.StringComparison]::Ordinal)
    if (-not $marked) {
        return "is not this script's article: it does not carry the seed mark for '$($Article['key'])', so a person wrote it under the same headline (status $(Get-PrintableText $Live['status'] -Max 20)). $advice"
    }
    $have = Get-NewsComparable -Source $Live -Live
    $best = $null
    foreach ($want in @((Get-NewsComparable -Source $Article), (Get-NewsComparable -Source $Article -Revised))) {
        $differs = @($script:NewsComparedFields | Where-Object { $have[$_] -cne $want[$_] })
        if ($differs.Count -eq 0) { return $null }
        if ($null -eq $best -or $differs.Count -lt $best.Count) { $best = $differs }
    }
    $names = @($best | ForEach-Object { switch ($_) { 'bodyHtml' { 'body' } 'bylineName' { 'byline' } 'breaking' { 'breaking text' } default { $_ } } })
    return "was created by this script but has been edited since: its $($names -join ', ') no longer read as the pack says. $advice"
}

function New-NewsSeedRef {
    <# A fresh externalRef for one article: its pack key, a slash, and a new id (the pair must be unique even against archived rows). #>
    param([Parameter(Mandatory)] [System.Collections.IDictionary] $Article)
    return "$($Article['key'])/$([guid]::NewGuid().ToString('N'))"
}

function Get-NewsNextAction {
    <#
    .SYNOPSIS
        The next thing one article needs, given the item the server holds for it ($null: none yet). Returns
        @{ Action; Warning }: Action is create, publish, revise, feature, retract or $null (nothing left); Warning
        says why an item a human changed is left alone.
    #>
    param([Parameter(Mandatory)] [System.Collections.IDictionary] $Article, [AllowNull()] [object] $Live)
    $result = { param($Action, $Warning) [pscustomobject]@{ Action = $Action; Warning = $Warning } }
    if ($null -eq $Live) { return & $result 'create' $null }
    $wantRetract = $Article['retract'] -eq $true
    switch ([string] $Live['status']) {
        'draft' { return & $result 'publish' $null }
        'scheduled' { return & $result $null 'is SCHEDULED on the server (someone scheduled it); left alone. Unschedule or publish it in /staff/content, then run again' }
        'published' {
            $revision = $Article['revision']
            if ($revision -is [System.Collections.IDictionary]) {
                $done = @(Get-JsonList $Live['revisionLog'] | Where-Object { $_ -is [System.Collections.IDictionary] -and [string] $_['kind'] -ceq [string] $revision['kind'] }).Count -gt 0
                if (-not $done) { return & $result 'revise' $null }
            }
            if ((Get-NewsRank $Article['featuredRank']) -ne (Get-NewsRank $Live['featuredRank'])) { return & $result 'feature' $null }
            if ($wantRetract) { return & $result 'retract' $null }
            return & $result $null $null
        }
        'retracted' {
            if ($wantRetract) { return & $result $null $null }
            return & $result $null 'is RETRACTED on the server but the pack publishes it; left alone. Restore it in /staff/content, or clear the news (Clear-DemoContent.ps1) and seed again'
        }
        default { return & $result $null "has status '$(Get-PrintableText $Live['status'] -Max 20)', which this script does not know; left alone" }
    }
}

function Get-NewsArticlePlan {
    <#
    .SYNOPSIS
        Every action one article still needs, in order, by applying Get-NewsNextAction to a copy of the server's
        state. Returns @{ Actions (string[]); Warning }. With -Live $null it is the plan for an empty exercise.
    #>
    param([Parameter(Mandatory)] [System.Collections.IDictionary] $Article, [AllowNull()] [object] $Live)
    $state = $null
    if ($Live -is [System.Collections.IDictionary]) {
        $state = @{ status = [string] $Live['status']; featuredRank = $Live['featuredRank']; revisionLog = @(Get-JsonList $Live['revisionLog']) }
    }
    $actions = [System.Collections.Generic.List[string]]::new()
    $warning = $null
    for ($step = 0; $step -lt 8; $step++) {
        $next = Get-NewsNextAction -Article $Article -Live $state
        $warning = $next.Warning
        if (-not $next.Action) { break }
        $actions.Add($next.Action)
        switch ($next.Action) {
            'create' { $state = @{ status = 'draft'; featuredRank = $Article['featuredRank']; revisionLog = @() } }
            'publish' { $state['status'] = 'published' }
            'revise' { $state['revisionLog'] = @($state['revisionLog']) + @(@{ kind = [string] $Article['revision']['kind'] }) }
            'feature' { $state['featuredRank'] = $Article['featuredRank'] }
            'retract' { $state['status'] = 'retracted' }
        }
    }
    return [pscustomobject]@{ Actions = @($actions); Warning = $warning }
}

function Format-NewsActions {
    <# The actions as words for the plan and the result lines. #>
    param([AllowEmptyCollection()] [string[]] $Actions = @(), [System.Collections.IDictionary] $Article)
    $words = foreach ($action in $Actions) {
        switch ($action) {
            'create' { if ($null -ne $Article['featuredRank']) { "create the draft (featured at rank $($Article['featuredRank']))" } else { 'create the draft' } }
            'publish' { 'publish' }
            'revise' { "revise ($($Article['revision']['kind']))" }
            'feature' { if ($null -ne $Article['featuredRank']) { "feature at rank $($Article['featuredRank'])" } else { 'unfeature' } }
            'retract' { 'retract' }
        }
    }
    if (-not $words) { return 'nothing to do' }
    return (@($words) -join ', ')
}

function New-NewsWriteBody {
    <#
    .SYNOPSIS
        The ContentWriteRequest for one article: the pack's fields, on the outlet's server id. -Revised applies
        the pack revision's changed fields on top; -Version adds the optimistic version a revise needs.
        A write is a full replace on the server, so the body always carries every field the pack sets.
        -SeedRef (create only) marks the item as this script's own. A revise sends no mark: the server keeps
        the stored pair when both are omitted.
    #>
    param([Parameter(Mandatory)] [System.Collections.IDictionary] $Article, [Parameter(Mandatory)] [string] $OutletId, [switch] $Revised, [AllowNull()] [object] $Version, [string] $SeedRef)
    $fields = [ordered]@{}
    foreach ($name in 'headline', 'dek', 'kicker', 'category', 'bylineName', 'bodyHtml', 'payload') { if ($Article.Contains($name) -and $null -ne $Article[$name]) { $fields[$name] = $Article[$name] } }
    if ($Revised) { foreach ($name in $Article['revision']['fields'].Keys) { $fields[$name] = $Article['revision']['fields'][$name] } }
    $body = [ordered]@{ kind = 'article'; outletId = $OutletId }
    foreach ($name in $fields.Keys) { $body[$name] = $fields[$name] }
    if (-not $body.Contains('payload')) { $body['payload'] = [ordered]@{} }
    $body['background'] = $false
    # On a revise the server keeps the stored rank whatever the body says (StaffContentService.ReviseAsync).
    if (-not $Revised -and $null -ne $Article['featuredRank']) { $body['featuredRank'] = [int] $Article['featuredRank'] }
    if (-not $Revised -and $SeedRef) { $body['externalSource'] = $script:NewsSeedSource; $body['externalRef'] = $SeedRef }
    if ($null -ne $Version) { $body['version'] = [int] $Version }
    return $body
}

function New-NewsOutletBody {
    <# The OutletWriteRequest that creates one pack outlet, enabled. #>
    param([Parameter(Mandatory)] [System.Collections.IDictionary] $Outlet, [AllowNull()] [string] $PairedPersonaId)
    $body = [ordered]@{ channelId = $script:NewsChannel; slug = [string] $Outlet['slug']; name = [string] $Outlet['name'] }
    if ($Outlet['tagline']) { $body['tagline'] = [string] $Outlet['tagline'] }
    if ($PairedPersonaId) { $body['pairedPersonaId'] = $PairedPersonaId }
    $body['categories'] = @(Get-JsonList $Outlet['categories'])
    $body['skinKey'] = [string] $Outlet['skinKey']
    $body['enabled'] = $true
    return $body
}

function Write-NewsPlan {
    <# The plan for an empty exercise (what -WhatIf prints; a live run prints what the server still needs). #>
    param([Parameter(Mandatory)] [System.Collections.IDictionary] $Pack)
    Write-Host "`nOutlets (created only when missing; an existing outlet is never edited):" -ForegroundColor Cyan
    foreach ($outlet in @(Get-JsonList $Pack['outlets'])) {
        $paired = if ($outlet['pairedHandle']) { ", paired with @$($outlet['pairedHandle']) when that persona exists" } else { '' }
        Write-Host "  $($outlet['slug']): '$($outlet['name'])', skin $($outlet['skinKey']), sections $(@(Get-JsonList $outlet['categories']) -join ', ')$paired"
    }
    Write-Host "`nArticles, published in this order:" -ForegroundColor Cyan
    foreach ($article in @(Get-JsonList $Pack['articles'])) {
        $plan = Get-NewsArticlePlan -Article $article -Live $null
        Write-Host "  $($article['key'])  $($article['outlet'])/$(Get-NewsBaseSlug $article['headline'])  [$($article['category'])]"
        Write-Host "        '$(Get-PrintableText $article['headline'] -Max 90)'" -ForegroundColor DarkGray
        Write-Host "        $(Format-NewsActions -Actions $plan.Actions -Article $article)" -ForegroundColor DarkGray
    }
    Write-Host "`nLead of each outlet's page (its one featured article; the same whether the scenario clock runs or not):" -ForegroundColor Cyan
    foreach ($outlet in @(Get-JsonList $Pack['outlets'])) {
        $lead = @(Get-JsonList $Pack['articles']) | Where-Object { [string] $_['outlet'] -ceq [string] $outlet['slug'] -and $null -ne $_['featuredRank'] -and $_['retract'] -ne $true } | Select-Object -First 1
        if ($lead) { Write-Host "  $($outlet['slug']): $($lead['key'])  '$(Get-PrintableText $lead['headline'] -Max 80)'" }
    }
    Write-Host '  The other stories are listed newest first. Seeded with the clock stopped they share one time, and their order is the server''s tie-break (by item id): stable, but arbitrary.' -ForegroundColor DarkGray
}

# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
# HTTP (as Import-Roster.ps1 and Test-DemoReady.ps1): no redirects followed, the web cmdlet's verbose and debug
# streams off, the body bytes wiped after sending, and the error records a failed request leaves in $Error
# removed (their HttpRequestMessage holds the Authorization header).
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════

function Resolve-ApiHost {
    <#
    .SYNOPSIS
        Normalizes -ApiHost ONCE, before any network call: a bare host name, or an https URL whose scheme, trailing
        slash, path and query are dropped. Returns @{ Host; BaseUrl }. Anything else is refused with a clear error:
        another scheme, a user name or password, characters a host name cannot hold, any http:// (localhost
        included) and any explicit port. The UAT scripts all target https on 443.
    #>
    param([AllowNull()] [AllowEmptyString()] [string] $ApiHost)
    $value = ([string] $ApiHost).Trim()
    $hint = "Use the API's host name, e.g. app-pulse-api-uat-dynamis.azurewebsites.net (an https:// URL is accepted too). Nothing was sent."
    if (-not $value) { throw "-ApiHost is empty. $hint" }
    if ($value -notmatch '^[A-Za-z][A-Za-z0-9+.-]*://') { $value = "https://$value" }
    $uri = $null
    if (-not [Uri]::TryCreate($value, [UriKind]::Absolute, [ref] $uri) -or $uri.Scheme -notin 'https', 'http' -or
        $uri.UserInfo -or $uri.HostNameType -notin 'Dns', 'IPv4' -or $uri.Host -notmatch '^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$') {
        throw "-ApiHost '$ApiHost' is not a host name or an http(s) URL. $hint"
    }
    if ($uri.Scheme -ne 'https') {
        throw "-ApiHost '$ApiHost' uses plain http: the UAT scripts use https only (localhost included; the staff secret and the session token must not travel in the clear). Nothing was sent."
    }
    # An explicit port, even :443: the authority as typed (before any path, query or fragment) ends in :digits.
    if ($value -match '^[A-Za-z][A-Za-z0-9+.-]*://[^/?#]*:\d*(?:[/?#]|$)') {
        throw "-ApiHost '$ApiHost' names a port: the UAT scripts use https on 443 only. Nothing was sent."
    }
    return [pscustomobject]@{ Host = $uri.Host.ToLowerInvariant(); BaseUrl = 'https://' + $uri.Host.ToLowerInvariant() }
}

function Clear-WebErrorRecord {
    param([AllowEmptyCollection()] [object[]] $Exceptions = @())
    foreach ($record in @($global:Error)) {
        if ($record -isnot [System.Management.Automation.ErrorRecord]) { continue }
        $fromRequest = $record.TargetObject -is [System.Net.Http.HttpRequestMessage]
        $listed = @($Exceptions | Where-Object { $null -ne $_ -and [object]::ReferenceEquals($_, $record.Exception) }).Count -gt 0
        if ($fromRequest -or $listed) { $global:Error.Remove($record) }
    }
}

function Get-RetryAfterSeconds {
    <# A Retry-After header (delta-seconds or an HTTP date) → seconds to wait, clamped to 1..Max. #>
    param([AllowNull()] [object] $Value, [DateTimeOffset] $Now = [DateTimeOffset]::UtcNow, [int] $Default = 60, [int] $Max = 300)
    $text = if ($Value -is [System.Collections.IEnumerable] -and $Value -isnot [string]) { [string] (@($Value) | Select-Object -First 1) } else { [string] $Value }
    $text = $text.Trim()
    $seconds = 0
    if (-not [int]::TryParse($text, [Globalization.NumberStyles]::None, [Globalization.CultureInfo]::InvariantCulture, [ref] $seconds)) {
        $date = [DateTimeOffset]::MinValue
        $seconds = if ($text -and [DateTimeOffset]::TryParse($text, [Globalization.CultureInfo]::InvariantCulture,
                [Globalization.DateTimeStyles]::AssumeUniversal, [ref] $date)) {
            [int] [math]::Ceiling(($date - $Now).TotalSeconds)
        }
        else { $Default }
    }
    return [int] [math]::Min($Max, [math]::Max(1, $seconds))
}

function Invoke-PulseApi {
    <#
    .SYNOPSIS
        One request to the API (GET or POST only: this script never edits or deletes). Returns @{ Status; Json;
        Text }. A 429 is retried after its Retry-After, up to 5 times (publish, revise and retract share a
        30-token bucket that refills one a second). Throws a readable error when no response arrives or the host
        answers with a redirect.
    #>
    param(
        [Parameter(Mandatory)] [string] $BaseUrl,
        [Parameter(Mandatory)] [ValidateSet('GET', 'POST')] [string] $Method,
        [Parameter(Mandatory)] [string] $Path,
        [string] $Token,
        [AllowNull()] [object] $Body,
        [int] $TimeoutSec = 90
    )
    $bare = ($Path -split '\?', 2)[0]
    for ($attempt = 1; ; $attempt++) {
        $headers = @{ Accept = 'application/json' }
        if ($Token) { $headers['Authorization'] = "Bearer $Token" }
        $request = @{
            Uri = "$BaseUrl$Path"; Method = $Method; Headers = $headers; TimeoutSec = $TimeoutSec
            SkipHttpErrorCheck = $true; MaximumRedirection = 0; Debug = $false; Verbose = $false; ErrorAction = 'Stop'
        }
        if ($null -ne $Body) {
            $request['Body'] = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $Body -Compress -Depth 12))
            $request['ContentType'] = 'application/json; charset=utf-8'
        }
        $response = $null
        try {
            try { $response = Invoke-WebRequest @request }
            catch {
                $redirected = "$($_.FullyQualifiedErrorId)" -like 'MaximumRedirect*'
                $reason = (Get-PrintableText $_.Exception.Message).TrimEnd('.')
                Clear-WebErrorRecord -Exceptions @($_.Exception)
                if ($redirected) { throw [System.Exception]::new("$Method $bare answered a redirect, which was not followed. Check -ApiHost ($BaseUrl).") }
                throw [System.Exception]::new("No answer from the API to $Method ${bare}: $reason. Check -ApiHost ($BaseUrl).")
            }
        }
        finally {
            if ($request['Body'] -is [byte[]]) { [Array]::Clear($request['Body'], 0, $request['Body'].Length) }
            $headers.Clear()
        }
        $status = [int] $response.StatusCode
        if ($status -ge 300 -and $status -lt 400) { throw [System.Exception]::new("$Method $bare answered a redirect ($status), which was not followed. Check -ApiHost ($BaseUrl).") }
        if ($status -eq 429 -and $attempt -le $script:MaxRateLimitRetries) {
            $wait = Get-RetryAfterSeconds -Value $response.Headers['Retry-After']
            Write-Host ("    429 on {0} {1}: waiting {2}s (Retry-After), retry {3}/{4}" -f $Method, $bare, $wait, $attempt, $script:MaxRateLimitRetries) -ForegroundColor DarkGray
            Start-Sleep -Seconds $wait
            continue
        }
        $content = $response.Content
        $text = if ($content -is [byte[]]) { [Text.Encoding]::UTF8.GetString($content) } else { [string] $content }
        $json = $null
        if ($text.Trim()) {
            try { $json = ConvertFrom-Json -InputObject $text -AsHashtable -NoEnumerate -Depth 30 }
            catch { $json = $null }
        }
        return [pscustomobject]@{ Status = $status; Json = $json; Text = $text }
    }
}

function Get-ApiAnswer {
    <# The API's own words for a refusal: "HTTP 400: <detail>" (ProblemDetails detail or errors), cut and made printable. #>
    param([Parameter(Mandatory)] [object] $Response)
    $detail = ''
    if ($Response.Json -is [System.Collections.IDictionary]) {
        $detail = [string] $Response.Json['detail']
        if (-not $detail) { $detail = (@(Get-JsonList $Response.Json['errors']) -join ' ') }
        if (-not $detail) { $detail = [string] $Response.Json['title'] }
    }
    if (-not $detail) { $detail = [string] $Response.Text }
    $detail = Get-PrintableText $detail -Max 400
    $hint = switch ($Response.Status) {
        401 { ' (the staff session was not accepted)' }
        403 { ' (this staff login is not a CONTROLLER of the exercise; only a controller may write content)' }
        default { '' }
    }
    if (-not $detail) { return "HTTP $($Response.Status)$hint" }
    return "HTTP $($Response.Status)$hint`: $detail"
}

function Read-StaffSecret {
    <# The staff secret: $env:PULSE_STAFF_SECRET, otherwise a hidden prompt. Never printed. $null when none is given. #>
    param([Parameter(Mandatory)] [string] $StaffUsername)
    $secret = $env:PULSE_STAFF_SECRET
    if (-not $secret) {
        $secure = Read-Host "Staff secret for '$StaffUsername' (hidden; Copy-StaffSecret.ps1 $StaffUsername puts it on the clipboard)" -AsSecureString
        $secret = [System.Net.NetworkCredential]::new('', $secure).Password
        $secure = $null
    }
    if ([string]::IsNullOrWhiteSpace($secret)) { return $null }
    return $secret
}

function Connect-StaffSession {
    <# POST /api/auth/staff/login { username, secret, exerciseId }; returns the session token. #>
    param([Parameter(Mandatory)] [string] $BaseUrl, [Parameter(Mandatory)] [string] $StaffUsername, [Parameter(Mandatory)] [string] $Secret, [Parameter(Mandatory)] [string] $ExerciseId)
    $body = [ordered]@{ username = $StaffUsername; secret = $Secret; exerciseId = $ExerciseId }
    try { $response = Invoke-PulseApi -BaseUrl $BaseUrl -Method POST -Path '/api/auth/staff/login' -Body $body }
    finally { $body['secret'] = $null }
    if ($response.Status -eq 200 -and $response.Json -is [System.Collections.IDictionary] -and $response.Json['token']) {
        $token = [string] $response.Json['token']
        $response.Json.Clear()
        return $token
    }
    switch ($response.Status) {
        401 { throw "Sign-in was refused (401): '$StaffUsername' or its secret was rejected. Check -StaffUsername and PULSE_STAFF_SECRET." }
        403 { throw "Sign-in was refused (403): '$StaffUsername' is not assigned to exercise $ExerciseId." }
        429 { throw 'Sign-in was refused (429): too many sign-in attempts (10 a minute). Wait a minute and run again.' }
        default { throw "Sign-in failed ($($response.Status))." }
    }
}

function Disconnect-StaffSession {
    <# POST /api/auth/logout. Never throws: a failed sign-out only warns (the session then expires on its own). #>
    param([Parameter(Mandatory)] [string] $BaseUrl, [AllowNull()] [AllowEmptyString()] [string] $Token)
    if (-not $Token) { return }
    try {
        $response = Invoke-PulseApi -BaseUrl $BaseUrl -Method POST -Path '/api/auth/logout' -Token $Token -TimeoutSec 30
        if ($response.Status -ge 200 -and $response.Status -lt 300) { Write-Host 'Signed out.' -ForegroundColor DarkGray }
        else { Write-Warning "Sign-out answered $($response.Status); the staff session will expire on its own." }
    }
    catch { Write-Warning "Sign-out failed ($($_.Exception.Message)); the staff session will expire on its own." }
}

# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
# The live steps
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════

function Get-ContentItemFromResponse {
    <# The staff item in a write's answer: publish wraps it ({ item, sideEffectWarnings }), the others return it bare. #>
    param([AllowNull()] [object] $Json)
    if ($Json -isnot [System.Collections.IDictionary]) { return $null }
    if ($Json['item'] -is [System.Collections.IDictionary] -and $Json['item']['id']) { return $Json['item'] }
    if ($Json['id']) { return $Json }
    return $null
}

function Test-NewsEnabled {
    <# Whether participants can see news: GET /api/staff/exercise-settings → channels[news].enabled. Warns; never fails the run. #>
    param([string] $BaseUrl, [string] $Token)
    try {
        $response = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/staff/exercise-settings' -Token $Token
        $news = if ($response.Status -eq 200 -and $response.Json -is [System.Collections.IDictionary]) {
            @(Get-JsonList $response.Json['channels'] | Where-Object { $_ -is [System.Collections.IDictionary] -and [string] $_['id'] -ceq $script:NewsChannel }) | Select-Object -First 1
        }
        if (-not $news) { Write-NewsLine WARN "could not read whether the news channel is enabled (GET /api/staff/exercise-settings -> $($response.Status)). Seeding anyway"; return }
        if ($news['enabled'] -eq $true) { Write-NewsLine PASS 'the news channel is enabled for participants'; return }
        Write-NewsLine WARN 'the news channel is OFF for this exercise: participants see no News and get 404 on every news page. Seeding anyway (staff can read it). To turn it on, a PLANNER signs in at /staff/login, opens Exercise Settings, then Channels, ticks News and saves. A controller cannot (403)'
    }
    catch { Write-NewsLine WARN "could not read whether the news channel is enabled: $($_.Exception.Message). Seeding anyway" }
}

function Resolve-NewsOutlets {
    <#
    .SYNOPSIS
        Makes sure each pack outlet exists and can carry its articles. Returns @{ Ok; Ids (slug -> server id);
        Created }. An existing outlet is never edited: a disabled one, or one missing a section an article uses,
        fails the run before any article is written.
    #>
    param([string] $BaseUrl, [string] $Token, [System.Collections.IDictionary] $Pack)
    $ids = @{}
    $created = 0
    $ok = $true
    $list = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path "/api/outlets/staff?channel=$($script:NewsChannel)" -Token $Token
    if ($list.Status -ne 200) { Write-NewsLine FAIL "the outlets could not be read: GET /api/outlets/staff answered $(Get-ApiAnswer $list)"; return [pscustomobject]@{ Ok = $false; Ids = $ids; Created = 0 } }
    $live = @(Get-JsonList $list.Json | Where-Object { $_ -is [System.Collections.IDictionary] })
    $personas = $null
    foreach ($outlet in @(Get-JsonList $Pack['outlets'])) {
        $slug = [string] $outlet['slug']
        $needed = @(Get-JsonList $Pack['articles'] | Where-Object { [string] $_['outlet'] -ceq $slug } | ForEach-Object { [string] $_['category']; if ($_['revision'] -and $_['revision']['fields']['category']) { [string] $_['revision']['fields']['category'] } } | Sort-Object -Unique)
        $existing = $live | Where-Object { [string] $_['slug'] -ceq $slug } | Select-Object -First 1
        if ($existing) {
            $ids[$slug] = [string] $existing['id']
            $problems = @()
            if ($existing['enabled'] -ne $true) { $problems += 'it is DISABLED, so participants cannot read it' }
            $missing = @($needed | Where-Object { $_ -cnotin @(Get-JsonList $existing['categories']) })
            if ($missing.Count) { $problems += "it has no section named $(($missing | ForEach-Object { "'$_'" }) -join ', ') (its sections: $(@(Get-JsonList $existing['categories']) -join ', '))" }
            if ($problems.Count) {
                Write-NewsLine FAIL "outlet '$slug' exists, but $($problems -join '; and '). This script never edits an existing outlet. Fix it with PUT /api/outlets/$($existing['id']) as a controller (there is no outlet page yet), then run again"
                $ok = $false
                continue
            }
            $skin = if ([string] $existing['skinKey'] -cne [string] $outlet['skinKey']) { " (its skin is '$(Get-PrintableText $existing['skinKey'] -Max 40)', the pack says '$($outlet['skinKey'])'; left as it is)" } else { '' }
            Write-NewsLine $(if ($skin) { 'WARN' } else { 'PASS' }) "outlet '$slug' exists and is enabled$skin"
            continue
        }
        $personaId = $null
        if ($outlet['pairedHandle']) {
            if ($null -eq $personas) {
                $personas = @()
                $read = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path '/api/personas' -Token $Token
                if ($read.Status -eq 200) { $personas = @(Get-JsonList $read.Json | Where-Object { $_ -is [System.Collections.IDictionary] }) }
            }
            $persona = $personas | Where-Object { [string] $_['handle'] -ieq [string] $outlet['pairedHandle'] } | Select-Object -First 1
            if ($persona -and $persona['id']) { $personaId = [string] $persona['id'] }
            else { Write-NewsLine WARN "outlet '$slug': no persona @$($outlet['pairedHandle']) in this exercise; the outlet is created without a paired account" }
        }
        $response = Invoke-PulseApi -BaseUrl $BaseUrl -Method POST -Path '/api/outlets' -Token $Token -Body (New-NewsOutletBody -Outlet $outlet -PairedPersonaId $personaId)
        if ($response.Status -in 200, 201 -and $response.Json -is [System.Collections.IDictionary] -and $response.Json['id']) {
            $ids[$slug] = [string] $response.Json['id']
            $created++
            Write-NewsLine PASS "outlet '$slug' created ('$($outlet['name'])', skin $($outlet['skinKey']))"
            continue
        }
        Write-NewsLine FAIL "outlet '$slug' could not be created: POST /api/outlets answered $(Get-ApiAnswer $response)"
        $ok = $false
    }
    return [pscustomobject]@{ Ok = $ok; Ids = $ids; Created = $created }
}

function Invoke-NewsArticleSeed {
    <#
    .SYNOPSIS
        Brings one article to the pack's state. Returns @{ Ok; Done (the actions performed); Item (the server's
        item, or $null); Warning; Fatal (a 401 or 403: the rest of the run cannot succeed either) }.
    #>
    param([string] $BaseUrl, [string] $Token, [System.Collections.IDictionary] $Article, [string] $OutletId, [AllowNull()] [object] $Live)
    $done = [System.Collections.Generic.List[string]]::new()
    $name = "article '$($Article['key'])' ('$(Get-PrintableText $Article['headline'] -Max 70)')"
    $conflicts = 0
    $result = { param($Ok, $Warning, $Fatal) [pscustomobject]@{ Ok = $Ok; Done = @($done); Item = $Live; Warning = $Warning; Fatal = [bool] $Fatal } }
    for ($step = 0; $step -lt 10; $step++) {
        $next = Get-NewsNextAction -Article $Article -Live $Live
        if (-not $next.Action) { return & $result $true $next.Warning $false }
        $id = if ($Live) { [string] $Live['id'] } else { $null }
        $response = switch ($next.Action) {
            'create' { Invoke-PulseApi -BaseUrl $BaseUrl -Method POST -Path '/api/content-items' -Token $Token -Body (New-NewsWriteBody -Article $Article -OutletId $OutletId -SeedRef (New-NewsSeedRef -Article $Article)) }
            # Empty options, sent on purpose: no paired social post and no alert, whatever the kind would default to.
            'publish' { Invoke-PulseApi -BaseUrl $BaseUrl -Method POST -Path "/api/content-items/$id/publish" -Token $Token -Body ([ordered]@{}) }
            'revise' {
                $body = [ordered]@{ kind = [string] $Article['revision']['kind'] }
                if ($Article['revision']['note']) { $body['note'] = [string] $Article['revision']['note'] }
                $body['fields'] = New-NewsWriteBody -Article $Article -OutletId $OutletId -Revised -Version $Live['version']
                Invoke-PulseApi -BaseUrl $BaseUrl -Method POST -Path "/api/content-items/$id/revise" -Token $Token -Body $body
            }
            'feature' { Invoke-PulseApi -BaseUrl $BaseUrl -Method POST -Path "/api/content-items/$id/feature" -Token $Token -Body ([ordered]@{ rank = (Get-NewsRank $Article['featuredRank']) }) }
            'retract' { Invoke-PulseApi -BaseUrl $BaseUrl -Method POST -Path "/api/content-items/$id/retract" -Token $Token }
        }
        $item = Get-ContentItemFromResponse $response.Json
        if ($response.Status -in 200, 201 -and $item) {
            $Live = $item
            $done.Add($next.Action)
            foreach ($warning in @(Get-JsonList $(if ($response.Json -is [System.Collections.IDictionary]) { $response.Json['sideEffectWarnings'] }))) { Write-NewsLine WARN "${name}: the server warned: $(Get-PrintableText $warning -Max 200)" }
            continue
        }
        # A stale version (someone edited it meanwhile): take the server's current item and decide again, once.
        if ($response.Status -eq 409 -and $conflicts -lt 1 -and $response.Json -is [System.Collections.IDictionary] -and $response.Json['item'] -is [System.Collections.IDictionary] -and $response.Json['held'] -ne $true) {
            $conflicts++
            $Live = $response.Json['item']
            # Someone changed it while this run was writing: it must still be this script's article, unedited.
            $problem = Get-NewsAdoptionProblem -Article $Article -Live $Live
            if ($problem) { Write-NewsLine FAIL "${name}: it changed on the server during this run and now $problem"; return & $result $false $null $false }
            continue
        }
        Write-NewsLine FAIL "${name}: could not $($next.Action). The API answered $(Get-ApiAnswer $response)"
        return & $result $false $null ($response.Status -in 401, 403)
    }
    Write-NewsLine FAIL "${name}: still not in the pack's state after 10 steps; stopped. Look at it in /staff/content"
    return & $result $false $null $false
}

function Get-NewsOrderNotes {
    <#
    .SYNOPSIS
        What decides each outlet page's order, from the items as the server holds them: the lead (the pack's one
        featured article), and whether the published stories share one scenario time (the clock was stopped), in
        which case the order of the rest is the server's tie-break and not the pack's.
    #>
    param([Parameter(Mandatory)] [System.Collections.IDictionary] $Pack, [AllowEmptyCollection()] [object[]] $Seeded = @())
    foreach ($outlet in @(Get-JsonList $Pack['outlets'])) {
        $slug = [string] $outlet['slug']
        $published = @($Seeded | Where-Object { [string] $_.Article['outlet'] -ceq $slug -and $_.Item -is [System.Collections.IDictionary] -and [string] $_.Item['status'] -ceq 'published' })
        if ($published.Count -eq 0) { continue }
        $lead = $published | Where-Object { $null -ne $_.Article['featuredRank'] } | Select-Object -First 1
        $leadText = if ($lead) { "leads with $($lead.Article['key']) (its one featured article)" } else { 'has no featured pack article published, so it leads with its newest story' }
        # ConvertFrom-Json turns an ISO time into a DateTime: compare and print it in one fixed form.
        $times = @($published | ForEach-Object { $time = $_.Item['publishedScenarioTime']; if ($time -is [datetime]) { $time.ToUniversalTime().ToString('o') } else { [string] $time } } | Sort-Object -Unique)
        if ($published.Count -gt 1 -and $times.Count -eq 1) {
            "${slug}: $leadText. Its $($published.Count) stories all carry the scenario time $(Get-PrintableText $times[0] -Max 40) (the clock is stopped), so the order below the lead is the server's tie-break by item id: stable, but not the pack's order"
        }
        elseif ($published.Count -gt 1 -and $times.Count -lt $published.Count) {
            "${slug}: $leadText. Some of its stories share a scenario time, so their order among themselves is the server's tie-break by item id"
        }
        else { "${slug}: $leadText. The other stories are newest first" }
    }
}

function Test-NewsReadBack {
    <#
    .SYNOPSIS
        Reads one seeded article the way the participant page does (the staff session passes the channel gate).
        Returns $true when it is what the pack says: published, or a retracted tombstone.
    #>
    param([string] $BaseUrl, [string] $Token, [System.Collections.IDictionary] $Article, [System.Collections.IDictionary] $Item)
    $path = "/api/channels/$($script:NewsChannel)/content/$([string] $Article['outlet'])/$([string] $Item['slug'])"
    $response = Invoke-PulseApi -BaseUrl $BaseUrl -Method GET -Path $path -Token $Token
    $state = if ($response.Json -is [System.Collections.IDictionary]) { [string] $response.Json['state'] } else { '' }
    $expected = if ($Article['retract'] -eq $true) { 'retracted' } else { 'published' }
    if ($response.Status -eq 200 -and $state -ceq $expected) { return $true }
    Write-NewsLine FAIL "article '$($Article['key'])': the participant read (GET $path) should answer 200 with state $expected; got $($response.Status) $(Get-PrintableText $state -Max 20)"
    return $false
}

function Invoke-DemoNewsSeed {
    <# The whole run. Returns the exit code: 0 when the pack is valid and every article is in the pack's state, else 1. #>
    [CmdletBinding()]
    param(
        [string] $PackPath,
        [Parameter(Mandatory)] [string] $ApiHost,
        [string] $SiteUrl,
        [Parameter(Mandatory)] [string] $StaffUsername,
        [switch] $WhatIf,
        [string] $LogDirectory,
        [switch] $NoTranscript
    )
    $ProgressPreference = 'SilentlyContinue'
    try { $resolved = Resolve-ApiHost -ApiHost $ApiHost }
    catch { Write-Host $_.Exception.Message -ForegroundColor Red; return 1 }
    $baseUrl = $resolved.BaseUrl
    $SiteUrl = ([string] $SiteUrl).TrimEnd('/')

    $transcribing = $false
    if (-not $WhatIf -and -not $NoTranscript -and $LogDirectory) {
        if (-not (Test-Path -LiteralPath $LogDirectory)) { New-Item -ItemType Directory -Force -Path $LogDirectory | Out-Null }
        $logPath = Join-Path $LogDirectory ('demo-news-{0}.log' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
        Start-Transcript -LiteralPath $logPath -UseMinimalHeader | Out-Null
        $transcribing = $true
    }
    $token = $null
    try {
        $mode = if ($WhatIf) { 'WHATIF: the pack is checked and the plan printed; nothing is sent' } else { 'live' }
        Write-Host "Pulse demo news seed — $baseUrl — $mode" -ForegroundColor Cyan
        if ($transcribing) { Write-Host "  Transcript: $logPath" -ForegroundColor DarkGray }

        # ── 1. The pack ──────────────────────────────────────────────────────────────────────────────────────
        Write-Host "`n1. News pack: $PackPath" -ForegroundColor Cyan
        $read = Read-NewsPack -Path $PackPath
        if ($read.Errors.Count) {
            foreach ($problem in $read.Errors) { Write-NewsLine FAIL $problem }
            Write-Host "`nThe news pack has $($read.Errors.Count) problem(s). Nothing was sent." -ForegroundColor Red
            return 1
        }
        $pack = $read.Pack
        $articles = @(Get-JsonList $pack['articles'])
        Write-NewsLine PASS "$(@(Get-JsonList $pack['outlets']).Count) outlet(s) and $($articles.Count) article(s); every rule the server enforces was checked"

        if ($WhatIf) {
            Write-NewsPlan -Pack $pack
            Write-Host "`nThis is the plan for an exercise with no news yet. A live run reads the server first and skips what is already there." -ForegroundColor DarkGray
            Write-Host 'WhatIf: nothing was sent or written. No sign-in and no request was made.' -ForegroundColor Cyan
            return 0
        }

        # ── 2. Sign in (the secret and the token stay in memory) ─────────────────────────────────────────────
        Write-Host "`n2. Sign in as $StaffUsername" -ForegroundColor Cyan
        $context = Invoke-PulseApi -BaseUrl $baseUrl -Method GET -Path '/api/exercise-context'
        $exerciseId = if ($context.Status -eq 200 -and $context.Json -is [System.Collections.IDictionary]) { [string] $context.Json['exerciseId'] } else { '' }
        $parsed = [guid]::Empty
        if (-not [guid]::TryParse($exerciseId, [ref] $parsed)) { Write-NewsLine FAIL "no exercise is bound to $($resolved.Host): GET /api/exercise-context answered $($context.Status). Nothing was written"; return 1 }
        $exerciseId = $parsed.ToString('D')
        $secret = Read-StaffSecret -StaffUsername $StaffUsername
        if (-not $secret) { Write-NewsLine FAIL 'No secret given. Nothing was written.'; return 1 }
        try { $token = Connect-StaffSession -BaseUrl $baseUrl -StaffUsername $StaffUsername -Secret $secret -ExerciseId $exerciseId }
        catch { Write-NewsLine FAIL "$($_.Exception.Message) Nothing was written."; return 1 }
        finally { $secret = $null }
        Write-NewsLine PASS "signed in to exercise $exerciseId ($(Get-PrintableText $context.Json['exerciseName'] -Max 60))"
        Test-NewsEnabled -BaseUrl $baseUrl -Token $token

        # ── 3. Outlets ───────────────────────────────────────────────────────────────────────────────────────
        Write-Host "`n3. Outlets" -ForegroundColor Cyan
        $outlets = Resolve-NewsOutlets -BaseUrl $baseUrl -Token $token -Pack $pack
        if (-not $outlets.Ok) { Write-Host "`nSTOPPED at the outlets. No article was written. Fix the cause and run again." -ForegroundColor Red; return 1 }

        # ── 4. Articles ──────────────────────────────────────────────────────────────────────────────────────
        Write-Host "`n4. Articles" -ForegroundColor Cyan
        $liveByOutlet = @{}
        foreach ($slug in $outlets.Ids.Keys) {
            $list = Invoke-PulseApi -BaseUrl $baseUrl -Method GET -Path "/api/content-items?channel=$($script:NewsChannel)&outlet=$($outlets.Ids[$slug])&limit=$($script:NewsListLimit)" -Token $token
            if ($list.Status -ne 200) { Write-NewsLine FAIL "the articles of outlet '$slug' could not be read: GET /api/content-items answered $(Get-ApiAnswer $list). No article was written"; return 1 }
            $items = @(Get-JsonList $list.Json | Where-Object { $_ -is [System.Collections.IDictionary] })
            if ($items.Count -ge $script:NewsListLimit) {
                Write-NewsLine FAIL "outlet '$slug' holds $($script:NewsListLimit) or more live items, more than one read returns, so an existing copy of an article could be missed. Clear the news first (Clear-DemoContent.ps1). No article was written"
                return 1
            }
            $liveByOutlet[$slug] = $items
        }

        $failed = 0
        $warned = 0
        $changed = 0
        $seeded = [System.Collections.Generic.List[object]]::new()
        foreach ($article in $articles) {
            $slug = [string] $article['outlet']
            $label = "$($article['key'])  $slug/$(Get-NewsBaseSlug $article['headline'])"
            $found = @(Find-NewsArticleMatch -Article $article -Items $liveByOutlet[$slug])
            if ($found.Count -gt 1) {
                Write-NewsLine FAIL "article '$($article['key'])' ('$(Get-PrintableText $article['headline'] -Max 70)'): $($found.Count) live items in '$slug' match it ($(($found | ForEach-Object { $_['slug'] }) -join ', ')). Delete the extra ones in /staff/content, or clear the news (Clear-DemoContent.ps1), then run again"
                $failed++
                continue
            }
            $live = if ($found.Count -eq 1) { $found[0] } else { $null }
            if ($live) {
                # Take up only what this script created and nobody edited since. Otherwise: write nothing to it.
                $problem = Get-NewsAdoptionProblem -Article $article -Live $live
                if ($problem) {
                    Write-NewsLine FAIL "article '$($article['key'])' ('$(Get-PrintableText $article['headline'] -Max 70)'): the live item $slug/$(Get-PrintableText $live['slug'] -Max 90) $problem"
                    $failed++
                    continue
                }
            }
            $outcome = Invoke-NewsArticleSeed -BaseUrl $baseUrl -Token $token -Article $article -OutletId $outlets.Ids[$slug] -Live $live
            if (-not $outcome.Ok) {
                $failed++
                if ($outcome.Fatal) { Write-Host "`nSTOPPED: the API refused this staff login. The remaining articles were not tried." -ForegroundColor Red; break }
                continue
            }
            if ($outcome.Done.Count) { $changed++ }
            $permalink = if ($outcome.Item) { "$slug/$($outcome.Item['slug'])" } else { $label }
            if ($outcome.Warning) { $warned++; Write-NewsLine WARN "$($article['key'])  ${permalink}: $($outcome.Warning)"; continue }
            $what = if ($outcome.Done.Count) { Format-NewsActions -Actions $outcome.Done -Article $article } else { 'already in the pack''s state; nothing sent' }
            Write-NewsLine $(if ($outcome.Done.Count) { 'PASS' } else { 'SKIP' }) "$($article['key'])  ${permalink}: $what"
            $seeded.Add([pscustomobject]@{ Article = $article; Item = $outcome.Item })
        }

        # ── 5. Read back as the participant page does ────────────────────────────────────────────────────────
        Write-Host "`n5. Read back" -ForegroundColor Cyan
        $readable = 0
        foreach ($entry in $seeded) {
            try { if (Test-NewsReadBack -BaseUrl $baseUrl -Token $token -Article $entry.Article -Item $entry.Item) { $readable++ } else { $failed++ } }
            catch { Write-NewsLine FAIL "article '$($entry.Article['key'])': $($_.Exception.Message)"; $failed++ }
        }
        if ($seeded.Count) { Write-NewsLine $(if ($readable -eq $seeded.Count) { 'PASS' } else { 'FAIL' }) "$readable of $($seeded.Count) article(s) answer the participant read as the pack says (published, or a retracted notice)" }
        foreach ($line in @(Get-NewsOrderNotes -Pack $pack -Seeded @($seeded))) { Write-NewsLine INFO $line }

        Write-Host ''
        if ($failed -eq 0) {
            Write-Host "NEWS SEEDED — $($articles.Count) article(s): $changed changed by this run, $($articles.Count - $changed - $warned) already as the pack says, $warned left alone with a warning; $($outlets.Created) outlet(s) created." -ForegroundColor Green
            foreach ($outlet in @(Get-JsonList $pack['outlets'])) { Write-Host "  Reader: $SiteUrl/news/$($outlet['slug'])" }
            Write-Host "  Staff:  $SiteUrl/staff/content"
            return 0
        }
        Write-Host "NEWS NOT SEEDED — $failed problem(s) above. Fix the cause and run the same command again: it resumes, and never writes an article twice." -ForegroundColor Red
        return 1
    }
    catch {
        Write-NewsLine FAIL (Get-PrintableText $_.Exception.Message -Max 400)
        Write-Host "`nNEWS NOT SEEDED — the run stopped. Run the same command again: it resumes, and never writes an article twice." -ForegroundColor Red
        return 1
    }
    finally {
        Disconnect-StaffSession -BaseUrl $baseUrl -Token $token
        $token = $null
        if ($transcribing) { Stop-Transcript | Out-Null }
    }
}

# Dot-sourcing (the Pester tests) loads the functions above and stops here.
if ($MyInvocation.InvocationName -eq '.') { return }

$runArguments = @{
    PackPath = $PackPath; ApiHost = $ApiHost; SiteUrl = $SiteUrl; StaffUsername = $StaffUsername
    WhatIf = $WhatIf; LogDirectory = $LogDirectory; NoTranscript = $NoTranscript
}
$exitCode = Invoke-DemoNewsSeed @runArguments | Select-Object -Last 1
exit ([int] $exitCode)
