"""
Q38's Python runner, for the Docker setup (compose.yaml, service python-runner).

The container is the sandbox: no network at all, a read-only root, and only
./workspace/model mounted (at /work). This service listens on a Unix socket on
a volume it shares with the q38 container, and runs one script at a time:

  GET  /status   which Python and packages are here
  POST /run      {"path": "phase0/x.py", "args": [...], "timeout": 60}
                 or {"code": "print(1)"}
                 -> {"ok", "exit", "ms", "timedOut", "stdout", "stderr", "files"}

It starts as root only to own the socket's folder; every run drops to RUN_UID
(the owner of ./workspace/model on the host), in its own session, so a timeout
kills the whole process group. Memory and process caps are the container's
(mem_limit, pids_limit).

Standard library only: the image's Python packages are for the runs.
"""

import http.server
import importlib.util
import json
import os
import signal
import socketserver
import subprocess
import sys
import threading
import time

SOCKET = os.environ.get("RUNNER_SOCKET", "/run/q38/runner.sock")
WORK = os.path.realpath(os.environ.get("RUNNER_WORK", "/work"))
RUN_UID = int(os.environ.get("RUN_UID", "1000"))
RUN_GID = int(os.environ.get("RUN_GID", str(RUN_UID)))
MAX_SECONDS = 60
STREAM_CAP = 1_000_000
BODY_CAP = 300_000
PACKAGES = ["numpy", "scipy", "sympy", "matplotlib", "torch"]
MAX_DEPTH = 8


class Refused(Exception):
    pass


def script_path(raw):
    """A path the model named, as a real file under WORK with no links on the way."""
    s = str(raw or "").strip().replace("\\", "/")
    if not s:
        raise Refused("no path given")
    if s.startswith("/") or s.startswith("~") or (len(s) > 1 and s[1] == ":"):
        raise Refused(f'"{s}" is an absolute path - give a path relative to the workspace, e.g. phase0/run.py')
    while s.startswith("./"):
        s = s[2:]
    for prefix in ("workspace/", "model/"):
        if s.startswith(prefix):
            s = s[len(prefix):]
    segs = [p for p in s.split("/") if p not in ("", ".")]
    if not segs or len(segs) > MAX_DEPTH:
        raise Refused(f'"{s}" is not a usable path')
    cur = WORK
    for seg in segs:
        if seg == ".." or any(ord(c) < 32 for c in seg):
            raise Refused(f'"{s}" climbs out with ".." or holds control characters')
        cur = os.path.join(cur, seg)
        if os.path.islink(cur):
            raise Refused("that path goes through a link - links in the model's folder are not followed")
    if not os.path.realpath(cur).startswith(WORK + os.sep):
        raise Refused("that path would leave the model's folder")
    if not os.path.isfile(cur):
        raise Refused(f"model/{'/'.join(segs)} does not exist")
    return segs


def snapshot():
    out = {}
    for root, dirs, files in os.walk(WORK):
        dirs[:] = [d for d in dirs if d != "__pycache__" and not os.path.islink(os.path.join(root, d))]
        if root.count(os.sep) - WORK.count(os.sep) >= MAX_DEPTH:
            dirs[:] = []
        for f in files:
            full = os.path.join(root, f)
            try:
                st = os.lstat(full)
            except OSError:
                continue
            out[os.path.relpath(full, WORK)] = (st.st_size, st.st_mtime_ns)
    return out


def changed(before, after):
    files = []
    for p, (size, mtime) in after.items():
        if before.get(p) != (size, mtime):
            files.append({"path": p, "bytes": size, "created": p not in before})
    return files[:100]


def drop_privileges():
    os.setsid()
    if os.getuid() == 0:
        os.setgroups([])
        os.setgid(RUN_GID)
        os.setuid(RUN_UID)
    import resource

    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_FSIZE, (512 * 1024 * 1024, 512 * 1024 * 1024))


def read_capped(stream, sink):
    size = dropped = 0
    while True:
        chunk = stream.read(65536)
        if not chunk:
            break
        room = STREAM_CAP - size
        if room > 0:
            sink.append(chunk[:room])
            size += min(room, len(chunk))
        dropped += max(0, len(chunk) - max(room, 0))
    sink.append(f"\n[... {dropped} more bytes not kept]".encode() if dropped else b"")


