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
  crate, Metal on macOS and the processor elsewhere) runs NVIDIA's Parakeet TDT
  0.6B v3 (CC BY 4.0). It recognises 25 European languages without being told
  which, and punctuates. No audio is written to disk or sent anywhere.
- **One model, fetched on request.** It is 463 MB, so it is not in the installer
  and nothing downloads it but a click on **Download**. The URL names a revision,
  and a file whose SHA-256 is not the one in the source is deleted. The `Q4_K_M`
  file makes as few mistakes as the larger `Q8_0` (1.98% against 1.94% on
  LibriSpeech), so there is no choice of size to offer.
- **Recognise in a child process**, which is this binary started again with
  `--transcribe`. It reads the recording from its input, answers on its output
  and exits. A crash there is an error message. Cancelling kills it, its memory
  goes back when it ends, and it ends by itself when its parent does, because
  its input closes. It starts together with the recording, so the model has
  loaded by the time somebody has finished speaking.
- **Record in Rust**, with `cpal`, from the system's default microphone. The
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
- A model that recognises other languages, or a second size, is a new entry
  beside `PARAKEET` and a choice in Settings.
