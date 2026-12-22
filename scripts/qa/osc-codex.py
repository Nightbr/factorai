#!/usr/bin/env python3
"""Capture what Codex writes in OSC 0 and OSC 7501, in a disposable PTY. See osc-status.md."""

import argparse
import concurrent.futures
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
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from osc_status import Scanner, report

ROOT = Path(__file__).resolve().parents[2]
CASES = (
    "normal",
    "trust",
    "hooks",
    "permission",
    "question",
    "async-ignored",
    "async-answered",
    "async-approval",
    "error",
    "resume",
)
ANSI = re.compile(rb"\x1b(?:\[[0-9;?<>:]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[()][A-Z0-9])")
TERM = {"TERM": "xterm-256color", "COLORTERM": "truecolor"}
SPINNER = re.compile(r" [\u2800-\u28ff]$")
# The override every Codex session gets from factorai (F30, ADR-0092).
TITLE = 'tui.terminal_title=["run-state","thread-id","spinner"]'
WRITE = {
    "cmd": "touch permission.txt",
    "sandbox_permissions": "require_escalated",
    "justification": "Allow the fixture?",
}
QUESTION = {
    "questions": [
        {
            "id": "sample",
            "header": "Sample",
            "question": "Choose a sample?",
            "options": [
                {"label": "Alpha", "description": "First"},
                {"label": "Beta", "description": "Second"},
            ],
        }
    ]
}
ASYNC = {"questions": [{"title": "Choose a sample?", "options": ["Alpha", "Beta"]}]}


def steps(case):
    if case.startswith("async"):
        yield "request_user_input_async", ASYNC
    if case in ("permission", "async-approval"):
        yield "exec_command", WRITE
    if case == "question":
        yield "request_user_input", QUESTION


class Responses(ThreadingHTTPServer):
    """A loopback model. It scripts the tool calls and never writes to the terminal."""

    def __init__(self, case):
        super().__init__(("127.0.0.1", 0), Handler)
        self.case = case
        self.steps = steps(case)
        self.turns = 0
        # Holds the reply that would end the turn, so a checkpoint can look at it running.
        self.release = threading.Event()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_error(404)

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        if not self.path.endswith("/responses"):
            self.send_error(404)
            return
        request = json.loads(body)
        # Codex titles the thread in a request of its own. It must not spend a step.
        if not any(t.get("name") == "exec_command" for t in request.get("tools", [])):
            with contextlib.suppress(BrokenPipeError, ConnectionResetError):
                self.respond(auxiliary=True)
            return
        self.server.turns += 1
        with contextlib.suppress(BrokenPipeError, ConnectionResetError):
            self.respond()

    def respond(self, auxiliary=False):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        ident = uuid.uuid4().hex

        def send(kind, **fields):
            event = json.dumps({"type": kind, **fields})
            self.wfile.write(f"event: {kind}\ndata: {event}\n\n".encode())
            self.wfile.flush()

        send("response.created", response={"id": ident})
        time.sleep(1)  # Keep a visible working interval, including on an idle host.
        step = None if auxiliary else next(self.server.steps, None)
        if step:
            name, args = step
            item = {
                "type": "function_call",
                "call_id": "call_" + ident,
                "name": name,
                "arguments": json.dumps(args),
            }
            if name == "request_user_input_async":
                item["namespace"] = "message_user"
        else:
            if not auxiliary:
                self.server.release.wait(30)
            if self.server.case == "error" and not auxiliary:
                error = {"code": "invalid_prompt", "message": "Fixture failure."}
                send("response.failed", response={"id": ident, "error": error})
                return
            item = {
                "type": "message",
                "role": "assistant",
                "id": "msg_" + ident,
                "content": [{"type": "output_text", "text": "Fixture complete."}],
            }
        send("response.output_item.done", item=item)
        usage = {
            "input_tokens": 100,
            "input_tokens_details": None,
            "output_tokens": 10,
            "output_tokens_details": None,
            "total_tokens": 110,
        }
        send("response.completed", response={"id": ident, "usage": usage})


