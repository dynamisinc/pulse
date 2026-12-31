# Pulse User Guide

**Applies to:** Pulse as of December 2026.

Pulse simulates the social-media environment that people work in during an emergency-management
exercise. Players see a realistic social network and, where the exercise turns them on, a news portal,
news sites and a weather service. The Press Room is not available yet. Exercise staff plan, run and
watch it from staff screens.

This guide explains how to use Pulse to plan an exercise, run it, and bring players into it. It is
written for exercise practitioners. You do not need a technical background to follow it.

## Who each guide is for

| Role | What you do in Pulse | Start with |
|---|---|---|
| **Planner / Exercise admin** | Set the exercise's name, schedule, look and markings, once an org admin has created it. Add the exercise's staff and players, and hand out sign-in links, cards and today's word. Stage the exercise when it is ready. Archive it afterwards. | [Getting started](getting-started.md), then the [Planner guide](planner-guide.md) |
| **Controller** | Run the exercise on the day. Start and end it, fire injects from the run sheet, post as personas, review AI-drafted posts, pause or freeze the world, and take down posts. Controllers can also manage the roster, sign-in links, today's word and the view-only code on **Participants**, and see the organization's exercises. They cannot create, rename or archive an exercise. | [Getting started](getting-started.md), then the [Controller guide](controller-guide.md) |
| **Evaluator** | Watch the exercise without changing it, and add notes. Evaluators land on a read-only view of the Controller Console, marked **View only**, and can open the exercise report. You can add notes on the live timeline in the **Evaluator Dashboard**; only evaluators see them. | [Getting started](getting-started.md), then the tour in the [Controller guide](controller-guide.md#console-tour) |
| **Participant (player)** | Use the exercise's social network as you would a real one: read, post, reply, like, repost and pin. Read its portal, news and weather pages where the exercise has them. | The one-page [Participant guide](participant-guide.md). Print it or email it to players. |

Everyone on the staff side should also keep the [Glossary](glossary.md) and
[Troubleshooting](troubleshooting.md) pages to hand.

## What is in this guide

| Page | What it covers |
|---|---|
| [Getting started](getting-started.md) | What Pulse is, the "two worlds" rule, roles, exercise states, scenario time, staff sign-in, and a high-level walkthrough of a first exercise. |
| [Planner guide](planner-guide.md) | Creating and managing exercises, exercise settings, practice mode, adding players, personal links, cards, today's word, importing an MSEL, the pre-exercise checklist, and closing out. |
| [Controller guide](controller-guide.md) | Running the exercise from the Controller Console. |
| [Participant guide](participant-guide.md) | A one-page handout for players. It is written to be used outside Pulse. |
| [Exercise ground rules](ground-rules.md) | Text to hand out: direct message visibility, what is recorded and how long records are kept. |
| [Network requirements](network-requirements.md) | A page for IT teams: the device check, and the addresses a network has to allow. |
| [Troubleshooting](troubleshooting.md) | Common problems on exercise day and how to fix them. |
| [Glossary](glossary.md) | Pulse terms in plain language. |

## How to read this guide

- **Steps are numbered.** Do them in order. Button and field names appear in **bold**, spelled
  exactly as they are on screen.
- **Screenshots** show what you should see. Your exercise's names, colours and people will differ.
- **"Not yet available"** marks something people often expect that Pulse does not do yet. We say so
  plainly so that you can plan around it.
- **"Rolling out"** marks a feature in the current update that may not be on your server yet. If you
  do not see it, it has not reached your server.
- **Times.** Players only ever see *scenario time*, which is the exercise's own clock. Staff screens
  show scenario time and real time side by side. See [Scenario time](getting-started.md#scenario-time).

### What Pulse does not do yet

So that you can plan around them:

- **No press room yet.** Social, Portal, News (with its outlets) and Weather are available, and
  each exercise chooses which to turn on. The Press Room is not available yet.
- **Direct messages are rolling out.** One-to-one, text only, and switched off on a server until
  it is turned on. Exercise staff can see them.
- **No mobile apps.** Players use Pulse in the web browser on their phone, tablet or computer. There
  is nothing to install.
- **A small evaluator workspace.** Evaluators use the read-only Controller Console, the exercise
  report and the **Evaluator Dashboard**, which shows the live timeline. They can add notes there,
  visible to evaluators only. A note cannot be edited or deleted.
- **No undo for exercise states.** A staged exercise cannot go back to Build, and an ended exercise
  cannot be reopened.
- **Emergency alerts need an item behind them.** Controllers put an alert on the players' alert bar by
  publishing a news article or a weather product with **Raise alert**. There is no button yet that raises
  an alert on its own.

## Getting help

For help with an exercise, contact your Dynamis support contact: **[support contact to be
confirmed]**.

Players never get help from inside Pulse. They ask exercise staff in the room, or use the contact
on the handout you give them. [Getting started](getting-started.md#the-two-worlds) explains why.

---

## Keeping this guide current (for the Pulse team)

The guide only stays useful if it keeps up with the product. This is the practice we intend to
follow:

- **Screenshots are regenerated, not hand-captured.** The images in `img/` come from the capture
  tool in `tools/guide-screenshots`. When a screen changes, re-run the tool rather than replacing
  images by hand. Keep the file names in this guide unchanged so that the links keep working.
- **Every story says whether it changes the guide.** The story template carries a "user-guide impact"
  line. Fill it in with "none", or with the page and section that need updating. The change to the
  guide ships with the story.
- **Use the words on the screen.** Check button and field labels against the running app, not
  against the design documents.
- **Update "Applies to" at the top of this page** whenever a release changes what the guide
  describes. When a "Rolling out" feature reaches every server, remove the marker.
