# ADR-0106 — A question the CLI has not recorded is read from its screen

Amends ADR-0103, which required the recorded call before Chat could show or
answer a question.

## Context

Claude Code 2.1.358 can show an `AskUserQuestion` prompt and write nothing.
In one real session the question was up at 16:59:21 and answered at 17:01:41.
The transcript was last written at 16:59:12 and next at 17:01:42, so the
thinking, the text and the call all arrived with the answer. Chat said
"Question to answer" over a conversation that had no question in it.

With a scripted loopback server, versions 2.1.353, 2.1.357 and 2.1.358 each
wrote an ordinary call within 0.2 seconds. The same prompt stayed unwritten
for as long as the server kept the response stream open. What held the write
in the real session is not known. The text of the question was in no other
file under the profile.

A hook could hand over the call as JSON. ADR-0082 rules out hooks and extra
flags, and one would reach only sessions started after the change.

## Decision

When Claude Code reports a root question and the latest transcript page does
not end in one, wait 750 ms for the record. Then read the question from the
live xterm screen. Accept only a whole, untouched prompt: the `Ask` title,
the question, choices numbered from 1, Claude Code's own "Type something else"
as the last one, and its key hints as the last thing on the screen. With
several questions the inverted tab says which one is up. Collect them as they
are shown, and check the review screen against them. Anything else stays in
Terminal.

Send the answer through `chat_question_input` with no call ID. The backend
accepts that for Claude Code only, and only while the transcript does not end
in a recorded question. A recorded question still needs its ID. Every other
check in ADR-0103 stays: the root question block, the session, the output
position used once, and the match against the screen before each step.

## Consequences

The block Claude Code reports and the shape of its prompt are now the
evidence for an unrecorded question. An approval has neither the block nor
that last choice. A change to the prompt's layout sends the reader back to
Terminal, as before.

Text the agent wrote before the question is still missing from Chat until
Claude Code records it. A label that wraps in a narrow pane reads as a short
label with the rest in its description. The number that is sent is the same.
If the record arrives while the card is up, the recorded question replaces it
and a choice that was not submitted is lost.
