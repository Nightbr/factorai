---
id: chat
title: Chat
---

import Shot from '@site/src/components/Shot';

# Chat

Chat shows a Claude Code or Codex session as a conversation: your messages, the agent's replies, and
one line for each thing it did.

<Shot
  src={require('../../../assets/images/guide/chat-view@2x.png').default}
  alt="The session header of billing-api with the view select open: Terminal, and Chat, which is checked. Under it, a message, and a reply that says Worked for 2m 13s."
/>

## Switching views

Choose **Terminal** or **Chat** in the select at the right of the session header. It is one agent and
one session: it keeps running, and nothing is lost when you switch.

New tabs open in **Terminal**. To open them in Chat, choose **Settings → Sessions → Default session
view → Chat**. Tabs that are open keep their view.

Some things are only in **Terminal**: permission requests, sign-in, and the menus that a command such as
`/model` opens. Chat says when the agent waits for one of them.

## Reading a conversation

<Shot
  src={require('../../../assets/images/guide/chat-tools@2x.png').default}
  alt="A running turn, with its time beside the agent's name: a line that says Edited stripe.ts with 5 lines added and 2 removed, opened on its diff, and Run the webhook tests, still running"
/>

- **Every action is a line** that says what it did: the command, the file with the lines added and
  removed, the search. Click it for the output or the diff. Three or more in a row fold into one
  sentence.
- **The agent's name says how the turn goes**: `Working for 12s`, `Waiting for you`, then
  `Worked for 2m 17s`. A turn that is over folds to its answer. Click that line to see the work again.
- Click a file name to open the file beside the conversation, at the line.
- When the agent names an image it made, such as a screenshot or a plot, the picture shows under the
  text. Click it to enlarge it. This works for images in the project, in the temporary folder and in
  the agent's own folder.
- Hover a message for its time and a copy button.

<Shot
  src={require('../../../assets/images/guide/chat-image@2x.png').default}
  alt="A reply that names /tmp/billing/duplicates.png, with the plot under it: duplicate invoices per day, and none after the fix"
/>

## Sending a message

`Enter` sends, `Shift+Enter` adds a line. Type `@` to find a file of the project.

<Shot
  src={require('../../../assets/images/guide/chat-attach@2x.png').default}
  alt="The message field with two files above the text: src/webhooks/stripe.ts, and stripe-events.csv, marked Outside project"
/>

**Attach** takes any file on your computer, and you can also drop files and folders on the field or
paste an image. One from outside the project says **Outside project**. The agent gets the path, not a
copy. Up to four images, 8 MB each, are sent as pictures.

## Queueing messages

<Shot
  src={require('../../../assets/images/guide/chat-queue@2x.png').default}
  alt="Queued, 2: Then run the whole billing suite, and Write the changelog entry, each with a delete button, above the message field and its Queue button"
/>

You can write to an agent that is busy. While it works or waits for an answer, the button in **Chat**
reads **Queue** and `Enter` adds your message to a list above the field. Each time the agent finishes
a turn, factorai sends the next one, also while you look at another session.

- **Delete** removes one message and **Clear** removes them all.
- If you interrupt the agent or a turn fails, the queue pauses. Press **Resume** to go on, or **Send**
  on one message to send only that one.
- Messages stay when you close the session or quit factorai. They wait for **Resume** when you open
  the session again.

## Answering a question

<Shot
  src={require('../../../assets/images/guide/chat-question@2x.png').default}
  alt="A question card, 2 of 3, with arrows on both sides of the count: What should happen to the invoices that are already duplicated? List them for review is chosen, above Other and a Next button"
/>

When the agent asks you something, the choices show as a card. Pick one, or **Other** to write your own.
With several questions, the arrows beside the count, or the left and right keys, move between them. You
can go back and change an answer before you submit.

## Calling a skill

<Shot
  src={require('../../../assets/images/guide/chat-skills@2x.png').default}
  alt="Typing /re lists four skills with their descriptions and where each is from: release-notes, replay-webhook, review-migration and code-review"
/>

Type `/` to see the skills the session can run, with what each one
does: the project's, your own, and those from plugins, claude.ai and the agent itself. Keep typing to
filter, then press `Enter` or `Tab` to put the skill in your message. Nothing is sent until you send
it.

- It works anywhere in the message, and `Esc` closes the list.
- In a Codex session `$` opens it too, and the message gets the `$name` that Codex expects.
- Built-in commands such as `/compact` are not in the list. Type them in full and send.

## Dictating a message

<Shot
  src={require('../../../assets/images/guide/chat-dictation@2x.png').default}
  alt="The message field while dictating: Listening, a level bar, 0:02, and the Cancel and Done buttons"
/>

Press the microphone beside **Attach** or `Mod+Shift+D`, speak, then
press **Done** or `Enter`. The words go into your draft at the caret, and nothing is sent until you
send it. Hold the shortcut instead of tapping it to talk only while it is down.

- The first time, factorai offers to download the speech model (463 MB) from Hugging Face. After
  that, dictation works offline.
- Your voice is turned into text on your computer. It is not saved or sent anywhere.
- English, French, German, Spanish, Italian, Portuguese, Dutch, Polish and 17 more European
  languages are recognised without choosing one. Keep to one language per dictation.
- For any other language, choose **Whisper** in **Settings → Dictation**. It knows about 100, is a
  larger download (845 MB) and is slower, by several seconds per message on Linux and Windows. If it
  mistakes your language for another, choose yours there too.
- **Settings → Dictation** also chooses the microphone, deletes a model you no longer need, and
  switches dictation off.
- macOS asks for the microphone the first time. If you refused, allow factorai in **System Settings
  → Privacy & Security → Microphone**.
- On Linux and Windows, dictation needs a processor with AVX2, which most have had since 2013.

## Width

**Chat** centres the conversation in a reading column. To give it the whole width of the session,
choose **Settings → Appearance → Chat width → Expanded**. The message field widens with it.

**Switch chat width** in the command palette (`Mod+K`) moves between the two without opening
Settings. It has no shortcut until you give it one in **Settings → Keyboard**.
