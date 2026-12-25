import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { MODEL_DIR, modelPath, noLinksOnTheWay } from "./workspace-write.mjs";

/**
 * python_run: the model runs Python, in a sandbox, on its own files.
 *
 * Two backends, and nothing else — code is never run without one:
 *
 *  - "bwrap" (npm start on Linux): bubblewrap with every namespace unshared
 *    (no network at all), a read-only /usr, /etc and root, an empty home, a
 *    fresh /tmp, and only ./workspace/model writable, mounted at /work.
 *    systemd-run puts it in its own scope with a memory and a process cap;
 *    prlimit caps the size of any one file. The Python is a venv under the
 *    state folder (npm run python:setup).
 *  - "socket" (Docker): runner/runner.py in its own container with no network,
 *    reached through a Unix socket on a shared volume (compose.yaml).
 *
 * Both: a time limit (Q38_PYTHON_MAX_SECONDS, default 10 minutes), a cap on
 * what one run may add to ./workspace/model, and one run at a time, so the
 * memory cap is per run.
 */

const envSeconds = Number(process.env.Q38_PYTHON_MAX_SECONDS);
/** The longest any one run may take, in seconds. */
export const RUN_MAX_SECONDS = Number.isFinite(envSeconds) && envSeconds > 0 ? Math.floor(envSeconds) : 600;
/** Output kept from each stream; the client trims it further for the model. */
const STREAM_CAP = 1_000_000;
/** The bwrap cap when Setup has made no choice the host can hold (a systemd MemoryMax value). */
const MEMORY_MAX = process.env.Q38_PYTHON_MEMORY || "4G";
/** What Setup → Python offers as memory per run, in GB. */
export const MEMORY_CHOICES_GB = [4, 8, 16];
/** A choice is offered only below the host's RAM: a cap at or past it would not protect the machine. */
export const memoryFits = (gb, total = os.totalmem()) => gb * 1024 ** 3 < total;
const TASKS_MAX = 256;
const mb = (name, fallback) => {
  const v = Number(process.env[name]);
  return (Number.isFinite(v) && v > 0 ? v : fallback) * 1024 * 1024;
};
/** Largest single file a run may write (Q38_PYTHON_FILE_MAX_MB). */
export const FILE_MAX_BYTES = mb("Q38_PYTHON_FILE_MAX_MB", 512);
/** Most a run may add to ./workspace/model (Q38_PYTHON_GROWTH_MAX_MB, Q38_PYTHON_GROWTH_MAX_FILES). */
export const GROWTH_MAX_BYTES = mb("Q38_PYTHON_GROWTH_MAX_MB", 2048);
export const GROWTH_MAX_FILES = Number(process.env.Q38_PYTHON_GROWTH_MAX_FILES) > 0 ? Math.floor(Number(process.env.Q38_PYTHON_GROWTH_MAX_FILES)) : 20_000;
/** How often a running run's folder is measured against those caps. */
const WATCH_MS = 1000;
/** What a status check reports as installed, when it can be imported. */
const PACKAGES = ["numpy", "scipy", "sympy", "matplotlib", "torch", "transformers"];

/** Paths as the model gives them: under model/, no links, an existing file. */
function scriptPath(raw, base) {
  const segs = modelPath(raw);
  noLinksOnTheWay(base, segs);
  const full = path.resolve(base, ...segs);
  if (!full.startsWith(base + path.sep)) throw new Error("that path would leave the model's folder");
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) throw new Error(`${[MODEL_DIR, ...segs].join("/")} does not exist`);
  return segs;
}

/**
 * Every file under the model's folder with its size and change time. Never
 * throws: a run controls this folder, so anything it cannot read (a folder
 * with no search permission, a file gone mid-walk) is skipped, links are not
 * followed, and the walk stops past GROWTH_MAX_FILES entries.
 */
export function snapshot(base) {
  const out = new Map();
  let entries = 0;
  const walk = (dir, depth) => {
    let list = [];
    try {
      list = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of list) {
      if (++entries > GROWTH_MAX_FILES + 1000) return;
      if (e.name === "__pycache__" || e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 8) walk(full, depth + 1);
      } else if (e.isFile()) {
        try {
          const st = fs.lstatSync(full);
          out.set(path.relative(base, full).split(path.sep).join("/"), { bytes: st.size, mtime: st.mtimeMs });
        } catch {
          /* unreadable or gone: not counted */
        }
      }
    }
  };
  walk(base, 1);
  return out;
}

