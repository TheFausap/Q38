"""
Q38's Python runner, for the Docker setup (compose.yaml, service python-runner).

The container is the sandbox: no network at all, a read-only root, and only
./workspace/model mounted (at /work). This service listens on a Unix socket on
a volume it shares with the q38 container, and runs one script at a time:

  GET  /status   which Python and packages are here (answered during a run too)
  POST /run      {"path": "phase0/x.py", "args": [...], "timeout": 600}
                 or {"code": "print(1)"}
                 -> {"ok", "exit", "ms", "timedOut", "stopped", "overCap",
                     "stdout", "stderr", "files"}

It starts as root only to own the socket and to drop to RUN_UID (the owner
of ./workspace/model on the host) for each run. What keeps a run in its box:

  - connections from inside this container are refused (RUNNER_REFUSE_LOCAL_PEERS),
    so a run cannot queue more runs through the socket;
  - each run gets a fresh, private HOME/TMPDIR and Python without user site
    packages, and after it every process of RUN_UID is killed and everything
    RUN_UID left in /tmp is removed, so nothing outlives a run or carries over;
  - the run is killed at its time limit, when the q38 side drops the request
    (the Stop button), or when ./workspace/model grows past the caps.

Memory and process caps are the container's (mem_limit, pids_limit).
Standard library only: the image's Python packages are for the runs.
"""

import http.server
import importlib.util
import json
import os
import select
import shutil
import signal
import socket
import socketserver
import struct
import subprocess
import sys
import threading
import time

SOCKET = os.environ.get("RUNNER_SOCKET", "/run/q38/runner.sock")
WORK = os.path.realpath(os.environ.get("RUNNER_WORK", "/work"))
TMP = os.path.realpath(os.environ.get("RUNNER_TMP", "/tmp"))
RUN_UID = int(os.environ.get("RUN_UID", "1000"))
RUN_GID = int(os.environ.get("RUN_GID", str(RUN_UID)))
MAX_SECONDS = max(1, int(float(os.environ.get("RUNNER_MAX_SECONDS", "600"))))
REFUSE_LOCAL_PEERS = os.environ.get("RUNNER_REFUSE_LOCAL_PEERS", "1") == "1"
STREAM_CAP = 1_000_000
BODY_CAP = 300_000
FILE_MAX_BYTES = int(float(os.environ.get("RUNNER_FILE_MAX_MB", "512")) * 1024 * 1024)
GROWTH_MAX_BYTES = int(float(os.environ.get("RUNNER_GROWTH_MAX_MB", "2048")) * 1024 * 1024)
GROWTH_MAX_FILES = int(os.environ.get("RUNNER_GROWTH_MAX_FILES", "20000"))
PACKAGES = ["numpy", "scipy", "sympy", "matplotlib", "torch", "transformers"]
MAX_DEPTH = 8
IS_ROOT = os.getuid() == 0
IS_ROOT_AT_START = IS_ROOT  # the sweep process is told whether the server was root

RUN_LOCK = threading.Lock()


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
    """Files under WORK with size and mtime. Never raises; links are not followed."""
    out = {}
    seen = 0
    for root, dirs, files in os.walk(WORK, onerror=lambda e: None):
        dirs[:] = [d for d in dirs if d != "__pycache__" and not os.path.islink(os.path.join(root, d))]
        if root.count(os.sep) - WORK.count(os.sep) >= MAX_DEPTH:
            dirs[:] = []
        for f in files:
            seen += 1
            if seen > GROWTH_MAX_FILES + 1000:
                return out
            full = os.path.join(root, f)
            try:
                st = os.lstat(full)
            except OSError:
                continue
            if not os.path.islink(full):
                out[os.path.relpath(full, WORK)] = (st.st_size, st.st_mtime_ns)
    return out


def disk_free():
    st = os.statvfs(WORK)
    return st.f_bavail * st.f_frsize, st.f_favail


def over_growth(before, free_before):
    """Why the run must stop for what it wrote, or "" while it is within the caps."""
    now = snapshot()
    if len(now) - len(before) > GROWTH_MAX_FILES:
        return f"it created more than {GROWTH_MAX_FILES} files"
    if sum(s for s, _ in now.values()) - sum(s for s, _ in before.values()) > GROWTH_MAX_BYTES:
        return f"it wrote more than {GROWTH_MAX_BYTES // 1024**2} MB"
    # a folder the run hid from the walk still costs disk: watch the filesystem too
    free, inodes = disk_free()
    if free_before[0] - free > GROWTH_MAX_BYTES or free_before[1] - inodes > GROWTH_MAX_FILES:
        return "the disk under ./workspace/model filled up while it ran"
    return ""


def changed(before, after):
    files = []
    for p, (size, mtime) in after.items():
        if before.get(p) != (size, mtime):
            files.append({"path": p, "bytes": size, "created": p not in before})
    return files[:100]


def become_run_user():
    if IS_ROOT:
        os.setgroups([])
        os.setgid(RUN_GID)
        os.setuid(RUN_UID)


