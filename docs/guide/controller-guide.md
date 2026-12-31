# Pulse Controller Guide

> **Audience:** exercise controllers who run the simulated media world during an exercise. You know HSEEP,
> MSELs, injects, StartEx and EndEx from Cadence; this guide shows where those things live in Pulse.
> **Applies to:** Pulse as of December 2026.
> **See also:** [Guide home](README.md) · [Getting started](getting-started.md) ·
> [Planner guide](planner-guide.md) · [Participant guide](participant-guide.md) ·
> [Glossary](glossary.md) · [Troubleshooting](troubleshooting.md)

Labels in **bold** are the words you see on screen. Keyboard shortcuts are shown as <kbd>Ctrl</kbd>+<kbd>K</kbd>;
on a Mac, use <kbd>⌘</kbd> wherever this guide says <kbd>Ctrl</kbd>.

---

## 1. Your role and the two worlds

As a controller you run the **simulation cell (SimCell)** for the media environment. You speak for every
simulated account (personas), release scripted content from the run sheet, keep the background chatter at the
right level, moderate, and pause the world when you need to.

### Two worlds that never mix

Pulse has two visual worlds, and they are designed so you can never mistake one for the other.

| | What participants see (the fiction) | What you see (the console) |
|---|---|---|
| Look | A consumer social app in the exercise's own branding | The dark, dense COBRA staff look, like Cadence |
| Content | Posts, replies, profiles, trending hashtags | The same posts **plus** who really sent them, the run sheet, the review queue and the controls |
| Time | **Scenario time only** | Scenario time **and** wall-clock time |

What this means for you:

- **Participants never see who is behind a post.** A post you write as @FairhavenWater looks to them exactly like
  any other @FairhavenWater post. The origin line (**SIMCELL · MANUAL** on a post a controller wrote) and your
  role label appear only in the console.
- **Never show the console to participants.** If you need to see what they see, use **Preview as participant**
  (below), or keep a separate participant device signed in.
- **The console header has a classification line** (the exercise's top banner text, or `UNCLASSIFIED // FOUO`
  when none is set) and the words **Controller Console**.
  If you can see those, you are looking at the staff world.

### Scenario time and wall-clock time