function totalBytes(snap) {
  let n = 0;
  for (const f of snap.values()) n += f.bytes;
  return n;
}

/** Free bytes and inodes on the filesystem under the folder, or null. */
function diskFree(dir) {
  try {
    const st = fs.statfsSync(dir);
    return { bytes: st.bavail * st.bsize, inodes: st.ffree };
  } catch {
    return null;
  }
}

/** Whether a run has gone past the folder caps, and which. */
function overGrowth(before, now, freeBefore, freeNow) {
  if (now.size - before.size > GROWTH_MAX_FILES) return `it created more than ${GROWTH_MAX_FILES} files`;
  if (totalBytes(now) - totalBytes(before) > GROWTH_MAX_BYTES) return `it wrote more than ${Math.round(GROWTH_MAX_BYTES / 1024 ** 2)} MB`;
  /* a folder the run hid from the walk (chmod 000) still costs disk: watch the filesystem too */
  if (freeBefore && freeNow && (freeBefore.bytes - freeNow.bytes > GROWTH_MAX_BYTES || freeBefore.inodes - freeNow.inodes > GROWTH_MAX_FILES)) {
    return "the disk under ./workspace/model filled up while it ran";
  }
  return "";
}

/** What a run created or changed. */
function changedFiles(before, after) {
  const files = [];
  for (const [p, f] of after) {
    const old = before.get(p);
    if (!old || old.mtime !== f.mtime || old.bytes !== f.bytes) files.push({ path: p, bytes: f.bytes, created: !old });
  }
  return files.slice(0, 100);
}

/** Collect a stream up to the cap, counting what was dropped. */
function collector() {
  const chunks = [];
  let size = 0;
  let dropped = 0;
  return {
    add(c) {
      if (size >= STREAM_CAP) {
        dropped += c.length;
        return;
      }
      const room = STREAM_CAP - size;
      chunks.push(room >= c.length ? c : c.subarray(0, room));
      dropped += Math.max(0, c.length - room);
      size += Math.min(room, c.length);
    },
    text() {
      const t = Buffer.concat(chunks).toString("utf8");
      return dropped ? `${t}\n[… ${dropped} more bytes not kept]` : t;
    },
  };
}

/** The run request as the model made it, checked. Throws with a reason it can act on. */
export function checkRequest(body, maxSeconds = RUN_MAX_SECONDS) {
  const code = typeof body?.code === "string" ? body.code : "";
  const file = typeof body?.path === "string" ? body.path.trim() : "";
  if (!code.trim() && !file) throw new Error("give either path (a .py file under model/) or code");
  if (code.trim() && file) throw new Error("give path or code, not both");
  if (code.length > 200_000) throw new Error("code is over 200,000 characters — write it to a file and run that");
  const args = Array.isArray(body?.args) ? body.args.map(String).slice(0, 64) : [];
  if (args.some((a) => a.length > 4000 || a.includes("\u0000"))) throw new Error("an argument is too long or holds a NUL byte");
  const t = Number(body?.timeout);
  const timeout = Number.isFinite(t) && t > 0 ? Math.min(maxSeconds, t) : maxSeconds;
  return { code, file, args, timeout };
}

/** A child process, run to the end without blocking the server. */
function exec(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let stdout = "";
    let done = false;
    const finish = (status) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ status, stdout });
    };
    let child;
    try {
      child = spawn(cmd, args, { stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      return resolve({ status: -1, stdout: "" });
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(-1);
    }, timeoutMs);
    child.stdout.on("data", (c) => (stdout += c));
    child.on("error", () => finish(-1));
    child.on("close", (code) => finish(code ?? -1));
  });
}

/* ------------------------------------------------------------------ bwrap */

