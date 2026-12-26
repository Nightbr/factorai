# ADR-0105 — Dictation runs on this computer, in a child process

Status: accepted · 2026-12-26
Amends ADR-0069: macOS releases now carry an entitlements file.

## Context

Dictating a message (F35) needs a microphone and a speech recogniser. The
webview offers neither everywhere: WebKitGTK has no speech recognition, and
`getUserMedia` there goes through permissions and GStreamer plugins the AppImage
does not carry. Recognition services exist, but PRODUCT.md rules out a cloud
service, and what somebody says while thinking aloud is more private than what
they decide to send.

Recognisers that run locally are native code built on ggml, which ends the
process when an assertion fails. factorai's process holds every live agent.

## Decision

- **Recognise on this computer.** `transcribe-cpp` (MIT, C++ compiled from the
  crate, Metal on macOS and the processor elsewhere) runs the model. No audio is
  written to disk or sent anywhere.
- **Two models, because neither covers the other.** NVIDIA's Parakeet TDT 0.6B v3
  (CC BY 4.0) is the default: it was both faster and more exact in our French and
  English recordings, but it knows 25 European languages only. OpenAI's Whisper
  large-v3-turbo (MIT) knows about 100. A third would have to do something that
  these two do not.
- **One file for each, so there is no size to choose.** Parakeet's `Q4_K_M`
  (463 MB) makes as few mistakes as its larger `Q8_0` (1.98% against 1.94% on
  LibriSpeech). Whisper's `Q8_0` (845 MB) is the fastest of its files on a
  processor, 4.4 seconds for a message against 5.7 and 7.8, and the smallest one
  made more mistakes in French (4.5% against 2.7%).
- **Fetched on request.** Neither is in the installer and nothing downloads one
  but a click on **Download**. The URL names a revision, and a file whose SHA-256
  is not the one in the source is deleted.
- **Whisper is not given silence.** It turns silence into words, and reports as
  much confidence in them as in real ones, so its own thresholds do not help. A
  check on how far the sound stands above its background decides instead
  (`pcm::has_voice`). A voice detector would be a third model to ship.
- **Recognise in a child process**, which is this binary started again with
  `--transcribe`. It reads the recording from its input, answers on its output
  and exits. A crash there is an error message. Cancelling kills it, its memory
  goes back when it ends, and it ends by itself when its parent does, because
  its input closes. It starts together with the recording, so the model has
  loaded by the time somebody has finished speaking.
- **Record in Rust**, with `cpal`, from the system's default microphone or the one
  chosen in Settings. The
  microphone is open between a start and an end the human can see, and at most
  five minutes.
- **It belongs to the window, not to the host.** A window on a WSL distribution
  (ADR-0098) uses the microphone and the model on the Windows side. The headless
  server has none of this and gains no dependency.
- **AVX2 is the floor on x86-64** outside macOS. `.cargo/config.toml` turns off
  ggml's tuning to the machine that builds it, which on a CI runner would
  produce a binary that crashes elsewhere. Dictation checks for AVX2 and says so
  when it is missing. The rest of the app runs without it.

## Consequences

- **Building needs CMake**, and `libasound2-dev` on Linux. `.mise.toml` and both
  workflows have them.
- **macOS 11 is the declared minimum.** The engine does not compile for 10.13,
  the version Tauri assumes when none is given. The interface already needed
  macOS 11: Tailwind 4 is written for Safari 16.4.
- **macOS asks for the microphone**, which takes `NSMicrophoneUsageDescription`
  and, under the hardened runtime, `com.apple.security.device.audio-input`.
  ADR-0069 decided against an entitlements file because nothing needed one. This
  one holds that single entitlement.
- **The permission covers what a session runs.** macOS attributes a child's
  request to the application that started it, so a command an agent runs could
  record once factorai may, as in any terminal application with that permission.
  factorai asks only when somebody dictates for the first time.
- **Whisper is slow without Metal**: several seconds for each message on Linux and
  Windows. Settings says so beside it.
- **Whisper can still put a word in the draft for a noise that comes and goes.**
  The check rejects silence, clicks and steady noise. Set higher it also rejected
  speech: at 8 dB, 12% of one-second phrases over loud noise against 1% at 4 dB.
