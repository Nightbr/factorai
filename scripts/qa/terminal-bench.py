#!/usr/bin/env python3
"""Measure the native PTY path. See specs/10-performance.md P9."""

import argparse
import datetime
import json
import math
import os
import platform
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def output(*args):
    return subprocess.check_output(args, cwd=ROOT, text=True).strip()


def capture(binary, transport, diagnose=False):
    with tempfile.TemporaryDirectory(prefix="factorai-bench-") as tmp:
        home = Path(tmp).resolve()
        checkout = home / "checkout"
        checkout.mkdir()
        (home / ".claude").mkdir()
        producer = home / "producer"
        producer.write_text(
            f"#!{sys.executable}\n" + Path(__file__).with_name("terminal-producer.py").read_text()
        )
        producer.chmod(0o700)
        env = {
            k: os.environ[k]
            for k in (
                "DISPLAY",
                "WAYLAND_DISPLAY",
                "XDG_RUNTIME_DIR",
                "XAUTHORITY",
                "DBUS_SESSION_BUS_ADDRESS",
                "TMPDIR",
                "LANG",
                "WEBKIT_DISABLE_DMABUF_RENDERER",
            )
            if k in os.environ
        }
        env.update(
            HOME=str(home),
            CFFIXED_USER_HOME=str(home),
            FACTORAI_BENCH_HOME=str(home),
            FACTORAI_BENCH_TRANSPORT=transport,
            CLAUDE_CONFIG_DIR=str(home / ".claude"),
            CODEX_HOME=str(home / ".codex"),
            XDG_DATA_HOME=str(home / "data"),
            XDG_CACHE_HOME=str(home / "cache"),
            XDG_CONFIG_HOME=str(home / "config"),
            PATH="/usr/bin:/bin",
            SHELL="/bin/sh",
            LC_ALL="C",
            RUST_LOG="warn",
        )
        if diagnose:
            env["FACTORAI_BENCH_DIAGNOSE"] = "1"
        subprocess.run(["git", "init", "-q", str(checkout)], env=env, check=True)
        rss = []
        with (home / "log").open("w+") as log:
            app = subprocess.Popen(
                [binary],
                cwd=home,
                stdout=log,
                stderr=subprocess.STDOUT,
                env=env,
                start_new_session=True,
            )
            deadline = time.monotonic() + 90
            try:
                while app.poll() is None and time.monotonic() < deadline:
                    result = subprocess.run(
                        ["ps", "-o", "rss=", "-p", str(app.pid)],
                        capture_output=True,
                        text=True,
                        check=False,
                    )
                    if result.stdout.strip().isdigit():
                        rss.append(int(result.stdout))
                    time.sleep(0.5)
            finally:
                # The driver normally calls app_quit_confirmed. On timeout or
                # interruption closing the PTY masters also hangs up their slaves.
                if app.poll() is None:
                    os.killpg(app.pid, signal.SIGKILL)
                    app.wait()
            log.seek(0)
            rows = list(decode(log))
            if app.returncode or not rows:
                log.seek(0)
                print(log.read()[-1500:], file=sys.stderr)
            return {
                "transport": transport, "diagnose": diagnose, "exit": app.returncode,
                "rssKiB": rss, "records": rows,
            }


def decode(log):
    for line in log:
        if line.startswith("QA_TERMINAL "):
            _, wakes, peak, size, chunks, payload = line.split(" ", 5)
            yield dict(
                json.loads(payload),
                wakes=int(wakes),
                readerPeak=int(peak),
                emittedBytes=int(size),
                events=int(chunks),
            )


def distribution(values):
    ordered = sorted(values)
    if not ordered or not all(math.isfinite(x) and x >= 0 for x in ordered):
        raise ValueError("missing or invalid timing samples")
    return {
        f"p{p}" if p < 100 else "max": round(ordered[math.ceil(len(ordered) * p / 100) - 1], 3)
        for p in (50, 95, 99, 100)
    }


