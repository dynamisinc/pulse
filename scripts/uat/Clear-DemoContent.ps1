#Requires -Version 7.0

<#
.SYNOPSIS
    Clears old rehearsal content from Pulse UAT so the demo opens fresh. Reversible.

.DESCRIPTION
    Seven things a rehearsal leaves behind get in the way of the show:
      - Posts. The participant feed shows every post ever made in the exercise, newest first.
      - Engine drafts. The review queue keeps every queued or held draft across restarts, and "Batch approve"
        would publish them.
      - Imported run-sheet items. The MSEL import (Import MSEL in the controller console) keys each item on its
        Inject # and leaves an item that already exists alone. So once a rehearsal has imported the MSEL, and
        perhaps fired it, the show's import creates nothing. The console cannot delete a fired item.
      - News articles. The news pages show every published article of the exercise, and a retracted one keeps
        its notice. Seed-DemoNews.ps1 matches an article by its outlet and slug, so a rehearsal's edited or
        retracted copies would be kept as they are instead of seeded fresh.
      - Weather products and the alerts they raised (#945). The reset does not seed Weather, so a rehearsal's forecast,
        warning or draft stays on the page, and an active warning stays on every participant's alert bar.
      - Direct messages (SOC-060). Every participant's inbox, and the staff view, list each conversation with its
        latest message, so a rehearsal's messages would still be there on demo day.
      - Evaluator notes (evaluator-tools 02). The evaluators' notes on the live timeline would carry a rehearsal's
        observations into the show's evaluation.

    This script:
      1. ARCHIVES posts created (wall clock) before -Before (default: now) by setting Posts.DeletedAt. The
         participant feed, Following feed and threads already skip archived posts; nothing is deleted.
      2. VETOES drafts still Queued or Held (Disposition 0 or 2) that belong to any storyline other than
         the current one, i.e. the storyline of the latest seed or saved scenario, or -KeepStorylineId.
         Drafts that are CountingDown are left alone and reported, because their timers live in the app's
         memory.
      3. ARCHIVES the run-sheet items an MSEL import created (InjectItems.ExternalRef holds their Inject #) that
         were created (wall clock) before -Before, whatever their status: pending, held, firing, fired, skipped
         or failed. It soft-deletes them the way the console's Delete does: DeletedAt and UpdatedAt set to the
         archive stamp, the item's Version bumped, and the exercise's queue token (InjectQueueStates.Version)
         bumped. Their Inject #s are then free, so the show's import creates them fresh. Items seeded by
         Seed-DemoContent.ps1 or written in the console have no Inject # and are never touched. An archived item
         that was still firing releases no more posts. An open console in a visible tab drops the archived items
         within about 3 seconds; a background tab does once it is brought to the front.
         An item with a post being published at that instant is left alone and reported: run again a few
         seconds later. If that claim is older than the run sheet's 60-second lease it is stuck (a crash between
         publishing and recording); the script says so: Release or Retry the item in the console (a firing item
         settles by itself once PAUSE INJECTS and FREEZE are off), then run again.
      4. ARCHIVES the exercise's NEWS articles (ContentItems with ChannelId 'news') created (wall clock) before
         -Before, whatever their status (draft, scheduled, published or retracted) and whoever wrote them (the
         seed or a person). It soft-deletes them the way the staff page's Delete does: DeletedAt set to the
         archive stamp and the item's Version bumped; revisions and media rows are kept. Only this exercise
         and only the news channel: press and portal content, and every outlet, are never read or written. -KeepNews leaves news alone. Three things to know. An archived article still holds its slug
         (the unique index covers archived rows), so the article Seed-DemoNews.ps1 writes next gets the same
         slug with -2, then -3: the seed and the pre-flight match on that, but a bookmarked article link
         from before the clear answers 404. A run-sheet item that publishes an archived article is not looked
         for (this script reads only MSEL-imported run-sheet items) and would fail if fired: delete it in the
         console. And, unlike the staff page's Delete, SQL sends no live "retracted" push: a news page that
         is already open keeps showing the article until it is refreshed.
         Every news ALERT (ChannelAlerts with SourceChannel 'news': "Raise alert" in the Publish dialog), active or
         already cleared, is archived with the news (#1101), except one raised by an article that is kept. It is
         also archived when its article is long gone, so an alert left over from an old rehearsal leaves the alert bar.
         Portal's STARTER STORIES (Portal set-up's Add starter stories: news articles with ExternalSource
         'pulse-filler-v1') are archived with the news, and then FREED: Portal set-up counts an archived one as
         already seeded, so without this it would add none again. Every archived starter story of this exercise
         (this clear's, an earlier clear's, or one deleted in the console) gets its source retagged
         'pulse-filler-v1@<its archive time, UTC>', in the same transaction; the next Add starter stories then
         adds a fresh set, the first ones published and the rest scheduled from the clock at that time. Only
         archived rows of this exercise and the news channel whose source is exactly 'pulse-filler-v1'. -WhatIf
         lists them; -KeepNews leaves them alone too.
      5. ARCHIVES the exercise's WEATHER products (ContentItems with ChannelId 'weather') created before -Before,
         whatever their status, the same way as the news, and every weather ALERT (ChannelAlerts with
         SourceChannel 'weather'), active or already cleared, except one raised by a product that is kept. Posts
         by the weather outlet's account go with the other posts in 1. Weather zones, outlets and personas are
         set-up, not content: they are never read or written, and alerts raised by hand or by Press
         are left alone. NOTHING in the data tells a prepared weather draft from a test one, so prepared
         drafts are archived too: the preview names every product, and a restore brings them back.
         Three things to know. A run-sheet item that publishes an archived product would fail if fired. SQL
         sends no live push: a page that is already open keeps showing an alert until it is refreshed. And the
         SAMPLE STORM (POST /api/weather/seed-sample-timeline: weather products with ExternalSource
         'pulse-sample') counts an archived item as already seeded, so it is FREED the way the starter stories
         are: every archived sample item of this exercise (this clear's, an earlier clear's, or one deleted in
         the console) gets its source retagged 'pulse-sample@<its archive time, UTC>', in the same transaction.
         The next load then lays out a fresh storm, timed from the scenario clock at that moment. Only archived
         rows of this exercise and the weather channel whose source is exactly 'pulse-sample'. -WhatIf lists
         them.
      6. ARCHIVES the exercise's DIRECT MESSAGES (DmMessages) created (wall clock) before -Before, by setting
         DmMessages.DeletedAt, as a message removal in the app does (XC-010: the row is kept, and the central
         soft-delete filter hides it from every participant and staff read). Only the messages are written:
         DmMessages is the one soft-deletable DM table. A conversation (DmConversations) and its read markers
         (DmReadStates) have no DeletedAt column and are left as they are. The app does not list a conversation
         with no live message, so a conversation whose every message was archived drops out of the lists; a new
         message in the show brings it back, numbered after the archived ones, with a correct unread count.
         SQL sends no live push, and an open conversation can keep the archived messages it already holds even
         after it polls: reload any open participant Messages tab after the clear. On a database
         where no DmMessages table is visible to the login (no DirectMessages migration, or no permission on the
         table: OBJECT_ID returns NULL for both) it reports 0 direct messages, says why, and
         runs no DM statement; a restore there warns and skips the messages.
      7. ARCHIVES the exercise's EVALUATOR NOTES (EvaluatorNotes) created (wall clock) before -Before, by setting
         EvaluatorNotes.DeletedAt (the row is kept; the central soft-delete filter hides it from the timeline). The
         app has no note delete or edit, so this reset is the only thing that sets it. The table has no Version column, so nothing else is written. On a
         database where no EvaluatorNotes table is visible to the login (the evaluator-notes migration not applied
         yet, or no permission on the table) it reports 0 evaluator notes, says why, and runs no note statement; a
         restore there warns and skips the notes.
      8. Writes a restore manifest (the database it ran on, the archive stamp, the ids of the drafts it
         vetoed and the items it archived, and the numbers of news articles, starter stories freed, news alerts, weather
         products, sample storm items freed, weather alerts, direct messages and evaluator notes) under
         $env:LOCALAPPDATA\Pulse\demo-restore\. Pass it to
         -RestoreManifest to put everything back. A restore refuses a manifest from another database. An
         archived item whose Inject # a live item holds by then (a newer import) stays archived and is
         reported, because two live items can never share an Inject #. A restored item that was firing is
         put back firing by SQL, which does not wake the API's sleeping burst runner: Hold it, then Release it
         in the console to resume its remaining posts (or wait for the runner's safety sweep, every 12 h by
         default). The restore names each one. The NEWS part of a restore is refused while the exercise holds
         any live news article (one seeded or written since that clear): restoring over them would put two
         copies of each story on the page, with two leads, and the next Seed-DemoNews.ps1 would stop on every
         one. The news alerts stay archived with it. The posts, drafts and run-sheet items are restored and committed as always, the script says how
         to restore the news too, and it ends with exit code 2 (not a clean restore).
         -RestoreNewsOverLive restores the news anyway. A starter story the restore un-archives gets its source
         back, so Portal set-up counts it as seeded again; one that was already archived before that clear (by an
         earlier clear or in the console) keeps its new tag. If a starter story seeded since that clear holds the
         same reference (live, or archived in the console and not yet freed by a clear), the unique index would
         refuse it: the WHOLE restore is then refused before any write, whatever the live-news guard would say,
         and the message says what to do (restore with -KeepNews, or clear first). A sample storm item the restore
         un-archives gets its source back the same way, and the same guard applies: if a storm loaded since that
         clear holds the same item (live, or archived in the console and not yet freed by a clear), the WHOLE
         restore is refused before any write; clear first (it archives and frees the newer storm), then restore.
         Other weather has no such guard, because nothing seeds it again. A restored product that was scheduled
         publishes itself once the scenario clock passes its time; the restore says how many there are. Direct messages have no guard either: a restored message goes back
         into its own conversation, at its own number, before any message sent since the clear.

    All of it is one transaction: everything is cleared and the manifest written, or nothing changes. The
    manifest is written just before the commit. If the commit itself fails, whether it landed is unknown, so
    the manifest is kept and the script says so: run -WhatIf to see what is still live before restoring.

    It writes straight to UAT's database with an Entra token from YOUR az login. That needs the
    tbull-workstation firewall rule for this machine's IP. -ConnectionString connects to another database
    instead (a scratch copy, to try the script out). It is never printed: the undo hint asks for the same
    -ConnectionString again. It's an ops action outside the app, so no telemetry event records it. -WhatIf
    previews the counts of a clear and changes nothing. It has no restore preview: -WhatIf with
    -RestoreManifest is refused before the script connects, and nothing is changed.

    Rehearsal order: Clear-DemoContent.ps1, then Reset-DemoState.ps1 (which seeds a new storyline).

.PARAMETER WhatIf
    Preview a clear: print the counts and change nothing. Not supported with -RestoreManifest: that combination
    stops with an error before connecting, and nothing is changed.

.PARAMETER KeepNews
    Leave the news articles and their alerts alone: no news statement is run, neither a count nor a write.

.PARAMETER RestoreNewsOverLive
    With -RestoreManifest: restore the manifest's news articles even though the exercise holds live news
    articles. Both the restored and the live copies are then live; delete the ones you do not want in
    /staff/content before seeding again.

.EXAMPLE
    pwsh scripts/uat/Clear-DemoContent.ps1 -WhatIf

.EXAMPLE
    pwsh scripts/uat/Clear-DemoContent.ps1

.EXAMPLE
    pwsh scripts/uat/Clear-DemoContent.ps1 -RestoreManifest "$env:LOCALAPPDATA\Pulse\demo-restore\20261007T030000Z.json"

.EXAMPLE
    pwsh scripts/uat/Clear-DemoContent.ps1 -ConnectionString $env:SCRATCH_SQL -ApiHost scratch.test -KeepStorylineId <guid> -WhatIf
#>
[CmdletBinding()]
param(
    [switch] $WhatIf,
    [DateTimeOffset] $Before = [DateTimeOffset]::UtcNow,
    [Guid] $KeepStorylineId,
    [switch] $KeepNews,
    [string] $RestoreManifest,
    [switch] $RestoreNewsOverLive,
    [string] $ApiHost = 'app-pulse-api-uat-dynamis.azurewebsites.net',
    [string] $Subscription = '2a127d53-c9bf-471a-8196-3155eae6cb1b',
    [string] $SqlServer = 'sql-pulse-uat.database.windows.net',
    [string] $Database = 'sqldb-pulse-uat',
    [string] $ConnectionString
)

$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/Common.ps1"

# A restore has no preview. -WhatIf used to be ignored there, so the restore ran and committed. Refuse the
# combination before connecting: no read, no transaction, no write.
if ($WhatIf -and $RestoreManifest) { throw '-WhatIf is not supported with -RestoreManifest; nothing was changed. Run the restore without -WhatIf, or -WhatIf alone to preview a clear.' }

$Vetoed = 4                  # DraftDisposition.Vetoed  (Pulse.Core Features/Autonomy/Models/EngineReviewItem.cs)
$Clearable = @(0, 2)         # DraftDisposition.Queued, DraftDisposition.Held
$CountingDown = 1            # DraftDisposition.CountingDown — left alone (its timer lives in app memory)
$ClaimLeaseSeconds = 60      # InjectBurstPlanner.ClaimLease — a claim older than this is stuck

# Run-sheet items. Every statement on InjectItems keeps "this exercise" and "ExternalRef IS NOT NULL" (an MSEL
# import's Inject #, demo-feedback DF-10), so a seeded or console-written item is never read or written.
# A live child post with ClaimedAt set is being published right now: the console's Delete refuses that item
# (InjectTransitions.WhyNotDeletable), and so does this script, so the post lands and is recorded.
$ImportedItemsSql = @'
SELECT i.Id, i.ExternalRef, i.Status,
       CASE WHEN i.CreatedAt < @before THEN 1 ELSE 0 END AS CreatedBefore,
       CASE WHEN c.OldestClaim IS NULL THEN 0 ELSE 1 END AS Publishing,
       CASE WHEN c.OldestClaim < DATEADD(SECOND, -@lease, SYSDATETIMEOFFSET()) THEN 1 ELSE 0 END AS ClaimStuck
FROM InjectItems AS i
OUTER APPLY (SELECT MIN(p.ClaimedAt) AS OldestClaim FROM InjectItemPosts AS p
             WHERE p.InjectItemId = i.Id AND p.ExerciseId = i.ExerciseId AND p.DeletedAt IS NULL AND p.ClaimedAt IS NOT NULL) AS c
WHERE i.ExerciseId = @ex AND i.DeletedAt IS NULL AND i.ExternalRef IS NOT NULL
ORDER BY i.[Order]
'@
# WITH (UPDLOCK, HOLDLOCK) on the claim check. Azure SQL reads with row versions (READ_COMMITTED_SNAPSHOT), so an
# unhinted check would see the child posts as of the statement's start, and miss a claim the runner commits while
# this statement waits for the item's row. UPDLOCK reads the latest committed rows, waiting for a claim in flight;
# HOLDLOCK keeps them locked until this transaction ends. A claim therefore lands either before the check (seen:
# the item is left alone) or after the commit (and then loses on the Version bumped here, so the runner skips
# it). READCOMMITTEDLOCK alone would release the rows at once, leaving a gap before the item's row is locked.
$ArchiveItemsSql = @'
UPDATE i SET DeletedAt = @stamp, UpdatedAt = @stamp, Version = i.Version + 1
OUTPUT inserted.Id, inserted.ExternalRef, inserted.Status
FROM InjectItems AS i
WHERE i.ExerciseId = @ex AND i.DeletedAt IS NULL AND i.ExternalRef IS NOT NULL AND i.CreatedAt < @before
  AND NOT EXISTS (SELECT 1 FROM InjectItemPosts AS p WITH (UPDLOCK, HOLDLOCK)
                  WHERE p.InjectItemId = i.Id AND p.ExerciseId = i.ExerciseId AND p.DeletedAt IS NULL AND p.ClaimedAt IS NOT NULL)
'@
# The filtered unique index IX_InjectItems_ExerciseId_ExternalRef allows one LIVE item per Inject # (compared with
# the column's collation, as the index does), so an item whose Inject # is taken again is not restored.
$RestoreItemSql = @'
UPDATE i SET DeletedAt = NULL, UpdatedAt = @now, Version = i.Version + 1
OUTPUT inserted.Status
FROM InjectItems AS i
WHERE i.Id = @id AND i.ExerciseId = @ex AND i.DeletedAt = @stamp AND i.ExternalRef IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM InjectItems AS live WHERE live.ExerciseId = i.ExerciseId AND live.ExternalRef = i.ExternalRef AND live.DeletedAt IS NULL)
'@
$TakenBySql = @'
SELECT TOP 1 live.Id
FROM InjectItems AS i
JOIN InjectItems AS live ON live.ExerciseId = i.ExerciseId AND live.ExternalRef = i.ExternalRef AND live.DeletedAt IS NULL
WHERE i.Id = @id AND i.ExerciseId = @ex AND i.DeletedAt = @stamp AND i.ExternalRef IS NOT NULL
'@
# The queue-membership token the app bumps on every create, delete and reorder (InjectQueueState), so a reorder a
# console computed against the old set of items is refused (409) instead of saved.
$BumpQueueSql = 'UPDATE InjectQueueStates SET Version = Version + 1 WHERE ExerciseId = @ex'
# The drafts this statement vetoes, by its OUTPUT: the manifest names exactly those. Vetoed is final in the app, so
# a listed draft that is still Vetoed at restore time was vetoed by this run.
$VetoDraftsSql = "UPDATE EngineReviewItems SET Disposition = @vetoed OUTPUT deleted.DraftId, deleted.Disposition WHERE ExerciseId = @ex AND Disposition IN ($($Clearable -join ',')) AND StorylineId <> @current"

