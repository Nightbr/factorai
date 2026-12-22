"""The only background command in the disposable OSC 7501 workspace."""

import os
import socket
import sys
import time
import unittest
from pathlib import Path


def wait():
    Path("running").write_text(str(os.getpid()))
    deadline = time.monotonic() + 25
    while not Path("finish").exists():
        if time.monotonic() > deadline:
            raise TimeoutError("probe did not release this task")
        time.sleep(0.05)


class Background(unittest.TestCase):
    def test_workspace(self):
        wait()
        self.assertTrue(Path("task.py").is_file())


if __name__ == "__main__":
    if sys.argv[1:] == ["server"]:
        with socket.socket() as server:
            # A fixed port: one the kernel picks is not a server (ADR-0100).
            server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            server.bind(("127.0.0.1", 18417))
            server.listen()
            wait()
    else:
        unittest.main(argv=[sys.argv[0]])
