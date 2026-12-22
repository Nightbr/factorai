---
id: linear
title: Linear
---

import Shot from '@site/src/components/Shot';

# Linear

[Linear](https://linear.app) is an issue tracker: once it is connected, its issues are in the
[Issues](./issues.md) tab of the panel. factorai reads them over Linear's own API, with a key you
give it.

## Configuration

1. Open **Settings › Integrations**. The **Linear** card is open until it is connected.
2. Press **Create a key**. It opens Linear's **Security & access** settings, where you create a
   personal API key. The **Read** permission is enough.
3. Paste the key in the card and press **Connect**. factorai checks it with Linear before it keeps
   it. This card applies at once and does not wait for **Save**.

<Shot
  src={require('../../../../assets/images/guide/linear-setup@2x.png').default}
  alt="Settings, Integrations: the Linear card open with the badge Not connected, the field for a personal API key, the Connect button and the Create a key link"
/>

The badge then says **Connected**, and the card names the workspace and who you are in it. factorai
checks the key with Linear again each time you open this section.

<Shot
  src={require('../../../../assets/images/guide/linear-connected@2x.png').default}
  alt="Settings, Integrations: under Connections, the Linear card connected to a workspace, and under On sessions the default issue tracker"
/>

| Badge | What it means | What to do |
|---|---|---|
| **Connected** | Linear accepts the key | Nothing |
| **Not connected** | There is no key | Paste one and press **Connect** |
| **Key refused** | The key was revoked, or may not read | Paste a new one |
| **Key unavailable** | Your keychain is locked or refused, or the key is gone from it | Unlock it and press **Check again**, or paste the key again |
| **Unreachable** | Linear did not answer, or is limiting requests | Check your connection, then **Check again** |

### Where the key is kept

| System | The key is in |
|---|---|
| macOS | the login keychain |
| Windows | Windows Credential Manager |
| Linux, and each WSL distribution | the system's keyring, such as GNOME Keyring or KWallet |

A Linux system without a keyring keeps the key unencrypted, in a file only your user can read, and
the card says so. To move it, install GNOME Keyring or KWallet with a default keyring, then
disconnect and connect again.

Windows and each WSL distribution have their own connection. Connect in each one where you use
Linear.

### Disconnecting

**Disconnect** deletes the key. The key still exists in Linear: revoke it there if you no longer
need it. One workspace is connected at a time, so to change workspace, disconnect and connect with a
key of the other one.

## Issue tracker

Once connected, Linear is the [issue tracker](./issues.md#choosing-a-tracker) of every project,
unless you choose another.

<Shot
  src={require('../../../../assets/images/guide/linear-issues@2x.png').default}
  alt="The Issues tab with the search field open: under Assigned to you, three open Linear issues, one of them already linked"
/>

- **The search field**, when empty, lists the open issues assigned to you. Typing searches the whole
  workspace. A key such as `BIL-142` or an issue's URL finds that issue.
- **Branches.** A key anywhere in the name links it: `ada/bil-142-double-invoices` and
  `ada-bil-142` both link `BIL-142`.
- **Prompts.** An issue's URL links it when it is of the connected workspace.
- **A card** shows the state in your team's own words, with the priority and assignee.

Linking, unlinking and **Add to prompt** are on [Issues](./issues.md#linking-an-issue).
