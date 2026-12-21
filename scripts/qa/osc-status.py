#!/usr/bin/env python3
"""Capture F10 evidence in a disposable PTY. See scripts/qa/README.md."""

import argparse
import contextlib
import fcntl
import json
import os
import platform
import pty
import re
import select
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import threading
import time
import uuid
from pathlib import Path

from osc_fixture_api import Messages
from osc_status import REPLY, Observation, Scanner, sanitize

ROOT = Path(__file__).resolve().parents[2]
SAMPLE = ROOT / "target/debug/examples/osc-status"
CASES = (
    "normal",
    "permission",
    "question",
    "test",
    "server",
    "approval-test",
    "question-test",
    "finish-first",
    "agent",
    "resume",
    "compact",
)
LIVE = {
    "permission": "Use the Write tool now to create permission.txt in this directory with only the text example. Do not use any other tool.",
    "question": "Use AskUserQuestion now to ask exactly 'Choose a sample?' with options Alpha and Beta. Do not answer it yourself or use any other tool.",
}
ANSI = re.compile(rb"\x1b(?:\[[0-9;?<>:]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))")
TERM = {"TERM": "xterm-256color", "COLORTERM": "truecolor", "FORCE_COLOR": "3"}


class Trace:
    def __init__(self, pid, fd, negotiate):
        self.pid = pid
        self.fd = fd
        self.negotiate = negotiate
        self.scanner = Scanner()
        self.status = Observation()
        self.ids = {}
        self.events = []
        self.buf = bytearray()
        self.start = time.monotonic()

    def mark(self, *data):
        self.events.append([round(1000 * (time.monotonic() - self.start)), *data])

    def read(self, timeout):
        if not select.select([self.fd], [], [], timeout)[0]:
            return
        chunk = os.read(self.fd, 65536)
        if not chunk:
            raise RuntimeError("Claude exited before checkpoint")
        self.buf.extend(chunk)
        for match in self.scanner.feed(chunk):
            raw = match.group()
            if raw in (b"\x1b[c", b"\x1b[0c", b"\x1b[6n"):
                os.write(self.fd, b"\x1b[1;1R" if raw.endswith(b"n") else b"\x1b[?1;2c")
                continue
            frame = sanitize(match, self.ids)
            if frame is None:
                continue
            self.mark("out", frame.decode())
            self.status.observe(frame)
            if self.negotiate and match.group(1, 2) == (b"7501", b"?"):
                os.write(self.fd, REPLY)
                self.mark("in", REPLY.decode())

    def wait(self, seconds):
        end = time.monotonic() + seconds
        while (left := end - time.monotonic()) > 0:
            self.read(left)

    def shown(self, fragment):
        # Only check fabricated UI landmarks. Never write the screen to the trace.
        text = ANSI.sub(b"", self.buf).decode("utf8", "replace")
        return fragment in "".join(text.lower().split())

    def until(self, condition, name, timeout=12):
        end = time.monotonic() + timeout
        while not condition():
            if time.monotonic() >= end:
                raise RuntimeError(f"missing {name}")
            self.read(0.1)

    def check(self, label):
        self.wait(0.4)
        running = subprocess.check_output([SAMPLE, str(self.pid)], text=True).strip() == "true"
        self.mark("check", label, running, *self.status.snapshot(running))

    def submit(self, text):
        self.buf.clear()
        self.mark("submit")
        # A long paste plus CR in one write can leave the line unsubmitted.
        os.write(self.fd, text.encode())
        self.wait(0.35)
        os.write(self.fd, b"\r")


