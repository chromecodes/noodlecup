#!/usr/bin/env python3
"""Single-process POSIX PTY bridge for Noodlecup terminals.

stdin: JSON lines {"type":"input","data":"..."} or {"type":"resize","cols":N,"rows":N}
stdout: binary frames (4-byte BE body length, 1-byte type, payload)
  type 1 = raw PTY output bytes
  type 2 = exit event, payload is UTF-8 JSON {"code": <int|null>}
"""
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios
import time

FRAME_OUTPUT = 1
FRAME_EXIT = 2


def clamp(value, low, high, fallback):
    try:
        number = int(value)
    except (TypeError, ValueError):
        return fallback
    return max(low, min(high, number))


def set_winsize(fd, cols, rows):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def emit(ftype, payload):
    try:
        out = sys.stdout.buffer
        out.write(struct.pack(">IB", len(payload) + 1, ftype))
        out.write(payload)
        out.flush()
        return True
    except OSError:
        return False


def main():
    if len(sys.argv) >= 5 and sys.argv[1] == "--exec":
        cols = clamp(sys.argv[2], 2, 500, 80)
        rows = clamp(sys.argv[3], 1, 200, 24)
        exec_path = sys.argv[4]
        exec_argv = [exec_path, *sys.argv[5:]]
    else:
        shell = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] else (os.environ.get("SHELL") or "/bin/sh")
        cols = clamp(sys.argv[2] if len(sys.argv) > 2 else 80, 2, 500, 80)
        rows = clamp(sys.argv[3] if len(sys.argv) > 3 else 24, 1, 200, 24)
        exec_path = shell
        exec_argv = [shell, "-i"]
    env = os.environ.copy()
    env["TERM"] = env.get("TERM") or "xterm-256color"

    pid, master = pty.fork()
    if pid == 0:
        try:
            os.execvpe(exec_path, exec_argv, env)
        except BaseException:
            os._exit(127)
    try:
        set_winsize(master, cols, rows)
    except OSError:
        pass

    shutdown = False

    def on_signal(_signum, _frame):
        nonlocal shutdown
        shutdown = True

    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(sig, on_signal)

    stdin_fd = sys.stdin.fileno()
    buf = b""
    stdin_eof = master_eof = False
    status = None
    deadline = 0.0
    killed = False

    while status is None:
        if shutdown and deadline == 0.0:
            deadline = time.monotonic() + 0.25
            try:
                os.killpg(pid, signal.SIGHUP)
            except (ProcessLookupError, PermissionError):
                pass
            try:
                os.close(master)
            except OSError:
                pass
            master_eof = True
        if deadline > 0.0 and not killed and time.monotonic() >= deadline:
            killed = True
            for kill in (lambda: os.killpg(pid, signal.SIGKILL), lambda: os.kill(pid, signal.SIGKILL)):
                try:
                    kill()
                except (ProcessLookupError, PermissionError):
                    pass
        try:
            reaped, wait_status = os.waitpid(pid, os.WNOHANG)
        except ChildProcessError:
            reaped, wait_status = pid, 0
        if reaped == pid:
            status = wait_status
            break

        fds = []
        if not master_eof:
            fds.append(master)
        if not stdin_eof and deadline == 0.0:
            fds.append(stdin_fd)
        timeout = 0.05
        if deadline > 0.0 and not killed:
            timeout = max(0.0, min(timeout, deadline - time.monotonic()))
        if fds:
            try:
                ready, _, _ = select.select(fds, [], [], timeout)
            except (InterruptedError, OSError):
                ready = []
        else:
            time.sleep(min(timeout, 0.02))
            ready = []

        if stdin_fd in ready:
            try:
                chunk = os.read(stdin_fd, 65536)
            except OSError:
                chunk = b""
            if not chunk:
                stdin_eof = True
                shutdown = True
            else:
                buf += chunk
                while b"\n" in buf:
                    line, buf = buf.split(b"\n", 1)
                    try:
                        msg = json.loads(line.decode("utf-8"))
                    except (ValueError, UnicodeDecodeError):
                        continue
                    if not isinstance(msg, dict):
                        continue
                    kind = msg.get("type")
                    if kind == "input" and isinstance(msg.get("data"), str) and msg["data"]:
                        try:
                            os.write(master, msg["data"].encode("utf-8"))
                        except OSError:
                            pass
                    elif kind == "resize" and not master_eof:
                        c = clamp(msg.get("cols"), 2, 500, cols)
                        r = clamp(msg.get("rows"), 1, 200, rows)
                        try:
                            set_winsize(master, c, r)
                        except OSError:
                            pass

        if master in ready:
            try:
                data = os.read(master, 65536)
            except OSError:
                data = b""
            if data:
                if not emit(FRAME_OUTPUT, data):
                    shutdown = True
            else:
                master_eof = True

    if deadline == 0.0:
        while True:
            try:
                ready, _, _ = select.select([master], [], [], 0)
            except (InterruptedError, OSError):
                break
            if not ready:
                break
            try:
                data = os.read(master, 65536)
            except OSError:
                break
            if not data or not emit(FRAME_OUTPUT, data):
                break
        try:
            os.close(master)
        except OSError:
            pass

    code = None
    try:
        raw = os.waitstatus_to_exitcode(status) if status is not None else None
        code = raw if raw is not None and raw >= 0 else None
    except ValueError:
        pass
    emit(FRAME_EXIT, json.dumps({"code": code}).encode("utf-8"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
