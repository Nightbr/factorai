# ADR-0126 — The file tree changes the files it shows

Extends [ADR-0039](0039-factorai-writes-project-files-never-an-agents-store.md),
which names `write_file` as the one command that writes into a project.

## Context

An agent creates files, and some get a name or a place the human would not have
chosen. The tree could open and reveal them. To rename or remove one meant the
terminal or the file manager.

ADR-0039 allowed one write: the contents of a file, when a human presses Save.
Its reasons were that each write is one that a human asked for, and that one
command is one place to look. Rename, delete, create and copy change what the
folder holds and not what a file says, so none of them fits `write_file`.

They also lose more. A bad save is an undo away. A rename over another file, or
a delete, is not.

## Decision

The file tree can rename, delete, create and copy the files and folders of a
project. The boundary of ADR-0039 stays for all four:

- **A human asked, by name.** Each is a menu row or a key on a row that has
  focus. None happens on a timer or inside another command. In a rename, a
  name that was typed is also taken by leaving its field, as everywhere in the app
  that a name is edited in place. For something new, leaving the field gives up:
  half a name is a file nobody asked for. Another window coming forward is not
  leaving it.
- **Project files, never an agent's store.** ADR-0004 and ADR-0027 are unchanged.
- **Not for agents.** None is offered over the MCP tool server (ADR-0029). An
  agent has its own tools, with the approvals its user has set on them.

Three rules are new:

- **Nothing overwrites.** A name that is taken is refused, or for a copy, another
  name is chosen. The check is the kernel's, in the same call as the change
  (`RENAME_NOREPLACE`, `RENAME_EXCL`, `O_EXCL`). An agent writes in the same
  folders, and a check made before the call leaves a gap for its file to be lost
  in. On a filesystem without the flag, such as some network shares, that gap is
  all there is.
- **A delete goes to the system's trash, and always asks first.** ADR-0027 chose
  the trash for a transcript, and the reasons are the same. When the trash
  refuses, the delete fails: there is no permanent delete to fall back on.
  Windows has one of its own. For a file its recycle bin cannot take, too big or
  on a network share, it asks the person itself, and only a yes there deletes for
  good.
- **A folder in use warns and does not refuse.** A running session or a linked
  worktree inside a folder breaks when the folder moves. The app names them and
  lets the human go on, who may know that the session is done with it.

The commands live in `services/file_ops.rs`, beside `services/files.rs`, which
reads files and writes their contents.

They are filesystem calls and not `git mv` or `git rm`. Git sees the change as it
sees one from the terminal, and ADR-0009 stays whole.

Two other ways were set aside. Asking the agent to do it spends a turn on a
rename, and needs an agent that is alive. Sending the human to the file manager
is what the tree did, and it leaves the open tab on a path with nothing at it.

## Consequences

The app can now lose a file's name or place, and not only its contents. The
trash and the refusals above are what stands between a slip and a loss.

What follows a file has to follow it here too: its tab, its unsaved edits, the
selection and the folders open under it. A new thing keyed by path has to be
added to that list, or a rename leaves it behind.

`write_file` is no longer the whole answer to "what can this app write into a
project". The answer is two files: `services/files.rs` and `services/file_ops.rs`.