Every time a participant sees is **scenario time**: the exercise clock, in the exercise's time zone. It stops
while the world is frozen. Pressing **Start exercise** runs it, if it is not already running; see
[Starting the exercise](#starting-the-exercise-startex).

The console shows both, Cadence-style:

- The staff header shows a **SCENARIO** clock and a **LOCAL** wall clock side by side.
- When you compose a post, the panel shows **SCENARIO**, **WALL·UTC** and **OPERATOR** (your role). Only the
  scenario time is stamped on the post.
- The run sheet and Live world show scenario times (Live world names the time zone: **SCENARIO TIME · …**).

How **SCENARIO** compares with real time in the exercise's time zone:

- **Before the clock starts**, it shows real time. It is not counting scenario time yet.
- **When the clock starts**, it starts at the current date and time. You cannot set a fictional scenario date,
  and there is no control to set the clock or jump it forward.
- **After a Freeze**, it is behind real time by the length of the freeze, because frozen time does not count.
- **LOCAL** uses your own device's time zone, so it can differ from **SCENARIO** by whole hours. That gap is
  expected.

> **Tip:** When you brief a time to players or evaluators, use the scenario clock in the header, never your
> watch.

### Preview as participant

To check what participants are seeing without leaving the console:

1. Select **Preview as participant** in the staff header. The button is on the console, on **Portal Setup**
   and on the **Top Stories** board.
2. The work area is replaced by a read-only copy of the participant app, labelled
   **PREVIEW AS PARTICIPANT — READ-ONLY**. It shows the exercise's real content and alert bar. You can open
   posts, profiles, pages and materials, but you cannot post, like or follow, and nothing you do is recorded
   as participant activity.
3. Choose **Social** or **Portal** at the top. The console opens on Social; Portal setup and Top Stories open
   on Portal. The choice appears only where Portal is available. The menu above the channel is the participants'
   own: it lists every channel that is on for the exercise, such as **News**, and you can switch channels with it.
4. Select **Exit preview** to return to where you were.

What to expect:

- **Saved settings only.** The preview shows what has been saved. Anything you have typed but not saved is not
  shown, and is still there when you exit.
- **Links stay in the preview.** A link to Social, News or Weather opens that channel inside the preview, and
  **Back in preview** returns. If the channel is off or not available, you see the participants' "not found" page and the
  bar says why.
- **Some links do not open**, for example the alerts history and links to other websites. The bar names what
  it did not open.
- **Portal turned off.** You can still preview it; the bar reads **Portal is off for this exercise:
  participants cannot open it**, and names the channels they can open.

## 2. Signing in and the console tour

### Signing in

1. Open the staff sign-in page. Your planner or org admin gives you the address; an exercise's staff sign-in
   address ends in `/staff/login`.
2. Sign in the way your account was set up:
   - **Email and password.** This is how staff who were invited by an org admin sign in. On an exercise's address
     the page opens on **Username** and **Password**: select **Sign in with email instead**, then enter your
     **Email** and **Password**.
   - **Username and password** for one exercise. Enter your **Username** and **Password**.
3. Select **Sign in**. Pulse opens the **Controller Console** for the exercise you are assigned to.

There is no exercise field to fill in. With a username and password, the exercise is set by the address you sign in
at. For first-time sign-in with an invite link, choosing a password, and signing in to an organization, see
[Signing in as staff](getting-started.md#signing-in-as-staff). To leave, select **Sign out** in the staff header.

### Picking the active exercise

If you are assigned to **two or more exercises**, an **Active exercise** panel appears above the console:

- The exercise you are working in is marked **ACTIVE** with a check mark.
- Select **Switch to *name* (*role*)** to move to another exercise. The console reloads its personas, run sheet
  and Live world for the new exercise; nothing from the previous exercise stays on screen.

If you have only one assignment the panel does not appear; the exercise name in the header tells you where you are.

> **Important:** The header's exercise name and state pill are the source of truth. Check them before you fire
> anything, especially if you work on several exercises in one day.

### Other staff surfaces

The **PULSE** lockup at the top left opens a menu of the staff surfaces your role can reach. For a controller these
are **Controller Console**, **Exercise Management**, **Participants**, **Exercise Report**,
**Evaluator Dashboard**, **Channel content**, **Weather Zones**, **Persona Library**, **Portal Setup**
and **Top Stories**. Portal Setup's
[starter stories](#starter-stories) are covered in section 3. Exercise Management
and Participants are covered in the [Planner guide](planner-guide.md).

### Console tour

![The Controller Console: the engine bar across the top, the steering row, the Live world and Run sheet columns, and the review queue on the right](img/console-overview.png)

From top to bottom, left to right:

| Area | What it is |
|---|---|
| **Staff header** (navy bar) | Surface menu, exercise name with your role beneath it (for example **CONTROLLER**), **SCENARIO** and **LOCAL** clocks, the exercise **state pill**, **Preview as participant**, your name on the account button (**Edit my name**), **Sign out** |
| **Engine bar** | The always-visible engine switch (**ENGINE · LIVE** / **ENGINE · SUGGEST-ONLY** / **ENGINE · STOPPED**, or **ENGINE · PAUSED** while a pause holds it), the demand meter, the "need review" count and **Swamped mode** (see [section 10](#10-the-ai-engine)) |
| **Title row** | **CONTROLLER CONSOLE**, **Start exercise** / **End exercise**, **Export posts**, **Exercise report**, your role |
| **Shortcut strip** | A reminder: <kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd> **Post as a persona** |
| **Steering row** | The **Pause** pill, the **White noise** control, and the storyline escalation dial |
| **LIVE WORLD** (left column) | Every post in the exercise, newest first, with **Reply as…**, **Pin for everyone** and **Take down** |
| **RUN SHEET** (right column) | Your scripted injects: fire, hold, skip, mark fired, edit, import |
| **REVIEW QUEUE** (far right) | Drafts from the AI engine waiting for your decision |
| **Toolstrip** (right edge) | **PERSONAS** (opens the persona search), **ENGINE** (engine settings), **USAGE** (AI usage), **ADMIN** (participant login triage), **HELP** (what this page is for) |

**The role label.** The line under the exercise name in the header shows the role you hold on this exercise:
**CONTROLLER**, **LEAD CONTROLLER**, **PLANNER** or **EVALUATOR**. The title row, and **OPERATOR** in the composer,
show the same role in ordinary case, for example "Controller" or "Lead controller". Pulse shows your role here, not
your name.

**Evaluators** land on their own **Evaluator Dashboard** when they sign in, and can open this same console from the
surface launcher in a read-only form. They see a **View only** chip, and every control that changes the exercise is
absent. They can still export posts and open the **Exercise Report**
([section 12](#12-after-the-exercise-export-and-report)). Their one write is a note on the evaluator timeline,
described next.

**The evaluator timeline.** Evaluators and controllers can also open **Evaluator Dashboard** from the surface
launcher (planners cannot). It shows one view, the timeline of the exercise: posts and replies, takedowns,
published, revised and retracted content, alerts and fired injects, newest first. It is read-only, except that
evaluators can add notes.

- The first time on each row is **scenario time**. The smaller line starting **Wall** is the real clock. A row
  marked **PRE-START** happened before the exercise first went live, so its time is not exercise time.
  **SETUP** marks backdated set-up posts.
- Removed rows keep their original text and are marked **TAKEN DOWN** or **RETRACTED**. An **EDITED** post
  shows the text as first posted.
- The list checks for new rows every 10 seconds. If you have scrolled down or are in the list, new rows wait
  behind an **N new** button. **Load earlier** goes further back.
- One limit: a post backdated during conduct to before the newest page of rows does not appear on
  its own. Reload the page to see it (or use **Load earlier**, if it is older than everything shown).
- Filter by channel, origin, scenario time range or a search of name, handle and text. Noise is hidden until you
  turn on **Show noise**.

**Evaluator notes.** Only evaluators can add notes, and only evaluators see them, including each other's.
Controllers see the timeline without them.

- Use the flag (**Add note**) on a post, reply or takedown row, or press <kbd>B</kbd> while focus is in that row.
  **Add moment note** notes the current moment.
- Type the note (up to 500 characters), choose **STRENGTH**, **IMPROVEMENT** or **OBSERVATION** (the default)
  with <kbd>Alt</kbd>+<kbd>1</kbd>, <kbd>2</kbd> or <kbd>3</kbd>, and press <kbd>Enter</kbd> to save.
  <kbd>Shift</kbd>+<kbd>Enter</kbd> starts a new line and <kbd>Esc</kbd> cancels.
- The note appears on the timeline with your name, the scenario time and, for a post, who wrote it and when.
- A saved note cannot be edited or deleted. Resetting the exercise removes every note for good. Choosing
  any **origin** filter hides notes. In the channel filter notes count as **SYSTEM / INJECTS**, so choosing
  only other channels hides them.

**Planners** can open the console too. They see a chip reading **Planner: content only. Conduct is
controller-only**. A planner can add, edit, delete, reorder and import run sheet items and edit personas, and while
the exercise is still in **Build** can post as a persona and pin. A planner cannot start or end the exercise, fire,
hold or skip injects, take down posts, set white noise, pause or freeze, or act on the review queue. **Exercise report**
and **Export posts** work for a planner too.

## 3. Before StartEx, starting and ending

### Pre-flight checklist

Walk this list before every StartEx. It takes about ten minutes.

| ✓ | Check | Where |
|---|---|---|
| ☐ | The header shows the **right exercise** and the state pill reads **STAGED** | Staff header |
| ☐ | The personas you need are listed, with the right display names, avatars and verified marks | <kbd>Ctrl</kbd>+<kbd>K</kbd>, then **Edit persona** ([section 11](#11-personas)) |
| ☐ | The run sheet is loaded and in story order; **Assigned to** is set to **All**, so items for other controllers show too | Run sheet ([section 5](#5-the-run-sheet)) |
| ☐ | If you script in Cadence, the MSEL is imported and the dry run showed no failed rows | Run sheet → **Import from Excel** |
| ☐ | Media the injects need (photos, videos) is in the library | Composer → **From library** |
| ☐ | **White noise** is at the level you want for the opening (often **Off** until StartEx) | Steering row |
| ☐ | The pause tier is what you expect. Many teams rest at **ENGINE PAUSED** before StartEx; it must **never** be **WORLD FROZEN** when players arrive | **Pause** pill |
| ☐ | **SCENARIO** and **LOCAL** match, allowing for the time zone. If the clock is already running and well behind, tell Dynamis support before StartEx | Staff header ([Scenario time](#scenario-time-and-wall-clock-time)) |
| ☐ | The **REVIEW QUEUE** is empty (no stale drafts from a rehearsal) | Review queue |
| ☐ | A participant device (or **Preview as participant**) shows the opening feed in scenario time | Preview |
| ☐ | If the exercise uses News, the starter stories are added, shortly before StartEx | **Portal Setup** ([Starter stories](#starter-stories)) |
| ☐ | Evaluators know they are view-only apart from their own notes, and that StartEx/EndEx are controller actions | Briefing |

> **Note:** For a demo or a rehearsal, your Pulse administrator can also run a readiness check and reset the
> demo content between runs. Ask them before the first rehearsal of the day.

### Starter stories

Starter stories fill the news pages with ordinary local news, so that the world is not only about the
incident and quiet stretches do not look empty. To add them, open **Portal Setup** from the menu at the
top left, go to **Starter stories** and select **Add starter stories**.

It adds 14 everyday local-news stories:

- 4 are published straight away.
- 10 are scheduled, one for each scenario hour.
- All are tagged **background**, so staff can tell them apart. Participants see ordinary news.

Participants see these stories only if the exercise has **News** turned on: on the news pages, and,
if **Portal** is on too, in the portal's Top Stories. You can add them while News is off.

**Add them shortly before StartEx.** The 10 scheduled stories fall due one to ten scenario hours after
you add them, but they are published only while the exercise is live. Any scheduled story whose time
passes before StartEx goes out at once at StartEx, instead of one an hour. In an exercise shorter than
about 10 hours of scenario time, the later stories never appear.

- **Pressing the button again is safe.** It adds nothing twice and never overwrites edits.
- **Removed or retracted stories are not restored** by pressing it again.
- **The exercise needs a news outlet.** Without one, Pulse shows a message saying so and adds nothing.
  To fix it, open **Channel content** from the menu at the top left, select **New article**, and then
  select **Add the standard news outlet**. Then add the starter stories again.

You can add starter stories at any time. Planners can until the exercise is staged. Evaluators cannot.

### Starting the exercise (StartEx)

1. In the title row, select **Start exercise**. The button is offered only while the exercise is **STAGED**.
   Before that, the title row says that a planner still has to stage it.
2. A window names the exercise and says what starts. If a scheduled start is set and is still more than ten
   minutes away, it shows that time. Select **Start now**, or **Cancel** to leave the exercise staged.
3. The header state pill changes from **STAGED** to **LIVE**.

Start moves the exercise to **Live**. That does three things: the scenario clock runs, ambient chatter can now
publish ([section 10](#ambient-chatter)), and **Freeze world** now works ([section 9](#9-pausing-and-freezing)).
Before Start, ambient chatter does not publish and Pulse refuses a Freeze.

> **Important: Start exercise fires nothing from the run sheet.** Nothing on it goes out until you fire it
> ([section 5](#5-the-run-sheet)). News and weather that a planner scheduled go out by themselves when the scenario
> clock reaches their time; anything whose time has already passed goes out at Start.
>
> About the scenario clock:
>
> - If the clock is not running when you press Start, it starts at the current date and time.
> - The clock may already be running. Setting up the AI engine starts it, even while the exercise is **STAGED**
>   (Dynamis operations do this; there is no screen for it). Start then leaves the clock as it is and does not
>   reset it.
>
> **The shared demo exercise** is normally already **LIVE**, so you will usually see no **Start exercise** button.
> A reset does not change the exercise's state. If the header shows **STAGED**, select **Start exercise** and confirm.
> What you see after a reset:
>
> - The scenario clock is already running, because the reset sets up the engine. It starts again from the time of the
>   reset. Compare **SCENARIO** with **LOCAL**
>   in the header before you begin. If the scenario clock is well behind (allow for the time zone), tell Dynamis support.
> - The pause pill reads **ENGINE PAUSED** and white noise is **Off**. The reset leaves the engine paused so that
>   it does not react to the opening posts. To let the engine run, open the pause pill (it reads **ENGINE
>   PAUSED**) and select **Resume**. Do not select **Change**: that applies a pause tier again. Then check that the
>   engine switch reads the mode you want ([section 10](#10-the-ai-engine)). Set a white noise level if you want
>   background chatter.
> - **End exercise** is greyed out with a lock and "End is turned off for this exercise." If it has no lock, do
>   not press it, and tell Dynamis support (see [Ending the exercise](#ending-the-exercise-endex)).

Next to **Start exercise** a short line shows the planner's readiness check, for example "Readiness: all
blocking items done" or "Readiness: 2 blocking items open — starting is still allowed". It is information
only: it never stops you starting. If items are open, ask the planner whether that is intended.

There is no "un-start" once you have confirmed. If you start too early, **Pause** the world ([section 9](#9-pausing-and-freezing)) while you recover.

### Ending the exercise (EndEx)

> **In the shared demo exercise, End is turned off.** EndEx stops play for everyone, and the demo reset does not restore
> an ended exercise: it puts back the content, the clock and the pause state, but not the exercise state. So
> Dynamis operations protect the demo exercise: **End exercise** is greyed out with a lock icon, and the line
> beside it reads "End is turned off for this exercise." Pressing it does nothing, and the server refuses End
> however it is asked. Everything else in the console works as normal.
>
> **Finishing a demo session.** EndEx is spoken, not pressed: the exercise director announces it, and the
> exercise stays **LIVE** (players see no ended banner and can still post). Then either **Freeze world** to hold
> the screens still, or select **Pause engine** ([section 9](#9-pausing-and-freezing)) and set white noise to
> **Off**. If you froze the world, **Resume** before you leave: the scenario clock does not advance while the
> world is frozen. Tell Dynamis staff the session is over, so they can reset the demo before the next one.
>
> **If End has no lock in the demo exercise**, the protection is not active there. Do not press it, and tell
> Dynamis support. Any other exercise used for a demo or rehearsal is protected only if Dynamis operations
> have listed it.

1. Select **End exercise**.
2. In **End the exercise?**, read the exercise name, then type `END` in **Type END to confirm**.
3. Select **End exercise** (the red button). The state pill changes to **ENDEX**.

**EndEx stops play for everyone.** Check the exercise name in the dialog before you type `END`. If you end by
mistake, you can [reopen the exercise](#reopening-an-ended-exercise). Once a planner or org admin archives it on
**Exercise Management**, it can no longer be reopened.

**What EndEx changes.** Players who already have Pulse open see it change on its own, with no reload: a banner
reading **This exercise has ended. You can still read posts, but nothing new can be posted.** appears at the top,
and the feed, threads, profiles, notifications and their Following and Pinned tabs stay readable. Posting,
replying, liking, reposting, pinning, following and editing are all turned off, and Pulse refuses any attempt to
write. Anyone who opens or reloads Pulse after EndEx sees the same read-only view, so players can look back over
what happened. On the staff side, white noise stops (its status line reads **Stopped: the exercise has ended**),
ambient chatter stops, and a Freeze is refused.

**What stops with it.** Once the exercise ends, Pulse publishes no more injects and no more AI posts:

- A burst that is still firing stops where it is.
- **Fire**, **Fire next** and **Retry** are refused, with the reason. That includes an inject fired from Cadence.
- The AI stops drafting. A draft whose countdown ends is held, and **Approve** is refused.

**What EndEx does not stop.** The scenario clock keeps running, and **Post as a persona** still publishes. Stop posting
as a persona once the pill reads **ENDEX**: a player who reloads or opens Pulse afterwards can see it.

The pause pill can still read **RUNNING**. Go by the state pill: once it reads **ENDEX**, the exercise has ended.

#### Reopening an ended exercise

Use this when the exercise was ended by mistake. Any controller of the exercise can do it, until it is archived.

1. Select **Reopen exercise**, where **End exercise** was.
2. In **Reopen the exercise?**, select **Reopen exercise**. The state pill changes to **LIVE**.

The scenario clock carries on from the minute the exercise ended, however long ago that was. The ended banner goes
away and players can post again, with no reload. A burst that EndEx cut off carries on firing. Nothing is deleted.
If the world was frozen when the exercise ended, it is still frozen: select **Resume** when you are ready.

Pulse records the time when you end an exercise. For one ended before this was added, it takes the time since the end off
the clock, so check the scenario time before you fire anything.

#### On a tablet

EndEx is just as deliberate on an iPad or other touch screen. **End exercise** is a 44-pixel button. In **End the exercise?** the cursor stays in the **Type
END to confirm** field. If the on-screen keyboard opens, the dialog moves up so the field and **End exercise** stay
in view. **Cancel** and **End exercise** are at least 44 pixels tall and well apart, with **End exercise** on the
right. **End exercise** ignores taps for the first moment after the dialog opens (about 0.4 seconds) and only acts
once, so a double tap or a stray touch cannot end the exercise. The typed `END`, the controller-only rule and the
log entry are the same as on a desktop. **Cancel** (or Esc on a hardware keyboard) closes the dialog and puts you
back on **End exercise**.

> **Important: let your last burst finish first.** EndEx cuts off a burst that is still **Firing**.
>
> Close out in this order:
>
> 1. Let any burst that is still **Firing** finish, or **Hold** it ([section 5](#5-the-run-sheet)).
> 2. Select **End exercise** as above.
> 3. Announce EndEx in the room or on your bridge. Players do not need to reload: their open tabs switch to the
>    read-only view with the "exercise has ended" banner.

### Who can start and end

Only **controllers** see **Start exercise** and **End exercise**. Evaluators and planners can open the console
but do not see them, and Pulse refuses those actions from any other role. Staging the exercise and archiving it
are planner tasks; a planner stages it from **Exercise Settings**, under **Readiness** (see the
[Planner guide](planner-guide.md#staging-the-exercise)). Treat StartEx and EndEx as a controller call made on the
exercise director's word, exactly as you would in Cadence.

## 4. Posting as a persona

This is the core controller move: speaking in-character as any account in the world.

![The post-as-persona panel: the persona context on top, the composer with attachments and starting engagement, and the staff-only preview](img/post-as-persona.png)

### To post as a persona

1. Press <kbd>Ctrl</kbd>+<kbd>K</kbd> (or select **PERSONAS** on the toolstrip).
2. Type part of a name, handle or type in **Search personas…**. The list groups **Pinned**, **Recent**,
   **All personas** and, last, **Participants (real people)**; you can narrow it with **All types** (Agency, News, Citizen, Bad actor and so on).
3. Select the persona. The post panel opens with **PERSONA CONTEXT** (bio, **VOICE NOTES**, audience size and
   **RECENT POSTS**) so you can stay in voice.
4. Write the post in the **Post as *name*** box. The counter shows the characters left (280 maximum).
5. Optional: add media and starting engagement (below).
6. Check the **STAFF VIEW - NOT SENT** preview.
7. Select **Post**, or press <kbd>Ctrl</kbd>+<kbd>Enter</kbd>.

The panel shows **Posted** with the scenario time. The post appears in every participant feed within seconds,
with no refresh, and with no sign that a controller sent it.

> **Tip:** Pin the personas you use most (the pin icon beside each name in the search list) so they sit under
> **Pinned** at the top.

> **Accounts that belong to real people** are listed last and marked **PARTICIPANT**. A post you make from one goes
> out under that person's name, so Pulse asks you to tick **Post as** (their name) first, each time. In a run sheet item they sit under **Participants' accounts (real people)** at the end of
> the **Persona** list, and
> the item needs the same tick before you can save it.

> **Need an account that does not exist yet?** Select **New persona** at the top of the same search list (one
> <kbd>Tab</kbd> from the search box). See [To create a persona](#to-create-a-persona).

### Adding photos or video

- **Upload** picks files from your computer: up to **4 images or 1 video** per post (video must be MP4, H.264).
  Each upload shows its progress and can be cancelled.
- **From library** opens the exercise's media library: everything already uploaded for this exercise. Filter by
  **Images** or **Videos**, then select a tile. A video keeps its poster image.
- **Every attachment needs alt text.** **Post** stays disabled until each item has it, and a note under the button
  says what is missing.

Anything you upload is added to the library, so you can reuse it later from the run sheet or another post.

![The media library picker in the composer, showing image and video tiles with file names](img/media-library.png)

### Starting engagement

Open **Starting engagement** to give a post a head start (for example, a viral rumor that already has 1,800 likes).
Set **Like**, **Repost** and reply numbers, or use a preset. Participants see these numbers plus any real likes and
reposts that follow. Leave it closed for an ordinary post.

### Replying as a persona

1. In **LIVE WORLD**, find the post and select **Reply as…** (or focus the row and press <kbd>R</kbd>).
2. The post panel opens with **Replying to @handle** and a short excerpt of the post.
3. Write and post as usual. The reply lands in the post's thread for participants.

The reply goes out from the persona that is active in the panel. If none is active, the persona search opens first
so you can choose. To answer as someone else, select **Change persona**: the reply and what you typed are kept. To clear the reply and post a new top-level post instead, use the **×** beside the
"Replying to" line.

### If something goes wrong

- **A red error banner** means the post was not published. Your draft is kept; fix the problem and post again.
- **Post status unknown** means the connection dropped and the post may already be live. Pulse locks **Post** so
  you cannot double-post. Look at Live world, then choose **I checked the feed - post again** or
  **Discard draft (it went out)**.
- Closing the panel with <kbd>Esc</kbd> or **×** discards the draft.

### Verified accounts and lookalikes (impersonation training)

A verified persona carries the blue verified seal everywhere participants see it. Pulse deliberately lets you run
**unverified lookalikes**: an account such as @FairhavenWaterUpd that copies the real @FairhavenWater's name, banner
and near-identical avatar, but has no seal. That is a training signal: can players tell the official account from
the fake under pressure?

- Post rumors and false guidance from the lookalike; post corrections from the verified original.
- The seal is set per persona in **Edit persona** ([section 11](#11-personas)). Turning it on or off asks you to
  confirm, because participants notice.
- The exercise report has a **verified vs. lookalike** comparison ([section 12](#12-after-the-exercise-export-and-report)).

## 5. The run sheet

The run sheet is Pulse's version of the MSEL conduct view: your scripted social-media injects, in order, with
status chips you can read without relying on color.

![The run sheet: filters across the top, Fire next, and rows with status chips and Fire, Hold, Skip and Mark fired actions](img/run-sheet.png)

### Reading a row

Each row shows the planned time (**T+N** minutes from StartEx), a status chip, the title, the persona (a burst shows
the first persona and "+N"), the assignee, and, once fired, the scenario time it fired.

| Status | Meaning |
|---|---|
| **Pending** | Ready to fire |
| **Held** | Parked; it will not fire until you release it |
| **Firing** | A burst is going out (for example **Firing 3/8**) |
| **Fired** | Published to participants |
| **Marked fired** | Recorded as delivered, but Pulse posted nothing ([below](#to-mark-an-item-fired-without-posting)) |
| **Skipped** | Not used this run |
| **Failed** | The post was refused; the reason is shown on the row |

> **Important:** Nothing on the run sheet fires on its own. **T+N** is a planning hint, not a timer. Timed
> auto-release of injects is not yet available.

### Filters

- **Assigned to: Mine / All**: show your items or everyone's. Unassigned items appear only under **All**.
- **Status: Open / Fired / All**.

Filters only change what you see; they never lock anything. Pulse remembers your choice for each exercise.

### To fire an inject

1. Select the row (click it, or use <kbd>↑</kbd>/<kbd>↓</kbd>).
2. Select **Fire** (or press <kbd>F</kbd>).

There is no confirmation dialog, by design (only a [Reserve](#to-keep-back-pocket-injects-in-reserve) item asks first). The button is disabled while the fire is in flight, so a double press
fires once. To work straight down the script, use **Fire next** (or <kbd>N</kbd>): it fires the first **Pending**
timeline item in the current view and passes over held items. The bar above the list shows **Next: *title***.

A **burst** (pile-on) posts its several posts across its burst window, so you can watch the reaction build in Live
world. Selecting **Hold** while a burst is firing suspends the posts it has not sent yet.

If another controller fires the same item first, you see **Already fired by *name***.

### To hold, release, skip or unskip

- **Hold** (<kbd>H</kbd>) parks a pending item. **Release** (<kbd>H</kbd> again) makes it pending again.
- **Skip** (<kbd>S</kbd>) marks an item as not used this run. **Unskip** brings it back.
- **Retry** appears on a **Failed** item.

### To keep back-pocket injects in Reserve

A back-pocket inject is an extra one you prepare in case play slows down. It has no planned time and may never be
used. Keep these in **Reserve**, a separate section under the timeline.

- **To add one:** tick **Keep in Reserve** in the item editor, or select **To Reserve** on a row that has not fired.
  **To timeline** moves it back.
- **To find them:** select **Reserve (*n*)** above the list, or scroll down. *n* is how many have not been fired.
- **To fire one:** select **Fire** on its row (or <kbd>F</kbd>) and confirm. It always asks first, because it is
  not on the timeline.

**Fire next** never picks a Reserve item, and an unused one never counts as due. The exercise report lists each one
as **Reserve (fired)** or **Reserve (unused)**, so an unused inject does not read as one you missed.

### To mark an item fired without posting

Use this when the inject was delivered outside Pulse, or you already posted it by hand from the persona panel and
want the run sheet to show it as done.

1. On a **Pending**, **Held** or **Failed** row, select **Mark fired**.
2. Confirm **Mark as fired without posting? This can't be undone.**
3. The row shows **Marked fired**. Nothing is published.

Mark fired works even while the world is frozen or injects are paused, because nothing reaches participants.

### To add or edit an item

1. Select **Add** (or <kbd>A</kbd>) for a new item, or **Edit** (<kbd>E</kbd>) on an existing one. The editor opens
   in the run sheet, not as a pop-up.
2. Choose the **Item type**: **Single post** or **Burst (pile-on)**.
3. Fill in **Title**, **T+N (minutes)**, **Assignee** and **Notes** (staff-only).
4. For each post choose a **Persona**, write the **Text**, and optionally:
   - **Reply to**: **Not a reply**, a scripted post from an earlier item, or an existing post;
   - media from the **LIBRARY** (upload new media from the persona panel first);
   - **Set engagement baseline** (**Likes**, **Reposts**, **Replies**).
5. For a burst, use **Add post** for each voice and set the **Burst window (seconds)**.
6. Select **Add to run sheet** or **Save changes**.

You can edit **Pending**, **Held** and **Failed** items. **Fired** and **Skipped** items open as
**VIEW ITEM (READ-ONLY)**. **Delete** (with an inline confirm) is offered for pending, held and skipped items. You
can also move items up and down.

If someone else changed the item while you were editing, you see **Changed by someone else. Reloaded.** Re-apply
your change.

### Importing a Cadence MSEL

If you script in Cadence, export the MSEL to Excel and import it. Pulse reads the export as-is and takes only the
social-media rows.

![The Import from Excel dialog after a preview, showing rows to create and rows skipped because they are not social media](img/msel-import.png)

1. In the run sheet, select **Import from Excel**.
2. Select **Choose file** and pick the `.xlsx` (or `.csv`) file in **MSEL file (.xlsx or .csv)**.
3. Optional: under **Assign new rows to**, choose who gets the new items that name no controller Pulse knows.
4. Select **Preview**. Nothing is written yet. The report lists what would be created, updated, unchanged,
   skipped and failed, failed rows first, and who each item is assigned to.
5. Check the failed rows (for example, an unknown persona) and the skipped rows (phone calls, emails and other
   non-social injects are skipped on purpose).
6. Select **Import *N* items**, then **Done**. The run sheet switches to **All** so you can see every new item.

How Pulse reads the MSEL:

| MSEL column | Becomes |
|---|---|
| **Delivery Method** | Only rows that say Social Media (or Social, or Pulse) are imported |
| **Inject #** | The item's reference; re-importing the same file updates instead of duplicating |
| **From / Source** | The persona (`@handle` or exact display name in this exercise) |
| **Description** | The post text (280 characters maximum) |
| **Title**, **Notes** | The item title and staff notes |
| **Scenario Day / Scenario Time** | **T+N**, counted from the earliest row (your StartEx row) |
| **Responsible Controller** | The assignee, if it matches a staff name; otherwise whoever you chose under **Assign new rows to** |
| **Reserve** | "Yes" puts the item in [Reserve](#to-keep-back-pocket-injects-in-reserve), with no planned time |

Pulse also reads optional extra columns for media, alt text and starting engagement; your planner can add them (see
the [Planner guide](planner-guide.md)). Each social row becomes one single post; bursts are built in the console.

Good to know:

- **Re-importing is safe.** Unchanged rows report as unchanged. A changed row updates its item only if the item has
  not fired yet.
- **New items slot in by planned time**, before the first pending item with a later T+N. Fired items never move.
- **Import between beats**, not while a burst is firing. If the run sheet changed during the import, Pulse asks you
  to run it again; nothing was written.

### Keyboard shortcuts

Select **Keyboard** in the run sheet to see this list on screen. Shortcuts are ignored while you are typing in a
field, and every action is also a button.

| Key | Action |
|---|---|
| <kbd>↑</kbd> / <kbd>↓</kbd> | Select the previous / next item |
| <kbd>F</kbd> | Fire the selected item (a Reserve item asks first) |
| <kbd>N</kbd> | Fire next: the first pending item in this view (held and Reserve items are skipped) |
| <kbd>H</kbd> | Hold / release the selected item |
| <kbd>S</kbd> | Skip / unskip the selected item |
| <kbd>E</kbd> | Edit the selected item (read-only once it has fired) |
| <kbd>A</kbd> | Add a new item |

## 6. Watching the world

### The Live world column

![The Live world column: the filter, the unread count, and post rows with Reply as, Pin for everyone and Take down](img/live-world.png)

**LIVE WORLD** lists every post in the exercise, newest first, including replies, white noise and engine posts. A
controller must see everything participants can, so a post from an account Pulse cannot name is still listed, as
**UNKNOWN AUTHOR**.

- **Connection status** is shown in the title bar: **REALTIME** (live), **POLLING** (the live connection dropped;
  checking every few seconds) or **CONNECTING**.
- **Unread:** posts that arrive while you watch are bold with a **New** marker until you have seen them. The title
  bar shows **N unread**; **Mark all read** clears them.
- **N new:** while you are scrolled down or working in the list, new posts wait behind an **N new** button instead
  of pushing the list around. Select it (or press <kbd>N</kbd>) to jump to the top.
- **Filter:** **All posts**, a **Hashtag**, or a **Persona**. The active filter shows as a chip you can clear.
- **Engagement:** each row shows the reply, repost and like counts participants see (any starting engagement plus
  real activity). They update live.
- **Edited:** participants can edit their own posts for 15 minutes (up to 5 times). An edited post shows an
  **Edited** chip; select it to see every version with its scenario time. Controllers cannot edit posts.

Keyboard, with focus in the list: <kbd>J</kbd> next (older) post, <kbd>K</kbd> previous (newer) post,
<kbd>R</kbd> **Reply as…**, <kbd>N</kbd> show new posts.

### Pins: for everyone vs. personal

There are two kinds of pin, and only one is yours.

| | **Pin for everyone** (controller) | Personal pin (participant) |
|---|---|---|
| Who sets it | A controller, from Live world | Any participant, on their own feed |
| Who sees it | Every participant: the post shows a **Pinned** marker wherever it appears, and tops their **Pinned** tab | Only that participant |
| Use it for | Official guidance everyone needs, like the newscast "top story" | Their own bookmarks |

To pin a post for everyone:

1. In **LIVE WORLD**, select **Pin for everyone** on the row.
2. The row shows **Pinned for everyone**, and participants see the **Pinned** marker without a refresh.
3. To undo it, select **Unpin**.

Personal pins are private to the participant; they never show in the console or to anyone else.

## 7. Moderation: taking a post down

Take a post down when it contains something that must not stay in the exercise: inappropriate content, personal
information, or a real-world reference that breaks the fiction. You can also take down a fictional post as part of
the storyline (for example, the platform removing the impersonator's rumor).

![The Take down step in Live world, with the four categories and Confirm take down](img/takedown.png)

### To take a post down

1. In **LIVE WORLD**, select **Take down** on the row.
2. In **Take this post down?**, choose a **Category**: **Inappropriate**, **PII**, **Real-world reference** or
   **Other** (the default).
3. Select **Confirm take down**.

The row shows **Taken down · *category*** and keeps a **REMOVED** marker. It stays in Live world for the record, and
**Reply as…** is disabled on it.

A takedown cannot be undone.

#### On a tablet

Take down takes two deliberate taps on a touch screen too. The step opens fully on screen, below the row or, if there is no room, above it. The four **Category** options are each at
least 44 pixels tall, and the cursor starts on the selected category, not on **Confirm take down**. **Cancel** and
**Confirm take down** are well apart, with **Confirm take down** on the right. **Confirm take down** ignores taps for
about 0.4 seconds after the step opens and acts only once. Pressing and holding does nothing. Nothing is taken down
until you tap **Confirm take down**, and the row is still kept with its **REMOVED** marker.

### To clear an alert from the alert bar

Taking down or retracting the item behind an alert is not always the same as ending the alert. While
anything is on the participants' alert bar, a strip across the top of the Controller Console and of
**Channel content** lists it: how severe it is, the headline participants read, when it was raised, who
raised it and the item it came from. The strip is not there when the bar is empty.

1. Find the alert in the strip and choose **Clear alert**.
2. Confirm. It leaves every participant's screen at once, without a refresh. It stays in their alert
   history, and the evaluator timeline records who cleared it.

When you **retract** a news article whose alert is still up, the Retract window also offers **Also clear
its alert from the participants' alert bar**, already ticked. In the content list and the editor such an
article is marked **Alert on the bar**.

A **weather** alert follows its product. If you clear it by hand while the product is in force and still
asks for an alert, it comes back within a minute. Retract or cancel the product instead.

Evaluators and planners see the strip but cannot clear an alert.

### What participants see

- The post disappears from open feeds right away, with no refresh.
- Profile and hashtag lists drop it the next time they load.
- A taken-down **reply** shows as **This post is unavailable.** in its thread.
- Participants are not told who removed it or why.

The post stays in the export and the exercise report, marked as taken down with its scenario time.

## 8. White noise (background chatter)

White noise is ordinary, story-neutral chatter from citizen personas: traffic, weather, school, pets. It makes the
feed feel alive and buries the signal the way real social media does. It is not an inject and never appears on the
run sheet.

![The White noise control beside the Pause pill, showing Off, Low, Medium and High with the current rate and status](img/white-noise.png)

### To set the level

In the steering row, under **White noise**, select **Off**, **Low**, **Medium** or **High** (or use the arrow keys).

| Level | About |
|---|---|
| **Off** | No chatter |
| **Low** | 2 posts a minute |
| **Medium** | 6 posts a minute |
| **High** | 15 posts a minute |

Gaps vary a little so the rhythm feels natural. The control shows the current rate, how many posts are in the pool
and how many have been posted.

The status line tells you why noise is not posting when a level is set, for example **Stopped: the world is frozen**,
**Stopped: the clock is not running**, **Stopped: the exercise has ended** or **No posts in the pool**. Noise
resumes on its own when the cause clears.

> **Note:** **Pause injects** does not stop white noise. To silence the chatter, set it to **Off**. A Freeze stops
> it automatically.

The noise posts themselves (the "pool") are written before the exercise; see the [Planner guide](planner-guide.md).

## 9. Pausing and freezing

The **Pause** pill in the steering row shows the current state in words: **RUNNING**, **INJECTS PAUSED**,
**ENGINE PAUSED** or **WORLD FROZEN**. The header state pill shows the same, on every staff page of the exercise (on
pages other than the console it can take up to 15 seconds to change).

![The pause tiers popover: Pause injects, Pause engine, Freeze world, and the participant pause page choice](img/freeze-controls.png)

### The three tiers

| Tier | What stops | Scenario clock | What participants see |
|---|---|---|---|
| **Pause injects** ("World keeps living") | Bursts in progress are suspended. Manual **Fire** still works. White noise and the AI engine carry on | Keeps running | Nothing changes. They can still post |
| **Pause engine** ("No new AI content") | The AI engine starts no new drafts, and ambient chatter does not publish. Drafts already in the review queue can still be approved. Firing and white noise carry on | Keeps running | Nothing changes. They can still post |
| **Freeze world** ("Participants notice — guarded") | Firing, bursts and white noise. The AI engine starts no new drafts, and ambient chatter does not publish. Drafts already in the review queue can still be approved. Pulse refuses participants' posts on the server (see the notes below) | **Stops** | A holding page |

### To pause injects or the engine

1. Select the **Pause** pill.
2. Under **PAUSE TIERS**, choose **Pause injects** or **Pause engine**. (**Pause engine** is pre-selected.)
3. Select **Pause**.

While injects are paused, the run sheet shows **Injects paused: bursts are suspended; manual fire still works**.

### To freeze the world

1. Select the **Pause** pill and choose **Freeze world**.
2. Under **PARTICIPANT PAUSE PAGE**, choose what participants will see:
   - **Out of fiction — "EXERCISE PAUSED"** (the default). Names the exercise and breaks the fiction on purpose. Use
     it when the fiction is already broken, for a safety stop or a real-world issue.
   - **In fiction — "We'll be right back"**. Reads like an ordinary service outage and keeps players in the
     scenario.
3. Select **Pause**. The confirm step **FREEZE THE WORLD?** restates what participants will see.
4. Select **Confirm freeze** (or **Back** to change your mind).

The header reads **WORLD FROZEN**. On the run sheet, **Fire** and **Retry** are disabled with the reason
**World frozen**.

![The participant holding page shown during a Freeze](img/participant-holding-page.png)

Participants see the holding page at once, without refreshing, and it stays if they refresh.

> **Note: a Freeze holds participants, not staff.** While the world is frozen, Pulse refuses on the server every
> participant post, reply, like, repost, follow, photo or video upload and post edit, including one sent from a tab
> that has not yet shown the holding page. The one thing a participant can still change is their own personal pin,
> which is a private bookmark. On the run sheet, **Fire** and **Retry** are not only disabled on screen: Pulse
> refuses them too, so nothing can be fired until you resume.
>
> Your own **post as persona** panel is **not** locked during a Freeze. A post you send as a persona is published
> into the frozen world and is in the feed when you resume, and the panel says so while the world is frozen. Do not post as a persona until you resume, unless you
> mean it to be there.
>
> **Pause injects** and **Pause engine** refuse nothing from participants or from **post as persona**.

> **Note: no pause tier stops you approving a draft.** "The engine stops" means that the engine writes no new
> drafts and ambient chatter does not publish. It does not lock the review queue. In every tier, **WORLD FROZEN**
> included, **Approve**, **Edit** with **Send in-character**, and **Approve all** still publish the draft at
> once. A draft approved during a Freeze goes into the frozen world, stamped with the minute the clock froze at,
> and is in the feed when you resume. Leave the review queue alone until you resume, unless you mean the post to
> be there.
>
> Countdowns behave differently in the two tiers:
>
> - **Freeze world:** a **Delayed-auto** countdown runs on the scenario clock, so it stops with the clock. Nothing
>   is auto-sent during a Freeze, even with **Swamped mode** on. The countdown carries on when you resume.
> - **Pause engine:** the scenario clock keeps running, so countdowns keep running. Choosing **Pause engine**
>   also stops the engine: the engine switch reads **ENGINE · PAUSED**. While it reads that, a countdown that runs out is held for
>   you and not posted, even with **Swamped mode** on.

#### On a tablet

On a touch screen the **Pause** pill and every row in the popover are at least 44 pixels tall. After you choose
**Freeze world** and select **Pause**, the **FREEZE THE WORLD?** step opens with nothing selected, so a stray
Enter or Space cannot freeze the world. It restates which holding page participants will see. **Back** and **Confirm
freeze** are at least 44 pixels tall and well apart, with **Confirm freeze** on the right. **Confirm freeze** ignores
taps for about 0.4 seconds after the step opens and acts only once. **Back** returns you to the list of tiers without
freezing. Esc on a hardware keyboard closes the whole popover without freezing.

### To resume

1. Select the **Pause** pill.
2. Read the line above the buttons. It says what the AI engine will do when you resume (see the note below).
3. Select **Resume**.

> **Note: Resume puts the AI engine back where it was.** After **Pause engine** or a Freeze, the popover says whether the
> engine starts writing again, starts again in **Suggest-only**, or stays stopped. An engine that someone stopped by hand
> before the pause stays stopped. After **Pause engine**, only the lead controller's Resume starts it
> again; anyone else's Resume leaves it stopped. If someone stops the engine
> again during the pause, Resume leaves it stopped too. If the console did not see where the engine was before the pause, because the page was reloaded or another controller paused
> it, the engine stays stopped and the lead starts it with the engine switch.

The holding page clears for participants without a refresh. The scenario clock continues **from the minute it froze**:
frozen time does not count.

### Rules worth knowing

- **Freeze only works in a running exercise.** Before StartEx or after EndEx, Pulse refuses it and shows the reason
  beside the pill. Select **Dismiss** to clear the notice.
- **A server restart does not undo a pause.** If Pulse restarts mid-exercise, the pause tier, the scenario clock and
  the holding page come back exactly as they were. A running clock counts the downtime as elapsed scenario time; a
  frozen clock stays at its frozen minute.
- **A restart never makes the AI bolder.** A stopped engine stays stopped and a switch to the offline generator stays in
  place. Automatic sending, Swamped mode and ambient chatter go back to off ([section 10](#10-the-ai-engine)).
- A director-only "break fiction" broadcast to all participants is not yet available. Use **Freeze world** with
  the out-of-fiction page instead.

## 10. The AI engine

Pulse has an optional AI engine that drafts reactions from citizen and media personas when a storyline escalates
(for example, when the official account stays silent too long). **Nothing the engine drafts reaches participants
until a controller approves it**, with one exception: while the lead controller has **Swamped mode** on, an
undecided Delayed-auto burst posts when its countdown ends (see below).

> **Important:** In every environment today the engine runs on **Fake**, an offline stand-in that writes canned
> text and calls no AI service. The live AI provider is switched off pending a governance sign-off. Everything in
> this section works the same on Fake; the wording of drafts is just less varied.

### The review queue

![The review queue: draft cards with persona, storyline tag, countdown state and Approve, Veto, Edit and Re-roll](img/review-queue.png)

The **REVIEW QUEUE** column holds one card per engine **burst** (a few posts from different personas). Each card
shows the persona, what the draft is (for example "reply → @handle"), the text, the storyline, and its state:
**needs review**, a countdown (**holds in M:SS**), or **timer expired — held for you**. The engine bar shows the
same "need review" count.

For each card:

| Button | Key | Effect |
|---|---|---|
| **Approve** | <kbd>A</kbd> | Publishes the burst under its personas |
| **Veto** | <kbd>V</kbd> | Discards it; nothing is published |
| **Edit** | <kbd>E</kbd> | Opens the draft for rewriting; **Send in-character** publishes your version |
| **Re-roll** | <kbd>R</kbd> | Asks the engine for a fresh draft |

Use <kbd>↑</kbd>/<kbd>↓</kbd> to move between cards and <kbd>Space</kbd> to select several. **Approve all [B]** (or **Approve N selected [B]**)
approves the selected cards, or all outstanding ones if none are selected.

### Autonomy: Suggest and Delayed-auto

Open **ENGINE** on the toolstrip to see and change the engine settings.

- **Suggest** (the default): every burst waits in the queue for a decision.
- **Delayed-auto**: each burst shows a countdown. If nobody decides before it ends, the burst is **held, not
  posted** ("timer expired — held for you"), unless Swamped mode is on.
- Fully automatic posting cannot be selected in this version.

**Swamped mode** (in the engine bar) is the only way an undecided burst posts when its countdown ends. Only the
exercise's lead controller can turn it on, and only the lead sees the **Swamped mode** switch. While it is on,
any other controller sees **Turn swamped mode off** instead: select it, then confirm
(**Confirm: turn swamped mode off**) or **Cancel**. The same rule applies to the
other engine controls: only the lead can raise autonomy, change the tier policy towards more engine choice, or
restore the engine or the generation provider; any controller can lower autonomy, move the engine switch down (to Suggest-only or Stopped), or cut
generation to the offline provider. A raise control that you may not use is not hidden. It is greyed out, with
the words "Only the lead controller can raise this" beside it: the autonomy **Delayed-auto** button when it would
raise autonomy, a tier-policy button that moves towards more engine choice (the order is Ambient, then Standard,
then Auto), the generation provider **Restore** button, and the step from **ENGINE · STOPPED** back to
**ENGINE · LIVE** on the engine switch, with the degraded banner's **Restore**. While Swamped mode is on, a **TIMEOUT AUTO-SEND IS ACTIVE** banner stays on screen. If generation is cut to Fake, the banner reads **TIMEOUT AUTO-SEND IS SUSPENDED** instead, and expired timers hold.
Use it only when the lead decides the cell cannot keep up.

> **If timeout auto-send is not authorized on your environment,** Swamped mode cannot be turned on. The
> **Swamped mode** switch is greyed out for the lead (others don't see it), with the note "Timeout auto-send is
> not authorized on this environment.", and Pulse refuses the request if it is sent anyway. Every undecided burst
> whose countdown ends is held for you. Turning Swamped mode off always works.
>
> Swamped mode is a shared setting for the whole exercise, not just your screen. When the lead turns it on or off,
> the lead's console shows it as soon as Pulse confirms it. Other controllers' open consoles catch up within about
> 30 seconds, or straight away when they open **ENGINE** or come back to the console's browser tab. If Pulse
> refuses the change, the switch stays where it was and the reason is shown beside it.

### The engine switch (kill switch)

The switch at the left of the engine bar is always visible. Each click moves it one step:

**ENGINE · LIVE** → **ENGINE · SUGGEST-ONLY** → **ENGINE · STOPPED** → back to **ENGINE · LIVE**.

- **SUGGEST-ONLY** forces every draft to wait for review, whatever the autonomy setting.
- **STOPPED** stops generation at once. A draft whose countdown runs out while the engine is stopped is held for
  you, not sent after you restart the engine.
- In the Live position the label also says what is really in effect, for example **ENGINE · LIVE (SUGGEST)**.

If the AI service misbehaves, Pulse drops to Suggest by itself. It never raises autonomy on its own.

#### On a tablet

The switch is a 44-pixel button. **Stopping stays one tap**: **LIVE** → **SUGGEST-ONLY** → **STOPPED** need no
confirmation, because stopping is the safe direction. Going back from **STOPPED** to **LIVE** asks first on a touch
screen: **Re-arm the engine?** appears with **Cancel** and **Re-arm to Live**. **Re-arm to Live** ignores taps for
about 0.4 seconds after it opens and acts only once. **Cancel**, or Esc on a hardware keyboard, leaves the engine
**STOPPED**. With a mouse the switch still re-arms in one click.

### Ambient chatter

Ambient chatter is everyday background life: small, low-stakes posts about local colour, mundane traffic, food,
sports and community events. It is separate from the autonomy setting above, and it never carries storyline content.
Anything tied to a storyline, a response, an amplification or an escalation still goes to the review queue.

Open **ENGINE** and find the **Ambient chatter** section. It shows the saved mode as text with an icon
(for example "Ambient mode: Review"). Choose a mode, set the limits and lists, then select **Save ambient policy**.
The change applies from the next engine tick, with no restart.

**The three modes**

- **Off** (the default): no ambient posts are generated or published.
- **Review**: ambient drafts go to the review queue like any other draft. They have no countdown: each waits in the
  queue until a person approves or rejects it. Silence never publishes an ambient post.
- **Autonomous**: ambient posts publish on their own, without a controller click, but only inside the limits and
  lists you set. They appear as ordinary posts from the engine and carry the same scenario time as everything else.

**Turning Autonomous on needs a confirmation.** Selecting **Autonomous** and saving first asks: "Autonomous ambient
posts publish without review, within your caps and allow-lists. Turn on?" Choose **Confirm** to save, or **Cancel** to
keep the current mode. The confirmation also appears when Autonomous is already on and you widen it: higher caps, or more topics or personas in the allow-lists (swapping one for another counts as adding). It then asks: "This widens what posts without review. Apply?" Lowering caps, removing entries, or switching to **Off** or **Review** saves immediately, with no confirmation. Raising to
Autonomous, or widening it, needs the lead controller: Pulse refuses it from anyone else. Lowering stays open to any
controller.

**Autonomous may be unavailable.** Autonomous ambient posting needs separate sign-off for each environment, and
that sign-off has not been given yet. Until it is, the **Autonomous** option is greyed out with a
note explaining why; **Review** is still available. Autonomous is also refused while the kill switch is in either mode,
the engine is degraded, or the exercise is cut to Fake. Saving then shows the reason and the mode stays as it was.

**Caps.** **Max per minute** and **Max per hour** bound how many ambient posts can publish. The per-minute cap cannot
exceed the engine's overall posts-per-minute limit. The per-hour cap is also your spending cap for ambient content.

**Allow-lists.** Choose which **topics** and which **personas** (from this exercise) ambient posts may use. An empty
list means **Nothing allowed**, never "everything", so with an empty list nothing is posted. Set both before relying
on Autonomous.

**Who can post ambient chatter.** Only **residents and helpers** in the engine's cast are used. Agencies, outlets,
trolls and bots are never used for ambient, and the server refuses them. Any persona that is not eligible is marked
**not eligible for ambient** in the persona list; you can tick it, but it will not post ambient chatter.

**Content checks.** Before an ambient post publishes, it is checked. A post that mentions the incident or its
hashtags, or that is negative in tone, is dropped and never published.

**Resets on restart.** The ambient policy is held in server memory. If the server restarts it goes back to **Off**,
with empty lists. Check the section after any restart.

**Stopping ambient posting.**

- **Kill switch, degraded mode and Cut to Fake:** the kill switch (either **SUGGEST-ONLY** or **STOPPED**), the engine
  going into degraded mode, and **Cut to Fake** all turn **Autonomous** ambient **Off**, and stop autonomous posts
  within seconds, including any already being written. Restoring the switch, the provider or normal operation does
  **not** turn it back on; only you can, by selecting the mode again. **Review** mode is not switched off: its drafts
  still wait in the queue for a person (and come from Fake while cut). Only **STOPPED** halts ambient generation.
- **Freeze, Pause engine, and any state other than live:** no ambient post publishes, and a post that finishes
  writing after the change is discarded, not posted late.
- **EndEx:** ambient posting stops at EndEx, as it does at Freeze. A review-mode draft that finishes writing after
  EndEx or Freeze is discarded, not queued.

Ambient chatter and [white noise](#8-white-noise-background-chatter) are different features. White-noise posts count
toward the quiet floor, so ambient never double-fills a quiet period: if white noise has already covered the quiet,
ambient adds nothing for it.

### Provider

The **ENGINE** panel shows **RUNNING ON:** and the provider in use. **Cut to Fake** switches the exercise to the
offline generator without a restart; it is greyed out today because the exercise is already on Fake. The **USAGE**
tool shows the provider, model and call counts; select **Refresh** to update it.

If the panel reads **LIVE AI IS OFF for this exercise or organization**, the engine drafts nothing and expired
countdowns are held for you. An organization administrator or a planner controls this; see
[Live AI](planner-guide.md#live-ai).

While the exercise is cut to Fake, Swamped mode does not post anything on its own: a burst whose countdown ends is
**held** for you, as if Swamped mode were off. Bursts you approve still post. A burst held during a cut stays held
after you restore the provider; approve or veto it yourself.

### Steering a storyline

The escalation dial in the steering row shows each storyline's actual intensity and phase. Click, drag or use the
arrow keys on the track to set a **TARGET**; the engine moves the storyline toward it while it is in the Escalating
or Peak phase.

> **Note:** If the Pulse server restarts, the AI carries on with the same story. A stopped engine stays stopped, and a
> switch to the offline generator stays in place. Everything that lets the AI post without you (automatic sending,
> Swamped mode, ambient chatter) goes back to off. After any restart, check the engine bar before you carry on.

## 11. Personas

Personas are the simulated accounts: agencies, news outlets, citizens, bad actors. Most are set up before the
exercise, but you can create a new one at any time, even in the middle of the exercise.

### To create a persona

You can do this if you are a controller or a planner. Evaluators and read-only sessions do not see the button.

1. Press <kbd>Ctrl</kbd>+<kbd>K</kbd>, then select **New persona** above the search list. (Planners can also use
   **New persona** in **Exercise Settings**, under **Personas**.)
2. Type the **Display name**, for example "Kestrel Water Authority".
3. Type the **Handle**. The **@** is already shown, so just type the name: 1 to 30 letters, numbers or
   underscores (`_`), with no spaces. It must be unique in this exercise, and capital letters do not make a
   handle different, so `KestrelWater` and `kestrelwater` count as the same.
4. Choose the **Persona type**. The **Audience size** fills in from the type (an agency is Large, a citizen is
   Nano); change it only if you want a different size.
5. Optional: tick **Verified**, and add an avatar: **Avatar library** (ready-made portraits and organization marks,
   your persona's type first), **Choose from library** (the exercise's media) or **Upload image**. A library avatar
   is copied into the exercise's media.
6. Optional: add a **Bio**, **Voice notes** (how this account sounds, so every controller writes in the same
   voice) and a **Backstory**.
7. Select **Create persona**, or press <kbd>Ctrl</kbd>+<kbd>Enter</kbd>.

**Faster: start from a template.** At the top of the dialog, **Start from a template** searches your
organization's persona library. Choose one and Pulse fills in every field, including the voice notes. Change
anything you like; the persona is a copy, so editing the template later never changes it. If the template's
handle is already used in this exercise, change the handle before you create.

The new persona is created for participants straight away, and it becomes your **active** persona, so the post
panel opens and you can post as it at once. Location is not asked for here; add it with **Edit persona** if
you want it.

If a handle is already taken, Pulse says so in red text next to a warning icon (for example, "@KestrelWater is
already used in this exercise.") and puts the cursor back in **Handle** so you can change it.

> **Match the MSEL:** if you plan to import a Cadence MSEL, type each handle exactly as the MSEL writes it, so
> imported items find the persona.

> **Not in the AI cast:** a persona you create starts **Not in AI cast**, so the AI engine does not post as
> it; only staff do. To change that, switch on **Include in AI cast** in **Edit persona** (see the
> [Planner guide](planner-guide.md#to-include-a-persona-in-the-ai-cast)).

### To edit a persona's profile

![The Edit persona dialog with handle, display name, bio, voice notes, backstory, location and verified](img/persona-edit.png)

1. Press <kbd>Ctrl</kbd>+<kbd>K</kbd> and select the persona.
2. In the post panel's persona context, select **Edit persona**.
3. Change **Display name**, **Bio**, **Voice notes**, **Backstory**, **Location**, the avatar or the banner
   (upload a file, choose one from the media library, or for the avatar pick from the **Avatar library**). The persona context panel shows the voice notes and
   backstory beside the post panel, so keep them current. Voice notes are the persona's own copy: changing them
   does not change the library template.
4. To change the verified seal, switch **Verified** and confirm **Turn verified ON** or **Turn verified OFF**.
5. Select **Save**. A **Saved** note appears briefly.

The **Handle** is read-only, because the engine and imported MSELs match personas by handle. The one exception is
a persona that you or another staff member created: its **Handle** is an editable field, so you can fix a typo.
You can fix it only until the persona is first used (posted as, followed, given an outlet role, or named in an
inject or by a participant). After that, Pulse says "This handle can no longer change: the persona has already
been used." and the handle stays as it is. Changes reach
participants' profiles and posts right away. If you close the dialog with unsaved changes, Pulse asks
**Discard your changes?**; choose **Keep editing** or **Discard changes**.

### To archive or restore a persona

Archiving hides a persona without deleting it. A controller or planner does this in **Exercise Settings >
Personas** (select **Archive** on the persona's row). An archived persona no longer appears in the persona search
(<kbd>Ctrl</kbd>+<kbd>K</kbd>), the MSEL import refuses it, and the AI will not use it. Its existing posts stay and
participants still see its profile. If it was your **active** persona, the console clears it.

To bring it back, turn on **Show archived** in the same list and select **Restore**. Pulse will not archive a
persona that a participant is signed in as: "This persona is a participant's account and cannot be archived."

Run-sheet items already scheduled for an archived persona still fire, and archived personas still show on the run
sheet (marked **Archived** in the persona choice).

**Running engine:** restoring a persona, and edits to a persona's voice notes or backstory, reach a running AI
engine at the **next engine seed**, not immediately.

**Save to library** on the same row keeps a copy of the persona as a template for future exercises (it needs
permission to edit the library, which planners and organization admins have).

### To seed personas from a cast

**Seed from cast** on the same Personas list creates a persona for each template in an organization cast the
exercise does not have yet. It is available only while the exercise is in **build** or **staged**; once it is live
the button is disabled and you add personas one at a time with **New persona**. It never changes a persona that
already exists. Planners normally do this before the exercise; see the [planner guide](planner-guide.md).

### To include a persona in the AI cast

Each persona has an **Include in AI cast** switch that decides whether the AI engine posts as it. It is on the
persona's row in **Exercise Settings > Personas**, beside **Archive**, and in the **Edit persona** dialog. The
switch reads **In AI cast** or **Not in AI cast** in words. (If you do not see the switch, the server is an
older version that does not report it.)

- **On:** the AI posts as the persona in storyline bursts, and in ambient chatter when the persona is a
  resident or helper on the ambient allow-list, from the **next engine tick**.
  The change applies at once; it is not part of **Save** in the edit dialog. It works for personas staff created
  too, which start **off**.
- **Off:** the AI stops posting as the persona. Engine posts already **drafted or queued** for it are kept (you
  can still skip them); only new engine posts stop.
- **A participant's account cannot be in the AI cast.** Pulse refuses to switch it on: "This persona is a
  participant's account, so the AI cannot also post as it." Binding a participant to a persona that is in the
  cast takes it **out** of the cast and warns you: "@{handle} was taken out of the AI cast because a participant
  now posts as it."
- **Archived personas** cannot be switched on; the switch is unavailable until you **Restore** the persona.
  Archived: "This persona is archived. Restore it before adding it to the AI cast."
- Re-seeding the engine keeps your choice; the built-in default only applies to a persona the first time it is
  created.

### To add backdated history to a persona

Before the exercise starts you can give a persona a past. Open **Edit persona** (<kbd>Ctrl</kbd>+<kbd>K</kbd>, then
**Edit persona**) and select **History**, or use **History** on the persona's row in **Exercise Settings >
Personas**. You can **Add a post** with a scenario date and time (before the clock start, or before now), or
**Generate with AI** drafts, review them, and **Add selected**. Nothing generated is posted until you add it. **Delete**
removes a history post (planners can too). It works only in **Build** or **Staged**; once the exercise is live, this window no longer
adds posts. The full steps are in the
[planner guide](planner-guide.md#to-give-a-persona-a-history-before-the-exercise).

### The persona list follows the active exercise

The persona search always shows the personas of the exercise you are working in. When you switch exercise, the list
reloads for the new one and any persona you had selected from the old exercise is cleared. You never post as
another exercise's persona by mistake.

## 12. After the exercise: export and report

Both are in the console title row, and evaluators can use them too.

### Export posts (.xlsx)

1. Select **Export posts**. The button shows **Exporting…**.
2. Your browser saves a workbook named like `pulse-posts-<exercise>-<date>.xlsx`.

The **Posts** sheet has one row per post, oldest first, including replies and taken-down posts. Columns include the
scenario time and the UTC wall clock, the author, the **Author type** (Participant, Controller as persona, Scripted
inject, Engine, White noise), who really posted it, the **Inject #**, the shown and real engagement counts, whether it
was pinned for everyone, and its status (**Live** or **Taken down**). The header row is frozen and filtered, so you
can sort and filter straight away (for example, players' posts only).

To export only part of the exercise, open the **Exercise report**, set **From** and **To**, and select **Export posts
in this window** there.

### Exercise report (Save as PDF)

![The printable exercise report: header, At a glance metrics, the activity chart, inject response times and the post record](img/export-report.png)

1. Select **Exercise report**. The report opens in the same tab.
2. Optional: tick **Include background noise** to list white-noise posts in the post record. (They are always
   counted in the numbers and the chart.)
3. Select **Print / Save as PDF** and choose **Save as PDF** in your browser's print dialog.
4. Select **Back to console** when you are done.

#### A very large exercise

One report, or one export, covers up to 50,000 posts, background noise included. Above that Pulse refuses it and says
how many posts there are. Stay on the report page and choose a shorter window: select **Latest scenario day**, or set
**From** and **To**. Then print the report, or select **Export posts in this window**. Repeat for each part of the
exercise you need. The report also reads the 30 minutes after **To**, to find responses to the last injects, so those
posts count towards the limit too.

The report covers the exercise from its start to its end. Posts made before the start (opening posts, persona
history) are set-up: they are left out, and the report says how many there were. They are still in the post export.

The report is marked **EXERCISE** at the top and contains:

- **At a glance**: participants, posts, replies, injects delivered, median time to first response, posts edited and
  posts taken down;
- **Activity over time**: posts per interval by source (participant, controller as persona, scripted inject, engine,
  background noise),
  with inject markers;
- **Inject response times**: for each fired inject, the first participant post that replied to it or mentioned
  its author within 30 scenario minutes (the rule is printed under the table);
- **Reserve injects**: each back-pocket inject, marked **Reserve (fired)** or **Reserve (unused)**, when the exercise
  had any;
- **Verified vs. lookalike**: engagement on each verified account beside its unverified copycat, when the exercise
  had any;
- **The post record**: every post in scenario-time order, grouped by half hour, with images, video posters and
  their alt text.

All times in the report are scenario time. It is a staff document: it shows who really posted each item, so do not
hand it to players during the exercise.

## Direct messages

**Direct messages** is in the surface menu only when the feature is turned on for your Pulse. Until then it is not
listed. Participants are told that exercise staff can read their messages.

- **Read.** Conversations marked **Needs reply** (a participant wrote last to a persona no participant holds) are
  listed first among those loaded. **Needs reply only** and **Persona** narrow the list; **Load older
  conversations** goes further back. The list and the open conversation refresh about every 10 seconds.
- **Who sent it.** Each message is labelled **Participant** or **Controller as persona**, with its scenario time
  and wall-clock time. A persona marked **Participant-held** belongs to a player.
- **Reply (controllers).** Open a conversation, check the persona's voice notes, type and select **Send**
  (<kbd>Ctrl</kbd>+<kbd>Enter</kbd>). You cannot send as a participant-held persona. Messages are text only, up
  to 1,000 characters.
- **Start one (controllers).** **New message** > choose **From** and **To** > type > **Send**.
- **If a send fails** your text is kept and the reason is shown. If Pulse could not confirm the send, select
  **Send** again: the message is not duplicated.

Evaluators see the same page to read only. Planners do not see it.

---

## Weather authoring

Weather is written by staff only: planners while the exercise is being built, and controllers at any time. There is
no participant weather composer. Open **Channel content**,
choose **New weather product** (a watch, warning or advisory) or **New forecast**, write it, and publish, schedule
or add it to the inject queue the same way as any other content. The editor shows a **Preview as participant**
beside the form, so you see the Weather Desk page as participants will read it while you type.

### To write a weather product

1. Choose the **Product type** (watch, warning or advisory), the **Hazard** and the **Action**. Leave **Action** on
   **New product** unless you are replacing an earlier product (see **Follow up** below).
2. Tick one or more **Zones** (up to 12). If the list says there are no weather zones yet, add a zone first: a
   product needs at least one.
3. Set **Effective** and **Expires**. You type them in scenario time (the label names the exercise time zone); the
   **Scenario / Wall** line under each box shows the wall-clock estimate for you. **Now** fills the current scenario
   time. Expires must be after Effective.
4. Write the **Headline**. It is stored and shown exactly as typed, with no changes to capital letters or wording,
   on the alert bar, the @WeatherDesk post, the portal tile and the product page. The line **As participants read
   it** shows the exact text.
5. Fill in the **Impact-based warning** boxes: **What**, **Where**, **When** and **Impacts**. A warning needs all
   four. A watch or advisory may leave all four empty, but not just some.
6. Add **Preparedness actions** (one per line, up to 8) and the **Narrative**. These are plain text; any tags are
   removed.
7. Optionally add **Imagery** (a radar, cone or snowfall image or video), by upload or from the library. Alt text is
   required: the image is added only once you give it.

The line near the top of the editor says **Ready to publish**, or lists what still has to be fixed. Publish stays
blocked until it is ready.

### Delivery when it publishes

- **Raise alert** shows what the product raises, in words: a warning is **Warning, emergency band on every channel**
  and cannot be switched off; a watch is an advisory ticker; an advisory is an information notice. A cancellation
  clears the earlier alert and raises none.
- **Post from @WeatherDesk** is ticked for a watch or warning and unticked for an advisory. The post says the
  headline exactly, unless you edit it (up to 280 characters). **Use the headline** puts it back. The box under it
  shows the post and its link as participants will see them.
- These choices are saved with the product, so a scheduled product or an inject delivers the same way with no
  extra dialog.

### Follow up on a published product

Open a published product to see **Follow up on this product**. **Update** drafts a new issuance, **Upgrade to
warning** (watch or advisory only) drafts a warning with the zones and hazard copied, and **Cancel** drafts a
cancellation. Each creates a draft and publishes nothing: you review and publish it as usual. An action that cannot
apply (an expired, cancelled or retracted product, or an upgrade of a warning) is not shown.

### To write a forecast

Choose the **Zone**, then enter the **Current conditions** and one to fourteen **Periods** (each a single
temperature or a high and low, with a condition icon and its words). Add a **Discussion** and, if useful, an
**Uncertainty note**. **Start from the current forecast** copies the zone's published forecast so you only change
what moves. A later forecast may say something different from an earlier one; that is allowed.

### Keyboard

Everything is reachable with <kbd>Tab</kbd>. <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> shows or hides the
preview. In the alt text box, <kbd>Enter</kbd> adds the image. A viewer without the controller role sees the
content and preview but no editing controls.

<!-- Screenshots to capture (docs/guide/img/): weather-product-editor.png (form and live preview, warning),
     weather-delivery-options.png (locked alert, link card), weather-follow-up.png (published watch),
     weather-forecast-editor.png (periods and clone button). -->

### Weather timeline

**Weather timeline** (under **Conduct** in the surface launcher) lists what weather plays out in each zone, and
when. Controllers, evaluators and planners can open it.

- Items are grouped by zone, in your zone order, earliest first; drafts with no time are last. A product for
  several zones appears under each. An item with no readable zone is under **No zone**.
- Each row shows its type, hazard, headline, scenario and wall time, and status. A published product also shows
  how it stands on the Weather site (pending, active, expired or cancelled) and what superseded it.
- Extra notes are written out: **Published by hand** (not by its schedule or an inject), **Ahead of the scenario
  clock** (participants do not see it yet), **Outlet is off**, and **Didn't publish** with the reason.
- The **Now** line is the exercise clock. **Clock frozen** means scheduled items will not publish until it runs
  again. Before the exercise clock starts there is no Now line.
- The list refreshes by itself.
- **Open** takes you to **Channel content** with that item already in its editor, where you can publish now,
  schedule, unschedule or retract it. The address (`/staff/content?item=...`) can be bookmarked. On a published
  product, **Follow up** offers Update, Upgrade to warning and Cancel; each makes a draft you can open with
  **Open draft**.
- **Add item at…** (controllers, beside each zone's name, or on an empty list) starts a new weather product or
  forecast for a scenario time. Choose the kind and the time, then **Open draft**: Channel content opens a new
  draft, and the first time you choose **Schedule** on it, that time is already filled in. If the time has passed
  by then, the usual time (ten minutes ahead) is offered and a note says so. Nothing is scheduled until you confirm
  **Schedule**. The time is not saved with the draft: if you leave the editor first, choose it again in
  **Schedule**. If you started from a zone, that zone is already chosen in the new draft and you can change it;
  if it is no longer one of the exercise's zones, choose a zone yourself. The address keeps the new-item request,
  so reloading the page, or coming back to it with Back or Forward, opens another new draft.
- Evaluators and planners see **Preview** instead, which shows the item as participants read it.
- Keyboard: <kbd>Up</kbd> and <kbd>Down</kbd> move between rows, <kbd>Enter</kbd> opens the focused row.

## Using a tablet

Pulse runs on a tablet (iPad or similar) from 768 px wide upward. Phones are not supported for staff
screens. The layout depends on the width of the window; touch-sized buttons depend on whether your
device uses a finger (a coarse pointer), so an iPad with a trackpad gets the tablet layout and a
narrow desktop window gets the tablet layout without the larger buttons. At 1280 px and wider
nothing changes.

### The console layout on a tablet

The console works on an iPad. From 1280 pixels wide it is the desktop layout above. Narrower than that it changes
shape, and what you can do stays the same.

- **The command band.** A strip under the staff header always shows the engine switch, the **Pause** pill and, at the
  far right, **End exercise**. It never scrolls away, never hides behind a tab and is not covered by a side panel.
- **Panes.** Live world, Run sheet and the Review queue share the screen according to the tablet's size and
  orientation. In landscape the Review queue stays docked on the right. At 1180 pixels wide (an iPad in landscape)
  Live world and Run sheet sit side by side; at 1024 they share one pane with two tabs. In portrait the tabs are
  **Live world**, **Run sheet** and **Review**, or, on a tall screen, the Review queue is docked below them.
- **Tab badges.** Each tab says in words what needs you: "12 new" on Live world, "3 due" on Run sheet, and
  "5 · 1 under 60s" on Review (items waiting, and how many timers are about to run out). Switching tabs or rotating between the
  tablet layouts keeps your place, a half-typed edit and an open persona panel. (Growing the window past 1280 pixels
  switches to the desktop layout and starts the panes fresh.)
- **Steering.** The escalation dial and the White noise control sit behind a **STEERING** row that starts closed. It
  shows the current storyline target and noise level in a line; tap it to open the controls.
- **More.** **Export posts** and **Exercise report** are under the **...** button in the title row.

An evaluator sees the same read-only console on a tablet as on a desktop, and a planner the same content-only
console.

![The console on an iPad in landscape at 1180 pixels wide: the command band with the engine switch, Running and End exercise, then Live world, Run sheet and the docked Review queue side by side, with the toolstrip on the right](img/console-overview-tablet.png)

*Landscape, 1180 px wide: Live world and Run sheet side by side with the Review queue docked on the right. (The
shot was taken on a keyboard-less device that reports Ctrl; on an iPad the hint reads "Tap PERSONAS or press ⌘K".)*

![The console on an iPad in tall portrait at 820 by 1180 pixels: the command band on two rows, the Live world and Run sheet tabs with count badges, the Live world list, and the Review queue docked below](img/console-overview-tablet-portrait.png)

*Tall portrait, 820 x 1180: the command band wraps to two rows, Live world and Run sheet are tabs, and the Review
queue is docked below them.*

### The header, toolstrip and flyouts on a tablet

- **Always visible in the header:** the exercise name and your role (for example **CONTROLLER**), the
  **SCENARIO** clock, the state
  pill (**LIVE**, **INJECTS PAUSED**, **ENGINE PAUSED**, **WORLD FROZEN**; it always has a dot and
  words, never colour alone) and the classification line. On a narrow portrait screen the state pill
  and the marking stack in one cell.
- **The ⋯ (More header options) button:** below 1280 px the **LOCAL** wall clock, the staff presence
  avatars (with their names listed) and **Preview as participant** live behind this button. While a
  preview is on, the button reads **PREVIEW** so you can see it from the header. In portrait,
  **Sign out** and the account button show as icons only; their names are still "Sign out" and
  "Account menu for" your name.
- **Preview as participant** is still framed by the **PREVIEW AS PARTICIPANT - READ-ONLY** bar
  and an **Exit preview** button. On a narrow window the participant view scrolls inside its frame.
- **Toolstrip (right edge):** each tool is at least 44 x 44 px on touch and has its name under it.
  The longer description appears if you press and hold a tool.
- **Flyouts** (**PERSONAS** dock, **ENGINE**, **USAGE**, **ADMIN**): one is open at a time; opening
  another closes the first. Each fills the height of the work area, scrolls on its own and never runs
  past the screen edge. It never covers the header or the toolstrip. Close it with its **✕** button
  (44 x 44 on touch) or press <kbd>Esc</kbd> on a hardware keyboard; focus returns to the toolstrip
  button you used.
- **Keyboard order:** header, then the work area, then the toolstrip.

### Deliberate confirms on touch

The actions that cannot be undone, or that participants will notice, take a second, deliberate tap on a touch
screen, and a single stray tap never completes one. Each confirm step opens fully on screen, has a visible
**Cancel** or **Back**, ignores taps for about 0.4 seconds after it opens, and acts only once. Pressing and holding
does nothing. The per-control details are in the **On a tablet** notes under
[taking a post down](#to-take-a-post-down), [freezing the world](#to-freeze-the-world), the
[engine switch](#the-engine-switch-kill-switch) and [ending the exercise](#ending-the-exercise-endex).

![Take down on a tablet: the confirm step open beside the post, with four category options and Cancel and Confirm take down well apart](img/takedown-tablet.png)

*Take down: open the step, choose a category, then tap **Confirm take down**.*

![The pause tiers popover on a tablet, under the Running pill, with Pause injects, Pause engine, Freeze world and the participant pause page choice](img/freeze-controls-tablet.png)

*Pause: choosing **Freeze world** and tapping **Pause** opens one more step, **FREEZE THE WORLD?**, before anything freezes.*

### Keyboard and touch shortcuts

Every shortcut in the console has a button you can tap, so the console works with a finger alone and with a
Magic Keyboard. Under a touch screen (a coarse pointer) every action control is at least 44 by 44 pixels and at
least 8 pixels from its neighbour.

Hints show **one** key name, the one for your device: <kbd>⌘</kbd> on a Mac, an iPhone or an iPad (iPadOS
included), <kbd>Ctrl</kbd> on Windows, Linux and Android. On a touch screen the strip under the title reads
"Tap PERSONAS or press ⌘K" (or "Ctrl+K"), because a finger does not need the key.

| Key | Where | Tap instead |
|---|---|---|
| <kbd>⌘</kbd>/<kbd>Ctrl</kbd>+<kbd>K</kbd> | Anywhere in the console | The **PERSONAS** tool in the toolstrip, or **Reply as…** on a Live world row. Toggles the persona palette. |
| <kbd>Esc</kbd> | Palette, persona panel, run sheet editor, library picker, dialogs | The **✕** (palette, persona panel, editor), **Cancel** or **Back** on each |
| <kbd>↑</kbd> <kbd>↓</kbd> | Review queue | Tap a card. It is focused and shows its buttons. |
| <kbd>Space</kbd> | Review queue | The tick box on the card |
| <kbd>A</kbd> / <kbd>V</kbd> / <kbd>E</kbd> / <kbd>R</kbd> | Review queue, focused card | **Approve** / **Veto** / **Edit** / **Re-roll** on the card |
| <kbd>B</kbd> | Review queue | **Approve all** or **Approve N selected** at the top |
| <kbd>J</kbd> / <kbd>K</kbd> | Live world | Scroll, or tap a row |
| <kbd>R</kbd> | Live world, focused row | **Reply as…** on the row |
| <kbd>N</kbd> | Live world | The **N new** pill |
| <kbd>↑</kbd> <kbd>↓</kbd> | Run sheet | Tap a row |
| <kbd>F</kbd> / <kbd>H</kbd> / <kbd>S</kbd> | Run sheet, selected row | **Fire** / **Hold** or **Release** / **Skip** or **Unskip** on the row |
| <kbd>N</kbd> / <kbd>A</kbd> | Run sheet | **Fire next** / **Add** at the top |
| <kbd>E</kbd> | Run sheet, selected row | **Edit** (or **View**) on the row |
| <kbd>⌘</kbd>/<kbd>Ctrl</kbd>+<kbd>Enter</kbd> | Persona panel, draft edit, run sheet editor | **Post** / **Send in-character** / **Save** |
| <kbd>←</kbd> <kbd>→</kbd> <kbd>Home</kbd> <kbd>End</kbd> | Escalation dial | Tap or drag the track |
| <kbd>←</kbd> <kbd>→</kbd> <kbd>Home</kbd> <kbd>End</kbd> | White noise | Tap **Off**, **Low**, **Medium** or **High** |
| <kbd>Enter</kbd> | End exercise dialog | **Confirm** (once you have typed END) |

Nothing needs hover, a right-click or a key chord on a touch screen. The escalation dial's phase meaning, which
shows on hover with a mouse, is printed under the phase name on a touch screen. When the on-screen keyboard is up,
the persona panel and the palette rise above it so the text field and **Post** stay visible.

On an iPad with a hardware keyboard, <kbd>⌘</kbd>+<kbd>K</kbd> works as on a Mac. Safari on iPadOS is not known to use
it (a device check is pending), and the console cancels the browser's own action for it. If a future iPadOS version takes it, use the
**PERSONAS** tool instead.

## 13. Quick reference

| Task | Where | How |
|---|---|---|
| Post as a persona | Anywhere in the console | <kbd>Ctrl</kbd>+<kbd>K</kbd> → pick persona → write → **Post** (<kbd>Ctrl</kbd>+<kbd>Enter</kbd>) |
| Reply in-character | Live world row | **Reply as…** (<kbd>R</kbd>) → write → **Post** |
| Attach media | Post panel | **Upload** or **From library**; alt text required |
| Fire an inject | Run sheet | Select row → **Fire** (<kbd>F</kbd>), or **Fire next** (<kbd>N</kbd>) |
| Hold / release | Run sheet | **Hold** / **Release** (<kbd>H</kbd>) |
| Skip | Run sheet | **Skip** / **Unskip** (<kbd>S</kbd>) |
| Record an inject delivered elsewhere | Run sheet | **Mark fired** → confirm |
| Add or edit an inject | Run sheet | **Add** (<kbd>A</kbd>) / **Edit** (<kbd>E</kbd>) |
| Import a Cadence MSEL | Run sheet | **Import from Excel** → **Choose file** → **Preview** → **Import *N* items** |
| Pin a post for all players | Live world row | **Pin for everyone** (undo: **Unpin**) |
| Take a post down | Live world row | **Take down** → category → **Confirm take down** |
| See an edit history | Live world row | **Edited** chip |
| Set background chatter | Steering row | **White noise**: **Off** / **Low** / **Medium** / **High** |
| Pause injects or engine | Steering row | **Pause** pill → tier → **Pause** |
| Freeze the world | Steering row | **Pause** pill → **Freeze world** → page → **Pause** → **Confirm freeze** |
| Resume | Steering row | **Pause** pill → **Resume** |
| Approve / veto engine drafts | Review queue | **Approve** (<kbd>A</kbd>) / **Veto** (<kbd>V</kbd>) / **Edit** (<kbd>E</kbd>) / **Re-roll** (<kbd>R</kbd>) |
| Stop the engine now | Engine bar | Click the engine switch to **ENGINE · STOPPED** |
| Change autonomy | Toolstrip | **ENGINE** → **Suggest** or **Delayed-auto** |
| Edit a persona | Post panel | **Edit persona** → change → **Save** |
| Archive or restore a persona | Exercise Settings > Personas | **Archive** / **Show archived** → **Restore** |
| See the participant view | Staff header | **Preview as participant** (back: **Exit preview**) |
| Switch exercise | Above the console | **Active exercise** → **Switch to …** |
| StartEx | Title row | **Start exercise** |
| EndEx | Title row | **End exercise** → type `END` → **End exercise** |
| Export posts | Title row | **Export posts** |
| Printable report | Title row | **Exercise report** → **Print / Save as PDF** |

### Not yet available

- Timed auto-release of injects: every inject is fired by a controller.
- Direct messages between personas and participants, unless turned on (see [Direct messages](#direct-messages)).
- A director-only "break fiction" broadcast; use **Freeze world** with the out-of-fiction page.
- Undoing a takedown or a **Mark fired**.
- Creating personas from the console.

If something on screen does not match this guide, see [Troubleshooting](troubleshooting.md).