/** One check at a time, kept for a minute; never blocks the event loop. */
let bwrapCheck = null;
function bwrapStatus(envDir) {
  if (bwrapCheck && bwrapCheck.envDir === envDir && Date.now() - bwrapCheck.at < 60_000) return bwrapCheck.pending;
  const pending = (async () => {
    const fail = (reason) => ({ available: false, backend: "bwrap", reason });
    const python = path.join(envDir, "bin", "python");
    if (process.platform !== "linux") return fail("the local sandbox needs Linux (bubblewrap); use the Docker runner instead");
    if ((await exec("bwrap", ["--version"], 10_000)).status !== 0) return fail("bubblewrap (bwrap) is not installed");
    if ((await exec("prlimit", ["--version"], 10_000)).status !== 0) return fail("prlimit (util-linux) is not installed");
    if (!fs.existsSync(python)) return fail(`no Python environment at ${envDir} — run npm run python:setup`);
    const scope = await exec(
      "systemd-run",
      ["--user", "--scope", "--quiet", "--collect", "-p", `MemoryMax=${MEMORY_MAX}`, "-p", `TasksMax=${TASKS_MAX}`, "--", "true"],
      10_000,
    );
    if (scope.status !== 0) return fail("systemd-run --user is not available, so the memory cap cannot be enforced");
    const probe = await exec(
      python,
      ["-c", `import importlib.util as u, json, sys; print(json.dumps(["Python " + sys.version.split()[0], [m for m in ${JSON.stringify(PACKAGES)} if u.find_spec(m)]]))`],
      20_000,
    );
    let version = "Python";
    let packages = [];
    try {
      [version, packages] = JSON.parse(probe.stdout);
    } catch {
      /* reported as none */
    }
    return { available: true, backend: "bwrap", python: version, packages, memory: MEMORY_MAX, seconds: RUN_MAX_SECONDS };
  })();
  bwrapCheck = { envDir, at: Date.now(), pending };
  return pending;
}

function bwrapArgs(envDir, modelDir, cwd, argv, memory) {
  return [
    "--user", "--scope", "--quiet", "--collect",
    "-p", `MemoryMax=${memory}`, "-p", "MemorySwapMax=0", "-p", `TasksMax=${TASKS_MAX}`,
    "--",
    /* scopes take no exec limits: prlimit sets the file-size cap, inherited by the run */
    "prlimit", `--fsize=${FILE_MAX_BYTES}`, "--core=0", "--",
    "bwrap",
    "--unshare-all", "--die-with-parent", "--new-session", "--clearenv",
    "--ro-bind", "/usr", "/usr",
    "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
    "--symlink", "usr/bin", "/bin", "--symlink", "usr/sbin", "/sbin",
    "--ro-bind", "/etc", "/etc",
    "--ro-bind", envDir, "/env",
    "--bind", modelDir, "/work",
    /* a fresh /tmp (and so a fresh HOME) every run: nothing one run leaves there reaches the next */
    "--size", String(512 * 1024 * 1024), "--tmpfs", "/tmp",
    "--proc", "/proc", "--dev", "/dev",
    /* the sandbox's own root is a throwaway tmpfs; make it read-only too */
    "--remount-ro", "/",
    "--setenv", "HOME", "/tmp",
    "--setenv", "TMPDIR", "/tmp",
    "--setenv", "PATH", "/env/bin:/usr/bin:/bin",
    "--setenv", "MPLBACKEND", "Agg",
    "--setenv", "MPLCONFIGDIR", "/tmp",
    "--setenv", "PYTHONNOUSERSITE", "1",
    "--setenv", "PYTHONDONTWRITEBYTECODE", "1",
    "--setenv", "PYTHONUNBUFFERED", "1",
    "--setenv", "OMP_NUM_THREADS", "4",
    "--setenv", "LANG", "C.UTF-8",
    /* no network: Hugging Face loads from local folders only, instead of waiting on a download that times out */
    "--setenv", "HF_HUB_OFFLINE", "1",
    "--chdir", cwd,
    "/env/bin/python", "-s", ...argv,
  ];
}