def exercise(trace, case, cwd, server, resume):
    live = server is None
    trace.until(
        lambda: (
            trace.shown("yes,itrustthisfolder")
            or trace.shown("shortcuts")
            or trace.shown("manualmode")
        ),
        "ready screen",
    )
    if trace.shown("yes,itrustthisfolder"):
        # Only this newly created checkout can be trusted. No tool prompt is accepted.
        if trace.shown("❯no,exit"):
            trace.wait(1)
            os.write(trace.fd, b"\x1b[B")
            trace.until(lambda: trace.shown("❯yes,itrustthisfolder"), "trust selection")
        elif not trace.shown("❯yes,itrustthisfolder"):
            raise RuntimeError("unrecognized trust dialog")
        trace.mark("trust")
        os.write(trace.fd, b"\r")
        trace.until(lambda: trace.shown("shortcuts") or trace.shown("manualmode"), "manual mode")
    if resume:
        trace.until(lambda: trace.shown("fixturecomplete."), "previous turn on resume")
    trace.check("resumed" if resume else "ready")
    trace.submit(LIVE[case] if live else "Run FIXTURE.")
    if server:
        trace.until(lambda: server.turns > 0, "main request")
    trace.check("turn")
    task = case in ("test", "server", "approval-test", "question-test", "finish-first")
    if task:
        trace.until(lambda: (cwd / "running").is_file(), "fixture process")
    if case in ("permission", "question", "approval-test", "question-test", "finish-first"):
        question = case.startswith("question")
        landmark = "chooseasample?" if question else "doyouwanttocreatepermission.txt?"
        trace.until(
            lambda: trace.shown(landmark) and (not question or trace.shown("typesomethingelse")),
            "tool dialog",
            timeout=45 if live else 12,
        )
        trace.check("question" if question else "permission")
        if case == "finish-first":
            (cwd / "finish").touch()
            trace.wait(2)
            trace.check("finished-before-dismiss")
        os.write(trace.fd, b"\x1b")
        trace.mark("cancel")
        trace.wait(0.6)
        trace.check("dismissed")
        if (cwd / "permission.txt").exists():
            raise RuntimeError("unexpected write")
    else:
        trace.until(lambda: trace.shown("fixturecomplete."), "turn output")
        if case == "agent":
            trace.until(lambda: server.turns >= 3, "agent return")
            trace.wait(1.4)
        trace.check("result")
    if task:
        (cwd / "finish").touch()
        trace.wait(2.6)
        trace.check("settled")
    if case == "compact":
        trace.submit("/compact")
        trace.until(lambda: trace.shown("compacted("), "compaction")
        trace.check("compacted")


def stop(pid, fd, cwd):
    (cwd / "finish").touch()
    if (cwd / "running").exists():
        # Give the fixture shell time to consume the release before closing its PTY.
        time.sleep(0.3)
    # On macOS an exiting PTY writer can wait for the master to drain.
    os.close(fd)
    end = time.monotonic() + 3
    while time.monotonic() < end:
        if os.waitpid(pid, os.WNOHANG)[0]:
            return
        time.sleep(0.05)
    os.killpg(pid, signal.SIGKILL)
    os.waitpid(pid, 0)


def run(binary, case, home, negotiate, session, profile, resume=False):
    cwd = home / "checkout"
    env = dict(
        TERM,
        PATH="/usr/bin:/bin:/usr/sbin:/sbin",
        SHELL="/bin/bash",
        LANG="en_US.UTF-8",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1",
        DISABLE_AUTOUPDATER="1",
    )
    args = [
        binary,
        "--strict-mcp-config",
        "--permission-mode",
        "manual",
        "--resume" if resume else "--session-id",
        session,
    ]
    with contextlib.ExitStack() as stack:
        server = None
        if profile:
            env.update(HOME=str(Path.home()), CLAUDE_CONFIG_DIR=str(profile))
            # The macOS CLI uses the login name to find the profile's keychain entry.
            env.update({k: os.environ[k] for k in ("USER", "LOGNAME") if k in os.environ})
            auth = subprocess.run(
                [binary, "auth", "status"], cwd=cwd, env=env, capture_output=True, check=False
            )
            if auth.returncode or not json.loads(auth.stdout).get("loggedIn"):
                raise RuntimeError("live profile is not signed in")
            args.extend(
                ["--safe-mode", "--tools", "Write" if case == "permission" else "AskUserQuestion"]
            )
        else:
            server = stack.enter_context(Messages(case, cwd))
            env.update(
                HOME=str(home),
                CFFIXED_USER_HOME=str(home),
                CLAUDE_CONFIG_DIR=str(home / ".claude"),
                ANTHROPIC_BASE_URL=f"http://127.0.0.1:{server.server_port}",
                ANTHROPIC_AUTH_TOKEN="fixture",
            )
            args.extend(
                [
                    "--model",
                    "sonnet",
                    "--tools",
                    "Bash,Write,AskUserQuestion,Agent",
                    "--allowedTools",
                    "Bash(python3 task.py test)",
                    "Bash(python3 task.py server)",
                    "Agent",
                ]
            )
        pid, fd = pty.fork()
        if pid == 0:
            os.chdir(cwd)
            fcntl.ioctl(1, termios.TIOCSWINSZ, struct.pack("HHHH", 42, 132, 0, 0))
            os.execve(binary, args, env)
        stack.callback(stop, pid, fd, cwd)
        if server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            stack.callback(server.shutdown)
        trace = Trace(pid, fd, negotiate)
        try:
            exercise(trace, case, cwd, server, resume)
        except (RuntimeError, OSError):
            print("Incomplete, sanitized timeline:", trace.events, file=sys.stderr)
            raise
        return trace.events