class Trace:
    def __init__(self, fd):
        self.fd = fd
        self.scanner = Scanner()
        self.events = []
        self.buf = bytearray()
        self.start = time.monotonic()
        self.title = ""
        self.root = "none"
        self.children = {}

    def mark(self, *data):
        self.events.append([round(1000 * (time.monotonic() - self.start)), *data])

    def read(self, timeout):
        if not select.select([self.fd], [], [], timeout)[0]:
            return
        try:
            chunk = os.read(self.fd, 65536)
        except OSError:
            chunk = b""
        if not chunk:
            raise EOFError("Codex exited before checkpoint")
        self.buf.extend(chunk)
        for match in self.scanner.feed(chunk):
            raw = match.group()
            if raw in (b"\x1b[c", b"\x1b[0c", b"\x1b[6n"):
                os.write(self.fd, b"\x1b[1;1R" if raw.endswith(b"n") else b"\x1b[?1;2c")
                continue
            self.observe(raw, *match.groups())

    def observe(self, raw, code, body, _end):
        if code == b"0":
            # The spinner redraws ten times a second. Keep one frame of each spell.
            repeat = SPINNER.sub("", body.decode()) == SPINNER.sub("", self.title)
            self.title = body.decode()
            if repeat:
                return
        elif code == b"7501":
            fields = report(body.decode("ascii"))
            if fields.get("app", "codex") != "codex":
                raise ValueError("unexpected program")
            state = fields["state"] + (":" + fields["kind"] if "kind" in fields else "")
            if "id" not in fields:
                self.root = state
            elif state == "clear":
                self.children.pop(fields["id"], None)
            else:
                self.children[fields["id"]] = state
        else:
            return
        self.mark("out", raw.decode())

    def wait(self, seconds):
        end = time.monotonic() + seconds
        while (left := end - time.monotonic()) > 0:
            self.read(left)

    def shown(self, *fragments):
        # Only check fabricated UI landmarks. Never write the screen to the trace.
        text = "".join(ANSI.sub(b"", self.buf).decode("utf8", "replace").lower().split())
        return any(f in text for f in fragments)

    def until(self, condition, name, timeout=10):
        end = time.monotonic() + timeout
        while not condition():
            if time.monotonic() >= end:
                raise RuntimeError(f"missing {name}")
            self.read(0.1)

    def check(self, label):
        self.wait(0.5)
        self.mark("check", label, self.title.split(" | ")[0], self.root, self.children.copy())

    def key(self, name, data):
        self.buf.clear()
        self.mark("key", name)
        os.write(self.fd, data)

    def submit(self, text):
        self.key("submit", text.encode())
        self.wait(0.35)
        os.write(self.fd, b"\r")


def exercise(trace, case, server):
    if case == "trust":
        trace.until(lambda: trace.shown("trustthe", "doyoutrust"), "trust dialog")
        trace.check("trust")
        trace.key("accept", b"\r")
    if case == "hooks":
        trace.until(lambda: trace.shown("hook"), "hooks dialog")
        trace.check("hooks")
        trace.key("accept", b"\r")
        trace.wait(1)
        trace.check("accepted")
        return
    trace.until(lambda: trace.title.startswith("Ready"), "ready title")
    trace.wait(1)
    trace.check("ready")
    trace.submit("Run FIXTURE.")
    trace.until(lambda: server.turns > 0, "model request")
    trace.check("turn")
    if case.startswith("async"):
        trace.until(lambda: server.turns > 1, "return from the async question")
        if case == "async-approval":
            trace.until(lambda: trace.shown("touchpermission.txt"), "approval dialog")
            trace.check("permission")
            trace.key("allow", b"y")
            trace.until(lambda: server.turns > 2, "return from the approval")
        trace.check("asked")
        if case == "async-answered":
            trace.key("open", b"\x1b[1;2D")  # Shift+Left opens the pending question.
            trace.wait(0.5)
            trace.key("answer", b"\r")
            trace.wait(0.5)
            trace.check("answered")
    elif case in ("permission", "question"):
        landmark = "touchpermission.txt" if case == "permission" else "chooseasample?"
        trace.until(lambda: trace.shown(landmark), "dialog")
        trace.check(case)
        trace.key("allow", b"y" if case == "permission" else b"\r")
        trace.until(lambda: server.turns > 1, "return from the tool")
        trace.check("allowed")
    server.release.set()
    trace.until(lambda: trace.root not in ("working",), "end of turn")
    trace.wait(0.5)
    trace.check("result")


def stop(pid, fd):
    with contextlib.suppress(ProcessLookupError):
        os.killpg(pid, signal.SIGTERM)
    os.close(fd)
    end = time.monotonic() + 3
    while time.monotonic() < end:
        if os.waitpid(pid, os.WNOHANG)[0]:
            return
        time.sleep(0.05)
    os.killpg(pid, signal.SIGKILL)
    os.waitpid(pid, 0)


def catalog(binary, env, path):
    """One bundled model, with the tools offered directly rather than through code mode."""
    models = json.loads(subprocess.check_output([binary, "debug", "models"], env=env, stderr=-3))
    model = next(m for m in models["models"] if m["slug"] == "gpt-5.5")
    model.update(
        slug="fixture",
        display_name="fixture",
        experimental_supported_tools=["request_user_input_async"],
        supports_search_tool=False,
        deferred_message_user_tools=True,
    )
    path.write_text(json.dumps({"models": [model]}))