# News articles. Every statement keeps "this exercise" and "ChannelId = news", so no other exercise and no other
# channel's content (press, weather, portal) is ever read or written. The archive mirrors the app's own soft
# delete (ContentPublishService.SoftDeleteAsync: DeletedAt stamped, Version bumped, revisions kept), so an editor
# holding the old version gets a 409 instead of writing to an archived row.
$NewsChannel = 'news'
$NewsCountsSql = @'
SELECT Status, COUNT(*) AS Items
FROM ContentItems
WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt IS NULL AND CreatedWallClock < @before
GROUP BY Status
ORDER BY Status
'@
$NewsKeptSql = 'SELECT COUNT(*) FROM ContentItems WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt IS NULL AND CreatedWallClock >= @before'
$ArchiveNewsSql = 'UPDATE ContentItems SET DeletedAt = @stamp, Version = Version + 1 WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt IS NULL AND CreatedWallClock < @before'
$RestoreNewsSql = 'UPDATE ContentItems SET DeletedAt = NULL, Version = Version + 1 WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt = @stamp'
# The restore's guard: the news articles live in this exercise right now (a read, same exercise and channel).
$LiveNewsSql = 'SELECT COUNT(*) FROM ContentItems WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt IS NULL'

# Portal's starter stories (#945): news articles Portal set-up seeds (FillerSeedService) with ExternalSource
# 'pulse-filler-v1' and a reference per story. The seed counts an ARCHIVED one as already seeded, and the unique index
# (ExerciseId, ExternalSource, ExternalRef) covers archived rows, so once a clear has archived them Portal set-up adds
# none again. So every archived starter story of this exercise (this clear's, an earlier clear's, or one deleted in the
# console) gets its source retagged 'pulse-filler-v1@<its DeletedAt, UTC, yyyyMMddTHHmmssZ>' (32 characters: the
# column's limit): the seed and the index then treat it as absent, and the next seed adds a fresh set from the
# current clock. Only rows of this exercise, the news channel, archived, whose source is exactly 'pulse-filler-v1'
# (binary collation: no look-alike in another case). The tag holds the row's own archive time, so it is unique per
# reference, and a restore by stamp puts the source back on exactly the rows it un-archives.
# FillerPack.cs: a new pack would be a new source (pulse-filler-v2); this frees only v1, and a longer source would not
# fit the 32-character tag (the clear would roll back).
$StarterSource = 'pulse-filler-v1'
$StarterSql = @'
SELECT Headline, Status, CASE WHEN DeletedAt IS NULL THEN 0 ELSE 1 END AS Archived
FROM ContentItems
WHERE ExerciseId = @ex AND ChannelId = @channel AND ExternalSource COLLATE Latin1_General_BIN2 = @starter
  AND (DeletedAt IS NOT NULL OR CreatedWallClock < @before)