def digest(data):
    value = 2166136261
    for byte in data:
        value = ((value ^ byte) * 16777619) & 0xFFFFFFFF
    return value


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def check_feed(feed, expected):
    require(
        feed["bytes"] == feed["consumed"] == len(expected) and feed["hash"] == digest(expected),
        "missing or corrupt PTY output",
    )


def check_replay(loaded, busy, prefix, seq, diagnose):
    # The Rust probes start after the typing phase. The xterm digest includes
    # the typing prefix. Never normalize the observed bytes (#166).
    foreground = busy["foreground"]
    expected = len(seq)
    sent = busy["emittedBytes"] - loaded["emittedBytes"]
    consumed = foreground["consumed"] - len(prefix)
    if diagnose:
        replay = busy.get("replay", {})
        reference = dict(bytes=expected, hash=digest(seq), repeatedCr=0, firstRepeatedCrAt=None)
        for stage in ("reader", "flusher"):
            observed = replay.get(stage)
            require(observed == reference,
                    f"replay {stage} mismatch, expected {reference}, observed {observed}, "
                    f"sent {sent}, consumed {consumed}")
    require(sent == consumed == expected,
            f"replay length mismatch, expected {expected}, sent {sent}, consumed {consumed}")
    check_feed(foreground, prefix + seq)


def check_short(short):
    order = short["order"]
    require(
        short["text"] == "short\r\n" and sorted(order) == ["data", "exit:0", "spawn"],
        "short process lost output or exit",
    )
    require(order.index("data") < order.index("exit:0"), "exit overtook final data")


def check_pressure(pressure, drained, records):
    require(all(r["windowPeak"] <= 2 * 1024 * 1024 and r["streamPeak"] <= 512 * 1024
                for r in records), "over output budget")
    require(1536 * 1024 - 8192 <= pressure["blocked"] <= 1536 * 1024
            and 0 <= pressure["echoMs"] < 5000, "missing saturation or focused echo")
    require(drained["pending"] == drained["charged"] == 0 and len(drained["streams"]) == 9,
            "incomplete pressure drain")


def schedule(runs, compare):
    for i in range(runs):
        if not compare:
            yield "event"
        else:
            yield from (("channel", "event") if i % 2 else ("event", "channel"))


def check_transport(transport, held, complete):
    # The JS counters restart on reload. Rust counters span both renderers.
    raw = transport == "channel"
    if raw:
        require(held["small"] > 0 and held["large"] > 0, "missing raw size class")
    for record, start in ((held, 0), (complete, held["events"])):
        sent = record["events"] if raw else 0
        received = record["small"] + record["large"]
        require(record["raw"] == sent and received == (sent - start if raw else 0),
                "transport mismatch or undelivered channel frame")
    require(held["charged"] == held["bytes"] == len(b"\xe2\x82\xac\x1b]0;bench\x07replayed\r\n")
            and complete["cancelled"] and complete["charged"] == 0,
            "incomplete reload or shell cancellation")


def cpu_per_chunk(start, end):
    chunks = end["events"] - start["events"]
    require(chunks > 0, "no chunks in measured phase")
    cpu = {"chunks": chunks}
    for clock in ("sendNs", "rendererNs"):
        if clock == "rendererNs" and (start.get(clock) is None or end.get(clock) is None):
            continue
        elapsed = end[clock] - start[clock]
        require(elapsed > 0, "missing CPU time")
        cpu[clock[:-2] + "Us"] = round(elapsed / chunks / 1000, 3)
    return cpu