def capture(binary, case, debug):
    # Codex refuses helper binaries in a home under the system temporary folder.
    base = ROOT / "target"
    base.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="osc-codex-", dir=base) as tmp:
        home = Path(tmp)
        store = home / "codex"
        cwd = home / "checkout"
        store.mkdir()
        cwd.mkdir()
        # Its own repository: Codex looks for trust and instructions at the Git root.
        subprocess.run(["git", "init", "-q", str(cwd)], check=True)
        env = dict(
            TERM,
            PATH=f"{Path(binary).parent}:/usr/bin:/bin",
            HOME=str(home),
            CODEX_HOME=str(store),
            SHELL="/bin/bash",
            LANG="en_US.UTF-8",
            FIXTURE_KEY="fixture",
        )
        catalog(binary, env, home / "models.json")
        if case == "hooks":
            hook = {"type": "command", "command": "true"}
            (store / "hooks.json").write_text(
                json.dumps({"hooks": {"SessionStart": [{"hooks": [hook]}]}})
            )
        if case == "resume":
            run(binary, "normal", home, env, None, debug)
            rollout = next((store / "sessions").rglob("rollout-*.jsonl"))
            return run(binary, case, home, env, rollout.stem[-36:], debug)
        return run(binary, case, home, env, None, debug)


def run(binary, case, home, env, thread, debug):
    cwd = home / "checkout"
    with contextlib.ExitStack() as stack:
        server = stack.enter_context(Responses(case))
        config = [
            'model="fixture"',
            f'model_catalog_json="{home / "models.json"}"',
            'model_provider="fixture"',
            'model_providers.fixture.name="fixture"',
            f'model_providers.fixture.base_url="http://127.0.0.1:{server.server_port}/v1"',
            'model_providers.fixture.env_key="FIXTURE_KEY"',
            'model_providers.fixture.wire_api="responses"',
            "model_providers.fixture.stream_max_retries=0",
            'approval_policy="on-request"',
            'sandbox_mode="workspace-write"',
            "check_for_update_on_startup=false",
            "analytics.enabled=false",
            "features.default_mode_request_user_input=true",
            "features.daemon_auto_start=false",
        ]
        if case != "trust":
            config.append(f'projects."{cwd}".trust_level="trusted"')
        (home / "codex/config.toml").write_text("\n".join(config) + "\n")
        args = [binary, *(["resume", thread] if thread else []), "-c", TITLE]
        pid, fd = pty.fork()
        if pid == 0:
            os.chdir(cwd)
            fcntl.ioctl(1, termios.TIOCSWINSZ, struct.pack("HHHH", 42, 132, 0, 0))
            os.execve(binary, args, env)
        stack.callback(stop, pid, fd)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        stack.callback(server.shutdown)
        stack.callback(server.release.set)
        trace = Trace(fd)
        try:
            exercise(trace, case, server)
        except (RuntimeError, EOFError):
            print("Incomplete timeline:", *trace.events[-12:], sep="\n", file=sys.stderr)
            if debug:
                print(ANSI.sub(b"", trace.buf).decode("utf8", "replace")[-3000:])
            raise
        return trace.events


def write_report(path, doc):
    # One physical line per event keeps timestamps and terminators reviewable.
    header = {k: v for k, v in doc.items() if k != "runs"}
    lines = [json.dumps(header, indent=2)[:-2] + ',\n  "runs": [']
    for item in doc["runs"]:
        lines.append(f'    {{"case": {json.dumps(item["case"])}, "events": [')
        rows = [json.dumps(event, ensure_ascii=False) for event in item["events"]]
        lines.append(",\n".join("      " + row for row in rows))
        lines.append("    ]},")
    lines[-1] = lines[-1].removesuffix(",")
    path.write_text("\n".join(lines) + "\n  ]\n}\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", default=shutil.which("codex"))
    parser.add_argument("--case", choices=CASES, action="append")
    parser.add_argument("--debug", action="store_true", help="print the last screen on failure")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if not args.binary:
        parser.error("Codex binary missing")
    # Any Codex command writes to its home, `--version` included.
    with tempfile.TemporaryDirectory(prefix="osc-codex-") as home:
        env = dict(TERM, PATH=f"{Path(args.binary).parent}:/usr/bin:/bin", CODEX_HOME=home)
        output = subprocess.check_output([args.binary, "--version"], env=env, text=True, stderr=-3)
    version = output.split()[-1]
    doc = {
        "version": version,
        "os": platform.system(),
        "arch": platform.machine(),
        "source": "loopback",
        "runs": [],
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    cases = args.case or CASES
    # Each case owns its home, server and PTY, so they can run side by side.
    with concurrent.futures.ProcessPoolExecutor(max_workers=5) as pool:
        runs = pool.map(capture, *zip(*[(args.binary, c, args.debug) for c in cases]))
        for case, events in zip(cases, runs):
            print(case, flush=True)
            doc["runs"].append({"case": case, "events": events})
            for event in events:
                if event[1] == "check":
                    print("  ", event[2:], flush=True)
    write_report(args.out, doc)


def terminate(signum, _frame):
    raise SystemExit(128 + signum)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, terminate)
    main()
