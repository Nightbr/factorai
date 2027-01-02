pub mod activity;
pub mod agent_cli;
pub mod agent_tools;
pub mod agent_updates;
pub mod aws_config;
pub mod chat;
pub mod chat_queue;
pub mod child_env;
mod child_output;
pub mod cli_question;
// The clipboard is the desktop's too (F12, ADR-0098).
#[cfg(feature = "desktop")]
pub mod clipboard;
// The microphone is the desktop's, whichever host the sessions run on (F35).
#[cfg(feature = "desktop")]
pub mod dictation;
pub mod file_ops;
pub mod file_watch;
pub mod files;
pub mod forge;
pub mod forge_issues;
pub mod git;
pub mod glab;
pub mod ide;
pub mod indexer;
pub mod issue_keys;
pub mod issues;
pub mod jsonl;
pub mod linear;
pub mod mcp_wire;
pub mod media_server;
// macOS only: the menu exists to give up `Cmd+W` (ADR-0046). Nothing to build
// on Linux, where the same actions are renderer hotkeys.
#[cfg(target_os = "macos")]
pub mod menu;
pub mod osc_status;
pub mod osc_title;
pub mod proc_tree;
pub mod profiles;
pub mod pull_request_links;
mod pull_request_stacks;
pub mod reply_images;
pub mod reveal;
pub mod routines;
pub mod search;
pub mod secrets;
pub mod sessions;
pub mod settings;
#[cfg_attr(windows, path = "shell_path_windows.rs")]
pub mod shell_path;
pub mod shell_words;
pub mod skills;
pub mod sops;
pub mod term_modes;
pub mod terminal;
pub mod terminal_output;
pub mod trackers;
pub mod updates;
pub mod usage;
pub mod usage_history;
pub mod watcher;
pub mod webview_health;

#[cfg(windows)]
pub(crate) mod windows_files;
#[cfg(windows)]
mod windows_pty;
