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


def capture(binary):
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
            return {"exit": app.returncode, "rssKiB": rss, "records": rows}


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


def summarize(run):
    records = run["records"]
    names = [r["phase"] for r in records]
    require(run["exit"] == 0 and run["rssKiB"], "app failed or RSS unavailable")
    require(
        names == ["short", "ready", "idle", "quiet", "switches", "loaded", "busy", "pressure", "drained", "complete"],
        f"incomplete phases: {names}",
    )
    short, ready, idle, quiet, switches, loaded, busy, pressure, drained, _ = records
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
        "appPeakKiB": max(run["rssKiB"]),
        "readerPeakBytes": max(r["readerPeak"] for r in records[:7]),
        "xtermPeakBytes": max(r["peak"] for r in records[:7]),
    }
    active = b"OK\r\n"
    for phase in (quiet, loaded):
        samples = phase["samples"]
        require(
            len(samples) == 30 and all(len(row) == 3 and row == sorted(row) for row in samples),
            "incomplete typing samples",
        )
        for i in range(len(samples)):
            active += b"#%d=%c\r\n" % (len(active), 97 + i % 26)
        stats[phase["phase"]] = dict(
            zip(("echoMs", "consumedMs", "frameMs"), map(distribution, zip(*samples)))
        )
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
    check_feed(busy["foreground"], active + seq)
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
        "units": "times in ms, queue peaks in bytes, counts cumulative from launch",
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
    for i in range(args.runs):
        print(f"Run {i + 1}/{args.runs}", flush=True)
        run = capture(binary)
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