def typing_stats(phase):
    # Keep the original three distributions. A difference of percentiles
    # would mix different inputs, especially when the first echo stalls.
    samples, draws = phase["samples"], phase["draws"]
    require(len(draws) == len(samples) == 30, "incomplete typing samples")
    rows = []
    previous_end = 0
    for sample, draw in zip(samples, draws):
        require(len(sample) == 3, "missing typing stage")
        echo, consumed, frame = sample
        start, rendered, seen = draw["start"], draw["drawMs"], draw["seenMs"]
        require(math.isfinite(start) and previous_end <= start
                and 0 <= echo <= consumed <= rendered <= seen <= frame,
                "out-of-order typing stage")
        rows.append((echo, consumed, frame, rendered, rendered - consumed,
                     seen - rendered, frame - seen))
        previous_end = start + frame
    names = ("echoMs", "consumedMs", "frameMs", "drawMs", "consumeToDrawMs", "drawToProbeMs",
             "probeToTimerMs")
    return dict(zip(names, map(distribution, zip(*rows))))


def summarize(run):
    records = run["records"]
    names = [r["phase"] for r in records]
    require(run["exit"] == 0 and run["rssKiB"], "app failed or RSS unavailable")
    require(
        names == ["short", "ready", "idle", "quiet", "switches", "loaded",
                  "busy", "pressure", "drained", "held", "complete"],
        f"incomplete phases: {names}",
    )
    short, ready, idle, quiet, switches, loaded, busy, pressure, drained, held, complete = records
    check_transport(run["transport"], held, complete)
    check_short(short)
    duration = idle["at"] - ready["at"]
    require(duration >= 1990 and idle["emittedBytes"] == ready["emittedBytes"], "not idle")
    require(all(r["drift"] for r in records[2:7]), "missing timer samples")
    require(busy["busyMs"] > 0 and loaded["loadMs"] > 0, "missing elapsed time")
    require(len(switches["switches"]) == 18, "missing pooled switches")
    stats = {
        "idleWakeupsPerSec": round(1000 * (idle["wakes"] - ready["wakes"]) / duration, 1),
        "switchFrameMs": distribution(switches["switches"]),
        "timerDriftMs": distribution([d for r in records[2:7] for d in r["drift"]]),
        "busyMs": round(busy["busyMs"], 2),
        "busyMiBPerSec": round(7888896 * 1000 / busy["busyMs"] / (1024 * 1024), 3),
        "cpuPerChunk": {
            "quiet": cpu_per_chunk(idle, quiet),
            "loaded": cpu_per_chunk(switches, loaded),
            "busy": cpu_per_chunk(loaded, busy),
        },
        "appPeakKiB": max(run["rssKiB"]),
        "readerPeakBytes": max(r["readerPeak"] for r in records[:7]),
        "xtermPeakBytes": max(r["peak"] for r in records[:7]),
    }
    active = b"OK\r\n"
    for phase in (quiet, loaded):
        stats[phase["phase"]] = typing_stats(phase)
        for i in range(len(phase["samples"])):
            active += b"#%d=%c\r\n" % (len(active), 97 + i % 26)
    check_feed(loaded["foreground"], active)
    streams = loaded["streams"]
    require(len(streams) == len(loaded["during"]) == 9, "missing background stream")
    check_pressure(pressure, drained, records)
    burst = b"".join(b"%06d" % i + b"p" * 1016 + b"\r\n" for i in range(768)) + b"DRAINED\r\n"
    for index, (feed, moved) in enumerate(zip(streams, loaded["during"])):
        # OK + CRLF, then numbered blocks, then six digits + " END" + CRLF.
        blocks = (feed["bytes"] - 16) // 1024
        # Allow scheduling jitter but reject a run with mostly idle peers.
        require(
            moved >= 0.7 * loaded["loadMs"] / 20 * 1024 and 0 < blocks <= 10000,
            "inactive or invalid stream",
        )
        payload = b"".join(b"%06d" % i + b"x" * 1016 + b"\r\n" for i in range(blocks))
        initial = b"OK\r\n" + payload + b"%06d END\r\n" % blocks
        check_feed(feed, initial)
        check_feed(drained["streams"][index], initial + burst)
    seq = subprocess.check_output(
        ["/usr/bin/seq", "-f", "%.0f", "1", "1000000"], env={"LC_ALL": "C"}
    ).replace(b"\n", b"\r\n")
    require(seq.count(b"\n") == 1000000, "unexpected seq output")
    check_replay(loaded, busy, active, seq, run.get("diagnose", False))
    check_feed(drained["foreground"], active + seq + b"OK\r\n")
    feeds = streams + [busy["foreground"]]
    require(
        busy["pending"] == 0
        and sum(f["bytes"] for f in feeds) == busy["emittedBytes"] - short["emittedBytes"]
        and sum(f["writes"] for f in feeds) == busy["events"] - short["events"],
        "unaccounted delivery or outstanding writes",
    )
    stats["overProposedTarget"] = {
        "loadedFrame50ms": sum(s[2] > 50 for s in loaded["samples"]),
        "switchFrame33ms": sum(s > 33 for s in switches["switches"]),
        "timerDrift100ms": sum(d > 100 for r in records[2:7] for d in r["drift"]),
        "busy3000ms": busy["busyMs"] > 3000,
    }
    return stats


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runs", type=int, default=3)
    parser.add_argument("--out", type=Path, default=ROOT / "target/terminal-bench.json")
    parser.add_argument("--compare", action="store_true", help="alternate event/channel pairs")
    parser.add_argument("--diagnose", action="store_true",
                        help="trace synthetic replay integrity, unsuitable for timing comparisons")
    args = parser.parse_args()
    if args.runs < 1:
        parser.error("--runs must be positive")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    metadata = json.loads(output("cargo", "metadata", "--no-deps", "--format-version=1"))
    binary = Path(metadata["target_directory"]) / "release" / "factorai"
    report = {
        "utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "commit": output("git", "rev-parse", "HEAD"),
        "dirty": bool(output("git", "status", "--porcelain")),
        "machine": [platform.system(), platform.release(), platform.machine(), os.cpu_count()],
        "cpu": output("sysctl", "-n", "machdep.cpu.brand_string")
        if sys.platform == "darwin"
        else platform.processor() or platform.machine(),
        "webview": "WKWebView / macOS " + platform.mac_ver()[0]
        if sys.platform == "darwin"
        else "WebKitGTK " + output("pkg-config", "--modversion", "webkit2gtk-4.1"),
        "rust": output("rustc", "--version"),
        "build": "tauri release --no-bundle --features terminal-bench",
        "workload": "10 PTYs, 9 x 1024 bytes every 20 ms, 30 keys per lane, 18 switches, seq 1..1000000",
        "repetitions": args.runs,
        "sampleColumns": ["ptyEchoMs", "xtermConsumedMs", "frameProxyMs"],
        "rssScope": "app PID only, sampled every 500 ms",
        "units": "times in ms unless labelled, CPU per chunk in us, queue peaks in bytes",
        "runs": [],
    }
    subprocess.run(
        [
            "pnpm",
            "--filter",
            "@factorai/desktop",
            "tauri",
            "build",
            "--no-bundle",
            "--features",
            "terminal-bench",
            "--config",
            '{"identifier":"dev.factorai.bench"}',
        ],
        cwd=ROOT,
        env=dict(os.environ, VITE_TERMINAL_BENCH="1"),
        check=True,
    )
    order = list(schedule(args.runs, args.compare))
    for i, transport in enumerate(order):
        print(f"Run {i + 1}/{len(order)} ({transport})", flush=True)
        run = capture(binary, transport, args.diagnose)
        report["runs"].append(run)
        try:
            run["summary"] = summarize(run)
            print(json.dumps(run["summary"], indent=2))
        except (ValueError, KeyError) as exc:
            run["rejected"] = str(exc)
            raise SystemExit(f"Rejected: {exc}. See {args.out}") from exc
        finally:
            args.out.write_text(json.dumps(report, indent=2) + "\n")
    print(args.out)


def terminate(signum, _frame):
    # Unwind capture's finally block even when a supervisor stops the runner.
    raise SystemExit(128 + signum)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, terminate)
    main()