function runBwrap(req, { envDir, workspaceRoot, memory, signal }) {
  return new Promise((resolve) => {
    const base = path.resolve(workspaceRoot, MODEL_DIR);
    try {
      fs.mkdirSync(base, { recursive: true });
      if (fs.lstatSync(base).isSymbolicLink()) return resolve({ ok: false, error: "./workspace/model is a link; nothing is run there" });
    } catch (err) {
      return resolve({ ok: false, error: `./workspace/model is not usable: ${err.message}` });
    }
    let cwd = "/work";
    let argv;
    try {
      if (req.file) {
        const segs = scriptPath(req.file, base);
        cwd = ["/work", ...segs.slice(0, -1)].join("/");
        argv = [segs[segs.length - 1], ...req.args];
      } else argv = ["-", ...req.args];
    } catch (err) {
      return resolve({ ok: false, error: err.message });
    }
    const before = snapshot(base);
    const freeBefore = diskFree(base);
    const started = Date.now();
    let child;
    try {
      child = spawn("systemd-run", bwrapArgs(path.resolve(envDir), base, cwd, argv, memory), {
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
      });
    } catch (err) {
      return resolve({ ok: false, error: `could not start the sandbox: ${err.message}` });
    }
    const out = collector();
    const err = collector();
    child.stdout.on("data", (c) => out.add(c));
    child.stderr.on("data", (c) => err.add(c));
    child.stdin.on("error", () => {});
    child.stdin.end(req.code || "");
    let timedOut = false;
    let stopped = false;
    let overCap = "";
    const kill = () => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, req.timeout * 1000);
    /* the folder is the host's disk: measure it while the run goes */
    const watch = setInterval(() => {
      const why = overGrowth(before, snapshot(base), freeBefore, diskFree(base));
      if (why) {
        overCap = why;
        kill();
      }
    }, WATCH_MS);
    const onAbort = () => {
      stopped = true;
      kill();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watch);
      signal?.removeEventListener("abort", onAbort);
      resolve(value);
    };
    child.on("error", (e) => settle({ ok: false, error: `could not start the sandbox: ${e.message}` }));
    child.on("close", (code, sig) => {
      try {
        settle({
          ok: true,
          exit: code ?? (sig ? 128 + 9 : -1),
          ms: Date.now() - started,
          timedOut,
          stopped,
          overCap: overCap || undefined,
          stdout: out.text(),
          stderr: err.text(),
          files: changedFiles(before, snapshot(base)),
        });
      } catch (e) {
        settle({ ok: false, error: `the run ended but its results could not be read: ${e.message}` });
      }
    });
  });
}

/* ----------------------------------------------------------------- socket */

function socketCall(socketPath, method, route, body, signal, timeoutMs) {
  return new Promise((resolve) => {
    const payload = body ? JSON.stringify(body) : undefined;
    const req = http.request(
      { socketPath, method, path: route, headers: payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}, signal },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch {
            resolve({ ok: false, error: `the runner answered ${res.statusCode} with something that is not JSON` });
          }
        });
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error("the runner did not answer in time")));
    req.on("error", (e) =>
      resolve({ ok: false, available: false, error: signal?.aborted ? "stopped" : `the runner is not reachable: ${e.message}` }),
    );
    req.end(payload);
  });
}

/* ------------------------------------------------------------------ api */

/**
 * The runner for this server: which backend, and a queue in front of it.
 * `envDir` is the local venv; Q38_PYTHON_SOCKET picks the Docker runner.
 * `memoryGB` is Setup's memory per run, read from the saved settings at each
 * status and run; only bwrap applies it (in Docker the container's limit holds).
 */
export function createPythonRunner({ envDir, workspaceRoot, memoryGB = () => undefined }) {
  const socketPath = process.env.Q38_PYTHON_SOCKET || "";
  let queue = Promise.resolve();
  const bwrapMemory = () => {
    const gb = Number(memoryGB());
    return MEMORY_CHOICES_GB.includes(gb) && memoryFits(gb) ? `${gb}G` : MEMORY_MAX;
  };

  const status = async () => {
    if (socketPath) {
      const st = await socketCall(socketPath, "GET", "/status", null, undefined, 10_000);
      return st.ok
        ? { available: true, backend: "socket", python: st.python, packages: st.packages, memory: st.memory, seconds: st.seconds }
        : { available: false, backend: "socket", reason: st.error || "the runner did not answer" };
    }
    const st = await bwrapStatus(envDir());
    if (!st.available) return st;
    return {
      ...st,
      memory: bwrapMemory(),
      memoryChoices: MEMORY_CHOICES_GB.filter((gb) => memoryFits(gb)),
      hostMemoryGB: Math.round(os.totalmem() / 1024 ** 3),
    };
  };

  const run = async (body, signal) => {
    /* checked, and the sandbox asked, only when this run's turn in the queue comes */
    const go = async () => {
      if (signal?.aborted) return { ok: false, error: "stopped" };
      const st = await status();
      if (!st.available) return { ok: false, error: `Python is not available: ${st.reason}` };
      let req;
      try {
        req = checkRequest(body, st.seconds || RUN_MAX_SECONDS);
      } catch (err) {
        return { ok: false, error: err.message };
      }
      return socketPath
        ? socketCall(
            socketPath,
            "POST",
            "/run",
            { path: req.file || undefined, code: req.code || undefined, args: req.args, timeout: req.timeout },
            signal,
            (req.timeout + 60) * 1000,
          )
        : runBwrap(req, { envDir: envDir(), workspaceRoot: workspaceRoot(), memory: st.memory, signal });
    };
    const next = queue.then(go, go);
    queue = next.catch(() => {});
    return next;
  };

  return { status, run };
}
