# Troubleshooting

Answers to the problems staff most often meet before and during an exercise. Messages in quotes are
exactly what Pulse shows on screen.

**On this page**

- [A player cannot join](#a-player-cannot-join)
- [A player is stuck on the holding page](#a-player-is-stuck-on-the-holding-page)
- [A player still sees the feed after EndEx](#a-player-still-sees-the-feed-after-endex)
- [End exercise is greyed out](#end-exercise-is-greyed-out)
- [The feed is not updating](#the-feed-is-not-updating)
- [The scenario clock looks wrong](#the-scenario-clock-looks-wrong)
- [The app looks out of date on a phone](#the-app-looks-out-of-date-on-a-phone)
- [Staff cannot sign in](#staff-cannot-sign-in)
- [Cards, email and import problems](#cards-email-and-import-problems)
- [Persona problems](#persona-problems)
- [After a server restart](#after-a-server-restart)
- [Resetting a demo exercise (Dynamis staff only)](#resetting-a-demo-exercise-dynamis-staff-only)
- [I got a provider alert](#i-got-a-provider-alert)
- [Who to contact](#who-to-contact)

---

## A player cannot join

Start by finding the player on **Participants**. Use **Filter participants** to search by name or
sign-in name, then check the **Link** and **Access** columns.

### "This link isn't working any more"

The player's personal link no longer works. For security, the message never says why. The usual
causes are:

| What you see on the roster | Cause | Fix |
|---|---|---|
| **Link** is **Revoked** | Someone revoked the link. | Select **Reissue link**, then copy, print or email the new link. |
| **Access** is **Disabled** | The player was disabled. | Select **Enable**. If the link was also revoked, reissue it. |
| **Link** is **Active**, but the player has an old card or email | The link was reissued, which voided the old card. | Give the player the newest card or link. |

While you sort it out, the player can sign in with **Today's word** unless they are disabled.

### "That name or word wasn't recognized"

1. Check the player's **Sign-in name** on the roster. Players often type their persona handle (such
   as `@jane_smith`) instead of their sign-in name (such as `jsmith`).
2. Check the **Today's word** panel. If it shows **No word is set for today**, set one. See
   [Setting today's word](planner-guide.md#setting-todays-word).
3. **Was the word rotated?** After a rotation, only the new word works for new sign-ins. Players who
   were already signed in are not affected. Pulse never shows a word again after it is set, so if you
   have lost the current word, rotate to a new one and announce it.
4. Check that the player's **Access** is **Enabled**.

Capitals, accents, spaces and punctuation in the word do not matter.

### "Too many tries"

The player tried too many times in a short period. Ask them to wait a minute and try again.

The limit counts tries **per network address**. Players on the same venue Wi-Fi usually share one address, so a
burst of mistakes in the room can slow everyone there down. If many players see this at once, wait a minute,
have people sign in a few at a time, and ask support to raise the sign-in limit for the exercise.

### The exercise is not open to players

Players can sign in while the exercise is **Staged** or **Live**. Check the state on
**Exercise Management** or in the staff header. In **Build**, nobody can get in yet: a planner stages
the exercise under **Exercise Settings > Readiness** (see
[Staging the exercise](planner-guide.md#staging-the-exercise)). After **EndEx** (**Completed**),
players can still sign in, but only to read. Once the exercise is **Archived**, nobody can sign in.

### The player was signed out unexpectedly

- **It is a new day.** Player sign-ins end at midnight in the exercise time zone. The player taps
  their link again, or signs in with the new day's word.
- **Someone reissued or revoked their link, or disabled them.** All of these sign the player out
  everywhere.
- **Two players used the same browser.** A browser holds one player at a time. Opening a second
  player's link in the same browser signs the first player out, in every tab. Give each player their
  own device, or use separate browsers or private windows.

### Staff testing a player link got signed out of the staff console

This is expected. Opening a player link in a staff browser tab signs you in as that player and ends
your staff session. Test player links in a different browser or a private window.

### Joining with the group link

A guest who joins with the group link sees one of these messages on the join page. The group link
panel is at the top of **Participants** (see
[the Planner guide](planner-guide.md#to-let-people-add-themselves-with-one-group-link)).

| The guest sees | Why | What to do |
|---|---|---|
| "That name is taken. Try adding an initial." | Someone in the exercise has that name, or the guest already joined in another browser | Ask them to add an initial. If they joined before, select **Issue link** on their roster row and send them that link |
| "Use only letters, numbers and spaces in your name." | The name has symbols or hidden characters | Ask them to type it again, plainly |
| "Joining is closed right now. Ask your host to open it, then try again." | The link is closed | Select **Reopen link** if they should be in |
| "This session is full. Ask your host to make room, then try again." | The limit is reached | Raise **Limit** and select **Save limit** |
| "This session isn't open yet. Try again when your host says it is." | The exercise is still in build | A planner stages it |
| "This link has expired. Ask your host for a new one." | The link is more than 30 days old | Select **Reopen link** and share it again |
| "This link isn't working any more. Ask your host for the current one." | The link was replaced, or belongs to another exercise | Share the current link |
| "This session has ended, so nobody new can join." | The exercise has ended | Nothing: an ended exercise cannot reopen |
| "Lots of people are joining at once. Wait a minute, then try again." | Many joins from one address at once | Ask them to wait a minute |

A guest can come back only in the same browser, and only until midnight in the exercise time zone.
After that, or on another device, their name is taken: issue them a personal link from the roster.

---

## A player is stuck on the holding page

The holding page reads **"We'll be right back"** (in fiction) or **"EXERCISE PAUSED"** (out of
fiction). It appears on every player screen while the world is frozen, and it clears by itself when
the controller resumes. Players cannot dismiss it.

1. **Look at the staff header.** If it shows **WORLD FROZEN**, the holding page is
   correct. A controller resumes the world from the pause control in the Controller Console. See the
   [Controller guide](controller-guide.md).
2. **If the header shows LIVE but a player still sees the holding page**, ask the player to reload
   the page. This can happen after a network drop.
3. **If the header shows ENDEX**, the exercise is over, and the holding page should have given way to
   the read-only view by itself. If a player still sees the holding page, ask them to reload. See the
   next section.

---

## A player still sees the feed after EndEx

This is expected. After EndEx players keep a read-only view of the exercise: the feed, threads and
profiles stay readable under a banner reading **This exercise has ended. You can still read posts,
but nothing new can be posted.** An open page switches to this view by itself, and players can still
sign in to read.

1. **If a player has no banner, or can still type a post**, ask them to reload the page. Pulse
   refuses anything they try to post.
2. **If new posts appear after a reload**, a controller is still using **Post as a persona**, which
   EndEx does not stop. Ask them to stop. Injects and AI posts stop on their own at EndEx. See
   [Ending the exercise](controller-guide.md#ending-the-exercise-endex).
3. **If the exercise was ended by mistake**, any controller of it can
   [reopen it](controller-guide.md#reopening-an-ended-exercise), until it is archived.

---

## End exercise is greyed out

**"End is turned off for this exercise."** with a lock icon. This is expected in the shared demo
exercise: Dynamis operations turn End off there, so that nobody ends the session early for everyone. The
exercise director announces EndEx aloud instead. See
[Ending the exercise](controller-guide.md#ending-the-exercise-endex) for how to finish the session.

**End exercise has no lock in the demo exercise.** The protection is not active there. Do not press
it, and [contact support](#who-to-contact) before the session.

**End was pressed in the demo exercise.** The state pill reads **ENDEX**, and nothing undoes it: not
a screen, not any role, not the demo reset. [Contact support](#who-to-contact) at once; the session
needs another exercise.

---

## The feed is not updating

1. **Look for the new-posts button.** When new posts arrive while a player is reading, Pulse does not
   move the feed under them. A button such as "5 new posts" appears at the top of the feed instead.
   Tapping it shows the new posts.
2. **"Reconnecting…"** means the player's connection dropped but they are still signed in. They
   select **Try again**. If that keeps failing, they select **Sign in again** and use their link or
   today's word.
3. **Reload the page.** A refresh reconnects the live feed. The player stays signed in.
4. **Check the pause state.** If the header shows **INJECTS PAUSED** or **ENGINE PAUSED**, scripted
   or AI content is held on purpose. Players can still post.
5. **Check white noise.** If background chatter is missing, **White noise** may be **Off** in the
   Controller Console. If a level is set in a staged or live exercise and its status line reads
   **Stopped: the clock is not running**, the scenario clock is not running for this exercise. In a
   **STAGED** exercise, **Start exercise** runs it. In a **LIVE** one, select **Freeze world** and
   then **Resume**. Players see the holding page until you resume. If that does not help, contact
   Dynamis support. See
   [Starting the exercise](controller-guide.md#starting-the-exercise-startex).
6. **For staff using Preview as participant:** the preview shows the feed as it was when you opened
   it. Select **Exit preview** and open it again to refresh it.

If many players have problems at the same time, check your venue's network first, then
[contact support](#who-to-contact).

---

## The scenario clock looks wrong

Compare **SCENARIO** with **LOCAL** in the staff header. See
[Scenario time and wall-clock time](controller-guide.md#scenario-time-and-wall-clock-time).

- **SCENARIO is whole hours away from LOCAL.** Usually the time zone: **LOCAL** uses your own device's
  zone, **SCENARIO** the exercise's. Check **Time zone** under **Exercise Settings > Identity &
  schedule**.
- **SCENARIO is behind real time in the exercise's zone.** Expected after a Freeze: frozen time does not
  count. If nobody froze the world, [contact support](#who-to-contact).
- **SCENARIO is not moving.** Check the pause pill. **WORLD FROZEN** stops the clock; select **Resume**
  when the exercise director says so. If the world is not frozen, see step 5 of
  [The feed is not updating](#the-feed-is-not-updating).
- **No Start exercise button.** The pill reads **LIVE**: the exercise has already started, which is
  normal in the shared demo exercise. The pill reads **STAGED**: you are not signed in as a
  controller. The pill reads **BUILD**: a planner has not staged the exercise yet.
- **"Freeze is not applicable before StartEx — this exercise is STAGED."** Start the exercise first.

---

## The app looks out of date on a phone

A phone or tablet keeps a small copy of the app's screens (not any exercise content) so it opens
quickly on weak Wi-Fi. After a new version is published, the device can keep showing the old screens
until it picks up the update.

When a new version is ready, the player sees a small banner, **A fresh version is ready**, with
**Refresh** and **Later**. Nothing reloads by itself during an exercise.

1. Ask the player to tap **Refresh** when it suits them. The page reloads once on the new version.
2. If they tapped **Later**, the update is also picked up the next time they close the app completely
   and open it again.
3. If the banner never appears, ask them to close the app completely (swipe it away) and reopen it
   while online. An app added to the home screen can take one extra launch to update.
4. Still stale? Open the link again in the phone's browser and sign in, or clear the site's data in
   the browser settings, then join again with the personal link or **Today's word**.

---

## Staff cannot sign in

| Message | What it means | What to do |
|---|---|---|
| "Those credentials weren't recognized." | The username or secret is wrong. | Check both and try again. The secret field clears after a failed attempt. |
| "You're not assigned to this exercise. Contact your planner." | Your username and password are correct, but you have no role on the exercise at this address. | Check that you are using the right exercise address. Ask your planner or org admin to assign you. |
| "Too many sign-in attempts from here. Wait a minute, then try again." | Too many sign-in attempts came from your network in the last minute. | Wait a minute and try again. |
| "This address isn't configured for staff sign-in — check the URL your planner gave you." | The web address does not belong to an exercise. | Check the address. Staff sign-in is the exercise address followed by `/staff/login`. |
| "That email and password don't match, or your account is locked." | An email sign-in was refused. Pulse shows the same message whatever the reason: a wrong email or password, or an account locked after five wrong passwords. | Check both and try again. If you may be locked, wait at least 15 minutes. If you have forgotten the password, ask your org admin for a **Reset link**. |

**The page asks for a Username and Secret, but you have an email and password?** On an exercise's
address the page opens on **Username** and **Password**. Select **Sign in with email instead**.

**"You are no longer an org admin, so there is no organization view to return to."** (after **Back to
organization**): your org admin role was removed while you were working in an exercise. Carry on in the
exercise, or ask another org admin to restore the role.

**"This invite link is invalid or has expired."** (on the set-up page): an invite link works once, for
7 days, and a newer invite cancels an older one. Ask your organization admin to send a new invite
(**People** > **Send invite** on your row).

**"Your account is ready"** after you set your password: you have a sign-in but no role yet. Ask your
planner to add you under **Exercise Settings > Staff**, then sign in with your email and password.

**"This link is invalid or has expired."** (on the set-password page): a reset link works once, for 60
minutes. Ask your organization admin for a new one.

**"Choose a different password."** or a similar message: the new password is too short (fewer than 12
characters), too common, or contains your name, email or organization name. Try a longer phrase.

**Forgot your password?** Staff: select **Forgot password?** on the Staff sign-in page and type your
email. Pulse always answers "If that email has a Pulse account, we've sent a reset link." Email is not
switched on everywhere yet, so if nothing arrives ask your organization admin for a **Reset link**.
"Too many requests from here" means wait a minute. Players: select **Forgot password?** on the
**Password** tab of the sign-in page; if nothing arrives, ask your exercise controller, who can create
a **Password reset link** on the roster (**Participants** > **Password reset link** on the person's row).

**A player has a temporary password (the card workflow)?** For a player with no email, the roster's
**Temporary password** action creates a one-time password to hand over on their card. They sign in with
their handle and that password, are asked to **Choose a new password to finish signing in**, set one
(at least 8 characters) and then sign in again. It works for one sign-in only. If the player says it
does not work, they probably used it already: create another. The action is missing from a row when the
person has an email on file (use **Reset link**) or is disabled (select **Enable** first).

**"You need the … role to open …"**: you are signed in, but your role cannot open that screen. See
[Roles](getting-started.md#roles).

**Asked to sign in again after opening a new tab?** A staff sign-in only lasts for the tab you signed
in from.

---

## Cards, email and import problems

**"There are no personal links for this exercise yet."** The exercise has no web address that players
can open. You can still add people. Contact Dynamis support to have an address set up.

**"There are no cards to print."** None of the selected people has an active personal link. Issue or
reissue their links first.

**No Email links button.** Email is not set up for your Pulse server. Print cards or copy links
instead, or ask Dynamis support about email.

**Some emails were skipped.** People without an email address, or without an active link, are
skipped. Add an email address or issue a link, then send again.

**A roster import row failed.** Open **How the file is read** on the import panel. Common causes:

- two rows describe the same person;
- a sign-in name is already taken by someone who is not on this roster;
- a persona handle names a persona that does not exist, or one that is not an organization persona.

Fix the row and select **Validate** again.

**An MSEL import row failed or was skipped.**

- *Skipped* means the row's **Delivery Method** is not social media. This is expected.
- *Failed* usually means the **From / Source** persona does not exist in this exercise, or that the
  text is longer than 280 characters. A media file name that is not in the media library also fails
  the row.

See [Importing a Cadence MSEL](planner-guide.md#importing-a-cadence-msel-run-sheet).

---

## Persona problems

**"handle must be 1 to 30 letters, digits or underscores (A-Z, a-z, 0-9, _), optionally starting with @."**
The handle has a space, a dot or an **@** in the middle. Use underscores instead, such as
`ops_KestrelWater`.

**"@KestrelWater is already used in this exercise."** Another persona has that handle, and archived
personas keep theirs. Choose another handle, or turn on **Show archived** and restore the old persona.

**"This handle can no longer change: the persona has already been used."** Keep the handle and change
the MSEL or roster to match. See [To edit a persona](planner-guide.md#to-edit-a-persona) for what
counts as use.

**"This persona has no voice notes yet. Add voice notes before saving it to the library."** Select
**Edit**, add voice notes, then select **Save to library** again.

**"Uploads are not available right now."** The server cannot store images at the moment. Create the
persona without an avatar and add one later. If it keeps happening, contact Dynamis support.

**Seed from cast is greyed out.** Casts can be seeded only while the exercise is in build or staged.
Once it is live, add personas one at a time with **New persona**.

---

## After a server restart

The Pulse server is sometimes restarted, for example for an update. Players see "Reconnecting…"
briefly and then carry on, still signed in. Saved data comes through a restart untouched: posts, the
roster, links, today's word, settings, personas and the run sheet.

What happens to the live run state depends on whether your server has the current update:

> **Rolling out: the pause state and clock now survive a restart.** With the current update, the
> pause tier comes back exactly as it was. For example, a frozen world stays frozen and players keep
> the holding page. The scenario clock also comes back. A running clock counts the downtime as if the
> server had never stopped, and a frozen clock stays on the same minute.

**Without the update**, a restart puts every exercise back to running, with the scenario clock reset
and no holding page. If you were frozen or paused, re-apply the pause in the Controller Console at
once, and check the scenario clock.

**The AI carries on with the same story**, and a stopped engine stays stopped. Anything that lets the AI
post without a person goes back to off. After any restart, open the engine
controls in the Controller Console and check the engine state and autonomy before you carry on. See
the [Controller guide](controller-guide.md).

---

## Resetting a demo exercise (Dynamis staff only)

> This section is for Dynamis staff running the shared demo environment. Customer exercise staff
> should not run these tools. Contact support instead.

The demo environment has two maintenance scripts in the Pulse repository under `scripts/uat`:

- **Invoke-DemoReset** puts the demo exercise back to its opening state. It resets the pause tier and
  clock, turns white noise off, sets the channels to Social, News, Weather and Portal, unschedules scheduled items,
  re-seeds the engine, archives old posts, news, weather products and MSEL-imported run-sheet
  items, re-seeds the opening content, and then runs the readiness check. **It is destructive:** it
  removes the demo's posts. Run it with `-WhatIf` first to see the plan without changing anything.
  **It does not change the exercise state:** a demo exercise that someone has ended stays ended, and
  the reset cannot bring it back. Nobody should select **End exercise** in the shared demo.
  **After a reset the console's pause pill reads ENGINE PAUSED** and white noise is **Off**, so that
  the engine does not react to the opening posts. To let the engine run, a controller opens the pause
  pill (it reads **ENGINE PAUSED**) and selects **Resume**, not **Change**. The demo is normally
  already **LIVE**, so there is usually no **Start exercise** button. If the header shows **STAGED**,
  a controller selects **Start exercise** once.
- **Test-DemoReady** is a read-only pre-flight check. It reports PASS, WARN or FAIL for health, the
  pause tier, the review queue, the AI provider (it expects the Fake provider), white noise, pins, the
  run sheet, media and the scenario clock. It changes nothing.

`scripts/uat/README-seed.md` has the full instructions.

---

## I got a provider alert

> This section is for the person who owns the AI provider (the address on the alert emails). It does
> not affect players directly: the engine drafts posts, and in Suggest mode staff review every one.

Pulse emails the provider owner when the AI service that writes engine drafts misbehaves. The email
subject names the rule:

- **generation errors / breaker open** (urgent): many calls to the AI service failed, or Pulse has
  stopped calling it for a while. When Pulse stops calling it, it also drops the engine to Suggest
  by itself.
- **attempts timing out** (urgent): enough calls are so slow that they time out.
- **latency warning**: calls are slower than normal but still work.
- **call-volume spend proxy**: the engine made far more calls in the last hour than a normal exercise
  hour. This counts calls, not money. For the real cost, open the **USAGE** tool in the Controller
  Console.

**First response, in the Controller Console of each running exercise:**

1. Move the engine switch to **ENGINE · SUGGEST-ONLY** or **ENGINE · STOPPED**. See
   [The engine switch (kill switch)](controller-guide.md#the-engine-switch-kill-switch).
2. If the AI service is failing or the call count keeps climbing, select **Cut to Fake** in the
   **ENGINE** panel. Pulse switches drafting to the offline generator, which does not call the AI
   service, without a restart. See [Provider](controller-guide.md#provider).
3. Tell Dynamis support (below), with the alert email and the time.

Alerts clear on their own when the problem stops. They are being set up for the shared demo
environment only, and are not switched on yet. How to silence or tune them is in `infrastructure/README.md` ("Provider
alerts"), for Dynamis staff.

---

## Who to contact

| For | Contact |
|---|---|
| Player questions on the day | Your exercise staff help point: **[to be filled in for your exercise]** |
| Setting up the AI engine and scenario clock for an exercise, view-only codes, email setup, server problems, a new organization | Dynamis support: **[support contact to be confirmed]** |
| Staging an exercise | Your planner (**Exercise Settings > Readiness**) |
| Staff accounts and assignments | Your org admin (**People** → **Invite person**) or your planner (**Staff**) |
| Urgent problems during a live exercise | **[escalation contact to be confirmed]** |

When you report a problem, include the exercise name, the time (in real time), what the person was
doing, and the exact message on screen. Never send someone's personal link or today's word in a
support request.