def run(req):
    code = req.get("code") if isinstance(req.get("code"), str) else ""
    path = req.get("path") if isinstance(req.get("path"), str) else ""
    args = [str(a) for a in (req.get("args") or [])][:64] if isinstance(req.get("args"), list) else []
    try:
        timeout = min(MAX_SECONDS, float(req.get("timeout") or MAX_SECONDS))
    except (TypeError, ValueError):
        timeout = MAX_SECONDS
    if timeout <= 0:
        timeout = MAX_SECONDS
    if bool(code.strip()) == bool(path.strip()):
        raise Refused("give either path or code")
    cwd = WORK
    if path.strip():
        segs = script_path(path)
        cwd = os.path.join(WORK, *segs[:-1])
        argv = [sys.executable, segs[-1], *args]
    else:
        argv = [sys.executable, "-", *args]
    env = {
        "HOME": "/tmp",
        "PATH": "/usr/local/bin:/usr/bin:/bin",
        "MPLBACKEND": "Agg",
        "MPLCONFIGDIR": "/tmp",
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONUNBUFFERED": "1",
        "OMP_NUM_THREADS": "4",
        "LANG": "C.UTF-8",
    }
    before = snapshot()
    started = time.monotonic()
    proc = subprocess.Popen(
        argv, cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        preexec_fn=drop_privileges, close_fds=True,
    )
    out, err = [], []
    readers = [threading.Thread(target=read_capped, args=(proc.stdout, out)), threading.Thread(target=read_capped, args=(proc.stderr, err))]
    for t in readers:
        t.start()
    try:
        proc.stdin.write(code.encode())
        proc.stdin.close()
    except BrokenPipeError:
        pass
    timed_out = False
    try:
        proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    proc.wait()
    for t in readers:
        t.join(5)
    rc = proc.returncode
    return {
        "ok": True,
        "exit": 128 - rc if rc < 0 else rc,
        "ms": int((time.monotonic() - started) * 1000),
        "timedOut": timed_out,
        "stdout": b"".join(out).decode("utf-8", "replace"),
        "stderr": b"".join(err).decode("utf-8", "replace"),
        "files": changed(before, snapshot()),
    }


def status():
    return {
        "ok": True,
        "python": f"Python {sys.version.split()[0]}",
        "packages": [m for m in PACKAGES if importlib.util.find_spec(m)],
        "memory": os.environ.get("RUNNER_MEMORY", "the container's limit"),
        "seconds": MAX_SECONDS,
    }


class Handler(http.server.BaseHTTPRequestHandler):
    def address_string(self):
        return "q38"

    def log_message(self, fmt, *args):
        sys.stderr.write("[runner] " + (fmt % args) + "\n")

    def reply(self, code, payload):
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/status":
            self.reply(200, status())
        else:
            self.reply(404, {"ok": False, "error": "not found"})

    def do_POST(self):
        if self.path != "/run":
            return self.reply(404, {"ok": False, "error": "not found"})
        size = int(self.headers.get("Content-Length") or 0)
        if size > BODY_CAP:
            return self.reply(413, {"ok": False, "error": "the request is too large"})
        try:
            req = json.loads(self.rfile.read(size) or b"{}")
            self.reply(200, run(req if isinstance(req, dict) else {}))
        except Refused as e:
            self.reply(200, {"ok": False, "error": str(e)})
        except Exception as e:  # noqa: BLE001 - one bad run never stops the service
            self.reply(200, {"ok": False, "error": f"the runner failed: {e}"})


class Server(socketserver.UnixStreamServer):
    """One request at a time: runs queue, so the memory cap is per run."""

    def get_request(self):
        conn, _ = super().get_request()
        return conn, ("q38", 0)


def main():
    folder = os.path.dirname(SOCKET)
    os.makedirs(folder, exist_ok=True)
    try:
        os.chmod(folder, 0o755)  # the compose volume: root's, so runs cannot replace the socket
    except PermissionError:
        pass  # a folder someone else owns (a bind mount): leave its mode alone
    if os.path.exists(SOCKET):
        os.unlink(SOCKET)
    server = Server(SOCKET, Handler)
    os.chmod(SOCKET, 0o666)
    sys.stderr.write(f"[runner] listening on {SOCKET}, running in {WORK} as uid {RUN_UID}\n")
    server.serve_forever()


if __name__ == "__main__":
    main()
