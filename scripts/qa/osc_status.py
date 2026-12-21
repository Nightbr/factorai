"""QA-only OSC 7501 wire capture and replay. No production responder (F10)."""

import re

REPLY = b"\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\"
# Recognize the boot probes in wire order, even when DA1 shares the query's read.
CONTROL = re.compile(rb"\x1b(?:\](\d+);([^\x1b\x07]*)(\x07|\x1b\\)|\[(?:0?c|6n))")
STATES = {"idle", "working", "done", "blocked", "error", "clear"}
KINDS = {"question", "permission", "auth"}


class Scanner:
    def __init__(self):
        self.tail = b""

    def feed(self, chunk):
        data = self.tail + chunk
        end = 0
        for match in CONTROL.finditer(data):
            end = match.end()
            yield match
        # A partial string may end in the ESC of its two-byte terminator.
        start = data.rfind(b"\x1b", end, -1 if data.endswith(b"\x1b") else len(data))
        if start < 0 and data.endswith(b"\x1b"):
            start = len(data) - 1
        self.tail = data[start:] if start >= 0 and len(data) - start <= 4096 else b""


def report(body):
    fields = {}
    for pair in body.split(":"):
        key, sep, value = pair.partition("=")
        if not sep or key in fields:
            raise ValueError("ambiguous report")
        fields[key] = value
    if fields.get("state") not in STATES:
        raise ValueError("unknown state")
    if "kind" in fields and fields["kind"] not in KINDS:
        raise ValueError("unknown kind")
    if "id" in fields and not re.fullmatch(
        r"[a-zA-Z0-9_.+-]+(?:/[a-zA-Z0-9_.+-]+)*", fields["id"]
    ):
        raise ValueError("invalid child ID")
    return fields


def sanitize(match, ids):
    code, body, terminator = match.groups()
    if code in (b"0", b"2"):
        title = body.decode("utf8", "replace").lstrip()
        marker = title[:1]
        if marker in ("✳", "◐", "◑"):
            body = (marker + " title").encode()
        elif body and body != b"Claude Code":
            body = b"title"
    elif code == b"7501":
        if body != b"?":
            fields = report(body.decode("ascii"))
            safe = []
            for key, value in fields.items():
                if key == "id":
                    value = ids.setdefault(value, f"child{len(ids) + 1}")
                elif key == "app" and value != "claude-code":
                    raise ValueError("unexpected program")
                elif key not in ("app", "state", "kind"):
                    continue  # msg and title can encode paths and user text.
                safe.append(f"{key}={value}")
            body = ":".join(safe).encode()
    else:
        return None
    return b"\x1b]" + code + b";" + body + terminator


class Observation:
    """Track root and child records independently. Silence stays unknown."""

    def __init__(self):
        self.idle_title = False
        self.root = "unknown"
        self.children = {}

    def observe(self, frame):
        match = CONTROL.fullmatch(frame)
        if not match:
            raise ValueError("incomplete frame")
        code, body, _ = match.groups()
        if code in (b"0", b"2") and body.strip():
            self.idle_title = body.lstrip().startswith("✳".encode())
        if code != b"7501" or body == b"?":
            return
        fields = report(body.decode("ascii"))
        state = fields["state"]
        if state == "blocked" and "kind" in fields:
            state += ":" + fields["kind"]
        if "id" not in fields:
            self.root = "unknown" if state == "clear" else state
        elif state == "clear":
            self.children.pop(fields["id"], None)
        else:
            self.children[fields["id"]] = state

    def snapshot(self, background):
        legacy = "working"
        if self.idle_title:
            legacy = "awaiting_process" if background else "waiting_input"
        return [legacy, self.root, self.children.copy()]