def capture(binary, case, negotiate, profile):
    with tempfile.TemporaryDirectory(prefix="factorai-osc-") as tmp:
        home = Path(tmp).resolve()
        cwd = home / "checkout"
        cwd.mkdir()
        if not profile:
            shutil.copyfile(Path(__file__).with_name("osc_task.py"), cwd / "task.py")
            config = home / ".claude"
            config.mkdir()
            (config / ".claude.json").write_text(
                json.dumps(
                    {
                        "hasCompletedOnboarding": True,
                        "theme": "dark",
                        "projects": {str(cwd): {"hasTrustDialogAccepted": True}},
                    }
                )
            )
        session = str(uuid.uuid4())
        if case == "resume":
            run(binary, "normal", home, negotiate, session, None)
            (cwd / "finish").unlink(missing_ok=True)
        return run(binary, case, home, negotiate, session, profile, resume=case == "resume")


def write_report(path, doc):
    # One physical line per event keeps timestamps and both terminators reviewable.
    def encode(data):
        return json.dumps(data, ensure_ascii=False)

    header = {k: v for k, v in doc.items() if k != "runs"}
    lines = [json.dumps(header, ensure_ascii=False, indent=2)[:-2] + ',\n  "runs": [']
    for run in doc["runs"]:
        lines.append(
            '    {"case": '
            + encode(run["case"])
            + ', "answer": '
            + encode(run["answer"])
            + ', "events": ['
        )
        lines.append(",\n".join("      " + encode(event) for event in run["events"]))
        lines.append("    ]},")
    lines[-1] = lines[-1].removesuffix(",")
    path.write_text("\n".join(lines) + "\n  ]\n}\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", default=shutil.which("claude"))
    parser.add_argument("--case", choices=CASES)
    parser.add_argument("--control", action="store_true", help="normal turn on a pre-7501 release")
    parser.add_argument(
        "--live-profile", type=Path, help="BILLABLE pair using this Claude config directory"
    )
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.live_profile:
        args.live_profile = args.live_profile.resolve()
    if not SAMPLE.exists():
        parser.error("build the osc-status Cargo example first")
    if args.live_profile and (
        args.case not in LIVE or args.control or not args.live_profile.is_dir()
    ):
        parser.error("--live-profile needs an existing profile and --case permission or question")
    if not args.binary:
        parser.error("Claude binary missing")
    binary = str(Path(args.binary).resolve())
    version = subprocess.check_output([binary, "--version"], text=True).split()[0]
    doc = {
        "version": version,
        "os": platform.system(),
        "release": platform.release(),
        "arch": platform.machine(),
        "source": "live" if args.live_profile else "loopback",
        "terminal": TERM,
        "runs": [],
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    cases = ["normal"] if args.control else [args.case] if args.case else CASES
    for case in cases:
        for negotiate in [True] if args.control else [False, True]:
            print(case, "answer" if negotiate else "silent", flush=True)
            events = capture(binary, case, negotiate, args.live_profile)
            if args.control and any(e[1] == "out" and "]7501;" in e[2] for e in events):
                raise RuntimeError("expected a pre-support control")
            doc["runs"].append({"case": case, "answer": negotiate, "events": events})
            for e in events:
                if e[1] == "check":
                    print(e[2:], flush=True)
            write_report(args.out, doc)


def terminate(signum, _frame):
    raise SystemExit(128 + signum)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, terminate)
    main()