ORDER BY Archived DESC, CreatedWallClock
'@
$RetagStarterSql = @'
UPDATE ContentItems
SET ExternalSource = CONCAT(@starter, N'@', REPLACE(REPLACE(CONVERT(nvarchar(19), SWITCHOFFSET(DeletedAt, '+00:00'), 126), N'-', N''), N':', N''), N'Z'),
    Version = Version + 1
WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt IS NOT NULL AND ExternalSource COLLATE Latin1_General_BIN2 = @starter
'@
# The restore puts the source back on the rows it un-archives (this run's stamp, so this run's tag), first checking
# that no row of this exercise holds the same reference under the real source by then: a set seeded since that clear,
# live or archived by hand. The index would refuse the second one, so the whole restore is refused before any write.
$StarterTakenSql = @'
SELECT COUNT(*) FROM ContentItems AS r
WHERE r.ExerciseId = @ex AND r.ChannelId = @channel AND r.DeletedAt = @stamp AND r.ExternalSource COLLATE Latin1_General_BIN2 = @tag
  AND EXISTS (SELECT 1 FROM ContentItems AS o
              WHERE o.ExerciseId = r.ExerciseId AND o.Id <> r.Id AND o.ExternalSource = @starter AND o.ExternalRef = r.ExternalRef)
'@
$RestoreStarterSql = 'UPDATE ContentItems SET ExternalSource = @starter WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt = @stamp AND ExternalSource COLLATE Latin1_General_BIN2 = @tag'
function Get-StarterTag([DateTimeOffset] $Stamp) { "$StarterSource@$($Stamp.UtcDateTime.ToString('yyyyMMddTHHmmssZ', [cultureinfo]::InvariantCulture))" }

# Weather (#945). The same soft delete, scoped to this exercise and the weather channel. An alert has no wall-clock
# column, so its age is its product's: an alert is kept only when a live product created since -Before raised it.
# Archiving product and alert in one transaction keeps the API's WeatherAlertReconcileSweeper out of it: it looks
# only at live products. The same two alert statements archive the news alerts (#1101), with the news channel. Every
# other source ('system', press) is left alone.
$WeatherChannel = 'weather'
$WeatherItemsSql = @'
SELECT Status, Headline,
       CASE WHEN CreatedWallClock < @before THEN 1 ELSE 0 END AS CreatedBefore
FROM ContentItems
WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt IS NULL
ORDER BY Status, CreatedWallClock
'@
$AlertFilter = @'
WHERE a.ExerciseId = @ex AND a.SourceChannel = @channel AND a.DeletedAt IS NULL
  AND NOT EXISTS (SELECT 1 FROM ContentItems AS c
                  WHERE c.Id = a.SourceContentId AND c.ExerciseId = a.ExerciseId AND c.DeletedAt IS NULL AND c.CreatedWallClock >= @before)
'@
$AlertsSql = "SELECT COUNT(*) AS Alerts, COALESCE(SUM(CASE WHEN a.ClearedScenarioTime IS NULL THEN 1 ELSE 0 END), 0) AS NotCleared`nFROM ChannelAlerts AS a`n$AlertFilter"
$ArchiveWeatherSql = 'UPDATE ContentItems SET DeletedAt = @stamp, Version = Version + 1 WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt IS NULL AND CreatedWallClock < @before'
$ArchiveAlertsSql = "UPDATE a SET DeletedAt = @stamp, Version = a.Version + 1`nFROM ChannelAlerts AS a`n$AlertFilter"
# OUTPUT the status: a restored scheduled product publishes itself later, which the restore must say.
$RestoreWeatherSql = 'UPDATE ContentItems SET DeletedAt = NULL, Version = Version + 1 OUTPUT inserted.Status WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt = @stamp'
$RestoreAlertsSql = 'UPDATE ChannelAlerts SET DeletedAt = NULL, Version = Version + 1 WHERE ExerciseId = @ex AND SourceChannel = @channel AND DeletedAt = @stamp'

