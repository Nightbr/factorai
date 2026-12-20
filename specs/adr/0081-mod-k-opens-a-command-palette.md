# ADR-0081 — `Mod+K` opens a command palette, and the sidebar search goes

**Date.** 2026-12-20
**Status.** Accepted. Supersedes the `Mod+K` / `Mod+F` resolution in
[ADR-0046](./0046-a-rebindable-keymap-and-a-menu-that-gives-up-cmd-w.md) § "The
two collisions, resolved". The rest of ADR-0046 stands. Arises from
[`05-features.md` § F32](../05-features.md) and issue #94.

## Context

ADR-0046 gave `Mod+K` to *Focus the sidebar search* "from anywhere", and gave
`Mod+F` the same job outside the viewer. That field searched transcripts: typing
debounced into `/search`. It ran nothing else. Getting to a session, a project
or a routine from the keyboard meant knowing a shortcut for it or walking the
tab strip and the sidebar.

Issue #94 asks for a command palette on `Mod+K`. Four things had to be decided:
what happens to the chord and to the sidebar field, whether the palette is one
surface for every "type to jump" feature to come (#20 files, #21 content, #22
symbols), where searching what was said goes, and what the palette is built on.

## Decision

### `Mod+K` opens the palette, and the sidebar field becomes its trigger

The *Focus the sidebar search* action becomes *Search* (`openSearch`), still on
`Mod+K` and still over the terminal, so it is reachable from the session you
are typing in. The sidebar's field is replaced by a **Search** button that
shows the chord in force; the collapsed rail's search icon opens the palette
too. There is no field left in the sidebar.

**A user who rebound the old action keeps the binding.** An action's id is the
key its override is saved under, so the keymap module carries a rename table
(`focusSidebarSearch` → `openSearch`, `findOrSearch` → `find`) and the merge
moves an old key to its new id. The first Save writes the new id.

### `Mod+F` is find, and nothing else

The *Find here, or focus the sidebar search* action becomes *Find in the
viewer* (`find`). In the viewer it opens Monaco's find widget, as before.
Anywhere else it does nothing: there is no field for it to focus, and giving
the palette two default chords would make one of them a key nobody learns.
Over the terminal it was never bound, and still is not.

### Separate surfaces on one primitive, not modes of one palette

The palette lists sessions, projects and routines. The file picker (#20),
content search (#21) and symbol search (#22) will be **separate dialogs**, each
on its own chord, built from the same `@factorai/ui` primitive and the same
matcher. Not prefix modes of this one.

A prefix is a second vocabulary to learn and to explain, and it makes one
dialog's empty state stand for several jobs. Separate surfaces keep each one's
empty state about one thing, and the shared primitive keeps them looking and
behaving alike.

### A session is found by its title or by what was said in it

The sidebar field this replaces found **sessions**, by what was said in them.
The palette keeps that model: there is one kind of result, a session, and no
separate "transcript" one for the user to tell apart from it.

While you type, the palette asks the full-text index (F4) as well, once typing
pauses. The sessions it finds that the title match did not join the Sessions
group, under the title matches, each with the excerpt that matched. Enter opens
the session, whichever way it was found. The `/search` page stays, unchanged,
for a link that carries a query; nothing in the palette leads to it.

### `cmdk`, with its filter off, and our own ranking

`cmdk` (1.1.1, pinned exact), the base of shadcn's `Command`, is the list. It
gives the combobox / listbox semantics, arrow keys and Enter, and composes with
the Radix dialog this package already ships. TanStack, which the issue named,
has no command-palette package; its Hotkeys library is already the keymap's.

**Its built-in filter is switched off.** It would score every row it is given
and render each one, and a workspace holds thousands of sessions. Ranking lives
in a pure module, `lib/paletteRank.ts`: a fuzzy subsequence match that prefers
contiguous runs, word starts and the start of the text, every word required,
a word allowed to match the project's name at half weight, recency breaking
ties, and every group capped before React sees it.

The data is one new command, `list_palette_items`, that returns every session
and routine in the workspace in one read, rather than one `list_sessions` per
project each time the palette opens.

## Consequences

- One new dependency in `@factorai/ui`, and one new Tauri command.
- `Mod+F` outside the viewer stops doing anything. Anyone who used it to reach
  the sidebar field now uses `Mod+K`.
- `Mod+K` takes the chord from the terminal, as it did under ADR-0046.
- The sidebar loses its only text field, and with it the debounce into
  `/search`. Searching what was said is the same gesture as finding a title:
  open the palette and type.
- Every keystroke that pauses costs one FTS query, the one the sidebar field
  already ran.
- An Actions group (every keymap action with its chord, and actions that have
  none today) is not part of this decision. It is a later slice on the same
  palette.
