import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { MODEL_DIR, modelPath, noLinksOnTheWay } from "./workspace-write.mjs";

/**
 * python_run: the model runs Python, in a sandbox, on its own files.
 *
 * Two backends, and nothing else — code is never run without one:
 *
 *  - "bwrap" (npm start on Linux): bubblewrap with every namespace unshared
 *    (no network at all), a read-only /usr and /etc, an empty home, and only
 *    ./workspace/model writable, mounted at /work. systemd-run puts it in its
 *    own scope with a 4 GB memory cap and a process cap. The Python is a venv
 *    under the state folder (npm run python:setup).
 *  - "socket" (Docker): runner/runner.py in its own container with no network,
 *    reached through a Unix socket on a shared volume (compose.yaml).
 *
 * One run at a time: the memory cap is per run, so runs queue.
 */

/** The longest any one run may take, in seconds. */
export const RUN_MAX_SECONDS = 60;
/** Output kept from each stream; the client trims it further for the model. */
const STREAM_CAP = 1_000_000;
const MEMORY_MAX = process.env.Q38_PYTHON_MEMORY || "4G";
const TASKS_MAX = 256;
/** What a status check reports as installed, when it can be imported. */
const PACKAGES = ["numpy", "scipy", "sympy", "matplotlib", "torch"];

/** Paths as the model gives them: under model/, no links, a .py file. */
function scriptPath(raw, base) {
  const segs = modelPath(raw);
  noLinksOnTheWay(base, segs);
  const full = path.resolve(base, ...segs);
  if (!full.startsWith(base + path.sep)) throw new Error("that path would leave the model's folder");
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) throw new Error(`${[MODEL_DIR, ...segs].join("/")} does not exist`);
  return segs;
}

/** Every file under the model's folder with its size and change time. */
function snapshot(base) {
  const out = new Map();
  const walk = (dir, depth) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === "__pycache__") continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory() && depth < 8) walk(full, depth + 1);
      else if (e.isFile()) {
        const st = fs.statSync(full);
        out.set(path.relative(base, full).split(path.sep).join("/"), { bytes: st.size, mtime: st.mtimeMs });
      }
    }
  };
  walk(base, 1);
  return out;
}

/** What a run created or changed, newest list first. */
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
export function checkRequest(body) {
  const code = typeof body?.code === "string" ? body.code : "";
  const file = typeof body?.path === "string" ? body.path.trim() : "";
  if (!code.trim() && !file) throw new Error("give either path (a .py file under model/) or code");
  if (code.trim() && file) throw new Error("give path or code, not both");
  if (code.length > 200_000) throw new Error("code is over 200,000 characters — write it to a file and run that");
  const args = Array.isArray(body?.args) ? body.args.map(String).slice(0, 64) : [];
  if (args.some((a) => a.length > 4000 || a.includes("\u0000"))) throw new Error("an argument is too long or holds a NUL byte");
  const t = Number(body?.timeout);
  const timeout = Number.isFinite(t) && t > 0 ? Math.min(RUN_MAX_SECONDS, t) : RUN_MAX_SECONDS;
  return { code, file, args, timeout };
}

/* ------------------------------------------------------------------ bwrap */

let bwrapCheck = null;
function bwrapStatus(envDir) {
  if (bwrapCheck && bwrapCheck.envDir === envDir && Date.now() - bwrapCheck.at < 60_000) return bwrapCheck.status;
  const fail = (reason) => ({ available: false, backend: "bwrap", reason });
  let status;
  const python = path.join(envDir, "bin", "python");
  if (process.platform !== "linux") status = fail("the local sandbox needs Linux (bubblewrap); use the Docker runner instead");
  else if (spawnSync("bwrap", ["--version"]).status !== 0) status = fail("bubblewrap (bwrap) is not installed");
  else if (!fs.existsSync(python)) status = fail(`no Python environment at ${envDir} — run npm run python:setup`);
  else {
    const scope = spawnSync(
      "systemd-run",
      ["--user", "--scope", "--quiet", "--collect", "-p", `MemoryMax=${MEMORY_MAX}`, "-p", `TasksMax=${TASKS_MAX}`, "--", "true"],
      { timeout: 10_000 },
    );
    if (scope.status !== 0) status = fail("systemd-run --user is not available, so the 4 GB memory cap cannot be enforced");
    else {
      const probe = spawnSync(
        python,
        ["-c", `import importlib.util as u, json; print(json.dumps([m for m in ${JSON.stringify(PACKAGES)} if u.find_spec(m)]))`],
        { timeout: 20_000, encoding: "utf8" },
      );
      let packages = [];
      try {
        packages = JSON.parse(probe.stdout);
      } catch {
        /* reported as none */
      }
      const version = spawnSync(python, ["--version"], { encoding: "utf8" }).stdout.trim();
      status = { available: true, backend: "bwrap", python: version, packages, memory: MEMORY_MAX, seconds: RUN_MAX_SECONDS };
    }
  }
  bwrapCheck = { envDir, at: Date.now(), status };
  return status;
}