# The weather sample storm (weather-source 15; WeatherSampleScript.cs): three weather products with ExternalSource
# 'pulse-sample' and fixed references (scripted-storm/forecast, /watch, /warning). POST /api/weather/seed-sample-timeline
# reads them through IncludingSoftDeleted and counts an ARCHIVED one as already seeded, and the unique index
# (ExerciseId, ExternalSource, ExternalRef) covers archived rows. So it is freed exactly as the starter stories are: every
# archived sample item of this exercise and the weather channel gets its source retagged 'pulse-sample@<its DeletedAt,
# UTC, yyyyMMddTHHmmssZ>' (29 characters), and the next load lays out a fresh storm from the scenario clock then. The
# storm's zone is reused (the clear never touches zones), and its alerts come from publishing, not from the seed's check.
# The restore puts the source back on the rows it un-archives, after the same "a newer row holds that reference" check.
$SampleSource = 'pulse-sample'
$SampleSql = @'
SELECT ExternalRef, Headline, Status, CASE WHEN DeletedAt IS NULL THEN 0 ELSE 1 END AS Archived
FROM ContentItems
WHERE ExerciseId = @ex AND ChannelId = @channel AND ExternalSource COLLATE Latin1_General_BIN2 = @sample
  AND (DeletedAt IS NOT NULL OR CreatedWallClock < @before)
ORDER BY Archived DESC, ExternalRef
'@
$RetagSampleSql = @'
UPDATE ContentItems
SET ExternalSource = CONCAT(@sample, N'@', REPLACE(REPLACE(CONVERT(nvarchar(19), SWITCHOFFSET(DeletedAt, '+00:00'), 126), N'-', N''), N':', N''), N'Z'),
    Version = Version + 1
WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt IS NOT NULL AND ExternalSource COLLATE Latin1_General_BIN2 = @sample
'@
$SampleTakenSql = @'
SELECT COUNT(*) FROM ContentItems AS r
WHERE r.ExerciseId = @ex AND r.ChannelId = @channel AND r.DeletedAt = @stamp AND r.ExternalSource COLLATE Latin1_General_BIN2 = @tag
  AND EXISTS (SELECT 1 FROM ContentItems AS o
              WHERE o.ExerciseId = r.ExerciseId AND o.Id <> r.Id AND o.ExternalSource = @sample AND o.ExternalRef = r.ExternalRef)
'@
$RestoreSampleSql = 'UPDATE ContentItems SET ExternalSource = @sample WHERE ExerciseId = @ex AND ChannelId = @channel AND DeletedAt = @stamp AND ExternalSource COLLATE Latin1_General_BIN2 = @tag'
function Get-SampleTag([DateTimeOffset] $Stamp) { "$SampleSource@$($Stamp.UtcDateTime.ToString('yyyyMMddTHHmmssZ', [cultureinfo]::InvariantCulture))" }

# Direct messages (SOC-060, direct-messages story 11). Every statement keeps "this exercise". Only DmMessages is
# ISoftDeletable (it alone has DeletedAt), so only it is written; DmConversations and DmReadStates are never read or
# written. The app's own removal stamps DeletedAt and nothing else (DmMessage has no Version column), so this does
# the same. A message keeps its Sequence, and the (ConversationId, Sequence) unique index covers archived rows, so
# the next message is numbered after it and a restore puts it back in its place without a clash.
$DmMessagesSql = @'
SELECT COALESCE(SUM(CASE WHEN CreatedWallClock < @before THEN 1 ELSE 0 END), 0) AS Messages,
       COUNT(DISTINCT CASE WHEN CreatedWallClock < @before THEN ConversationId END) AS Conversations,
       COALESCE(SUM(CASE WHEN CreatedWallClock >= @before THEN 1 ELSE 0 END), 0) AS Kept
FROM DmMessages
WHERE ExerciseId = @ex AND DeletedAt IS NULL
'@
$ArchiveDmSql = 'UPDATE DmMessages SET DeletedAt = @stamp WHERE ExerciseId = @ex AND DeletedAt IS NULL AND CreatedWallClock < @before'
$RestoreDmSql = 'UPDATE DmMessages SET DeletedAt = NULL WHERE ExerciseId = @ex AND DeletedAt = @stamp'
# A database without the DirectMessages migration has no DmMessages table, and any statement on it would fail the
# whole clear (-WhatIf included). So the DM part first asks whether the table is there: if not, it reports 0 messages
# and runs no DM statement; a restore warns and skips the messages instead of failing. OBJECT_ID is also NULL for a
# login with no permission on the table, so the messages say "not visible to this login", not "not migrated".
$DmTableSql = "SELECT CASE WHEN OBJECT_ID(N'dbo.DmMessages') IS NULL THEN 0 ELSE 1 END"

# Evaluator notes (evaluator-tools 02, #235). Every statement keeps "this exercise". The app has no note delete or edit:
# EvaluatorNote is soft-deletable only so this reset can archive notes, by stamping DeletedAt (there is no Version
# column). A restore by stamp puts back exactly this run's notes, not an earlier clear's. The table may not exist yet
# (these scripts can merge before the migration), so the note part first asks whether it is there, as the DM part does.
$NotesSql = @'
SELECT COALESCE(SUM(CASE WHEN CreatedWallClock < @before THEN 1 ELSE 0 END), 0) AS Notes,
       COALESCE(SUM(CASE WHEN CreatedWallClock >= @before THEN 1 ELSE 0 END), 0) AS Kept
FROM EvaluatorNotes
WHERE ExerciseId = @ex AND DeletedAt IS NULL
'@
$ArchiveNotesSql = 'UPDATE EvaluatorNotes SET DeletedAt = @stamp WHERE ExerciseId = @ex AND DeletedAt IS NULL AND CreatedWallClock < @before'
$RestoreNotesSql = 'UPDATE EvaluatorNotes SET DeletedAt = NULL WHERE ExerciseId = @ex AND DeletedAt = @stamp'
$NotesTableSql = "SELECT CASE WHEN OBJECT_ID(N'dbo.EvaluatorNotes') IS NULL THEN 0 ELSE 1 END"
$NotesMissingText = 'no EvaluatorNotes table visible to this login: the evaluator-notes migration may not be applied yet'

function Open-DemoDatabase {
    <# Opens the connection: an Entra token from your az login, or -ConnectionString as given. #>
    if ($ConnectionString) {
        $db = [System.Data.SqlClient.SqlConnection]::new($ConnectionString)
    }
    else {
        $token = Invoke-Az account get-access-token --resource https://database.windows.net/ --subscription $Subscription --query accessToken -o tsv
        $db = [System.Data.SqlClient.SqlConnection]::new("Server=tcp:$SqlServer,1433;Initial Catalog=$Database;Encrypt=True;TrustServerCertificate=False;Connect Timeout=120;")
        $db.AccessToken = $token.Trim()
        $token = $null
    }
    $db.Open()
    return $db
}

$connection = Open-DemoDatabase

function Invoke-Sql([string] $Sql, [hashtable] $Parameters = @{}, [System.Data.SqlClient.SqlTransaction] $Transaction, [switch] $Scalar, [switch] $NonQuery) {
    $command = $connection.CreateCommand()
    $command.CommandText = $Sql
    $command.CommandTimeout = 120
    if ($Transaction) { $command.Transaction = $Transaction }
    foreach ($key in $Parameters.Keys) { [void] $command.Parameters.AddWithValue($key, $Parameters[$key]) }
    if ($Scalar) { return $command.ExecuteScalar() }
    if ($NonQuery) { return $command.ExecuteNonQuery() }
    $reader = $command.ExecuteReader()
    try {
        $rows = [System.Collections.Generic.List[object]]::new()
        while ($reader.Read()) {
            $row = [ordered]@{}
            for ($i = 0; $i -lt $reader.FieldCount; $i++) { $row[$reader.GetName($i)] = $reader.GetValue($i) }
            $rows.Add([pscustomobject] $row)
        }
        return $rows
    }
    finally { $reader.Close() }
}