def preexec(home):
    def go():
        os.setsid()
        become_run_user()
        import resource

        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_FSIZE, (FILE_MAX_BYTES, FILE_MAX_BYTES))
        os.makedirs(home, mode=0o700, exist_ok=False)

    return go


def sweep_now(home):
    """The cleanup itself, run as RUN_UID (see sweep)."""
    if IS_ROOT_AT_START:
        for _ in range(3):
            try:
                os.kill(-1, signal.SIGKILL)
            except ProcessLookupError:
                break
            time.sleep(0.05)
        targets = [os.path.join(TMP, n) for n in os.listdir(TMP)]
    else:
        targets = [home]  # tests run as the user: touch only this run's own folder
    for t in targets:
        try:
            if os.path.isdir(t) and not os.path.islink(t):
                shutil.rmtree(t, ignore_errors=True)
            elif os.lstat(t).st_uid == os.getuid():
                os.unlink(t)
        except OSError:
            pass


def sweep(home):
    """After a run: kill every process of RUN_UID, and clear what it left in TMP.

    Done in a separate process that has become RUN_UID, so kill(-1) reaches
    exactly that user's processes (a child that escaped the run's process
    group with setsid included) and the sticky /tmp lets it delete only that
    user's files. A new process rather than a fork: the server has threads."""
    subprocess.run(
        [sys.executable, "-I", os.path.abspath(__file__), "--sweep", home, "1" if IS_ROOT else "0"],
        preexec_fn=become_run_user, close_fds=True, timeout=30, check=False,
    )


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


def client_gone(conn):
    """True once the q38 side has closed the request (the Stop button)."""
    try:
        ready, _, _ = select.select([conn], [], [], 0)
        return bool(ready) and conn.recv(1, socket.MSG_PEEK) == b""
    except OSError:
        return True


def run(req, conn=None):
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
        argv = [sys.executable, "-s", segs[-1], *args]
    else:
        argv = [sys.executable, "-s", "-", *args]
    home = os.path.join(TMP, f"q38-run-{os.getpid()}-{time.monotonic_ns()}")
    env = {
        "HOME": home,
        "TMPDIR": home,
        "PATH": "/usr/local/bin:/usr/bin:/bin",
        "MPLBACKEND": "Agg",
        "MPLCONFIGDIR": home,
        "PYTHONNOUSERSITE": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONUNBUFFERED": "1",
        "OMP_NUM_THREADS": "4",
        "LANG": "C.UTF-8",
        # no network: Hugging Face loads from local folders only, instead of waiting on a download that times out
        "HF_HUB_OFFLINE": "1",
    }
    before = snapshot()
    free_before = disk_free()
    started = time.monotonic()
    proc = subprocess.Popen(
        argv, cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        preexec_fn=preexec(home), close_fds=True,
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
    timed_out = stopped = False
    over_cap = ""
    last_check = 0.0
    while proc.poll() is None:
        try:
            proc.wait(timeout=0.25)
            break
        except subprocess.TimeoutExpired:
            pass
        now = time.monotonic()
        if now - started > timeout:
            timed_out = True
            break
        if conn is not None and client_gone(conn):
            stopped = True
            break
        if now - last_check >= 1.0:
            last_check = now
            over_cap = over_growth(before, free_before)
            if over_cap:
                break
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    proc.wait()
    sweep(home)
    for t in readers:
        t.join(5)
    rc = proc.returncode
    return {
        "ok": True,
        "exit": 128 - rc if rc < 0 else rc,
        "ms": int((time.monotonic() - started) * 1000),
        "timedOut": timed_out,
        "stopped": stopped,
        "overCap": over_cap or None,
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
        try:
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass  # the q38 side stopped waiting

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
            with RUN_LOCK:  # one run at a time; /status still answers meanwhile
                if client_gone(self.connection):
                    return
                self.reply(200, run(req if isinstance(req, dict) else {}, self.connection))
        except Refused as e:
            self.reply(200, {"ok": False, "error": str(e)})
        except Exception as e:  # noqa: BLE001 - one bad run never stops the service
            self.reply(200, {"ok": False, "error": f"the runner failed: {e}"})


def peer_pid(conn):
    pid, _uid, _gid = struct.unpack("3i", conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i")))
    return pid


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True

    def get_request(self):
        conn, _ = super().get_request()
        return conn, ("q38", 0)

    def verify_request(self, request, client_address):
        # The q38 container is in another PID namespace, so its pid reads as 0
        # here. A process in this container, a run included, has a real pid:
        # it is refused, so no run can ask for another run.
        if REFUSE_LOCAL_PEERS and peer_pid(request) != 0:
            sys.stderr.write("[runner] refused a connection from inside the runner container\n")
            return False
        return True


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
    sys.stderr.write(f"[runner] listening on {SOCKET}, running in {WORK} as uid {RUN_UID}, {MAX_SECONDS} s a run\n")
    server.serve_forever()


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--sweep":
        IS_ROOT_AT_START = sys.argv[3] == "1"
        sweep_now(sys.argv[2])
    else:
        main()
