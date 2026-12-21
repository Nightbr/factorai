"""Offline OSC 7501 replay. No CLI, network, terminal input or agent turns."""

import json
import unittest
from pathlib import Path

from osc_status import CONTROL, REPLY, Observation, Scanner, sanitize

FIXTURES = Path(__file__).resolve().parents[2] / "tests/fixtures/osc-7501"
QUERY = b"\x1b]7501;?\x07"


def frames(data, width):
    scanner = Scanner()
    for start in range(0, len(data), width):
        for match in scanner.feed(data[start : start + width]):
            yield match.group()


class Replay(unittest.TestCase):
    def test_capture_matrix(self):
        cases = {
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
        }
        for platform in ("mac", "linux"):
            doc = json.loads((FIXTURES / f"{platform}.json").read_text())
            self.assertCountEqual(
                [(run["case"], run["answer"]) for run in doc["runs"]],
                [(case, answer) for case in cases for answer in (True, False)],
            )
            control = json.loads((FIXTURES / f"control-{platform}.json").read_text())
            self.assertEqual(control["version"], "2.1.294")
            self.assertEqual(len(control["runs"]), 1)
        for case in ("permission", "question"):
            live = json.loads((FIXTURES / f"live-{case}.json").read_text())
            self.assertEqual(live["source"], "live")
            self.assertEqual(
                [(r["case"], r["answer"]) for r in live["runs"]], [(case, False), (case, True)]
            )

    def test_wire_and_checkpoints(self):
        for path in sorted(FIXTURES.glob("*.json")):
            doc = json.loads(path.read_text())
            for run in doc["runs"]:
                with self.subTest(path=path.name, case=run["case"], answer=run["answer"]):
                    self.check_run(run, doc["version"] == "2.1.294")

    def check_run(self, run, unsupported):
        events = run["events"]
        times = [e[0] for e in events]
        self.assertEqual(times, sorted(times))
        output = [e[2].encode() for e in events if e[1] == "out"]
        self.assertEqual(output.count(QUERY), 0 if unsupported else 1)
        replies = [e[2].encode() for e in events if e[1] == "in"]
        negotiated = run["answer"] and not unsupported
        self.assertEqual(replies, [REPLY] if negotiated else [])
        if negotiated:
            query = next(i for i, e in enumerate(events) if e[1:] == ["out", QUERY.decode()])
            self.assertEqual(events[query + 1][1:], ["in", REPLY.decode()])
        # Replay reads containing an entire run, partial multibyte glyphs and
        # arbitrary cuts. No recorded replies go back into the output parser.
        data = b"".join(output)
        for width in (1, 7, len(data)):
            self.assertEqual(list(frames(data, width)), output)
        state = Observation()
        checks = {}
        ids = {}
        for _, tag, *args in events:
            if tag == "out":
                frame = args[0].encode()
                self.assertEqual(sanitize(CONTROL.fullmatch(frame), ids), frame)
                state.observe(frame)
            elif tag == "check":
                label, background, *expected = args
                self.assertEqual(state.snapshot(background), expected, label)
                checks[label] = expected
                if not negotiated:
                    self.assertEqual(expected[1:], ["unknown", {}])
        if not negotiated:
            return
        self.assertEqual(checks.get("ready", checks.get("resumed")), ["working", "idle", {}])
        self.assertEqual(checks["turn"][1], "working")
        case = run["case"]
        if "dismissed" in checks:
            kind = "question" if case.startswith("question") else "permission"
            self.assertEqual(checks[kind][1], "blocked:" + kind)
            if case in ("approval-test", "question-test", "finish-first"):
                self.assertEqual(checks[kind][2], {"child1": "working"})
            if case == "finish-first":
                self.assertEqual(checks["finished-before-dismiss"][1:], ["blocked:permission", {}])
            else:
                self.assertEqual(checks["dismissed"][1], "idle")
        if case in ("test", "server"):
            self.assertEqual(checks["result"][1:], ["working", {"child1": "working"}])
        if case == "agent":
            self.assertTrue(
                any(b"id=child1" in frame and b"state=working" in frame for frame in output)
            )
        if case == "compact":
            self.assertEqual(checks["compacted"][1:], ["done", {}])
        if "settled" in checks:
            self.assertEqual(checks["settled"][1:], ["done", {}])

    def test_child_cannot_answer_or_clear_a_parent_question(self):
        # Synthetic orderings. Claude actually sent clear rather than done.
        blocked = b"\x1b]7501;state=blocked:kind=question\x07"
        active = b"\x1b]7501;id=child:state=working\x1b\\"
        done = b"\x1b]7501;id=child:state=done\x07"
        for data in (blocked + active + done, active + done + blocked):
            for width in (1, len(data)):
                state = Observation()
                for frame in frames(data, width):
                    state.observe(frame)
                self.assertEqual(state.root, "blocked:question")
                self.assertEqual(state.children, {"child": "done"})
        state = Observation()
        state.observe(active)
        self.assertEqual(state.root, "unknown")
        state.observe(blocked)
        state.observe(b"\x1b]7501;state=clear\x07")
        self.assertEqual(state.root, "unknown")

    def test_redact_and_preserve_terminators(self):
        for end in (b"\x07", b"\x1b\\"):
            title = b"\x1b]2;private path" + end
            child = b"\x1b]7501;id=opaque:state=working:msg=YWJj:title=YWJj" + end
            data = title + child
            for cut in range(1, len(data)):
                scanner = Scanner()
                ids = {}
                self.assertEqual(
                    [
                        sanitize(m, ids)
                        for part in (data[:cut], data[cut:])
                        for m in scanner.feed(part)
                    ],
                    [b"\x1b]2;title" + end, b"\x1b]7501;id=child1:state=working" + end],
                )
        for field in (b"id=", b"id=a//b", b"id=a:id=b", b"id=/"):
            with self.assertRaises(ValueError):
                Observation().observe(b"\x1b]7501;state=done:" + field + b"\x07")


if __name__ == "__main__":
    unittest.main()