$manifestPath = $null
$committing = $false
try {
    $exerciseId = Invoke-Sql 'SELECT Id FROM Exercises WHERE Hostname = @host' @{ '@host' = $ApiHost } -Scalar
    if (-not $exerciseId) { throw "No exercise is bound to $ApiHost." }
    # Server and database names only (no credentials): the manifest records them, and a restore must match them.
    $target = @(Invoke-Sql 'SELECT @@SERVERNAME AS ServerName, DB_NAME() AS DatabaseName')[0]
    $here = "$($target.ServerName)/$($target.DatabaseName)"

    if ($RestoreManifest) {
        $manifest = Get-Content $RestoreManifest -Raw | ConvertFrom-Json
        if ($manifest.target) {
            $there = "$($manifest.target.server)/$($manifest.target.database)"
            if ($there -ne $here) { throw "That manifest was written on $there, but this run is connected to $here. Restore it with the same connection as the run that wrote it (its -ConnectionString, or none for UAT)." }
        }
        else {
            Write-Host "This manifest does not record its database (it predates that check); restoring into $here." -ForegroundColor Yellow
        }
        if ([Guid] $manifest.exerciseId -ne [Guid] $exerciseId) { throw "That manifest is for exercise $($manifest.exerciseId), not $exerciseId." }
        $archiveStamp = [DateTimeOffset] $manifest.archiveStamp
        $transaction = $connection.BeginTransaction()
        # Reads first, writes after, so a refusal changes nothing. Guard: news is restored only into an exercise with
        # NO live news article, unless -RestoreNewsOverLive. A seed (or a person) since that clear has put the same
        # stories back; restoring the old copies beside them would leave two of each live. The count is read inside
        # the transaction. A manifest written before this script archived news, or by a -KeepNews run, has no
        # newsArchived: none to restore, and no news statement is run.
        $liveNews = 0
        $newsGoes = $false
        $starterParameters = @{ '@ex' = $exerciseId; '@channel' = $NewsChannel; '@stamp' = $archiveStamp; '@starter' = $StarterSource; '@tag' = (Get-StarterTag $archiveStamp) }
        if ([int] $manifest.newsArchived -gt 0 -and -not $KeepNews) {
            $liveNews = [int] (Invoke-Sql $LiveNewsSql @{ '@ex' = $exerciseId; '@channel' = $NewsChannel } -Transaction $transaction -Scalar)
            $newsGoes = $liveNews -eq 0 -or $RestoreNewsOverLive
            # A Portal starter story this run retagged gets its source back only if no row holds that reference now.
            # Checked whenever the manifest has news to restore, even when the live-news guard would refuse the news:
            # deleting the newer set in the console does not free its references, so the guard's "delete them and
            # run again" would only lead here after a partial restore. Refusing the whole restore now changes nothing.
            $taken = [int] (Invoke-Sql $StarterTakenSql $starterParameters -Transaction $transaction -Scalar)
            if ($taken -gt 0) {
                throw "RESTORE REFUSED, nothing was changed: $taken Portal starter stor$(if ($taken -eq 1) { 'y' } else { 'ies' }) in this manifest share a reference with a starter story seeded since that clear (live, or archived in the console), and the unique index allows one row per reference, archived or not; deleting them in the console does not change that. To restore everything except the news, run this restore again with -KeepNews. To restore the news too, clear first (Clear-DemoContent.ps1 archives the newer set and frees its references), then restore this manifest."
            }
        }
        # The sample storm's items this run retagged get their source back only if no row holds that reference now (a
        # storm loaded since that clear). Read before any write, so a refusal changes nothing.
        $sampleParameters = @{ '@ex' = $exerciseId; '@channel' = $WeatherChannel; '@stamp' = $archiveStamp; '@sample' = $SampleSource; '@tag' = (Get-SampleTag $archiveStamp) }
        if ([int] $manifest.weatherArchived -gt 0) {
            $sampleTaken = [int] (Invoke-Sql $SampleTakenSql $sampleParameters -Transaction $transaction -Scalar)
            if ($sampleTaken -gt 0) {
                throw "RESTORE REFUSED, nothing was changed: $sampleTaken sample storm item(s) in this manifest share a reference with a sample storm loaded since that clear (live, or archived in the console), and the unique index allows one row per reference, archived or not; deleting them in the console does not change that. Clear first (Clear-DemoContent.ps1 archives the newer storm and frees it), then restore this manifest."
            }
        }
        $posts = Invoke-Sql 'UPDATE Posts SET DeletedAt = NULL WHERE ExerciseId = @ex AND DeletedAt = @stamp' @{ '@ex' = $exerciseId; '@stamp' = $archiveStamp } -Transaction $transaction -NonQuery
        $drafts = 0
        foreach ($draft in $manifest.vetoedDrafts) {
            $drafts += Invoke-Sql 'UPDATE EngineReviewItems SET Disposition = @from WHERE DraftId = @id AND ExerciseId = @ex AND Disposition = @vetoed' @{ '@from' = [int] $draft.from; '@id' = [Guid] $draft.id; '@ex' = $exerciseId; '@vetoed' = $Vetoed } -Transaction $transaction -NonQuery
        }
        # A manifest written before this script archived run-sheet items has no importedItems: none to restore.
        $items = 0
        $notes = [System.Collections.Generic.List[string]]::new()
        $now = [DateTimeOffset]::UtcNow
        foreach ($item in $manifest.importedItems) {
            $parameters = @{ '@id' = [Guid] $item.id; '@ex' = $exerciseId; '@stamp' = $archiveStamp }
            $restored = @(Invoke-Sql $RestoreItemSql ($parameters + @{ '@now' = $now }) -Transaction $transaction)
            if ($restored.Count -eq 1) {
                $items++
                if ($restored[0].Status -eq 'firing') { $notes.Add("Inject # $($item.externalRef) was firing when archived: Hold, then Release it in the console to resume its remaining posts (a SQL restore does not wake the burst runner).") }
                continue
            }
            $holder = Invoke-Sql $TakenBySql $parameters -Transaction $transaction -Scalar
            $why = if ($holder) { "live item $holder (a newer import) holds that Inject #, so it stays archived" } else { 'no longer archived by that run (restored already, or deleted since), so left as it is' }
            $notes.Add("Not restored: Inject # $($item.externalRef) (item $($item.id)): $why.")
        }
        if ($items -gt 0) { [void] (Invoke-Sql $BumpQueueSql @{ '@ex' = $exerciseId } -Transaction $transaction -NonQuery) }
        # The news rows are found by this exercise, the news channel and the run's own archive stamp, so an article
        # archived by another run, or deleted in the staff page, stays so (the guard is read above).
        $news = 0
        $starterBack = 0
        $newsAlertsBack = 0
        $newsRefused = $false
        if ($newsGoes) {
            # The source first: it finds its rows by DeletedAt = the stamp, which the news restore then clears.
            $starterBack = Invoke-Sql $RestoreStarterSql $starterParameters -Transaction $transaction -NonQuery
            $news = Invoke-Sql $RestoreNewsSql @{ '@ex' = $exerciseId; '@channel' = $NewsChannel; '@stamp' = $archiveStamp } -Transaction $transaction -NonQuery
        }
        # With their articles, or on their own when the run archived no article. None when the news stays archived.
        if ([int] $manifest.newsAlertsArchived -gt 0 -and -not $KeepNews -and ($newsGoes -or [int] $manifest.newsArchived -eq 0)) {
            $newsAlertsBack = Invoke-Sql $RestoreAlertsSql @{ '@ex' = $exerciseId; '@channel' = $NewsChannel; '@stamp' = $archiveStamp } -Transaction $transaction -NonQuery
        }
        # A manifest written before this script archived weather has neither count: no weather statement is run.
        $weatherBack = @()
        $weatherAlertsBack = 0
        $weatherParameters = @{ '@ex' = $exerciseId; '@channel' = $WeatherChannel; '@stamp' = $archiveStamp }
        $sampleBack = 0
        if ([int] $manifest.weatherArchived -gt 0) {
            # The source first: it finds its rows by DeletedAt = the stamp, which the weather restore then clears.
            $sampleBack = Invoke-Sql $RestoreSampleSql $sampleParameters -Transaction $transaction -NonQuery
            $weatherBack = @(Invoke-Sql $RestoreWeatherSql $weatherParameters -Transaction $transaction)
        }
        if ([int] $manifest.weatherAlertsArchived -gt 0) { $weatherAlertsBack = Invoke-Sql $RestoreAlertsSql $weatherParameters -Transaction $transaction -NonQuery }
        # A manifest written before this script archived direct messages has no count: no DM statement is run. The
        # rows are found by this exercise and the run's own stamp, so a message removed in the app stays removed.
        # A database without the DmMessages table (the DirectMessages migration rolled back since) skips them with a
        # warning, and the rest of the restore goes on.
        $dmBack = 0
        $dmTableMissing = $false
        if ([int] $manifest.dmMessagesArchived -gt 0) {
            $dmTableMissing = [int] (Invoke-Sql $DmTableSql -Transaction $transaction -Scalar) -eq 0
            if (-not $dmTableMissing) { $dmBack = Invoke-Sql $RestoreDmSql @{ '@ex' = $exerciseId; '@stamp' = $archiveStamp } -Transaction $transaction -NonQuery }
        }
        # Evaluator notes: the same. A manifest written before this script archived them has no count.
        $notesBack = 0
        $notesTableMissing = $false
        if ([int] $manifest.evaluatorNotesArchived -gt 0) {
            $notesTableMissing = [int] (Invoke-Sql $NotesTableSql -Transaction $transaction -Scalar) -eq 0
            if (-not $notesTableMissing) { $notesBack = Invoke-Sql $RestoreNotesSql @{ '@ex' = $exerciseId; '@stamp' = $archiveStamp } -Transaction $transaction -NonQuery }
        }
        $transaction.Commit()
        Write-Host "Restored $posts post(s), $drafts draft(s) and $items imported run-sheet item(s) from $RestoreManifest." -ForegroundColor Green
        if ([int] $manifest.newsArchived -gt 0) {
            if ($KeepNews) { Write-Host "  News: the manifest archived $([int] $manifest.newsArchived) article(s); left archived (-KeepNews)." -ForegroundColor Yellow }
            elseif ($liveNews -gt 0 -and -not $RestoreNewsOverLive) {
                $newsRefused = $true
                Write-Host "  News: NOT restored. The manifest archived $([int] $manifest.newsArchived) article(s), but $liveNews news article(s) are live in this exercise now (seeded or written since that clear). Restoring over them would leave two copies of each story live, with two leads, and the next Seed-DemoNews.ps1 would stop." -ForegroundColor Red
                Write-Host '  To restore the news too: delete the live articles in /staff/content (retract a published one first), then run this same restore again (what is already restored is left as it is). Or pass -RestoreNewsOverLive to restore them beside the live ones.' -ForegroundColor Yellow
            }
            else {
                Write-Host "  Restored $news of $([int] $manifest.newsArchived) news article(s)." -ForegroundColor $(if ($news -eq [int] $manifest.newsArchived) { 'Green' } else { 'Yellow' })
                if ($starterBack -gt 0) { Write-Host "  $starterBack of them are Portal starter stories: their source is pulse-filler-v1 again, so Portal set-up counts them as seeded." -ForegroundColor Green }
                if ($liveNews -gt 0) { Write-Host "  $liveNews news article(s) were already live (-RestoreNewsOverLive): a story may now be live twice. Delete the copies you do not want in /staff/content before seeding again." -ForegroundColor Yellow }
            }
        }
        if ([int] $manifest.newsAlertsArchived -gt 0) {
            $alertsStay = if ($KeepNews -or $newsRefused) { ' The rest stay archived with the news.' } else { '' }
            Write-Host "  Restored $newsAlertsBack of $([int] $manifest.newsAlertsArchived) news alert(s).$alertsStay" -ForegroundColor $(if ($newsAlertsBack -eq [int] $manifest.newsAlertsArchived) { 'Green' } else { 'Yellow' })
        }
        if ([int] $manifest.weatherArchived -gt 0 -or [int] $manifest.weatherAlertsArchived -gt 0) {
            $whole = $weatherBack.Count -eq [int] $manifest.weatherArchived -and $weatherAlertsBack -eq [int] $manifest.weatherAlertsArchived
            Write-Host "  Restored $($weatherBack.Count) of $([int] $manifest.weatherArchived) weather product(s) and $weatherAlertsBack of $([int] $manifest.weatherAlertsArchived) weather alert(s)." -ForegroundColor $(if ($whole) { 'Green' } else { 'Yellow' })
            if ($sampleBack -gt 0) { Write-Host "  $sampleBack of them are sample storm items: their source is pulse-sample again, so the sample load counts them as loaded." -ForegroundColor Green }
            $scheduledBack = @($weatherBack | Where-Object Status -eq 'scheduled').Count
            if ($scheduledBack -gt 0) { $notes.Add("$scheduledBack restored weather product(s) are SCHEDULED and publish themselves once the scenario clock passes their time: unschedule them in the console if you do not want that.") }
        }
        if ([int] $manifest.dmMessagesArchived -gt 0 -and $dmTableMissing) {
            Write-Host "  Direct messages: NOT restored. The manifest archived $([int] $manifest.dmMessagesArchived) message(s), but no DmMessages table is visible to this login (the DirectMessages migration may not be applied). Skipped; the rest of the restore is done." -ForegroundColor Yellow
        }
        elseif ([int] $manifest.dmMessagesArchived -gt 0) {
            Write-Host "  Restored $dmBack of $([int] $manifest.dmMessagesArchived) direct message(s)." -ForegroundColor $(if ($dmBack -eq [int] $manifest.dmMessagesArchived) { 'Green' } else { 'Yellow' })
        }
        if ([int] $manifest.evaluatorNotesArchived -gt 0 -and $notesTableMissing) {
            Write-Host "  Evaluator notes: NOT restored. The manifest archived $([int] $manifest.evaluatorNotesArchived) note(s), but there is $NotesMissingText. Skipped; the rest of the restore is done." -ForegroundColor Yellow
        }
        elseif ([int] $manifest.evaluatorNotesArchived -gt 0) {
            Write-Host "  Restored $notesBack of $([int] $manifest.evaluatorNotesArchived) evaluator note(s)." -ForegroundColor $(if ($notesBack -eq [int] $manifest.evaluatorNotesArchived) { 'Green' } else { 'Yellow' })
        }
        foreach ($line in $notes) { Write-Host "  $line" -ForegroundColor Yellow }
        if ($newsRefused) {
            # Not a clean restore: the posts are back (committed above) but the news is not. Exit 2, so a
            # transcript or a calling script cannot read this run as a full restore. The finally block still
            # closes the connection.
            Write-Host 'RESTORE INCOMPLETE: the news was not restored (exit code 2). Everything else above was restored and committed.' -ForegroundColor Red
            exit 2
        }
        return
    }

    $current = if ($PSBoundParameters.ContainsKey('KeepStorylineId')) { $KeepStorylineId } else {
        Invoke-Sql "SELECT TOP 1 JSON_VALUE(Payload, '$.storylineId') FROM TelemetryEvents WHERE ExerciseId = @ex AND EventType IN ('engine.content_seeded', 'exercise.scenario.updated') ORDER BY WallClockTime DESC" @{ '@ex' = $exerciseId } -Scalar
    }
    if (-not $current) { throw 'No seed or saved scenario found; pass -KeepStorylineId (or seed first).' }
    $current = [Guid] $current

    $postCount = Invoke-Sql 'SELECT COUNT(*) FROM Posts WHERE ExerciseId = @ex AND DeletedAt IS NULL AND CreatedWallClock < @before' @{ '@ex' = $exerciseId; '@before' = $Before } -Scalar
    $keptPosts = Invoke-Sql 'SELECT COUNT(*) FROM Posts WHERE ExerciseId = @ex AND DeletedAt IS NULL AND CreatedWallClock >= @before' @{ '@ex' = $exerciseId; '@before' = $Before } -Scalar
    $draftRows = Invoke-Sql "SELECT DraftId, Disposition FROM EngineReviewItems WHERE ExerciseId = @ex AND Disposition IN ($($Clearable -join ',')) AND StorylineId <> @current" @{ '@ex' = $exerciseId; '@current' = $current }
    $counting = Invoke-Sql 'SELECT COUNT(*) FROM EngineReviewItems WHERE ExerciseId = @ex AND Disposition = @cd AND StorylineId <> @current' @{ '@ex' = $exerciseId; '@cd' = $CountingDown; '@current' = $current } -Scalar
    $importedRows = @(Invoke-Sql $ImportedItemsSql @{ '@ex' = $exerciseId; '@before' = $Before; '@lease' = $ClaimLeaseSeconds })
    $itemsToArchive = @($importedRows | Where-Object { $_.CreatedBefore -eq 1 -and $_.Publishing -eq 0 })
    $itemsPublishing = @($importedRows | Where-Object { $_.CreatedBefore -eq 1 -and $_.Publishing -eq 1 -and $_.ClaimStuck -eq 0 })
    $itemsStuck = @($importedRows | Where-Object { $_.CreatedBefore -eq 1 -and $_.ClaimStuck -eq 1 })
    $keptItems = @($importedRows | Where-Object { $_.CreatedBefore -eq 0 }).Count
    $newsRows = @()
    $newsCount = 0
    $keptNews = 0
    $starterRows = @()
    $newsAlerts = [pscustomobject]@{ Alerts = 0; NotCleared = 0 }
    if (-not $KeepNews) {
        $newsParameters = @{ '@ex' = $exerciseId; '@channel' = $NewsChannel; '@before' = $Before }
        $newsRows = @(Invoke-Sql $NewsCountsSql $newsParameters)
        $newsCount = [int] (($newsRows | Measure-Object -Property Items -Sum).Sum)
        $keptNews = Invoke-Sql $NewsKeptSql $newsParameters -Scalar
        $newsAlerts = @(Invoke-Sql $AlertsSql $newsParameters)[0]
        $starterRows = @(Invoke-Sql $StarterSql ($newsParameters + @{ '@starter' = $StarterSource }))
    }

    $newsAlertCount = [int] $newsAlerts.Alerts

    $weatherReadParameters = @{ '@ex' = $exerciseId; '@channel' = $WeatherChannel; '@before' = $Before }
    $weatherRows = @(Invoke-Sql $WeatherItemsSql $weatherReadParameters)
    $weatherToArchive = @($weatherRows | Where-Object { $_.CreatedBefore -eq 1 })
    $sampleRows = @(Invoke-Sql $SampleSql ($weatherReadParameters + @{ '@sample' = $SampleSource }))
    $weatherAlerts = @(Invoke-Sql $AlertsSql $weatherReadParameters)[0]
    $weatherAlertCount = [int] $weatherAlerts.Alerts
    $dmTableMissing = [int] (Invoke-Sql $DmTableSql -Scalar) -eq 0
    $dmPreview = if ($dmTableMissing) { [pscustomobject]@{ Messages = 0; Conversations = 0; Kept = 0 } }
    else { @(Invoke-Sql $DmMessagesSql @{ '@ex' = $exerciseId; '@before' = $Before })[0] }
    $dmCount = [int] $dmPreview.Messages
    $notesTableMissing = [int] (Invoke-Sql $NotesTableSql -Scalar) -eq 0
    $notesPreview = if ($notesTableMissing) { [pscustomobject]@{ Notes = 0; Kept = 0 } }
    else { @(Invoke-Sql $NotesSql @{ '@ex' = $exerciseId; '@before' = $Before })[0] }
    $notesCount = [int] $notesPreview.Notes

    Write-Host "Exercise $exerciseId ($ApiHost) on $here; current storyline $current"
    Write-Host "  Posts to archive (created before $($Before.ToString('u'))): $postCount   (kept: $keptPosts)"
    Write-Host "  Stale drafts to veto (Queued/Held, other storylines):      $(@($draftRows).Count)"
    if ($counting -gt 0) { Write-Host "  Stale drafts COUNTING DOWN, left alone:                    $counting" -ForegroundColor Yellow }
    Write-Host "  Imported run-sheet items to archive (MSEL, any status):    $($itemsToArchive.Count)   (kept, created since: $keptItems)"
    if ($itemsToArchive.Count -gt 0) {
        Write-Host "    Inject # (status): $(($itemsToArchive | ForEach-Object { "$($_.ExternalRef) ($($_.Status))" }) -join ', ')"
        $firing = @($itemsToArchive | Where-Object Status -eq 'firing').Count
        if ($firing -gt 0) { Write-Host "    $firing of them still FIRING: archiving stops the posts they have not released yet." -ForegroundColor Yellow }
    }
    if ($itemsPublishing.Count -gt 0) {
        Write-Host "  Imported items PUBLISHING a post right now, left alone:    $($itemsPublishing.Count)   (Inject # $(($itemsPublishing | ForEach-Object ExternalRef) -join ', '); run again in a few seconds)" -ForegroundColor Yellow
    }
    if ($itemsStuck.Count -gt 0) {
        Write-Host "  Imported items with a STUCK claim, left alone:              $($itemsStuck.Count)   (Inject # $(($itemsStuck | ForEach-Object { "$($_.ExternalRef) ($($_.Status))" }) -join ', '))" -ForegroundColor Yellow
        Write-Host "    claim stuck (over $ClaimLeaseSeconds s): Release/Retry it in the console, then run again. A firing item settles by itself once PAUSE INJECTS and FREEZE are off." -ForegroundColor Yellow
    }

    if ($KeepNews) { Write-Host '  News articles: left alone (-KeepNews).' }
    else {
        Write-Host "  News articles to archive (channel news, any status):       $newsCount   (kept, created since: $keptNews)"
        if ($newsCount -gt 0) { Write-Host "    by status: $(($newsRows | ForEach-Object { "$($_.Status) $($_.Items)" }) -join ', ')" }
        Write-Host "  News alerts to archive:                                    $newsAlertCount   (not cleared yet: $([int] $newsAlerts.NotCleared))"
        $starterArchived = @($starterRows | Where-Object Archived -eq 1).Count
        Write-Host "  Portal starter stories to free for Portal set-up:          $($starterRows.Count)   (archived already: $starterArchived; the rest are in the news above)"
        foreach ($story in $starterRows) { Write-Host "    $(if ($story.Archived -eq 1) { 'archived' } else { $story.Status }): $(([string] $story.Headline) -replace '[\p{Cc}\p{Cf}]', ' ')" }
    }
    Write-Host "  Weather products to archive (any status, drafts too):      $($weatherToArchive.Count)   (kept, created since: $($weatherRows.Count - $weatherToArchive.Count))"
    foreach ($product in $weatherToArchive) { Write-Host "    $($product.Status): $(([string] $product.Headline) -replace '[\p{Cc}\p{Cf}]', ' ')" }
    $sampleArchived = @($sampleRows | Where-Object Archived -eq 1).Count
    Write-Host "  Sample storm items to free for the sample load:            $($sampleRows.Count)   (archived already: $sampleArchived; the rest are in the weather above)"
    foreach ($item in $sampleRows) { Write-Host "    $(if ($item.Archived -eq 1) { 'archived' } else { $item.Status }): $(([string] $item.ExternalRef) -replace '[\p{Cc}\p{Cf}]', ' ')" }
    Write-Host "  Weather alerts to archive:                                 $weatherAlertCount   (not cleared yet: $([int] $weatherAlerts.NotCleared))"
    if ($dmTableMissing) { Write-Host "  Direct messages to archive:                                0   (no DmMessages table visible to this login: the DirectMessages migration may not be applied)" -ForegroundColor Yellow }
    else { Write-Host "  Direct messages to archive:                                $dmCount   (in $([int] $dmPreview.Conversations) conversation(s); kept, created since: $([int] $dmPreview.Kept))" }
    if ($notesTableMissing) { Write-Host "  Evaluator notes to archive:                                0   ($NotesMissingText)" -ForegroundColor Yellow }
    else { Write-Host "  Evaluator notes to archive:                                $notesCount   (kept, created since: $([int] $notesPreview.Kept))" }

    if ($WhatIf) { Write-Host 'WhatIf: nothing changed.' -ForegroundColor Cyan; return }
    if ($postCount -eq 0 -and @($draftRows).Count -eq 0 -and $itemsToArchive.Count -eq 0 -and $newsCount -eq 0 -and $newsAlertCount -eq 0 -and $starterRows.Count -eq 0 -and $weatherToArchive.Count -eq 0 -and $sampleRows.Count -eq 0 -and $weatherAlertCount -eq 0 -and $dmCount -eq 0 -and $notesCount -eq 0) { Write-Host 'Nothing to clear.' -ForegroundColor Green; return }

    # Microsecond-truncated so the stamp round-trips exactly through datetimeoffset(7) and the manifest.
    $stamp = [DateTimeOffset]::FromUnixTimeMilliseconds([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
    $transaction = $connection.BeginTransaction()
    $archived = Invoke-Sql 'UPDATE Posts SET DeletedAt = @stamp WHERE ExerciseId = @ex AND DeletedAt IS NULL AND CreatedWallClock < @before' @{ '@stamp' = $stamp; '@ex' = $exerciseId; '@before' = $Before } -Transaction $transaction -NonQuery
    $vetoedRows = @(Invoke-Sql $VetoDraftsSql @{ '@vetoed' = $Vetoed; '@ex' = $exerciseId; '@current' = $current } -Transaction $transaction)
    # The manifest names the rows this statement changed (its OUTPUT), not the preview's.
    $itemRows = @(Invoke-Sql $ArchiveItemsSql @{ '@stamp' = $stamp; '@ex' = $exerciseId; '@before' = $Before } -Transaction $transaction)
    if ($itemRows.Count -gt 0) { [void] (Invoke-Sql $BumpQueueSql @{ '@ex' = $exerciseId } -Transaction $transaction -NonQuery) }
    # The count is the statement's own (rows affected), not the preview's.
    $newsArchived = 0
    if (-not $KeepNews -and $newsCount -gt 0) {
        $newsArchived = Invoke-Sql $ArchiveNewsSql @{ '@stamp' = $stamp; '@ex' = $exerciseId; '@channel' = $NewsChannel; '@before' = $Before } -Transaction $transaction -NonQuery
    }
    $newsAlertsArchived = 0
    if ($newsAlertCount -gt 0) {
        $newsAlertsArchived = Invoke-Sql $ArchiveAlertsSql @{ '@stamp' = $stamp; '@ex' = $exerciseId; '@channel' = $NewsChannel; '@before' = $Before } -Transaction $transaction -NonQuery
    }
    # After the archive, in its transaction: every archived starter story, this run's and earlier ones.
    $starterRetagged = 0
    if (-not $KeepNews -and $starterRows.Count -gt 0) {
        $starterRetagged = Invoke-Sql $RetagStarterSql @{ '@ex' = $exerciseId; '@channel' = $NewsChannel; '@starter' = $StarterSource } -Transaction $transaction -NonQuery
    }
    $weatherParameters = @{ '@stamp' = $stamp; '@ex' = $exerciseId; '@channel' = $WeatherChannel; '@before' = $Before }
    $weatherArchived = 0
    $weatherAlertsArchived = 0
    if ($weatherToArchive.Count -gt 0) { $weatherArchived = Invoke-Sql $ArchiveWeatherSql $weatherParameters -Transaction $transaction -NonQuery }
    if ($weatherAlertCount -gt 0) { $weatherAlertsArchived = Invoke-Sql $ArchiveAlertsSql $weatherParameters -Transaction $transaction -NonQuery }
    # After the archive, in its transaction: every archived sample storm item, this run's and earlier ones.
    $sampleRetagged = 0
    if ($sampleRows.Count -gt 0) {
        $sampleRetagged = Invoke-Sql $RetagSampleSql @{ '@ex' = $exerciseId; '@channel' = $WeatherChannel; '@sample' = $SampleSource } -Transaction $transaction -NonQuery
    }
    $dmArchived = 0
    if ($dmCount -gt 0) { $dmArchived = Invoke-Sql $ArchiveDmSql @{ '@stamp' = $stamp; '@ex' = $exerciseId; '@before' = $Before } -Transaction $transaction -NonQuery }
    $notesArchived = 0
    if ($notesCount -gt 0) { $notesArchived = Invoke-Sql $ArchiveNotesSql @{ '@stamp' = $stamp; '@ex' = $exerciseId; '@before' = $Before } -Transaction $transaction -NonQuery }

    $folder = Join-Path $env:LOCALAPPDATA 'Pulse\demo-restore'
    New-Item -ItemType Directory -Force $folder | Out-Null
    $manifestPath = Join-Path $folder ($stamp.ToString('yyyyMMddTHHmmssZ') + '.json')
    [ordered]@{
        exerciseId    = "$exerciseId"
        target        = [ordered]@{ server = "$($target.ServerName)"; database = "$($target.DatabaseName)" }
        archiveStamp  = $stamp.ToString('o')
        postsArchived = $archived
        vetoedDrafts  = @($vetoedRows | ForEach-Object { [ordered]@{ id = "$($_.DraftId)"; from = [int] $_.Disposition } })
        importedItems = @($itemRows | ForEach-Object { [ordered]@{ id = "$($_.Id)"; externalRef = "$($_.ExternalRef)"; status = "$($_.Status)" } })
        newsArchived  = [int] $newsArchived
        newsAlertsArchived = [int] $newsAlertsArchived
        starterStoriesRetagged = [int] $starterRetagged
        weatherArchived       = [int] $weatherArchived
        weatherAlertsArchived = [int] $weatherAlertsArchived
        sampleStormRetagged   = [int] $sampleRetagged
        dmMessagesArchived    = [int] $dmArchived
        evaluatorNotesArchived = [int] $notesArchived
    } | ConvertTo-Json -Depth 4 | Set-Content $manifestPath
    $committing = $true
    $transaction.Commit()

    # The undo needs this run's target again. The connection string itself is never printed.
    $undo = "pwsh $PSCommandPath -RestoreManifest `"$manifestPath`""
    $targetParameters = if ($ConnectionString) { @('ApiHost') } else { @('ApiHost', 'Subscription', 'SqlServer', 'Database') }
    foreach ($name in $targetParameters) { if ($PSBoundParameters.ContainsKey($name)) { $undo += " -$name '$($PSBoundParameters[$name])'" } }
    if ($ConnectionString) { $undo += ' -ConnectionString <the same -ConnectionString as this run>' }

    Write-Host "Archived $archived post(s) and $($itemRows.Count) imported run-sheet item(s); vetoed $($vetoedRows.Count) stale draft(s)." -ForegroundColor Green
    if (-not $KeepNews) { Write-Host "Archived $newsArchived news article(s) and $newsAlertsArchived news alert(s). Seed them again with Seed-DemoNews.ps1." -ForegroundColor Green }
    if ($starterRetagged -gt 0) { Write-Host "Freed $starterRetagged archived Portal starter stor$(if ($starterRetagged -eq 1) { 'y' } else { 'ies' }) (source retagged): Portal set-up's Add starter stories adds a fresh set, timed from the clock when it runs." -ForegroundColor Green }
    Write-Host "Archived $weatherArchived weather product(s) and $weatherAlertsArchived weather alert(s)." -ForegroundColor Green
    if ($sampleRetagged -gt 0) { Write-Host "Freed $sampleRetagged archived sample storm item(s) (source retagged): the next sample load lays out a fresh storm, timed from the scenario clock when it runs." -ForegroundColor Green }
    Write-Host "Archived $dmArchived direct message(s)." -ForegroundColor Green
    if ($notesTableMissing) { Write-Host "Archived 0 evaluator notes ($NotesMissingText)." -ForegroundColor Yellow }
    else { Write-Host "Archived $notesArchived evaluator note(s)." -ForegroundColor Green }
    Write-Host "Undo with:  $undo"
    Write-Host 'Refresh the participant and console tabs to see the cleared state.'
}
catch {
    $failure = $_
    if ($transaction -and $transaction.Connection) {
        try { $transaction.Rollback() } catch { Write-Verbose "Rollback after the failure also failed: $($_.Exception.Message)" }
    }
    if ($manifestPath -and (Test-Path -LiteralPath $manifestPath)) {
        if ($committing) {
            Write-Host "The commit failed or its answer was lost, so whether this clear landed is unknown. Kept the manifest: $manifestPath" -ForegroundColor Yellow
            Write-Host 'Run -WhatIf to see what is still live before restoring from it.' -ForegroundColor Yellow
        }
        else {
            Remove-Item -LiteralPath $manifestPath -Force -ErrorAction SilentlyContinue
        }
    }
    throw $failure
}
finally {
    $connection.Close()
}