function bwrapArgs(envDir, modelDir, cwd, argv) {
  return [
    "--user", "--scope", "--quiet", "--collect",
    "-p", `MemoryMax=${MEMORY_MAX}`, "-p", "MemorySwapMax=0", "-p", `TasksMax=${TASKS_MAX}`,
    "--",
    "bwrap",
    "--unshare-all", "--die-with-parent", "--new-session", "--clearenv",
    "--ro-bind", "/usr", "/usr",
    "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
    "--symlink", "usr/bin", "/bin", "--symlink", "usr/sbin", "/sbin",
    "--ro-bind", "/etc", "/etc",
    "--ro-bind", envDir, "/env",
    "--bind", modelDir, "/work",
    "--size", String(512 * 1024 * 1024), "--tmpfs", "/tmp",
    "--proc", "/proc", "--dev", "/dev",
    /* the sandbox's own root is a throwaway tmpfs; make it read-only too */
    "--remount-ro", "/",
    "--setenv", "HOME", "/tmp",
    "--setenv", "PATH", "/env/bin:/usr/bin:/bin",
    "--setenv", "MPLBACKEND", "Agg",
    "--setenv", "MPLCONFIGDIR", "/tmp",
    "--setenv", "PYTHONDONTWRITEBYTECODE", "1",
    "--setenv", "PYTHONUNBUFFERED", "1",
    "--setenv", "OMP_NUM_THREADS", "4",
    "--setenv", "LANG", "C.UTF-8",
    "--chdir", cwd,
    "/env/bin/python", ...argv,
  ];
}

function runBwrap(req, { envDir, workspaceRoot, signal }) {
  return new Promise((resolve) => {
    const base = path.resolve(workspaceRoot, MODEL_DIR);
    fs.mkdirSync(base, { recursive: true });
    if (fs.lstatSync(base).isSymbolicLink()) return resolve({ ok: false, error: "./workspace/model is a link; nothing is run there" });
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
    const started = Date.now();
    const child = spawn("systemd-run", bwrapArgs(path.resolve(envDir), base, cwd, argv), {
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });
    const out = collector();
    const err = collector();
    child.stdout.on("data", (c) => out.add(c));
    child.stderr.on("data", (c) => err.add(c));
    child.stdin.on("error", () => {});
    child.stdin.end(req.code || "");
    let timedOut = false;
    let stopped = false;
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
    const onAbort = () => {
      stopped = true;
      kill();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ok: false, error: `could not start the sandbox: ${e.message}` });
    });
    child.on("close", (code, sig) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({
        ok: true,
        exit: code ?? (sig ? 128 + 9 : -1),
        ms: Date.now() - started,
        timedOut,
        stopped,
        stdout: out.text(),
        stderr: err.text(),
        files: changedFiles(before, snapshot(base)),
      });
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
 */
export function createPythonRunner({ envDir, workspaceRoot }) {
  const socketPath = process.env.Q38_PYTHON_SOCKET || "";
  let queue = Promise.resolve();

  const status = async () => {
    if (socketPath) {
      const st = await socketCall(socketPath, "GET", "/status", null, undefined, 10_000);
      return st.ok ? { available: true, backend: "socket", python: st.python, packages: st.packages, memory: st.memory, seconds: st.seconds } : { available: false, backend: "socket", reason: st.error || "the runner did not answer" };
    }
    return bwrapStatus(envDir());
  };

  const run = async (body, signal) => {
    let req;
    try {
      req = checkRequest(body);
    } catch (err) {
      return { ok: false, error: err.message };
    }
    const st = await status();
    if (!st.available) return { ok: false, error: `Python is not available: ${st.reason}` };
    const go = () =>
      signal?.aborted
        ? { ok: false, error: "stopped" }
        : socketPath
          ? socketCall(socketPath, "POST", "/run", { path: req.file || undefined, code: req.code || undefined, args: req.args, timeout: req.timeout }, signal, (req.timeout + 30) * 1000)
          : runBwrap(req, { envDir: envDir(), workspaceRoot: workspaceRoot(), signal });
    const next = queue.then(go, go);
    queue = next.catch(() => {});
    return next;
  };

  return { status, run };
}
