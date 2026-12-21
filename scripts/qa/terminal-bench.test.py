"""Offline checks for the native workload's acceptance rules."""

import runpy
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

    def test_early_exit_with_success_code_is_incomplete(self):
        run = {"exit": 0, "rssKiB": [100], "records": [{"phase": "short"}, {"phase": "complete"}]}
        with self.assertRaisesRegex(ValueError, "incomplete phases"):
            bench["summarize"](run)


if __name__ == "__main__":
    unittest.main()
