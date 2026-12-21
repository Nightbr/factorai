"""Offline checks for the native workload's acceptance rules."""

import os
import runpy
import select
import signal
import subprocess
import sys
import termios
import time
import tty
import unittest
from pathlib import Path

bench = runpy.run_path(str(Path(__file__).with_name("terminal-bench.py")))


class TerminalBenchTests(unittest.TestCase):
    def test_nearest_rank_keeps_the_worst_sample(self):
        self.assertEqual(
            bench["distribution"](range(100, 0, -1)), {"p50": 50, "p95": 95, "p99": 99, "max": 100}
        )
        for invalid in ([], [1, float("nan")], [-1, 0]):
            with self.assertRaises(ValueError):
                bench["distribution"](invalid)

    def test_decode_ignores_app_logs_and_preserves_counters(self):
        rows = list(
            bench["decode"](
                [
                    "other log line",
                    'QA_TERMINAL 5 64 128 2 {"phase":"idle","drift":[1, 2]}',
                ]
            )
        )
        self.assertEqual(
            rows,
            [
                {
                    "wakes": 5,
                    "readerPeak": 64,
                    "emittedBytes": 128,
                    "events": 2,
                    "phase": "idle",
                    "drift": [1, 2],
                }
            ],
        )

    def test_output_must_be_consumed_in_order(self):
        feed = {"bytes": 4, "consumed": 4, "hash": bench["digest"](b"OK\r\n")}
        bench["check_feed"](feed, b"OK\r\n")
        with self.assertRaises(ValueError):
            bench["check_feed"](feed, b"KO\r\n")
        with self.assertRaises(ValueError):
            bench["check_feed"](dict(feed, consumed=3), b"OK\r\n")

    def test_producer_controls_line_endings_on_a_real_pty(self):
        # P9 (#166). The kernel fault is intermittent. Check its precondition
        # as well as the actual bytes, so this also fails on a clean old run.
        producer = Path(__file__).with_name("terminal-producer.py")
        master, slave = os.openpty()
        try:
            # Queue input without echo before the child starts, but leave
            # newline conversion on for the producer to turn off itself.
            tty.setraw(slave, termios.TCSANOW)
            attrs = termios.tcgetattr(slave)
            attrs[1] = termios.OPOST | termios.ONLCR
            termios.tcsetattr(slave, termios.TCSANOW, attrs)
            with subprocess.Popen(
                [sys.executable, producer], stdin=slave, stdout=slave, start_new_session=True,
                env={"LC_ALL": "C"},
            ) as child:
                try:
                    os.write(master, b"?!?")
                    data = bytearray()
                    deadline = time.monotonic() + 20
                    while not data.endswith(b"1000000\r\nOK\r\n"):
                        remaining = deadline - time.monotonic()
                        self.assertTrue(
                            remaining > 0 and select.select([master], [], [], remaining)[0],
                            "timeout waiting for the synthetic replay",
                        )
                        data.extend(os.read(master, 8192))
                        self.assertLessEqual(len(data), 7888896 + 8)
                    self.assertFalse(termios.tcgetattr(slave)[1] & termios.OPOST)
                finally:
                    if child.poll() is None:
                        os.killpg(child.pid, signal.SIGTERM)
        finally:
            os.close(slave)
            os.close(master)
        expected = subprocess.check_output(
            ["/usr/bin/seq", "-f", "%.0f", "1", "1000000"], env={"LC_ALL": "C"}
        ).replace(b"\n", b"\r\n")
        self.assertEqual(len(data), 7888896 + 8)
        self.assertTrue(data == b"OK\r\n" + expected + b"OK\r\n")

    def test_replay_diagnosis_is_optional_but_mismatches_are_fatal(self):
        check = bench["check_replay"]
        seq = b"1\r\n"
        prefix = b"OK\r\n"
        foreground = dict(bytes=7, consumed=7, hash=bench["digest"](prefix + seq))
        loaded = dict(emittedBytes=100)
        busy = dict(emittedBytes=103, foreground=foreground)
        check(loaded, busy, prefix, seq, False)
        with self.assertRaisesRegex(ValueError, "reader mismatch"):
            check(loaded, busy, prefix, seq, True)
        stage = dict(bytes=3, hash=bench["digest"](seq), repeatedCr=0, firstRepeatedCrAt=None)
        busy["replay"] = dict(reader=stage, flusher=stage)
        check(loaded, busy, prefix, seq, True)
        for name in ("reader", "flusher"):
            for bad in (dict(stage, hash=0), dict(stage, bytes=4, repeatedCr=1, firstRepeatedCrAt=2)):
                with self.assertRaisesRegex(ValueError, name + " mismatch"):
                    check(loaded, dict(busy, replay={**busy["replay"], name: bad}), prefix, seq, True)
        with self.assertRaisesRegex(ValueError, "length mismatch"):
            check(loaded, dict(busy, emittedBytes=104), prefix, seq, False)
        with self.assertRaisesRegex(ValueError, "corrupt PTY output"):
            check(loaded, dict(busy, foreground=dict(foreground, hash=0)), prefix, seq, True)

    def test_short_process_can_beat_spawn_but_exit_must_follow_data(self):
        check = bench["check_short"]
        check({"text": "short\r\n", "order": ["data", "exit:0", "spawn"]})
        with self.assertRaisesRegex(ValueError, "overtook"):
            check({"text": "short\r\n", "order": ["spawn", "exit:0", "data"]})
        with self.assertRaisesRegex(ValueError, "lost"):
            check({"text": "", "order": ["spawn", "exit:0"]})

    def test_pressure_requires_saturation_reserve_and_a_complete_drain(self):
        check = bench["check_pressure"]
        pressure = {"blocked": 1536 * 1024, "echoMs": 17}
        peak = {"windowPeak": 2 * 1024 * 1024, "streamPeak": 512 * 1024}
        drained = {"charged": 0, "pending": 0, "streams": [{}] * 9}
        check(pressure, drained, [peak])
        for key in peak:
            with self.assertRaisesRegex(ValueError, "over output budget"):
                check(pressure, drained, [peak, {**peak, key: peak[key] + 1}])
        for bad in (dict(pressure, blocked=0), dict(pressure, echoMs=5000)):
            with self.assertRaisesRegex(ValueError, "missing saturation"):
                check(bad, drained, [peak])
        for bad in (dict(drained, pending=1), dict(drained, charged=1), dict(drained, streams=[])):
            with self.assertRaisesRegex(ValueError, "incomplete pressure drain"):
                check(pressure, bad, [peak])

    def test_pairs_reverse_order_and_default_stays_on_events(self):
        schedule = bench["schedule"]
        self.assertEqual(list(schedule(2, False)), ["event", "event"])
        self.assertEqual(list(schedule(2, True)), ["event", "channel", "channel", "event"])

    def test_transport_proof_spans_both_renderers(self):
        check = bench["check_transport"]
        held = dict(events=7, raw=7, small=4, large=3, charged=23, bytes=23)
        end = dict(events=9, raw=9, small=2, large=0, cancelled=True, charged=0)
        check("channel", held, end)
        check("event", dict(held, raw=0, small=0, large=0), dict(end, raw=0, small=0))
        for bad in (dict(end, small=1), dict(end, raw=8), dict(end, cancelled=False),
                    dict(end, charged=4)):
            with self.assertRaises(ValueError):
                check("channel", held, bad)
        with self.assertRaises(ValueError):
            check("channel", dict(held, small=7, large=0), end)
        with self.assertRaises(ValueError):
            check("event", held, end)

    def test_cpu_uses_phase_deltas(self):
        cpu = bench["cpu_per_chunk"]
        start = dict(events=5, sendNs=5000, rendererNs=8000)
        end = dict(events=7, sendNs=7000, rendererNs=13000)
        self.assertEqual(cpu(start, end), dict(chunks=2, sendUs=1, rendererUs=2.5))
        with self.assertRaises(ValueError):
            cpu(start, start)

    def test_typing_deltas_pair_each_draw_with_its_own_input(self):
        # The slowest consumption and the longest wait for a draw are different keys.
        draws = [dict(start=i * 100, drawMs=25, seenMs=42) for i in range(30)]
        phase = dict(samples=[[9, 20, 45], [1, 2, 45]] * 15, draws=draws)
        stats = bench["typing_stats"](phase)
        self.assertEqual(stats["consumeToDrawMs"]["p95"], 23)
        self.assertEqual(stats["drawToProbeMs"]["p50"], 17)
        self.assertEqual(stats["probeToTimerMs"]["max"], 3)
        self.assertEqual(stats["frameMs"]["p95"], 45)
        for bad in (dict(drawMs=19), dict(seenMs=24), dict(seenMs=46), dict(start=-1)):
            with self.assertRaisesRegex(ValueError, "out-of-order"):
                bench["typing_stats"](dict(phase, draws=[dict(draws[0], **bad)] + draws[1:]))
        with self.assertRaisesRegex(ValueError, "incomplete"):
            bench["typing_stats"](dict(phase, draws=draws[:-1]))

    def test_early_exit_with_success_code_is_incomplete(self):
        run = {"exit": 0, "rssKiB": [100], "records": [{"phase": "short"}, {"phase": "complete"}]}
        with self.assertRaisesRegex(ValueError, "incomplete phases"):
            bench["summarize"](run)


if __name__ == "__main__":
    unittest.main()
