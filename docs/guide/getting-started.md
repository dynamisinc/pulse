# Getting started

This page explains the ideas behind Pulse and helps you find your way around. Read it once before
you use the other guides.

## What Pulse is

During a real incident, responders work in a noisy information environment. The public posts
rumours, agencies post updates, and lookalike accounts spread false information. Pulse recreates that
environment for an exercise, so that public information officers, EOC staff and leaders can practise
working in it.

Players can have a social network (Social), a news portal (Portal), news sites (News) and a weather
service (Weather). Each exercise chooses which to turn on. The Press Room is not available yet.

Pulse belongs to the Dynamis family of exercise tools, alongside **Cadence**, which builds the MSEL,
and **COBRA**. You can load a Cadence MSEL into Pulse. See
[Importing a Cadence MSEL](planner-guide.md#importing-a-cadence-msel-run-sheet).

A Pulse exercise has two kinds of content:

- **Scripted content.** These are posts you plan in advance, called *injects*. A controller fires
  each one by hand. Nothing fires automatically at its planned time.
- **Live content.** This covers what players post, what controllers post as fictional accounts
  (*personas*), background chatter (*white noise*), and posts drafted by Pulse's AI engine that a
  controller reviews.

## The two worlds

Pulse has two separate sides, and they are kept apart on purpose.

| | Participant world (the fiction) | Staff world (the machine) |
|---|---|---|
| Who sees it | Players | Planners, controllers, evaluators, org admins |
| What it looks like | Familiar consumer social, news and weather apps, branded for your exercise | Dense, plain operator screens in the COBRA style |
| Times shown | Scenario time only | Scenario time and real time |
| Help and instructions | None inside the app | Built into the screens. **HELP** on the right edge of a staff screen explains that screen, and **Help** in the account menu opens this guide |

**Why players never see help inside the app.** The player side has to feel like the real thing, so
it contains nothing that breaks the fiction: no help pages, no "exercise control" labels and no
real-world clock. The only exercise markings are the banners and watermark you choose in
[Compliance chrome](planner-guide.md#compliance-chrome-banners-and-watermark), which mark the
material as exercise content. Instructions for players therefore come from outside Pulse. Use the
printed or emailed [Participant guide](participant-guide.md), the sign-in cards, and your briefing.

**Why staff screens look so different.** A staff screen should never be mistaken for a player screen,
either in the room or in a screenshot. If a screen looks like an operator console, it is a staff
screen.

## Roles

Each person has a role in each exercise. The same person can be a planner in one exercise and a
controller in another.

| Role | What they can do |
|---|---|
| **Planner** (exercise admin) | Open **Exercise Settings** to configure the exercise: identity, schedule, channels, theming, compliance chrome, practice mode and account import. Open **Participants** to manage the roster, personal links, cards and today's word. Open **Exercise Management** to see the organization's exercises, and to rename or archive the ones they plan. Planners cannot create an exercise: an org admin does that. Planners also add the exercise's staff, choose the lead controller, and stage the exercise when it is ready. A planner can open the **Controller Console** to edit the run sheet and personas, but cannot run the exercise from it. |
| **Org admin** | Open **Exercise Management** to create exercises and see every exercise the organization owns. Open **People** to invite staff to the organization and give them a sign-in. To work in an exercise, an org admin first [adds themselves to it as a planner](planner-guide.md#joining-an-exercise-you-are-not-on). |
| **Controller** | Open the **Controller Console** to run the exercise: start and end it, fire injects, post as personas, review AI drafts, pause or freeze the world, take down posts, export posts and open the **Exercise Report**. Controllers can also open **Participants** to manage the roster, links, today's word and the view-only code, and **Exercise Management** to see the organization's exercises. They cannot create, rename or archive an exercise. |
| **Evaluator** | Read everything; change nothing in the exercise. Evaluators land on the live timeline in the **Evaluator Dashboard**. The one thing they can add is a note there, and only evaluators see the notes. They can also open a read-only **Controller Console**, marked with a **View only** chip, and the **Exercise Report**. |
| **Participant** | Use the exercise's social network: read, post, reply, like, repost and pin. Read its portal, news and weather pages where it has them. Participants can never reach a staff screen. |

Some participant accounts have the **PIO** role. For now a PIO uses the social network exactly as a
participant does.

**Observers** who only need to read the feed can sign in with the exercise's **View-only code**.
They can read posts but cannot post, reply, like or pin.

## Exercise states

Every exercise moves through these states, in this order. The state appears as a badge on
**Exercise Management** and as a pill in the staff header.

| State | What it means | What players see |
|---|---|---|
| **Build** | You are preparing content. Every new exercise starts here. | Nothing. Players cannot get in. |
| **Staged** | Ready to go. Players can sign in and the background world can run, but the scenario has not started. | The channels the exercise has turned on. |
| **Live** | **StartEx** has happened: a controller has selected **Start exercise**. Controllers fire the scripted content by hand. | The live exercise. |
| **Completed** | **EndEx** has happened. The exercise is over. A controller can reopen it if it was ended by mistake. | A read-only view with a banner saying the exercise has ended. They can still sign in and read, but nothing new can be posted. |
| **Archived** | Closed out and read-only for staff. An organization administrator can restore it. | Nothing. |

An exercise normally moves forward. Three steps can be taken back, and none deletes anything:

- A planner can **Unstage** a staged exercise, which returns it to **Build**. See
  [Staging the exercise](planner-guide.md#staging-the-exercise).
- A controller can **Reopen** an ended exercise, which returns it to **Live**. See
  [Reopening an ended exercise](controller-guide.md#reopening-an-ended-exercise).
- An organization administrator can **Restore** an archived exercise. See
  [Archiving an exercise](planner-guide.md#archiving-an-exercise).

Pausing is not one of these states. A controller pauses or freezes a **Live** exercise with the pause
control in the Controller Console, and the exercise stays **Live** throughout. The pill in the staff
header then reads INJECTS PAUSED, ENGINE PAUSED or WORLD FROZEN. During a Freeze, players see a
holding page.

- **A planner stages the exercise** on **Exercise Settings**, under **Readiness**, with **Stage
  exercise**. Pulse refuses while any blocking readiness item is still open. See
  [Staging the exercise](planner-guide.md#staging-the-exercise).
- **A controller starts and ends the exercise** from the Controller Console with **Start exercise**
  and **End exercise**. Pausing and freezing are separate controls in the Controller Console. See the
  [Controller guide](controller-guide.md).

> **Important:** **End exercise** stops play for everyone, and resetting a demo does not bring an ended exercise back. A
> controller has to reopen it. In the
> shared demo exercise it is turned off (greyed out, with a lock), and the director announces EndEx aloud
> instead. See [Ending the exercise](controller-guide.md#ending-the-exercise-endex).

## Scenario time

Pulse keeps two clocks:

- **Scenario time** is the time inside the exercise story. The scenario clock stops while the world is
  frozen, and is shown in the exercise's time zone. Selecting **Start exercise** runs the
  clock, if it is not already running: see [Starting the exercise](controller-guide.md#starting-the-exercise-startex).
- **Real time** (wall-clock time) is the actual time of day.

**Players only ever see scenario time.** Every timestamp on a post, reply or notification is scenario
time. Staff screens show both clocks, labelled, in the staff header.

You set the exercise's time zone under **Exercise Settings > Identity & schedule**. The roster on the
**Participants** screen is the exception: it shows real sign-in times in the exercise time zone, with
the zone named, because staff need real times for troubleshooting.

## Signing in as staff

![The Staff sign-in page. On an exercise's address it opens on Username and Secret; on an organization's address or the platform address it opens on Email and Password.](img/staff-sign-in.png)

1. Open the Staff sign-in page. Your planner or Dynamis support gives you the address. You can also
   follow **Sign in here** under "Staff or controller?" at the bottom of the player sign-in page.
2. What you see first depends on the address:
   - On **an exercise's address** (`<exercise address>/staff/login`), the page opens on **Username**
     and **Password** for that exercise. If you sign in with an email and password instead, select
     **Sign in with email instead**.
   - On your **organization's address** (`<address>/o/<your organization>`) or on the platform's own
     address, the page opens on **Email** and **Password**. If you were given a username and a secret
     for one exercise, select **Use a username and password instead**.
3. Enter your details and select **Sign in**. (Accounts without an email, such as a shared break-glass
   login, type their username in the **Email** field.) If your email belongs to you in more than one
   organization, Pulse asks you to choose one first. See
   [Signing in to your organization](#signing-in-to-your-organization).

> **Org admins:** sign in with your email and password. Signing in with a username and password on an
> exercise's address gives you that exercise only, not **Exercise Management** with the create form.
>
> If you are an org admin and the address you were given is a shared exercise address, the page opens on
> Username and Secret. Select **Sign in with email instead** and sign in with your email and password.

Pulse opens your home screen:

| Role | Home screen |
|---|---|
| Planner | Exercise Settings |
| Controller | Controller Console |
| Evaluator | Evaluator Dashboard |
| Org admin | Exercise Management |

### Signing in to your organization

Staff sign in to their **organization** rather than to one exercise, with their email and password, on
the Staff sign-in page:

![The Staff sign-in page on an organization's address: "Signing in to harbor-county" above the Email and Password fields.](img/org-sign-in.png)

- **With your organization's address** (`<address>/o/<your organization>`), Pulse signs you straight
  in to that organization. Bookmark it. (The shared `console.<platform address>` host is not live
  yet; use the address your administrator gives you.)
- **On an exercise's address**, the email sign-in is for that exercise's organization, so you are not
  asked to choose one. If you have a role on that exercise you land on it.
- **On the platform's own address**, you enter your email and password first. If the same email belongs
  to you in more than one organization, Pulse lists only the organizations where that password is
  correct, and you choose one. The choice lasts two minutes.
- **Org admins** land on **Exercise Management** for the whole organization, even before it has any
  exercises. Everyone else lands on the exercise they used most recently (or the exercise whose address
  they used), and switches with the exercise badge in the header. Changing organization means signing
  in again.
- **With your work account**, where Dynamis has set it up for your organization: select **Sign in with
  Microsoft** under the form and sign in as you do at work. Use this only if your organization invited
  you to Pulse with that same email address. It does not create an account.
- **Signing out** takes you back to your organization's address if you signed in there, otherwise to
  the Staff sign-in page.
- After five wrong passwords your account is locked for 15 minutes, and the lock grows with further
  failures, up to 4 hours. Every failed sign-in shows the same message, whatever the reason.

#### Your first sign-in: the invite link

New staff are invited by an **organization admin**, from **People** > **Invite person**. Pulse does not
send email yet, so the admin copies the one-time invite link and gives it to you directly.

1. Open the invite link. It works **once**, for **7 days**. If it has expired or was already used, ask
   your org admin for a new invite.
2. On **Set up your Pulse account**, enter a **New password** and **Confirm new password**, then select
   **Set password**. The password rules are below.
3. If you already have a role, Pulse signs you straight in. If you do not, you see **Your account is
   ready**: "An administrator will add you to an exercise. You can sign in once you have been
   assigned." Ask your planner to add you to the exercise (or your org admin to make you an org admin),
   then sign in with your email and password.

#### Setting or resetting your password

If you forget your password, select **Forgot password?** on the Staff sign-in page (on your
organization's address, it knows which organization you mean), type your email and select **Send reset
link**. Pulse always shows the same message, whether or not the email has an account: "If that email
has a Pulse account, we've sent a reset link."

**Email is not switched on everywhere yet.** If nothing arrives, ask your **organization admin** for a
reset link. The admin copies the link and gives it to you directly. If you see "Too many requests
from here", wait a minute and try again. Open the link and choose a new password:

- Use at least **12 characters**. There are no rules about numbers or symbols, so a long phrase works
  well. Pulse refuses very common passwords and ones that contain your name, your email or your
  organization's name.
- The link works **once**, for **60 minutes**. If it has expired or was already used, ask for a new one.
- Setting a new password **signs you out everywhere** and cancels any older links.

An org admin cannot get a reset link for another org admin.

The org admin makes the link on **People**, with **Reset link** on your row. See the
[Planner guide](planner-guide.md#people-directory).

### Moving between screens

The top-left corner of every staff screen shows the name of the screen you are on. Select it to open
the screen menu. The menu is grouped under headings such as **Plan**, **Conduct** and **Administer**,
and it lists only the screens your role can open. The screen you are on is marked **Current**.

![The Controller Console with the staff header across the top.](img/console-overview.png)

The staff header also shows:

- the **scenario clock** and the **real clock**;
- the **exercise state** pill, for example STAGED, LIVE, WORLD FROZEN or ENDEX;
- **Preview as participant**, which shows the real player feed read-only inside your staff screen
  (select **Exit preview** to return);
- your **name**, on the account button: select it, then **Edit my name** to correct your display name
  (see [Changing your own name](planner-guide.md#changing-your-own-name)), **Help** to open
  this guide in a new tab, or **Show tips again** to bring back the welcome card;
- **Sign out**.

The first time you sign in as staff, a **welcome card** at the top of your first screen says what your role does
and links to the screens you need. Select **Got it** to close it. A controller who first
opens the console after the exercise has started does not get one.

**HELP**, in the strip on the right edge of every staff screen, says what the screen is for, what your role can
do there, and what its terms mean. It ends with a link to the matching section of this guide. The same mark beside a busy control, such as **PAUSE TIERS** or **Today's word**, explains that control. On the
**Exercise Report** it is the **i** button beside **Back to console**.

### Working on more than one exercise

The exercise badge at the left of the staff header shows the exercise you are working on and your
role. If you are assigned to two or more exercises, the badge has a down arrow: select it to open
**Your exercises** and choose another one. The current one is marked **Active**. Pulse reloads the
staff screen in the exercise you chose. With only one assignment the badge is not a menu.

**Org admins** sign in to the organization, not to an exercise, so the badge says **Organization**.
To work inside one of your exercises (for example one you just created), select the badge and choose
the exercise. You work there in your exercise role, for example planner. To get back to **Exercise
Management** and **People**, select the badge and choose **Back to organization**. You do not need to
sign out.

### Good habits for staff sign-in

- **One tab is one staff sign-in.** A staff sign-in lasts only for the browser tab you signed in
  from. A new tab or window asks you to sign in again.
- **Do not open a player link in a staff browser.** Opening a personal sign-in link signs you in as
  that player and signs your staff session out. Test player links in a different browser or a
  private window.
- **Sign out on shared computers.**

If sign-in fails, see [Troubleshooting](troubleshooting.md#staff-cannot-sign-in).

## Your first exercise: the big picture

This is the usual sequence. Each step links to the detailed instructions.

1. **Create the exercise** on **Exercise Management**. Only an org admin can do this. It starts in
   Build, with the org admin as its first planner.
   [How to](planner-guide.md#creating-an-exercise)
2. **Configure it** on **Exercise Settings**: names, time zone, schedule, channels, look and
   compliance markings. If this is a rehearsal, turn on practice mode. Add the exercise's staff and
   choose the lead controller under **Staff**.
   [How to](planner-guide.md#exercise-settings) · [Staff](planner-guide.md#staff-assignment)
3. **Build the cast and the script.** Set up personas, then load your Cadence MSEL into the run sheet
   or author injects in the Controller Console.
   [Import an MSEL](planner-guide.md#importing-a-cadence-msel-run-sheet) ·
   [Controller guide](controller-guide.md)
4. **Add players** on **Participants**, either by CSV or one at a time. Each player gets a sign-in
   name, a persona and a personal link. [How to](planner-guide.md#adding-players-to-the-roster)
5. **Get players their sign-in details.** Print cards, email links or copy links, and set today's
   word. Send players the [Participant guide](participant-guide.md).
   [How to](planner-guide.md#getting-players-signed-in)
6. **Check everything** with the [pre-exercise checklist](planner-guide.md#pre-exercise-checklist),
   including **Preview as participant**.
7. **Run the exercise.** A planner stages the exercise
   ([how to](planner-guide.md#staging-the-exercise)), players sign in, and a controller selects
   **Start exercise**. Controllers drive the world from the console and close out at EndEx: stop
   white noise and the engine, then select **End exercise**. Players' open pages switch to a read-only
   view by themselves. If it was ended by mistake, a controller can
   [reopen it](controller-guide.md#reopening-an-ended-exercise).
   [Controller guide](controller-guide.md#ending-the-exercise-endex)
8. **Close out.** Print the exercise report, export posts, and archive the exercise.
   [How to](planner-guide.md#after-the-exercise)
