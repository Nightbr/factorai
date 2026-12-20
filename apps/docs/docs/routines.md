---
id: routines
title: Routines
---

import Shot from '@site/src/components/Shot';


# Routines

A routine is a saved prompt on a schedule, per project. When due, factorai starts a session in the
project with the prompt as its first message.

<Shot
  src={require('../../../assets/images/guide/routines-list@2x.png').default}
  alt="The billing-api project's Routines tab: Nightly triage (every day at 2:00), Weekly dependency bump (every Monday at 9:30) and a disabled, agent-created invoice reconciliation, each with Run now, edit, delete and an enable switch"
/>

## Creating one

<Shot
  src={require('../../../assets/images/guide/routines-editor@2x.gif').default}
  alt="The New routine dialog: the Schedule preset changes from Daily at to Weekly on, then Friday is picked, and the Next line below updates to the next three Fridays at 7:30"
/>

Open a project's **Routines** tab and press **New routine**, or choose **New routine** from the
project's right-click menu, or press it on the [Routines page](#the-routines-page). Fields:
**Name**, **Schedule**, **Prompt**, **Enabled**, **Run if missed**, **Open in a tab**.

- **Schedule**: **Every hour** (a minute past), **Daily at**, **Weekly on**, **Monthly on day**,
  or **Custom…** (five-field cron, local time). The next few runs are previewed below it. Times
  follow **Settings → Appearance → 24-hour clock**.
- Each row has **Run now**, edit, delete and the enable switch. None of them kills a running
  session.

## What a fire does

- Starts an ordinary session, marked with the routine's icon, without opening a tab (blue dot).
- Skipped if the previous run is still going.
- Sends no notification. The session stopping to wait for you, or ending by itself, does: see
  [Notifications](notifications).

### Opening the session in a tab

Switch **Open in a tab** on for a routine you want to watch, such as a morning triage you want
waiting in the tab strip. Each run's session is then added to its project's tabs, unselected: it
never takes the window from what you are doing.

- The app-wide default is **Settings → Routines → Open routine sessions in a tab** (off).
- A routine follows that default until you flip its own switch; **Use app default** puts it back.

**Run now** fires immediately under the same rules. If it declines, the row says *Did not run —*
and why.

The limit is **Settings → Routines → Routine sessions at once** (default 2). Runs past it queue.

## The Routines page

<Shot
  src={require('../../../assets/images/guide/routines-runs@2x.png').default}
  alt="The Routines page on its Runs tab: three runs in billing-api, two by Nightly triage and one by Weekly dependency bump, each with its session title and when it ran, filtered by All projects and All routines"
/>

**Routines** at the top of the sidebar, above **PROJECTS**, opens the page for every project at
once.

- **Routines** tab: one section per project with routines, the same list as the project's tab.
  **New routine** asks for the **Project**, starting on the one you came from.
- **Runs** tab: every session a routine started, live runs first, then newest. Filter by project
  and routine. Click a run to open its session.
- A run whose routine was deleted stays, marked *Deleted routine*.

## When factorai is closed

Routines run only while factorai is open. Missed runs start once at the next launch, if within the
catch-up window.

- App-wide window: **Settings → Routines → Run missed routines for up to** (default six hours).
- Per routine: **Run if missed … hours late**. Switch **Run if missed** off to never run late.

## From an agent

Agents can list, create, change and switch routines off or on over MCP, but not delete them. Their
changes are marked on the row.
