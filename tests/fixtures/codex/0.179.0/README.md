# Codex CLI 0.179.0

Recorded on 2026-12-21 on macOS with the [0.179.0 CLI](https://github.com/openai/codex/releases/tag/rust-v0.179.0),
an authenticated scratch profile and one empty Git repository. The CLI
ran in a 124 × 42 PTY. The live model saw only synthetic requests.
The [F30 contract](../../../../specs/05-features.md#f30--agents-codex-cli-behind-one-seam)
uses the observations below. Run the offline replay from the repo root
with `cargo test --test codex_fixtures`.

## Store after the exercise

| Thread | File location | Evidence |
| --- | --- | --- |
| Maple | `trashed/` | Fresh session, one turn. Its rollout was moved to the scratch home's trash by hand. |
| Cedar | `sessions/2026/12/21/` | First turn, then `codex resume <id>` for a second turn. The original 19 lines remained a byte-for-byte prefix of the 32-line file. `/rename Cedar Echo` appended the third index row. |
| Birch | `archived_sessions/` | An approved tool turn followed by a second, controlled approval on resume. `codex archive <id>` moved this file out of `sessions/`. |

`trashed/` holds the removed file for testing. Codex does not create this
directory. After archive, the active `codex resume` picker showed Cedar
Echo and Maple. After the manual move it showed just Cedar Echo. Enter
opened that thread with both replies. The missing thread still had an
unarchived row in `state_5.sqlite` and a line in `session_index.jsonl`.
The four index lines include both names for the Cedar thread.

## PTY and MCP

Each `title` in the logs is an OSC 0 payload in arrival order, including
the empty title on exit. The recorder stripped the escape framing and
added elapsed milliseconds, key markers and the first observation of
the thread's file. Polling the directory cannot give an exact creation
time. The `allow` marker records Enter on the visible approval prompt.

The CLI registered a loopback HTTP server entirely through two `-c`
arguments, `mcp_servers.factorai.url` and
`mcp_servers.factorai.bearer_token_env_var`. The latter named
`FACTORAI_MCP_TOKEN`. The scratch config had no server entry. On the
first session the server verified the bearer header on `initialize`,
`notifications/initialized` and `tools/list`. In the two Birch runs a
third override, `mcp_servers.factorai.tools.fixture_echo.approval_mode="prompt"`,
ensured an approval. The server received one authorized `tools/call`
per turn, each after Allow. It waited three seconds before replying.

| Log | Title items | During approval | After Allow |
| --- | --- | --- | --- |
| [tool.jsonl](tool.jsonl) | `run-state`, `thread-id` | `Working` | `Working`, then `Ready` |
| [spinner.jsonl](spinner.jsonl) | `run-state`, `thread-id`, `spinner` | Both blinking phases of `Action Required` | `Working` with spinner, then `Ready` |

The first run gave the 29-character prefix before the first message.
The second used the same request and tool on resume, so the file already
existed. The [release source](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/tui/src/chatwidget/status_surfaces.rs#L429-L437)
checks the spinner setting before rendering an approval.

## Status reports

[status.json](status.json) was recorded on 2026-12-22 on Linux by
[`osc-codex.py`](../../../../scripts/qa/osc-status.md#codex), against a scripted
local model. It holds the OSC 0 and OSC 7501 frames of ten cases. The thread
ids are random and belong to deleted sessions.

## Worktrees

[`worktrees/`](worktrees/) holds two threads, recorded on 2026-12-24 on macOS with
`codex exec`, a disposable home and a scripted Responses server on loopback. No
account and no API call. The commands and patches really ran. Each thread starts
in `/home/alice/code/trees`, never moves its own directory, creates a linked
worktree and edits a file there. Each also reads a file of a second worktree,
`cedar`, and names it inside a patch.

| Thread | Bundled model definition | Calls |
| --- | --- | --- |
| `…d96b12` | `gpt-6.3-astra`, code mode only | `custom_tool_call` / `exec`, a JavaScript program. The worktree is `red maple`, with a space. |
| `…45a872` | `gpt-5.5` | `function_call` / `exec_command`, `custom_tool_call` / `apply_patch`. The worktree is `maple`. |

Every command and patch is followed by its `item_completed` record, before its
output. Drop those lines and the second thread is what a `legacy` history holds.
No bundled model offered `local_shell_call`.

## Sanitization

The rollouts retain the actual line order, timestamps, ordinals,
thread and turn IDs, record kinds, message text from this exercise and
tool input and output. The working directory became `/home/alice/code/trees`.
Account and Git details, internal metadata, model configuration, tool
definitions, usage counts and instruction bodies were removed or
redacted. The environment message retains only its wrapper and
substituted directory. Call IDs are local aliases. These files exercise
factorai's reader. They are unsuitable for resuming in Codex itself.
