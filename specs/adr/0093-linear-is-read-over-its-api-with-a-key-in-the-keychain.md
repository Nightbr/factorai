# ADR-0093 — Linear is read over its own API, with a key factorai keeps in the system keychain

**Date.** 2026-12-21
**Status.** Accepted. Arises from issue #93 (a session shows the Linear issues
linked to it). Spec: [`05-features.md` § F34](../05-features.md) and § F11,
Integrations.

Related:
[ADR-0082 — forges are read through their own CLI](0082-forges-are-read-through-their-own-cli.md) ·
[ADR-0013 — preferences storage split](0013-preferences-storage-split.md) ·
[ADR-0024 — a dev build runs under its own identifier](0024-a-dev-build-runs-under-its-own-identifier.md) ·
[ADR-0044 — Windows is WSL 2, not a second port](0044-windows-is-wsl2-not-a-second-port.md)

## Context

ADR-0082 let factorai show pull requests without holding a secret, because `gh`
and `glab` hold it. It also said what the other shape would need: a token in
the `settings` table "is defensible only with a keychain dependency, and we do
not have one".

Linear has no CLI of its own. Showing an issue's title and state, and searching
for one to link, both need an authenticated call to its API. So either factorai
holds a credential, or the feature is a list of links with no names on them.

A keychain is not everywhere we run. macOS always has one. A Linux desktop
usually does (GNOME Keyring, KWallet, both behind the Secret Service on D-Bus).
WSL 2, which is how factorai runs on Windows (ADR-0044), and a bare window
manager often have none.

## Decision

**factorai calls Linear's GraphQL API itself, from Rust, with a personal API key
the human pastes once. The key lives in the system keychain, or in a private
file on a Linux system that has no keychain, and then the app says so.**

1. **The calls are Rust's.** The renderer hands the key over once, to connect.
   No command returns it, it is in no event and no log line, and SQLite records
   *where* it is and never *what* it is.
2. **The keychain first**: the login keychain on macOS through
   `security-framework`, the Secret Service on Linux through `secret-service`.
   One item per workspace, under the bundle identifier, so a dev build and the
   release beside it do not overwrite each other's (ADR-0024).
3. **Only an absent keychain falls back** (no session bus, nothing on it that is
   the Secret Service, or one with no default keyring to put an item in), to a file in the app's data
   directory: mode `0600` in a `0700` directory, written to a temp file and
   renamed. The settings card then says the key is unencrypted and how to move
   it. A keychain that is there and refuses, because it is locked, its prompt was
   dismissed, or it timed out or failed, is an error the card shows: writing the key in the clear right
   after someone declined to unlock would be a downgrade nobody asked for.
   macOS has no fallback.
4. **Nothing at launch.** The keychain is opened when something asks Linear, so
   starting factorai never makes the system ask for a password.
5. **A failure is a state**, as in ADR-0082: refused, unreachable and "the
   keychain did not give the key" come back as values the UI explains.
6. **Read-only.** Changing an issue is a write over the network and needs its
   own decision, as creating a pull request does.

### Why not the `keyring` crate

It is the usual answer, and its simple API opens the store once per process and
keeps the failure. Someone who reads "install a keyring" and does it would have
to restart factorai for it to be found. Its errors also arrive boxed, and rule 3
turns on telling "nothing is there" from "it said no". `secret-service`, which
`keyring` uses underneath, gives both, and on macOS `security-framework` is
already in the tree through rustls.

### Why not OAuth first

It is the better door and it comes next (#176). It needs a registered
application, a redirect and a refresh cycle, and its tokens land in the same
place under the same rules. The key is what lets the rest of #93 be built.

## Consequences

- factorai now holds a secret. Whoever can read the user's unlocked keychain, or
  their files on a system without one, can read it. That includes the agents
  factorai runs, which run as the user. A key with only Linear's Read permission
  bounds what that is worth, and the card asks for no more than that.
- `reqwest` and `rustls` become direct dependencies. They were in the binary for
  the updater, and the versions and the TLS provider are the updater's.
- Linear is the second host the app talks to by itself, after GitHub for
  updates. It is asked nothing until a workspace is connected.
- Linear's docs advise webhooks over polling, and a desktop app with no server
  cannot receive one. What the panel shows is polled while it is visible.
- The next credential, a refresh token or another tracker's key, goes through
  the same store.
