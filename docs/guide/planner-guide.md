# Planner guide

This guide is for **planners** (exercise admins). It covers setting up an exercise, bringing players
into it, and closing it out. Many of these tasks are also open to other roles:

| Screen | Who can open it |
|---|---|
| **Exercise Management** | Planners, org admins and controllers |
| **Exercise Settings** | Planners |
| **Participants** | Planners and controllers |
| **Portal Setup** | Planners and controllers |
| **Controller Console** (where the run sheet and MSEL import are) | Controllers. Planners get a content-only view: they can edit the run sheet and personas but cannot run the exercise. Evaluators get a read-only view. |

### Who can do what

Pulse checks every change against your role on the exercise. If your role cannot make a change, Pulse
refuses it and nothing changes.

| Task | Org admin | Planner | Controller | Evaluator |
|---|---|---|---|---|
| Create an exercise | Yes | No | No | No |
| Invite people to the organization | Yes | No | No | No |
| Rename or archive an exercise | Yes | Yes, for exercises you plan | No | No |
| Restore an archived exercise | Yes | No | No | No |
| Change settings, chrome, practice mode or sign-in methods | Only through a planner enrollment | Yes | No | No |
| Load a [ready-made scenario](#ready-made-scenarios) | Only through a planner enrollment | Yes | No | No |
| Turn live AI on or off for the whole organization ([how](#live-ai)) | Yes | No | No | No |
| Turn live AI on or off for one exercise ([how](#live-ai)) | Only through a planner enrollment | Yes | No | No |
| Stage or unstage the exercise | Only through a planner enrollment | Yes | No | No |
| Set the lead controller | Only through a planner enrollment | Yes | No | No |
| Start, pause, resume, end or reopen the exercise, and the pause tiers | Only through a controller enrollment | No | Yes | No |
| Roster, links, day word, view-only code | Only through an enrollment | Yes | Yes | No |
| Write and publish [channel content](#channel-content): outlets, news, weather, zones, Top Stories and [starter stories](#starter-stories), while the exercise is in **build** (setup) | Only through an enrollment | Yes | Yes | No |
| The same once the exercise is **staged** or later | Only through a controller enrollment | No | Yes | No |
| Create and edit personas, and edit the run sheet (including MSEL import) | Only through an enrollment | Yes | Yes | No |
| Post as a persona or pin, while the exercise is in **build** (setup) | Only through an enrollment | Yes | Yes | No |
| Post as a persona, pin, fire injects, take down posts, steer the engine (**staged** or **live**) | Only through a controller enrollment | No | Yes | No |
| Turn Swamped mode on, raise engine autonomy, restore after the engine switch | No | No | Lead controller only | No |
| Turn Swamped mode off, lower autonomy, use the engine switch | No | No | Yes | No |
| Read the console and feeds | Only through an enrollment | Yes | Yes | Yes |
| Open the **Exercise Report** screen | Only through a controller or evaluator enrollment | No | Yes | Yes |
| Change your own display name ([how](#changing-your-own-name)) | Yes | Yes | Yes | Yes |

Pulse hides the controls your role cannot use, or shows them disabled with the reason in words. For
example, a controller who is not the lead sees a raise control greyed out with "Only the lead controller can
raise this". Planners keep the run-sheet **Add**, **Edit**, **Delete**, reorder and **Import from Excel**
controls and persona editing; they do not get **Fire next**, **Hold** or **Skip**.

An org admin has no powers inside an exercise just for being an org admin. To work in an exercise, an
org admin needs an enrollment on it, and then has exactly that role's powers.

Open any of these from the screen menu in the top-left corner of a staff screen. If you have not
signed in before, start with [Getting started](getting-started.md#signing-in-as-staff).

**On this page**

- [Changing your own name](#changing-your-own-name)
- [Exercise Management](#exercise-management)
- [Exercise settings](#exercise-settings)
- [Practice mode](#practice-mode)
- [Live AI](#live-ai)
- [Ready-made scenarios](#ready-made-scenarios)
- [Personas](#personas), including [the persona library](#the-persona-library)
- [Staff assignment](#staff-assignment)
- [Adding players to the roster](#adding-players-to-the-roster)
- [Getting players signed in](#getting-players-signed-in)
- [Managing personal links and access](#managing-personal-links-and-access)
- [Importing a Cadence MSEL (run sheet)](#importing-a-cadence-msel-run-sheet)
- [Channel content](#channel-content)
- [Portal setup](#portal-setup), including [starter stories](#starter-stories)
- [Pre-exercise checklist](#pre-exercise-checklist)
- [After the exercise](#after-the-exercise)

---

## Changing your own name

Every staff member (planner, controller, evaluator or org admin) can correct their own display name. The
name is what other staff see in the console header, in **People** and in exercise reports.

1. In the staff header, select the account button with your name on it (next to **Sign out**). On a
   narrow portrait screen it shows only a person icon.
2. Select **Edit my name**.
3. Type your name (required, up to 200 characters) and select **Save**.

The header shows the new name straight away; you stay signed in. If Pulse cannot save it, the dialog
says why in words, for example when the name is blank.

If you sign in through a Dynamis account, the dialog also says that your next Dynamis sign-in may
replace the name in exercise reports with the name on your Dynamis account. Your name in Pulse stays
as you set it.

You cannot change your own email or password here. Ask an org admin to correct your email (see
[Correcting a person's name or email](#correcting-a-persons-name-or-email)).

---

## Exercise Management

**Exercise Management** lists every exercise your organization owns and is where an organization
administrator creates new ones. You only ever see your own organization's exercises.

![Exercise Management, with the create form above a table of the organization's exercises.](img/exercise-management.png)

The table shows each exercise's **Exercise** name, **Status** (its [exercise
state](getting-started.md#exercise-states)), **Web address** and **Created** date.

### Creating an exercise

Only an organization administrator sees the create form. Planners and controllers do not see it, because Pulse
would refuse the request. Ask your organization administrator to create the exercise for you.

1. Sign in on the Staff sign-in page with your email and password (on your organization's address, or
   select **Sign in with email instead** on an exercise's address). An organization administrator
   lands on **Exercise Management** straight away, even before the organization has any exercises.
   (See [Signing in to your organization](getting-started.md#signing-in-to-your-organization).)
   If you are an org admin on a shared exercise address, the page opens on Username and Secret: choose
   **Sign in with email instead**.
2. In **Exercise name**, enter the name your team will use, for example "Harbor Freeze Tabletop".
   This is an internal name: **players never see it**. What players see is the *participant-facing
   name*, which you set later in **Exercise Settings > Identity & schedule**.
3. Leave **Web address (optional)** blank to use an address made from the name, such as
   `flood-2027.pulse.example.com`. Pulse shows it under the field. To choose your own, type one name
   with letters, digits and hyphens. Each address is unique across the whole platform. If yours is
   taken, Pulse says so under the field and keeps everything you typed.
4. Select **Create exercise**. Pulse shows the exercise's web address, with a **Copy** button. Players
   open that address, and their join links use it. It works straight away. The address cannot be
   changed later.

> **Rolling out:** automatic web addresses are being switched on site by site. Until yours has them,
> the table shows a name instead of a link, and Dynamis support sets up the address.

The new exercise starts in **Build**, and Pulse assigns it to you straight away (as its planner). To
work on it, select **Open console** in the message that appears, or in the exercise's row in the table.
The **Organization** badge at the left of the staff header lists your exercises too.
When you are done, choose **Back to organization** from the same badge. See
[Working on more than one exercise](getting-started.md#working-on-more-than-one-exercise).

### Joining an exercise you are not on

An organization administrator can step into any exercise the organization owns, for example when its only
planner is away or has left.

1. In the exercise's row, select **Add me as planner**. The button is there for an organization
   administrator who is not already a planner of that exercise, unless it is archived.
2. In **Add yourself as a planner?**, select **Add me as planner**. If you already had another role in the
   exercise, planner replaces it, and the dialog says so.
3. Select **Open console** in the same row. You can then add other staff under **Exercise Settings > Staff**.

Pulse records it like any other staff assignment.

### Renaming an exercise

> **Rolling out:** renaming and archiving from the table arrive in the current update. If your table
> has no **Actions** column, use **Exercise Settings > Identity & schedule > Exercise name** to rename
> the exercise you are signed in to.

1. Open **Exercise Management**. (A controller does not see **Rename**, **Archive** or **Delete**; an organization
   administrator and a planner do.)
2. In the exercise's row, select **Rename**.
3. Enter the new **Exercise name** and select **Rename**.

Two exercises in your organization cannot have the same name, unless one is archived. The exercise switcher
shows each exercise's state beside your role.

### Archiving an exercise

Archiving closes out an exercise that has ended. Players can no longer sign in to it. It stays in the
list, labelled **Archived**, below the others, and an organization administrator can restore it.

1. Make sure the exercise is **Completed**, which means a controller has selected **End exercise**.
   For any other state, the **Archive** button is unavailable and the row reads "End the exercise
   first". An exercise that ran and was reset can be archived from **Build** too.
2. In the exercise's row, select **Archive**.
3. In **Archive the exercise?**, select **Archive**.

**To restore an archived exercise,** an organization administrator selects **Restore** in its row, then **Restore**
again. The exercise goes back to the state it was archived from, usually **Completed**, where players can sign in and
read it again. Restoring never starts an exercise.

### Deleting an exercise

Delete an exercise you created by mistake, before it is ever staged or run. Deleting removes the exercise with its
accounts, personas, run sheet, posts and media, and frees its hostname. **It cannot be undone.**

1. In the exercise's row, select **Delete**. The button is there only while the exercise is in **Build**, for an
   organization administrator or a planner of that exercise.
2. In **Delete the exercise?**, type the exercise's name exactly as shown.
3. Select **Delete**. The row leaves the table.

Pulse refuses in two cases, and says so in the dialog:

- **The exercise has been live before.** Its record is kept for the after-action review. Archive it instead.
- **You are signed in to that exercise.** Switch to another exercise first, or ask an organization administrator to
  delete it.

**Delete or archive?** Delete is for an exercise that never ran. Archive is for one that did: it stays in the list,
and its report and exports are kept.

### Resetting an exercise

Reset an exercise to run it again with the same participants and sign-ins, for example after a rehearsal. The
exercise goes back to **Build** and everything from its run is removed. **It cannot be undone.** To keep a run,
[duplicate the exercise](#duplicating-an-exercise) instead and run the copy.

1. If the exercise has run, export its posts and ask a controller to print the exercise report. A reset removes both.
   Neither includes evaluators' notes, which the reset removes too.
2. In the exercise's row, select **Reset**. The button is there while the exercise is **Staged** or **Completed**, for
   an organization administrator or a planner of that exercise.
3. In **Reset the exercise?**, read what will be removed, type the exercise's name exactly as shown, and select
   **Reset**.
4. Check the exercise's start time, then stage it again.

| Kept | Removed |
|------|---------|
| Participants, their sign-ins and links, the group link and the view-only code | Posts, replies, reactions, follows and direct messages from the run |
| The staff team, settings, branding and the Cadence connection | Stories written during the run, corrections and alerts |
| Personas, opening posts and staff media | Pictures participants uploaded, unless something kept still shows them |
| The run sheet, with every item waiting to be fired again, and prepared stories | The report, evaluators' notes, the record of what was fired, and AI drafts |

**Reset the exercise?** counts the evaluators' notes it will remove, but never shows what they say or who
wrote them.

Participants are signed out and sign in again with the same details. Staff stay signed in. An opening post that was taken
down during the run stays down. A prepared story that was corrected during the run gets its earlier text back. A story
published while the exercise was staged goes back to a draft if the exercise never started. A safety stop on the AI stays on. An exercise that has been live before can be archived
afterwards, but not deleted.

### Duplicating an exercise

Duplicate an exercise to run it again. Pulse makes a new exercise in **Build** with its own hostname. The original keeps
its run and is not changed, so you can duplicate an exercise in any state.

1. In the exercise's row, select **Duplicate**. An organization administrator or a planner of that exercise can.
2. Enter a name for the new exercise and select **Duplicate**. A large media library can take a minute.
3. Read the summary. It says what was copied and what needs another look.

| Copied | Not copied |
|--------|------------|
| Settings, branding, exercise markings and sign-in methods | Participants, their own personas, links, daily words and passwords |
| The staff team, including the lead controller | The group link, the view-only code and the Cadence connection |
| Personas with their pictures, white-noise posts and the AI scenario | Posts, replies, reactions and direct messages from the run |
| Posts and follows staff made while the exercise was in **Build** | Posts staff wrote after the exercise was staged |
| The run sheet, with every item waiting to be fired again | Evaluators' notes, and the record of what was fired and when |
| News, press and weather that staff prepared before the start, and outlets, zones and the portal | Stories written during the run, corrections and active alerts |

In the new exercise, check these before you stage it:

- **The start time.** It is the original's. Change it under **Exercise Settings > Identity & schedule**, and check the
  times of scheduled stories.
- **Participants.** Import or add them again.
- **Prepared stories.** One published before the start stays published. One published during the run is a draft again,
  or scheduled again if it was on a timer.
- **Run sheet replies.** An item that answered a post from the run becomes a new post, with a note on the item.

Posts that staff wrote by hand in **Build** before this update are not marked as opening posts, so they are not copied.
A persona's backdated history is.

## People directory

Org admins open **People** (under Administer) to see everyone in the organization. Only org admins
can open it.

- Search by name or email, and page through the list (25 a page).
- Each row shows the person's status as an icon plus a word: **Org admin**, **Disabled**,
  **Locked out**. It also lists their exercises with their role; a star and "(lead)" marks a lead
  controller.
- **Make admin / Remove admin**, **Disable / Enable** and **Reset link** each ask you to confirm first.
  Removing the last enabled admin, or disabling yourself, is refused with a message. So is making
  someone an admin before they have set a password (see below).
- **Reset link** makes a one-time link that works once, for 60 minutes, and replaces any earlier
  link. You cannot make a link for another org admin.
  - **Where Pulse sends email** (UAT, from December 2026), the link is emailed to the person's address
    and is **not shown to you**: Pulse says "The reset link was emailed to …". If it says the email
    could not be confirmed, select **Try again**. A person with no email on file cannot be reset
    this way: add their email with **Edit details** first.
  - **Where Pulse does not send email**, the link is shown once, with a Copy button. Give it to the
    person directly.

### Inviting a new person

To add someone who is not in Pulse yet, select **Invite person**, enter their **Email** and **Display
name**, and select **Create invite link**.

1. Pulse adds them to the directory and shows a one-time **invite link**, with a Copy button. Where
   Pulse sends email, it also emails the invite to them (from a `DoNotReply` address, naming your
   organization). Otherwise send the link to the person yourself. The link works once, for 7 days.
2. The person opens the link and chooses a password (at least 12 characters).
3. If they already have a role, Pulse signs them straight in. If not, they see **Your account is
   ready**: assign them to an exercise (see [Staff assignment](#staff-assignment)) or make them an
   org admin, and they can then sign in with their email and password.

Inviting the same email again, before the person has set a password, makes a new link and the old
link stops working. Someone who already has a password needs a **Reset link** instead. You cannot
invite a disabled person or another org admin.

A link is only as good as the admin who made it. If the org admin who made an invite link or a
**Reset link** is removed as admin or disabled before the person uses it, the link stops working and
says it is invalid. Another org admin must make a new one.

> **Adding another org admin:** invite them first and select **Make admin** after they have set their
> password. Until they have, Pulse refuses **Make admin** with "This person has not set a password yet"
> and changes nothing, so their invite link keeps working. Once they have opened the link and chosen a
> password, select **Make admin** again. Where staff can sign in with a work account, signing in that way once is
> enough, and they need no password.

### People waiting for access

Where staff can sign in with a work account, somebody new from your organization can sign in without
an invite. They cannot open anything. Pulse tells them that their account is waiting for access, and
they appear at the top of **People** as **Waiting for access**.

- To let them in, add them to an exercise (see [Staff assignment](#staff-assignment)) or select
  **Make admin**. They sign in again, and need no password.
- To keep them out, select **Disable** or **Delete**. Neither lets them come back by signing in. After
  a delete, invite them if they should return.

They appear here only if an org admin has an email address in the same domain as theirs.

### Inviting someone already in the directory

Some people are in the directory with **No email**, for example staff who were added before invites
existed. For a person with no email and no password, the row shows an **Invite** button. It does not
appear for a disabled person or an org admin.

1. Select **Invite** on their row.
2. Enter their email and select **Create invite link**. Check the address carefully: it becomes the
   person's sign-in email. Pulse saves the email on that person and either emails the invite to that
   address (where Pulse sends email; you see "The invite was emailed") or shows you a one-time invite
   link, with a Copy button. The link works once, for 7 days.
3. The person opens the link and chooses a password. From then on they sign in with that email and
   password.

They keep their exercises and roles; Pulse does not add a second person. Pulse refuses the invite if
another person in your organization already has that email.

Use **Invite** for these people, not **Invite person**. **Invite person** looks people up by email,
so for someone with no email on file it would add a second, empty person.

> **If that already happened:** if an earlier **Invite person** created a second person with the
> same address, **Invite** on the original person is refused because the address is taken. There is
> no fix for this in the directory yet; contact Dynamis support.

**Send invite.** Someone with an email on file who has not set a Pulse password gets a **Send invite**
button on their row. That covers a person whose invite link was lost or has expired, and a staff
member who signs in another way and was never invited. It makes a new invite for the email on file,
and any earlier link stops working.

> **Where Pulse sends email** (UAT, from December 2026), the link goes straight to the person's
> address and is **not shown to you** for **Invite**, **Send invite**, and **Invite person** when that
> person is already in the directory. **Invite person** for someone new still shows you the link, and
> also emails it. If Pulse says the email could not be sent, try again later: no link was shown, and
> the person needs a new invite. On UAT the sender allows about 5 emails a minute and 10 an hour, shared
> with participant **Email links**, so avoid inviting people straight after a roster email batch. The email comes from a `DoNotReply@…azurecomm.net` address, so ask
> the person to check their junk folder if it does not arrive.
>
> **Where Pulse does not send email**, the invite link is shown to you, the admin who made it.
> Anyone holding that link can set the person's password, including you. This is accepted while email
> is off: give the link only to the person, over a private channel.
>
> **The address you enter is trusted.** For someone with no email on file, you choose the address
> that **Invite** saves and sends to. An org admin can therefore set a person's email to an address
> they control and receive the link, even once Pulse emails invites. This is accepted: org admins
> already manage everyone in their organization. Check the address carefully.

### Correcting a person's name or email

Select **Edit details** on a person's row to correct their **Display name** or **Email**, then select
**Save**.

- **Display name.** Required, up to 200 characters. The new name shows everywhere Pulse names them,
  including exercise reports. Nobody is signed out. (Staff who sign in through a Dynamis account,
  not a Pulse password, may have the name in exercise reports reset by Dynamis at their next sign-in.)
- **Email.** The email is the person's sign-in name, so changing it:
  - signs them out everywhere, at once;
  - cancels any unused invite or reset link they hold (send a new one if they still need it);
  - keeps their password. They sign in with the new email and the same password.

  Pulse does not check the new address with the person first, so type it carefully. It refuses an
  email that another person in your organization already has, and it cannot be left blank.
- **Another org admin.** You can correct their display name but not their email: only they can
  change their own. Their row explains why the email field is unavailable.
- **Your own email.** You can change it. You are signed out straight away; sign back in with the new
  email and your usual password.

- **Someone with no email.** You can add one here, but **Invite** is usually better: it saves the email
  and gives you their invite link in one step. After you add an email here, the row shows **Send invite**.

Staff can also change their own display name: see [Changing your own name](#changing-your-own-name).

### Deleting a person

Select **Delete** on a person's row, read the confirmation, and select **Delete** *name* (the button names the
person). Deleting someone:

- signs them out everywhere, at once, and they can no longer sign in;
- cancels any unused invite or reset link they hold;
- removes them from every exercise they are on (a lead controller's lead is released);
- keeps their name in past exercise records, reports and history.

They disappear from the directory. Pulse cannot undo a delete. If they come back, **Invite person** with
their email: that creates a new person, with none of the old one's exercises.

Pulse refuses a delete, and changes nothing, when:

- **it is you.** Another org admin must first select **Remove admin** on your row, then **Delete**;
- **they are another org admin.** Select **Remove admin** first, then **Delete**. Their row says so;
- **they are the only planner of an exercise.** Assign another planner to that exercise first.

---

## Exercise settings

**Exercise Settings** is the planner's home screen. The page is headed **Exercise configuration**.
It changes only the exercise you are signed in to. To change another exercise, switch to it first.

![Exercise configuration, with the section list on the left and the Identity & schedule section open.](img/exercise-settings.png)

The section list on the left has eleven sections, plus **Staff** for those who can assign staff. **Readiness** is listed first, but the page still
opens on **Identity & schedule**.

| Section | What it controls |
|---|---|
| **Readiness** | Your go-live checklist (see [below](#checking-readiness-before-you-stage)) |
| **Identity & schedule** | Names, locale, time zone and the planned start and end |
| **Channels** | Which channels players can use |
| **Theming & outlets** | The brand and colours players see, and the outlet names |
| **Compliance chrome** | Exercise banners and the EXERCISE watermark |
| **Practice / sandbox** | Whether this exercise is a rehearsal |
| **Live AI** | Whether the engine can use live AI in this exercise (see [below](#live-ai)) |
| **Ready-made scenarios** | Loads a complete, fictional exercise (see [below](#ready-made-scenarios)) |
| **Sign-in methods** | How participants may sign in (see [Choosing the sign-in methods](#choosing-the-sign-in-methods)) |
| **Import participant accounts** | The older account import (see [below](#importing-participant-accounts-older-method)) |
| **Personas** | The exercise's simulated accounts: list, create and edit (see [below](#personas)) |

### Identity & schedule, Channels, and Theming & outlets

These three sections share one form, with one **Save settings** button and one **Revert changes**
button. You can move between the three sections before you save and nothing is lost. If you leave
the form with unsaved changes, the section list shows a notice.

1. Select **Identity & schedule** and fill in:
   - **Exercise name**: what your planning team calls the exercise. It is internal. **Players never
     see it**, so internal codes and notes are fine here.
   - **Participant-facing name**: the name players see for this exercise, on the sign-in page, on
     printed sign-in cards, in link emails and next to the brand in the exercise. Up to 80
     characters. Keep it player-safe. It is **required before you can stage**: the Readiness
     section shows a blocking item, with a link here, until it is set. If you leave it blank, players
     see no exercise name at all. Pulse never shows them the internal name instead.
   - **World name**: the place players think they are in, for example "Metro Atlanta".
   - **Locale**: how dates and numbers are written for players, for example `en-US`.
   - **Time zone**: one zone for the whole exercise, written like `America/New_York`. Every date and
     time players read uses this zone. Names such as "Eastern Standard Time" are not accepted.
   - **Scheduled start** and **Scheduled end**: the planned StartEx and EndEx, in the exercise's own
     **Time zone**, which the text under each field names. Set the time zone first: changing it later
     keeps the clock time you typed. A start is **required before you can stage**. These are planning
     dates only. They do not start or end the exercise.
2. Select **Channels**. Under **Enabled channels**, tick the channels players can use. At least one
   must be on. *Social, Portal, News and Weather are available. The Press Room is not available yet.*
3. Select **Theming & outlets** and set:
   - **Brand name**: the name players see across every channel.
   - **Primary color**, **Accent color**, **Surface color** and **On-surface color**: hex values such
     as `#2b5f75`. Leave any of them blank to use the standard colour.
   - The **outlet name** for each channel.
   - Under **Sign-in page**, a **Logo**. Players see it, with your brand name and colours, on the sign-in
     page before they sign in. The **Preview** shows the page as you edit. The logo sits on white, so use
     one that shows up on white: PNG, JPEG, GIF or WebP. If a colour is too pale to read, Pulse uses a
     darker shade of it for links. Anyone with the exercise's address can see this page, so do not use a
     real organization's seal or logo unless it has given it to you for the exercise. If you set nothing,
     the page keeps its standard look.
4. Select **Save settings**.

If a value is wrong, Pulse saves nothing. It marks every section that needs a fix with "Needs
attention" and takes you to the first one.

### Compliance chrome (banners and watermark)

Compliance chrome is the set of markings that identifies everything on a player's screen as exercise
material. These markings are the only exercise wording in the player world.

1. Select **Compliance chrome**.
2. Under **Exercise markings**, choose one or both:
   - **Show the compliance chrome banners**: bands across the top and bottom of every player screen.
   - **Show the in-content EXERCISE watermark**: an EXERCISE marking on media inside posts.

   You can turn one of them off, but not both. Every exercise has to carry at least one EXERCISE
   marking, so that a screenshot taken out of context is still marked.
3. If the banners are on, set the **Top banner text** and **Bottom banner text** and their colours.
   Leave a field blank to use the standard wording or colour.
4. Select **Save compliance chrome**.

This section saves on its own. Its **Revert changes** button only affects this section.

The **Top banner text** is also the classification line in every staff header for this exercise, even
with the banners turned off. Left blank, staff headers read `UNCLASSIFIED // FOUO`. Your own header
changes when you save; other staff see the change within about 30 seconds.

---

## Practice mode

Use practice mode for a rehearsal, such as a controller dry run or a load test. Practice mode marks
the exercise's data as rehearsal data, not part of the after-action record of a real exercise.

> **Important:** Today, **Export posts** and the **Exercise report** do not check practice mode yet.
> They still include everything from a practice exercise. Keep rehearsal downloads separate from
> real ones: save them in their own folder and put "REHEARSAL" in the file name.

![The Practice / sandbox section, showing the current state and the practice checkbox.](img/practice-mode.png)

1. Select **Practice / sandbox**.
2. Tick or clear **Run this exercise as practice / sandbox**.
3. Select **Save practice mode**.

The panel shows the saved state in words:

- **Practice / sandbox**: "This exercise is a rehearsal. Its data is excluded from evaluation
  exports."
- **Real conduct**: "This exercise is not a rehearsal. Its data is included in evaluation exports."

Players never see whether an exercise is in practice mode.

---

## Live AI

Live AI drafts simulated posts in response to what players do. Two switches control it, and **both must
be on**. A change takes effect straight away, with no save button.

| Switch | Where | Who can change it | Starts |
|---|---|---|---|
| **Allow live AI in this organization** | **Exercise Management**, above the table | Organization administrator | Off |
| **Use live AI in this exercise** | **Exercise Settings > Live AI** | Planner | On, so it follows the organization |

An organization that already had exercises when these switches arrived starts with live AI allowed.

While either switch is off:

- The engine drafts nothing in that exercise.
- A draft that was waiting on a countdown is held. A controller can still approve or veto it.
- Injects, and posts written by people, work as usual.
- The console's **ENGINE** panel tells controllers that live AI is off.
- Drafting a persona's history with AI is unavailable.

The text under each switch says what is happening. If it says live AI is not set up on this server, the
engine is using built-in sample text and the switch has no effect yet. These switches cannot turn on live
AI on a server that has not been approved for it.

### To tell the AI your scenario

The AI writes the public's posts about one situation. Until you describe yours, it has no story, or it plays the
built-in sample about a water problem.

1. Go to **Exercise Settings > Live AI** and find **Scenario for the AI**.
2. In **What has happened**, type the facts the public would know.
3. In **What the public is worried about**, type one worry in the public's own words.
4. In **What officials should say**, type the answer that calms people. Players never see it.
5. Add a **Hashtag** if you want one, and set how long officials have to answer and how fast worry grows.
6. Select **Save scenario**.

The line above the form says whether the AI is playing it. Before the exercise is live, it starts when the exercise
goes live. In a live exercise it starts at once, and **AI drafts already waiting for review are still about the old
story**, so check them before you approve any. If the line says nobody can post for the AI, switch on
**Include in AI cast** for at least one persona, then save the scenario again.

The scenario survives a server restart, and stops when the exercise ends.

---

## Ready-made scenarios

Pulse and Cadence ship the same three complete, fictional exercises, each about 60 minutes long. Pulse holds the
accounts, opening posts, news stories and AI scenario. Cadence holds the inject list, objectives and evaluation tasks.

| Scenario | What happens |
|---|---|
| **Operation Dark Switch** | A cyberattack locks an electric cooperative's offices, and scammers target its customers. |
| **Operation Red Signal** | A freight train derails beside a street fair and leaks ammonia. |
| **Operation Quiet Line** | An ice storm knocks out 911 and most cell service. |

To run one with both products:

1. In Cadence, open **Exercises > Ready-made Scenarios** and create the exercise.
2. In Pulse, use an exercise with nothing in it yet. Open **Exercise Settings > Ready-made scenarios**, select
   **Load scenario** and confirm.
3. On the run sheet, select **Connect Cadence** and make a key. Paste it into the Cadence exercise's settings, then select
   **Send injects to Pulse** there.
4. In Pulse, set the start time, add your players, and clear what **Readiness** still lists. The scenario fills in the
   place name that participants see, unless you already set one.
5. Start both exercises. Each social media inject is published when a controller fires it in Cadence.

Good to know:

- Load it **on the day of the exercise or the day before**. The opening posts are dated back from the moment you load.
- You can only load while the exercise is being built or is staged, and one exercise holds one scenario.
- Loading adds what is missing and leaves everything else as it is, so it is safe to load again if it was interrupted.
  There is no undo.
- Some stories stay **drafts**. A Cadence inject with the method **News Page (Pulse)** tells you when to publish each one.
  Check the facts in a draft first: players may have decided something different.
- The scenario fills in **Live AI > Scenario for the AI** unless you already typed your own. It does not turn live AI on.
  The text covers only the first minutes, so that AI accounts do not give away what happens later.
- Weather arrives as posts. The scenarios add nothing to the Weather site.

---

## Personas

**Exercise Settings > Personas** lists every simulated account in the exercise: its avatar, display name,
@handle, type, whether it is verified (shown in words), and whether it is **Built in** (part of the exercise's starting cast) or
**Created by staff**. Use **Filter personas** to find one by name, handle or type.

### To create a persona

Create the agencies, outlets and people that your MSEL names, so that its handles match.

1. Select **Personas**, then **New persona**.
2. Type the **Display name** and the **Handle**. The **@** is already shown. The handle is 1 to 30 letters,
   numbers or underscores, with no spaces, and must be unique in the exercise. Capital letters do not make it
   different: `KestrelWater` and `kestrelwater` are the same handle.
3. Choose the **Persona type**. **Audience size** fills in from the type; change it only if you need to.
4. Optional: tick **Verified** and add an avatar: **Avatar library** (ready-made portraits and organization marks,
   with your persona's type shown first), **Choose from library** (the exercise's media) or **Upload image**. A
   library avatar is copied into the exercise's media, so it behaves like any uploaded image.
5. Optional: add a **Bio**, **Voice notes** (how the account sounds) and a **Backstory**. A persona needs voice
   notes before you can save it to the library.
6. Select **Create persona**.

To save typing, start from a template instead: use **Start from a template** at the top of the dialog, search
your organization's [persona library](#the-persona-library), and choose one. Pulse fills in every field,
including the voice notes. Change anything you like, then select **Create persona**. The persona is a **copy**:
editing the template later never changes a persona that already exists.

The persona appears in the list and in the console's persona search straight away. It starts **Not in AI
cast**, so only controllers post as it until you switch it on (see
[To include a persona in the AI cast](#to-include-a-persona-in-the-ai-cast)).

Picked the wrong **Persona type** or **Audience size**? Select **Edit** on the persona and change it. You can do
this until the persona is first used, for example in a post, a run sheet item or a participant's account. After
that both are shown read-only.

**Tips for a believable persona:**

- **Handle:** short and close to what the real-world account would use, such as `KestrelCoEM` for a
  county emergency office. Use an underscore where an address would have **@** or a dot:
  `ops_KestrelWater`, not `ops@KestrelWater`.
- **Verified:** tick it for agencies and established outlets; leave it off for citizens and bad actors.
  A lookalike account without the seal is part of what players learn to spot.
- **Voice notes:** say how the account writes: tone, vocabulary, habits, and what it would never say.
  For example: "Calm, factual, short sentences. Leads with what residents should do, then why. Never
  speculates on cause or blames another agency." Controllers read them before posting, and the AI
  writes from them if the persona joins the AI cast.
- **Avatar:** use the avatar library or an image you have the right to use. Do not use a real
  organization's seal or logo unless it has given it to you for the exercise.
- **Real organizations:** keep their personas out of the AI cast unless the exercise director agrees,
  so that only staff speak for them.
- **News outlet** personas are social accounts. They post in the social feed; they do not create an
  outlet on the News channel.

### To edit a persona

Select **Edit** on its row. You can change the display name, bio, voice notes, backstory, location, verified
seal and images. The
handle is read-only for seeded personas. For a persona that **staff created**, it is editable, but only until
the persona is first used. After that, Pulse says "This handle can no longer change: the persona has already
been used." and keeps the handle as it is, so check handles before the exercise starts.

A persona counts as used once any of these happens:

- it posts, reacts, follows or is followed, or a white-noise post uses it;
- a run-sheet item uses it (the MSEL import's **Preview** does not count; **Import** does);
- a participant is enrolled as it, or signs in as it;
- a news byline or an outlet is linked to it, or a lookalike account names it.

So confirm handles with the MSEL author before you import the MSEL or the roster.

### To archive or restore a persona

Archiving hides a persona without deleting it. On the persona's row, select **Archive**. Pulse asks first and
says what will happen:

- the persona no longer appears in persona search, and the MSEL import refuses it ("persona '@x' is archived."),
  and the AI will not use it;
- its existing posts stay, and participants still see its profile;
- it keeps its handle, so nobody can reuse it.

To bring it back, turn on **Show archived** (the list hides archived personas by default), then select
**Restore** on its row. Archived personas are marked **Archived** in words.

Run-sheet items already scheduled for an archived persona still fire, and archived personas still show on the
run sheet (marked **Archived** where you choose a persona), so nothing on the sheet goes blank.

**Running engine:** restoring a persona, and any edit to its voice notes or backstory, reach an engine that is
already running at the **next engine seed**, not instantly. Restore before you start the exercise if you can.

Pulse refuses to archive a persona that a participant is signed in as: "This persona is a participant's account
and cannot be archived." Change or remove the participant's enrollment first.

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
- **A participant's account cannot be in the AI cast.** Its row reads "A participant's account. The AI cannot post as
  it." in place of the switch, and Pulse refuses the change on the server too. Binding a participant to a persona that is in the
  cast takes it **out** of the cast and warns you: "@{handle} was taken out of the AI cast because a participant
  now posts as it."
- **Archived personas** cannot be switched on; the switch is unavailable until you **Restore** the persona.
  Archived: "This persona is archived. Restore it before adding it to the AI cast."
- Re-seeding the engine keeps your choice; the built-in default only applies to a persona the first time it is
  created.

### To seed the exercise from a cast

A **cast** is a named, ordered set of your organization's persona templates, kept in the persona library (see
below). Seeding creates a persona for every template in the cast in one action, so you do not add them one at a
time.

1. In **Exercise Settings > Personas**, select **Seed from cast**.
2. Choose a cast. Archived casts are not offered. Pulse lists what will happen before you commit: each template
   reads **will create**, or **will skip** with the reason in words, either **already in this exercise** (a
   persona with that handle is already here, archived ones included) or **template archived**.
3. Decide whether to tick **Include these personas in the AI cast**. It is off by default. When it is on, the AI
   engine may post as the personas this seed creates, exactly as if you had switched each one on (see **To
   include a persona in the AI cast**). A participant's account or an archived persona never joins.
4. Select **Seed personas**. Pulse lists what it **created** and what it **skipped**, in words, and the persona
   list refreshes.

Seeding only **adds what is missing**. A persona that already exists is left exactly as it is, so your edits are
never overwritten, and seeding the same cast again is safe: everything that is already here is skipped.

Seeding is available while the exercise is in **build** or **staged**. In any other state the button is disabled
and Pulse says so; once the exercise is live, add personas one at a time with **New persona**. If the exercise
changes state while the dialog is open, Pulse refuses with "Casts can be seeded while the exercise is in build
or staged. Once it is live, add personas one at a time with New persona." and creates nothing. An archived cast
is refused too: "This cast is archived. Restore it before seeding."

### To give a persona a history before the exercise

A persona's profile can already have a past when participants arrive: posts dated days or weeks **before** the
exercise. Select **History** on the persona's row in **Exercise Settings > Personas** (or in the **Edit persona**
dialog). It opens a window with three parts.

- **Existing history.** The persona's backdated posts, newest first, each with its scenario date and time. **Delete**
  removes one. Planners and controllers assigned to the exercise can do this, in Build or Staged. It removes only
  history posts of this persona.
- **Add a post.** Write the text, choose the **Posted at** date and time, and select **Add post**. The time is read in
  the exercise's time zone, and it must be **before the exercise clock started** (or before now, if it has not
  started). You can set a starting **engagement** (likes, reposts, replies) from the collapsed section, as in the
  post composer. If a time is too late Pulse says, for example, "Item 1: the time must be before 2033-09-04 11:00
  (scenario time)." and posts nothing.
- **Generate with AI.** Choose **How many** (1 to 20), the window (**From days ago** and **To days ago**, up to 730
  days back) and, if you like, a short **Brief** (up to 500 characters). Select **Generate drafts**. The AI writes
  drafts from the persona's voice notes, bio and backstory, spread across the window. **Nothing is posted yet.**
  Review each draft: change its text or time, clear **Include** to leave it out, or **Remove** it. Then select
  **Add selected**, which adds all the included drafts at once. If any one is refused, none are added and the drafts
  stay for you to fix.

If the persona is a participant's own account, the window names the person and asks you to tick **Post as** (their name)
before anything can be added.

History is available only while the exercise is in **Build** or **Staged**, and not for an **archived** persona
(Pulse says why: "Backdated history can be added while the exercise is in build or staged." / "This persona is
archived. Restore it before adding history."). If the environment has no AI set up, **Generate** says "AI generation
isn't set up for this environment." and you can still add posts by hand. If the AI fails, it says "AI generation
failed. Try again in a minute."

History posts are marked as **setup content**. They are not pushed live to people already signed in; participants
see them on the persona's profile, in time order, with older ones under a full date; they appear in the
feed by their date too.

### To save a persona to the library

Select **Save to library** on a persona's row to keep a copy for future exercises. Pulse creates a new template
from the persona's name, handle, type, audience size, verified seal, bio, voice notes and backstory. The
library needs voice notes: if the persona has none, Pulse says "This persona has no voice notes yet. Add voice
notes before saving it to the library." Add them under **Edit**, then save again. If the
library already uses that handle, Pulse says "@handle is already used in this organization's library." Saving to
the library needs the same permission as editing the library (see below). Later changes to the persona do not
change the template, and the reverse.

### The persona library

**Settings > Personas > Open the persona library** (or **Persona Library** in the surface launcher) opens your
organization's reusable persona templates. Organization admins and planners can create, edit, clone, archive and
restore templates. Everyone else on staff can read the library but sees no buttons.

The table shows each template's name, @handle, type, verified seal (in words), audience size and the start of
its voice notes. Use **Filter templates** to search, and **Show archived** to include archived ones.

- **New template**: give it a display name, a handle (unique in your organization's library, not just one
  exercise), a type, an audience size and a **Bio**. **Voice notes are required**: describe how the account
  sounds (tone, vocabulary, habits, what it would never say). Controllers and the AI write in this voice.
  A **Backstory** is optional. An **Avatar** is optional too: **Choose from avatar library** (portraits for people,
  emblem-style marks for organizations, your template's type first) or **Upload image** (the image belongs to your
  organization and can be used by any template); **Remove avatar** clears it. Without an avatar, organizations
  show their monogram and people a silhouette. When you create a persona from a template, its avatar comes
  with it. Your organization's own licensed photo set can be added to the library without a code change; see
  [OPERATE.md](../OPERATE.md).
- **Edit**: change any field.
- **Clone**: makes a copy with `_copy` added to the handle (then `_copy2`, and so on). Use it as a starting point.
- **Archive** hides a template from **Start from a template**; personas already made from it are not affected.
  **Restore** brings it back.

If a handle is taken, Pulse says "@handle is already used in this organization's library." Capital letters do not
make a handle different, and archived templates still hold their handle.

### Casts

Below the templates, the persona library has a **Casts** section. Organization admins and planners can create,
edit, archive and restore casts; everyone else on staff can read the list but sees no buttons.

- **New cast**: give it a **Name** (up to 80 characters, unique in your organization, archived casts included)
  and an optional **Description**. Under **Add templates from the library**, select **Add** on each template you
  want, then use **Up** and **Down** to set the order (the order personas are created in) and **Remove** to take
  one out. A cast holds up to 200 templates, each at most once. If the name is taken Pulse says "A cast named
  '{name}' already exists in this organization."
- **Edit**: change the name, description, members or order. A template that has since been archived stays in the
  list, marked **Archived (skipped when seeding)**.
- **Archive** stops a cast being used to seed; the templates stay in the library and personas already seeded are
  not affected. **Restore** brings it back.

---

## Staff assignment

When an org admin creates an exercise, Pulse makes them a **planner** on it. That first planner adds
everyone else.

Staff must be in your organization before you can add them to an exercise. If someone is not in the
list, ask an org admin to invite them first (see [Inviting a new person](#inviting-a-new-person)).

| Role | What it gives the person on this exercise |
|---|---|
| **Planner** | **Exercise Settings**, including this **Staff** section, staging, and the roster. Also a content-only **Controller Console**, for editing the run sheet and personas. |
| **Controller** | The **Controller Console**: start and end the exercise, fire injects, post as personas, pause and freeze. |
| **Evaluator** | The live timeline in the **Evaluator Dashboard**, which is where evaluators land when they sign in. They can add notes there, visible to evaluators only. They can also open a read-only **Controller Console** and the **Exercise Report**. |

### Staff

Open **Exercise Settings** and choose **Staff** in the left-hand list. Only planners see it. The
table shows everyone who has a staff role on this exercise, with their email and role. The lead
controller is marked with a star and the word **Lead**.

- **Add staff.** Under **Add staff**, choose the **Person** from your organisation, choose the
  **Role** (**Planner**, **Controller** or **Evaluator**) and select **Add staff**. Only people who
  do not yet have a role on this exercise are listed. If the list is empty, everyone already has a
  role.
- **Change a role.** Use the role menu on the person's row and confirm. The person is signed out
  of this exercise so they pick up the new role when they sign back in.
- **Remove someone.** Select **Remove** on their row and confirm. They lose their role on this
  exercise and are signed out of it. They can be added again later.
- **Make a controller the lead.** Select **Make lead** on a controller's row and confirm. Only
  controllers can be the lead, and an exercise has one lead at a time: making a new lead replaces the
  previous one. **Changing the lead turns swamped mode off.**
- **Removing or changing the lead.** If you remove the lead controller or change their role, Pulse
  warns you first: the exercise is left with no lead, and swamped mode turns off. There is no
  separate button to clear the lead. To change it, make another controller the lead.
- **Your own row.** If you remove yourself, Pulse warns you first: you will lose your staff role on
  this exercise and be signed out of it. If you change your own role away from planner, you keep a
  staff role in the new role, but you lose planner access and are signed out straight away.

**Who can set the lead.** Only a planner on this exercise can use **Make lead**. An org admin cannot
set the lead from outside the exercise; they need a planner role on it, like anyone else.

**What the lead can do.** The lead controller's only extra right is to *raise* the AI engine
settings: turn **Swamped mode** on, raise autonomy, and restore the engine or the generation provider
after it has been turned down. Every controller can still lower them. The lead has no other extra
rights: any controller can start and end the exercise, fire injects, post as personas, and pause or
freeze the world. See [The AI engine](controller-guide.md#10-the-ai-engine).

**Last planner rule.** An exercise must keep at least one planner. Pulse refuses to remove the
only planner or change their role. Add or promote a second planner first.

After each change, Pulse confirms it in a short message under the description, such as "Sam Ortiz
is now an Evaluator."

If two people edit the staff at once you may see "The lead changed while you were working. Refresh
and try again." or "That person or role no longer exists here." The list refreshes itself; check
it and try again.

---

## Adding players to the roster

The **Participants** screen is where you manage everyone who can sign in to this exercise as a
player. Each person on it has three things:

- a **sign-in name**, which is what they type to sign in;
- a **persona**, which is the account they post as;
- a **personal link**, which signs them in when they tap it.

![The Participants screen's roster table, with each person's link state and actions.](img/roster.png)

The roster table shows **Name**, **Agency**, **Role**, **Sign-in name**, **Persona**, **Link**, **Last
sign-in**, **Live sessions** and **Access**. **Role** is a job title such as "EOC Liaison". It is not
a permission. Use **Filter participants** to search by name, agency or sign-in name.

### How personas are assigned

- **Most players get a citizen persona.** Leave the persona handle blank and Pulse creates one named
  after them, such as `@jane_smith`. The roster marks it **Auto citizen**.
- **A player can operate an organization persona.** Enter the handle of an organization persona that
  already exists in this exercise, such as `FulcoEM`. The roster marks it **Org**. Create the
  organization persona first, under **Exercise Settings > Personas** (see [Personas](#personas)), then
  assign the player to it.

**To change someone's persona later,** select **Change persona** on their row, choose an organization or
the player's own citizen persona, and select **Change persona** again. It works before and during the
exercise.

- Posts already made stay under the earlier persona. The next post carries the new one.
- The player stays signed in. Ask them to reload the page, so their own screen shows the new persona.
- Several players can share an organization persona.
- If the AI was posting as that organization, it stops.

A persona handle is public and a sign-in name is private, so the two are never the same. For example,
Madonna signs in as `madonna` and posts as `@madonna_2`.

### To let people add themselves with one group link

For a demo or an open session you may not know who is coming. If your server has it switched on, the
**Group link** panel at the top of **Participants** gives you one link for everyone. Each guest opens
it, types a name and is in, with a citizen persona.

1. Select **Create group link**, then **Copy link**, and paste it in the meeting chat. **Show QR code**
   gives you one to share on screen.
2. Watch **12 of 60 joined** go up. To let in more people, change **Limit** (up to 200) and select
   **Save limit**.
3. When everyone is in, select **Close link**. Nobody new can join; people already in are not affected.
   **Reopen link** lets latecomers in.

- The link works only while the exercise is staged, live or paused. The panel shows when it expires.
- If the link gets out, select **Replace link** and share the new one. The old one stops working.
- To try it yourself, use a private window. In the same browser it signs you out of the staff pages.
- Guests are on the roster, marked **Joined by group link**. You can **Disable** one, but while the link
  is open that person could join again under another name, so close or replace it too.
- **A guest who changes device, or comes back the next day, cannot reuse their name.** Select **Issue
  link** on their row and send them that personal link. This signs them out where they are now, so they
  use the new link on every device.

No **Group link** panel? It is switched off on your server.

### To add one person

1. Open **Participants**.
2. Select **Add participant**.
3. Enter the person's **Name**. This is the only required field.
4. Optionally fill in **Agency**, **Role**, **Email**, **Persona handle** and **Sign-in name**:
   - Leave **Sign-in name** blank and Pulse makes one from the name, so Jane Smith becomes `jsmith`.
   - **Email** is for staff only. Players never see it. You need it if you want to email links.
5. Select **Add participant**.

Pulse confirms with "Added *name*. Their sign-in name is *sign-in name*."

### To add many people from a CSV file

1. Open **Participants** and select **Import CSV**.
2. Select **Download template** to get a CSV with the right columns:
   `name,agency,role,email,personaHandle,signInName`. Only `name` is required.
3. Fill in one person per line and save the file as plain CSV, up to 1 MB. A line break inside a cell
   is not supported.
4. Choose the file and select **Validate**. Pulse shows, row by row, what an import would do, and
   changes nothing. Each row reads **Would create**, **Would update**, **Unchanged** or **Failed**,
   with a message.
5. Fix any **Failed** rows in your file and validate again.
6. Select **Import**.

**Uploading again is safe.** Pulse matches each row to people already on the roster, first by sign-in
name, then by email, then by name plus agency. A match updates that person and never creates a
duplicate. A blank cell never erases what is already stored. To correct someone's details or change
the organization personas of many people, fix their rows and import the file again. Open **How the file is read**
on the import panel for the full matching rules.

### Importing participant accounts (older method)

**Exercise Settings > Import participant accounts** is an older way to create named accounts that
sign in with a handle and a password. Its CSV needs the columns `username`, `displayName`, `role`
(`participant` or `pio`) and an optional `password`. To import, select **Choose CSV file** and then
**Import accounts**.

**Use the Participants screen for new exercises.** It gives each person a personal link, a card and
today's word, which are much easier for players.

---

## Getting players signed in

Players can sign in four ways:

| Way | How it works | Best for |
|---|---|---|
| **Personal link or QR code** | The player taps their own link or scans the QR code on their card, and is signed in. Nothing to type. | Everyone. This is the main way. |
| **Group link** | One link for everyone, shared in the meeting chat or as a QR code. Each guest types a name and joins with a citizen persona. See [To let people add themselves with one group link](#to-let-people-add-themselves-with-one-group-link). | Demos and open sessions where you do not know in advance who is coming. Not for players who need an organization persona. |
| **Today's word** | On the sign-in page, the player types their **Sign-in name** and **Today's word**. | Anyone who lost their card or link, or is on a new device. |
| **View-only code** | A shared code for observers. They can read the feed but cannot post. | Observers and visitors. |

Once signed in, a player **stays signed in for the rest of the exercise day**, even if they close the
tab or lock their phone. Their sign-in ends at midnight in the exercise time zone, or when staff revoke
their link or disable them. After EndEx they can still sign in and read, but nothing new can be posted.

Give every player the [Participant guide](participant-guide.md) with their card or email.

### Choosing the sign-in methods

Personal links, today's word and passwords are all on for a new exercise. To allow only some of them:

1. Open **Exercise Settings > Sign-in methods**.
2. Tick or clear **Personal link**, **Today's word** and **Password**.
3. Select **Save sign-in methods**.

The participant sign-in page then leaves out the methods that are off, and Pulse refuses them as if the
link, word or password were wrong. Anyone already signed in stays signed in.

- With **Personal link** off, links and cards you already gave out stop working until you turn it on again.
  **Print cards**, **Email links** and **Reissue link** are refused meanwhile. **Revoke link** still works.
- With **Password** off, **Forgot password** sends no email, and Pulse refuses to make a reset link or
  a temporary password. A reset link that is already out does not work until you turn it on again.
- With only **Today's word** on, set a word for the day (see [Setting today's word](#setting-todays-word)).
  **Readiness** warns you until one is set.
- The **Participants** page says which methods are off.
- An exercise with participants must keep at least one method on.
- The group link and the view-only code are separate and do not change here.

### Printing sign-in cards

Each card shows the exercise name, "Training exercise", the person's name and agency, a QR code, their
sign-in name, a blank line to write today's word on, and the web address of the sign-in page.

![A sheet of printable sign-in cards, eight to a page, each with a QR code and sign-in name.](img/join-cards.png)

1. Open **Participants**.
2. To print cards for some people, tick them in the table. To print everyone's, tick no one.
3. Select **Print cards (N)** or **Print all cards**.
4. Check the preview. People who have no active personal link are left out, and Pulse lists who was
   skipped and why. Fix them in the roster, then print again.
5. Select **Print**. Cards print on US Letter paper, portrait, eight to a page, with dashed lines to
   cut along.
6. When printing is done, select **Close the sheet** so that the links and QR codes do not stay on the
   screen.

**Treat cards like keys.** A card signs in whoever scans it. If a card is lost, reissue that person's
link (see [Managing personal links](#managing-personal-links-and-access)). The old card then stops
working.

### Emailing personal links

**Email links** only appears if email is set up for your Pulse server. Pulse emails a link only to
people who have an email address and an active link.

1. Open **Participants**.
2. Tick the people to email, or tick no one to email everyone who can be emailed.
3. Select **Email links (N)** or **Email all links**.
4. Read the confirmation and select **Send emails**. Pulse sends one email at a time, so this can take
   a minute or two. You can send to up to 100 people at once.
5. Read the result: **Sent**, **Skipped** and **Failed**, with reasons. If some failed because the
   server was busy, use the offer to send again to the people who were not sent.

**An emailed link cannot be recalled.** To cancel one, reissue the person's link.

### Copying one person's link

In the person's row, select **Copy link**. Pulse puts the link on your clipboard so that you can paste
it into a message. The link is never shown on screen.

### Setting today's word

Today's word is a single word for the whole exercise, for one day. Players combine it with their own
sign-in name. The **Today's word** panel is at the top of the **Participants** screen.

![The Today's word panel, showing that today's word is set and the controls to rotate it.](img/day-word.png)

1. Open **Participants**. The panel shows **Today's word is set** or **No word is set for today**.
   If no word is set, players can only sign in with their personal link.
2. Under **Set the word**, choose the day in **Word for**. You can choose today or up to 14 days
   ahead, in the exercise time zone.
3. Do one of the following:
   - select **Generate a word**, or
   - type a word in **Or type your own word** and select **Set my own word**.

   A word needs 6 to 64 letters and digits. Capitals, accents, spaces and punctuation are ignored
   when players sign in.
4. **Write the word down now.** Pulse shows it once only ("This is the only time Pulse shows this
   word"). Use **Copy**, or **Show large** to display it to a room. Then select **Done**.

Days with a word already set appear under **Upcoming**.

**To change the word** (for example, if it leaked), choose the day and select **Rotate word**, or type
a new one and select **Rotate to my own word**. New sign-ins need the new word at once. People who are
already signed in stay signed in.

**To stop word sign-in for today**, select **Turn off word sign-in for today**. Personal links still
work and people already signed in stay signed in. To remove a word for a future day, select **Clear**
next to it under **Upcoming**.

### View-only code

The **View-only code** is a shared code for observers who only need to read the feed. It is set up
when the exercise is provisioned.

> **Not yet available:** viewing or changing the view-only code from a screen. Ask Dynamis support.

---

## Managing personal links and access

Each row's **Link** column shows the state of that person's personal link:

| Link state | Meaning |
|---|---|
| **Active** | The link works. |
| **Needs reissue** | The link still works, but Pulse can no longer reprint it. Reissue it to print a new card. |
| **Revoked** | The link no longer works. |
| **None** | The person has no link yet. |

The **Access** column shows **Enabled** or **Disabled**.

Use the buttons in each row. Pulse asks you to confirm any action that signs someone out.

| Button | What it does |
|---|---|
| **Copy link** | Copies the person's link to your clipboard. |
| **Issue link** | Creates a link for someone who has none. Any session they have open ends. |
| **Reissue link** | Signs the person out everywhere and replaces their link. The old link and card stop working. Print or send the new one. |
| **Revoke link** | Signs the person out everywhere and stops their link working. They can still sign in with today's word unless you also disable them. |
| **Disable** | Signs the person out everywhere. Their link, today's word and password all stop working until you select **Enable**. |
| **Enable** | Lets a disabled person sign in again. |
| **Password reset link** | Creates a one-time link for the person to choose a new password (password sign-in). Pulse shows it once with a **Copy link** button. Give it to them directly. Not offered for a disabled person. |
| **Temporary password** | Only for a person **with no email on file**. Creates a one-time password you give them directly (for example on their card). Pulse shows it once, with a **Copy password** button and when it expires. It works for **one sign-in only**: the person signs in with it, is asked to choose a new password, then signs in again. |

If **Password reset link** says "Reset links aren't available right now", this site's address is not set up:
contact Dynamis support. If **Temporary password** says the person has an email on file, use **Reset
link** instead.

> **If you see "There are no personal links for this exercise yet"**, the exercise has no web address
> that players can open. You can still add people, but there are no links to copy or print. Contact
> Dynamis support.

---

## Importing a Cadence MSEL (run sheet)

You can load the social-media injects from a Cadence MSEL export straight into the Pulse run sheet.
Pulse reads the file as Cadence exports it, keeps only the social-media rows, and turns each one into
a single post on the run sheet.

**Who can do this:** planners and controllers. Evaluators cannot import.

![The Import from Excel dialog, showing a preview of what the import would create.](img/msel-import.png)

### Before you import

- **Make sure the personas exist first.** Create any that are missing under
  **Exercise Settings > Personas** (see [Personas](#personas)). Pulse matches each row's
  **From / Source** to a persona in this exercise, by handle (a leading `@` is ignored) or by exact
  display name. A row whose persona is not found fails.
- **Check the Delivery Method.** Only rows whose **Delivery Method** is "Social Media", "Social",
  "Pulse", or contains "social" are imported. All other rows are skipped and reported as skipped.
- **Keep posts short.** The **Description** becomes the post text, up to 280 characters.

Pulse uses these Cadence columns:

| Column | Required | Used for |
|---|---|---|
| **Inject #** | Yes | Matching the row on later imports. Also the title if there is no **Title**. |
| **Delivery Method** | Yes | Choosing which rows to import |
| **From / Source** | Yes | The persona that posts it |
| **Description** | Yes | The post text |
| **Title** | No | The run-sheet item's title |
| **Scenario Day**, **Scenario Time**, **Scheduled Time** | No | The planned scenario time |
| **Notes** | No | Controller notes |
| **Responsible Controller** | No | Who the item is assigned to. If no match is found, the item is left unassigned with a warning. |
| **Reserve** | No | "Yes" makes it a back-pocket inject: it goes to **Reserve** instead of the timeline |

Pulse also reads some optional columns of its own that you can add to the file:

- **Pulse Media**: file names from the exercise's media library, comma-separated. Up to 4 images or
  1 video.
- **Pulse Media Alt**: alt text for each media file, separated by `|`, in the same order.
- **Pulse Likes**, **Pulse Reposts**, **Pulse Replies**: starting engagement counts for the post.

**About the Reserve column.** "Yes", "Y", "True", "1", "X" and "Reserve" all mean yes. A blank cell, "No", "N",
"False" or "0" means the item belongs on the timeline. Anything else fails the row, so a typing mistake is not
missed. A Reserve row gets no planned time, and it does not affect the start time worked out from the other rows. If
the file has no **Reserve** column, importing it again leaves each item where it is. See
[Back-pocket injects](controller-guide.md#to-keep-back-pocket-injects-in-reserve).

Pulse ignores any other columns. Files can be `.xlsx` or `.csv`, up to 2 MB and 2,000 rows. In a
workbook, Pulse reads the sheet named `MSEL`, or the first sheet if there is none with that name.

If the header row is missing any of the four required columns, Pulse refuses the whole file and names
the missing columns. Each **Inject #** must appear once in the file: a second row with the same
**Inject #** fails as a duplicate.

### To import

1. Open the **Controller Console**.
2. On the run sheet, select **Import from Excel**.
3. Select **Choose file** and pick your MSEL export.
4. Select **Preview**. Pulse shows how many rows would be created, updated, unchanged, skipped and
   failed, with failed rows listed first. Nothing has been written yet.
5. If rows failed, fix the file (usually a missing persona) and preview again.
6. Select **Import N items**, then **Done**.

The new items appear on the run sheet within a few seconds, in order of their planned scenario time.

**Imported items do not fire by themselves.** The planned scenario time only sets an item's place on
the run sheet. Nothing fires automatically when that time comes: a controller fires each item by
hand. See [The run sheet](controller-guide.md#5-the-run-sheet).

**Importing the same file again is safe.** Pulse matches each row to the item it created before by
its **Inject #**. Rows that have not changed are reported as unchanged. A changed row updates its
item if the item has not fired yet. An item that has already fired is left alone.

---

## Channel content

As the planner, you set up what players will find on each channel before the exercise is staged. From
then on, controllers take over: you can still open every page and read every item, but only they can
change or publish anything. Controllers can also do all of this during setup.

- **Outlets, news and weather:** open **Channel content** from the screen menu. Write an article, a weather
  product or a forecast, check it with **Preview as participant**, then publish it, schedule it or add it to
  the inject queue. If the channel has no outlet yet, the editor offers **Add the standard outlet**.
- **Weather zones:** open **Weather Zones** first. A watch, warning or advisory needs at least one zone.
- **Weather timeline:** open **Weather timeline** to see what plays out in each zone, and when.
- **Top Stories:** pin and order the stories the portal leads with.

What you publish during setup is what players find when you stage the exercise. Drafts and scheduled
items are kept when you stage, so a controller can finish or change them. The steps for writing weather are in the
[Controller guide](controller-guide.md#weather-authoring).

---

## Portal setup

**Portal Setup** is in the screen menu in the top-left corner. It sets the news portal's masthead,
modules and resources. Planners and controllers can open it and change those at any time.

### Starter stories

Starter stories fill the news pages with ordinary local news, so that the world is not only about the
incident and quiet stretches do not look empty.

1. Open **Portal Setup** and go to **Starter stories**.
2. Select **Add starter stories**. The line under the button says how many stories were added.

It adds 14 everyday local-news stories:

- 4 are published straight away.
- 10 are scheduled, one for each scenario hour.
- All are tagged **background**, so staff can tell them apart from your own stories. Participants see
  ordinary news.

Participants see these stories only if the exercise has **News** turned on: on the news pages, and,
if **Portal** is on too, in the portal's Top Stories. You can add them while News is off.

**Add them as your last step before staging,** or ask a controller to add them shortly before StartEx. The 10 scheduled stories fall due one to ten scenario hours after
you add them, but they are published only while the exercise is live. Any scheduled story whose time
passes before StartEx goes out at once at StartEx, instead of one an hour. In an exercise shorter than
about 10 hours of scenario time, the later stories never appear.

- **Pressing the button again is safe.** It adds nothing twice and never overwrites your edits.
- **Removed or retracted stories are not restored** by pressing it again.
- **The exercise needs a news outlet.** Without one, Pulse shows a message saying so and adds nothing.
  Open **Channel content** from the screen menu, select **New article**, and then
  select **Add the standard news outlet**. Then add the starter stories again.

You can add starter stories until the exercise is staged. After that, a controller can. Evaluators cannot.

---

## Checking readiness before you stage

Open **Readiness** (the first section in the list on the left) to see how close the exercise is to
being ready to stage. The top line reads **Ready to stage** or, for example, **2 blocking items
open**. Once the exercise is staged, running or over, the line says that instead. Below it are two lists. Each row has an icon and a status in words, so you never have to rely
on colour.

- **Blocking** items must be done before the exercise can be staged. For example: at least one
  controller is enrolled, participants can get in (an account or the view-only code), every
  participant account has a persona, at least one sign-in method is on, the time zone and start time are set, and the compliance
  chrome and watermark are valid, and the participant-facing name is set. Staging is refused while any blocking
  item needs attention (see [Staging the exercise](#staging-the-exercise)).
- **Warnings** are worth a look but never stop you. For example: the run sheet is empty, there is no
  opening feed, some personas in the cast have no avatar, no evaluator is enrolled, or
  no lead controller is set. Without a lead controller, swamped mode and autonomy raises are
  unavailable.

Each row shows one of three states:

| Status | Meaning |
|---|---|
| **Done** | This item is in place. |
| **Needs attention** | This item is not in place yet. The link in the row opens the screen that fixes it, with the right field ready to fill in. |
| **Nothing to check yet** | There is nothing for this item to look at yet, for example no participants who could be missing a persona. It does not block. |

The list updates after you save settings, compliance chrome, practice mode or an account import. It
also refreshes when you return to the browser tab. Select **Refresh** to check again at any time.

### Staging the exercise

Directly under the checklist, while the exercise is still being built, you will find **Stage exercise**.

- **While any blocking item needs attention** the button is dimmed and a line beside it says how many are
  still open (for example, "Staging is unavailable: 2 blocking items are still open."). You can still tab
  to the button, but pressing it does nothing. Fix the items, and the button comes alive.
- **When everything blocking is done**, select **Stage exercise**. A confirmation opens: **Stage *exercise
  name*?** It tells you that participants will be able to sign in and see the ambient world, and that the
  clock does not start until a controller starts the exercise. It also shows the readiness summary.
  Select **Stage** to confirm, or **Cancel** (or press <kbd>Esc</kbd>) to leave things as they are. You do not
  need to type anything.
- If someone else changed the exercise while the confirmation was open and a blocking item needs attention
  again, Pulse refuses and lists those items in the confirmation. Fix them and try again.
- After staging, the page reads "Exercise staged." and the button is replaced by "This exercise is staged. A
  controller starts it from the console." Only a controller can start the exercise.

- **To go back to Build**, select **Unstage** and confirm. Participants lose access until you stage the exercise
  again. Nothing is deleted: anything posted while the exercise was staged stays. Only a planner can unstage, and
  only before a controller starts the exercise.

> **Note:** Once staged,
> participants can sign in and see the ambient world, and planners can no longer post as personas
> or change channel content (controllers still can), so finish your setup first. Staging does not lock your content: you can still
> edit the run sheet and personas afterwards.
>
> **Known gap:** the confirmation's line about the clock is not always accurate. A controller's **Start
> exercise** runs the scenario clock, but so does setting up the AI engine, which Dynamis operations do. If the
> engine is set up first, the clock is already running while the exercise is staged, and Start leaves it as it
> is. See
> [Starting the exercise](controller-guide.md#starting-the-exercise-startex).

---

## Pre-exercise checklist

Work through this list the day before the exercise and again on the morning.

**Exercise setup**

- [ ] **Exercise Settings > Identity & schedule**: the participant-facing name is set and safe for
  players to read, and the world name and time zone are right.
- [ ] **Theming & outlets**: the brand name and colours look right to players.
- [ ] **Compliance chrome**: the banners or the watermark (or both) are on, with the right wording.
- [ ] **Practice / sandbox** matches the event: on for a rehearsal, off for the real exercise.
- [ ] Organization personas exist, and the lookalike accounts you planned are in place.
- [ ] **Channel content**: the outlets, weather zones, and the news and weather players should find are in
  place. You cannot change them once the exercise is staged, unless you unstage it.
- [ ] The run sheet is loaded (from the MSEL or authored in the console), with no failed import rows.

**Players**

- [ ] Everyone is on the **Participants** roster, with no **Failed** import rows.
- [ ] Every player shows a **Link** of **Active**. Reissue any that show **Needs reissue**.
- [ ] Cards are printed (and cut), or links have been emailed. Check the email result for anyone
      skipped.
- [ ] **Today's word** is set for each exercise day, and written down somewhere safe.
- [ ] Players have the [Participant guide](participant-guide.md) and know who to ask for help.
- [ ] A week ahead, ask everyone to open `/check` on your Pulse address, on the device and network they will use
      ([Network requirements](network-requirements.md)).
- [ ] Test one card or link yourself in a **separate browser or private window**, not your staff
      browser.

**Readiness on the day**

- [ ] The exercise is **Staged**, so that players can sign in before StartEx. (A planner stages it
      under **Exercise Settings > Readiness**. See [Staging the exercise](#staging-the-exercise).)
- [ ] Every controller and evaluator has been added under **Exercise Settings > Staff**, and one
      controller is the **Lead**.
- [ ] If your exercise uses News, [starter stories](#starter-stories) are added shortly before StartEx.
- [ ] Use **Preview as participant** in the staff header to see Social and, where available, the Portal as
      players will see them. From **Portal Setup** and **Top Stories** it opens on the Portal. It shows saved
      settings only, and links stay inside the preview (see the
      [Controller guide](controller-guide.md#preview-as-participant)).
- [ ] Controllers can sign in to the **Controller Console** and see the run sheet.
- [ ] Controllers have agreed the pause plan: who freezes the world, and whether the holding page is
      in fiction or out of fiction. See the [Controller guide](controller-guide.md).
- [ ] You know who to contact for help ([Troubleshooting](troubleshooting.md#who-to-contact)).

---

## After the exercise

1. **End the exercise.** A controller selects **End exercise** in the Controller Console. The exercise
   moves to **Completed**. If it was ended by mistake, a controller can
   [reopen it](controller-guide.md#reopening-an-ended-exercise) until it is archived. Players' open pages switch by themselves to a read-only view with a
   banner saying the exercise has ended; they can still sign in and read, but nothing new can be
   posted. EndEx does not stop injects or the AI engine, so the controller stops the engine and stops
   firing first. See [Ending the exercise](controller-guide.md#ending-the-exercise-endex).
2. **Print the exercise report.** In the Controller Console, select **Exercise report**. The report
   opens in the same tab and shows the scenario window, an at-a-glance summary, activity charts, how
   players responded to injects, any lookalike-account activity, and the full post record. All times
   in it are scenario time. Tick **Include background noise** if you want white-noise posts included.
   Then select **Print / Save as PDF**. Controllers, evaluators and planners can
   all open the report.
3. **Export the posts.** In the Controller Console, select **Export posts** to download a spreadsheet
   of every post for your after-action review. Planners can do this too. A report or an export covers up
   to 50,000 posts. For a larger exercise, open the report and choose a time window, for example one day at
   a time. See [A very large exercise](controller-guide.md#a-very-large-exercise).
4. **Archive the exercise.** On **Exercise Management**, select **Archive** for the completed
   exercise. *(Rolling out. See [Archiving an exercise](#archiving-an-exercise).)*
5. **To run it again,** duplicate it, which keeps this run, or reset it, which removes it. See
   [Duplicating an exercise](#duplicating-an-exercise) and [Resetting an exercise](#resetting-an-exercise).

The post export and the report do not yet leave out practice exercises. If this was a rehearsal, label
and file its downloads separately. See [Practice mode](#practice-mode).
