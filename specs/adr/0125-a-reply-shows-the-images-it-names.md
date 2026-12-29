# ADR-0125 — A reply shows the images it names

Amends F3's rule that Chat never inspects a linked file on render (ADR-0102).

## Context

Asked for a picture, an agent writes one to its scratch folder and answers with
the path. In Chat that path was all the human saw. The folder is temporary and
long to type, and is outside the checkout, so nothing in the app opened it.

The rule had two reasons. A web image tells its server that it was read. A
transcript is also text that others can influence, through a page or an issue
the agent read, so it should not decide what the app opens.

A local image shown in the window tells nobody anything. Looking for one still
can: on macOS a look in Desktop or Downloads asks the human for access, and on
Windows a look at `\\server\share` signs in to that server.

## Decision

`read_chat` lists the images a reply names, of those that are there, and
`read_chat_image` reads one by its row and its place in the reply. The renderer
never sends a path, so the only files this can read are ones a reply in that
session's transcript names.

They must be in a folder the session already works in: its own and the checkouts
of its repository, the temporary folder, or its agent's profile. Compare the path
as text first, and ask the filesystem nothing about one that is outside. Then
resolve links and compare again. Only a regular file whose bytes are an image is
sent, up to 8 MiB.

The path stays in the text. Web images still show their alternative text.

Two other ways were set aside. A command that takes a path would let the
renderer read any image in those folders. Showing the image only after a click
keeps the old rule, and keeps the step this is here to remove.

## Consequences

Each read of a page looks at the files its replies name, and asks git for the
checkouts when there is one to look for.

A temporary folder is emptied, by a restart or by the system. The reply then
shows its path alone, as before. The transcript has no copy to fall back on.
A file that changed since shows as it is now, also under an older reply.

An image elsewhere, such as on the Desktop, stays a path. So does an SVG, which
has no signature to check.
