# ADR-0121 — A file the human chose may be outside the checkout

Extends ADR-0104, which allowed this for images only.

## Context

Chat refused a file from outside the checkout, such as a PDF in Downloads,
unless it was an image. The check came from F20, where it stops a connected
client from reading any file on the disk (ADR-0017). That is not what happens
here: the human names one file in the OS's own dialog, or drops it, and sees it
in the draft before sending. ADR-0104 already accepted that as consent for an
image. A message typed with the same path was never refused.

## Decision

Any file from the native picker, and any file or folder from a native drop, can
be attached.
The composer marks it `external` when it is outside the checkout, labels it
"Outside project", and sends its full path. The mark replaces `externalImage`
and stays with a queued message.

The backend still checks an `external` path: absolute, no `..`, not a symlink,
and there. Everything else keeps the checkout scope. That covers the tree, the
`@` lookup, the viewer, a link inside the checkout that leads out of it, and the
whole of the agent's bridge (F20). Lines selected in a file that is already
attached this way are the one addition, because the human chose that file.

## Consequences

factorai sends only the path, and the CLI decides how to read it. Claude Code
loads the file as it takes the message, without asking, as it does for the same
path typed in Terminal. So attaching and sending is the human's whole consent,
which is why the tree and the agent's bridge never set the mark.

The path is in the transcript, with the name of the home directory in it.
A renderer bug that set `external` would let a path out of scope into a message.
The human sees that message, and it carries no contents.
