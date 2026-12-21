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
# P9 (#166). Keep output raw. macOS ONLCR can produce CR CR LF under
# pressure. Supply the wire bytes here and keep the verifier independent.
tty.setraw(0, termios.TCSANOW)
sent = 0


def send(data):
    global sent
    sys.stdout.buffer.write(data + b"\r\n")
    sys.stdout.buffer.flush()
    sent += len(data) + 2


if sys.argv[-1] == "short":
    send(b"short")
    sys.exit()

if sys.argv[-1] == "footer":
    send(b"READY")
    for fragment in (b"\xe2", b"\x82\xac\x1b]0;ben", b"ch\x07replayed\r\n"):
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
        # seq supplies LF. End each formatted number with CR, including
        # the last. %.0f avoids scientific notation on macOS.
        subprocess.run(["/usr/bin/seq", "-f", "%.0f\r", "1", "1000000"], check=True)
    else:
        send(b"#%d=" % sent + key)
