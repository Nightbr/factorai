# What each agent paints for one markdown reply

`reply.md` is a reply that uses every kind of ending F10 has to recognise. The
`.txt` files are the rows Claude Code 2.1.355 and Codex 0.179.0 painted for it
on 2026-12-22, with `TERM=xterm-256color`. Only the reply was kept: the prompt,
the paths and the status lines around it were cut.

| File | Agent | Columns | Links |
| --- | --- | --- | --- |
| `claude.txt` | Claude Code | 100 | `text (url)` |
| `claude-narrow.txt` | Claude Code | 48 | `text (url)` |
| `claude-hyperlinks.txt` | Claude Code, `VTE_VERSION=7600` | 100 | `text` only |
| `codex.txt` | Codex | 100 | `text (url)`, a local file as `text` |
| `codex-narrow.txt` | Codex | 48 | `text (url)`, a local file as `text` |

Claude Code drops the target when it detects a terminal with hyperlink support.

Read by `apps/desktop/src/lib/paintedReply.test.ts`.
