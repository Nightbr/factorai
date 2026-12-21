"""Loopback-only Messages responses for osc-status.py. Never generate terminal bytes."""

import json
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def tool(name, **args):
    return {
        "type": "tool_use",
        "id": "toolu_" + uuid.uuid4().hex,
        "name": name,
        "input": args,
    }


def steps(case, cwd):
    if case in ("test", "server", "approval-test", "question-test", "finish-first"):
        mode = "server" if case == "server" else "test"
        yield tool(
            "Bash",
            command=f"python3 task.py {mode}",
            run_in_background=True,
            description="Run the fixture",
        )
    if case in ("permission", "approval-test", "finish-first"):
        yield tool("Write", file_path=str(cwd / "permission.txt"), content="example")
    if case in ("question", "question-test"):
        yield tool(
            "AskUserQuestion",
            questions=[
                {
                    "header": "Sample",
                    "question": "Choose a sample?",
                    "multiSelect": False,
                    "options": [
                        {"label": "Alpha", "description": "First"},
                        {"label": "Beta", "description": "Second"},
                    ],
                }
            ],
        )
    if case == "agent":
        yield tool(
            "Agent",
            description="Fixture agent",
            prompt="Reply CHILD.",
            subagent_type="general-purpose",
        )


class Messages(ThreadingHTTPServer):
    def __init__(self, case, cwd):
        super().__init__(("127.0.0.1", 0), Handler)
        self.steps = steps(case, cwd)
        self.turns = 0


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        if self.path.split("?")[0] != "/v1/messages":
            self.send_error(404)
            return
        req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        # Title generation and other auxiliary requests must not spend a tool step.
        content = {"type": "text", "text": "Fixture complete."}
        if req.get("stream") and any(t.get("name") == "Bash" for t in req.get("tools", [])):
            self.server.turns += 1
            content = next(self.server.steps, content)
        try:
            self.respond(req, content)
        except (BrokenPipeError, ConnectionResetError):
            # Claude can abandon an auxiliary title request on shutdown.
            return

    def respond(self, req, content):
        usage = {"input_tokens": 2200, "output_tokens": 80}
        msg = {
            "id": "msg_" + uuid.uuid4().hex,
            "type": "message",
            "role": "assistant",
            "model": req["model"],
            "content": [],
            "stop_reason": None,
            "stop_sequence": None,
            "usage": usage,
        }
        call = content["type"] == "tool_use"
        stop = "tool_use" if call else "end_turn"
        self.send_response(200)
        if not req.get("stream"):
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(dict(msg, content=[content], stop_reason=stop)).encode())
            return
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()

        def send(kind, **fields):
            event = json.dumps(dict(type=kind, **fields))
            self.wfile.write(f"event: {kind}\ndata: {event}\n\n".encode())
            self.wfile.flush()

        send("message_start", message=msg)
        time.sleep(1)  # Keep a visible working interval, including on an idle host.
        block = dict(content, input={}) if call else {"type": "text", "text": ""}
        send("content_block_start", index=0, content_block=block)
        if call:
            delta = {
                "type": "input_json_delta",
                "partial_json": json.dumps(content["input"]),
            }
        else:
            delta = {"type": "text_delta", "text": content["text"]}
        send("content_block_delta", index=0, delta=delta)
        send("content_block_stop", index=0)
        send(
            "message_delta",
            delta={"stop_reason": stop, "stop_sequence": None},
            usage=usage,
        )
        send("message_stop")
