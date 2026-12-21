"""Local stand-in for the agent CLI, only inside terminal-bench.py's PTYs."""

import os
import select
import subprocess
import sys
import termios
import tty

if "--version" in sys.argv:
    print("0.0.0 (terminal benchmark)")
    sys.exit()
if sys.argv[-1] == "short":
    print("short")
    sys.exit()

# Explicit CRLF so both seq and the producer have the same on-wire bytes.
tty.setraw(0, termios.TCSANOW)
attrs = termios.tcgetattr(0)
attrs[1] = termios.OPOST | termios.ONLCR
termios.tcsetattr(0, termios.TCSANOW, attrs)
sent = 0


def send(data):
    global sent
    sys.stdout.buffer.write(data + b"\n")
    sys.stdout.buffer.flush()
    sent += len(data) + 2


if sys.argv[-1] == "footer":
    send(b"READY")
    for fragment in (b"\xe2", b"\x82\xac\x1b]0;ben", b"ch\x07replayed\n"):
        if os.read(0, 1) != b"+":
            sys.exit(1)
        os.write(1, fragment)

while True:
    key = os.read(0, 1)
    if not key:
        break
    if key == b"?":
        send(b"OK")
    elif key == b">":
        block = 0
        while not select.select([0], [], [], 0.02)[0]:
            send(b"%06d" % block + b"x" * 1016)
            block += 1
        if os.read(0, 1) != b"<":
            break
        send(b"%06d END" % block)
    elif key == b"~":
        for block in range(768):
            send(b"%06d" % block + b"p" * 1016)
        send(b"DRAINED")
    elif key == b"!":
        # macOS defaults to scientific notation near the end of this range.
        subprocess.run(["/usr/bin/seq", "-f", "%.0f", "1", "1000000"], check=True)
    else:
        send(b"#%d=" % sent + key)
