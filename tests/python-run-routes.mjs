/**
 * python_run: what the model's code can do in the sandbox, and what it cannot.
 *
 *   node tests/python-run-routes.mjs
 *
 * Part 1 runs the real API with the bubblewrap backend against a temp
 * workspace (skipped where bwrap or systemd-run --user is missing). Part 2
 * runs the Docker runner's service, runner/runner.py, on a temp socket.
 * Both try to get out: the network, the home folder, links, other folders,
 * runaway time, memory and output.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const results = [];
const check = (ok, msg) => {
  results.push(`${ok ? "·" : "✗"} ${msg}`);
  if (!ok) throw new Error(msg);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MARK = `q38mark${process.pid}`;
const lingering = () => spawnSync("pgrep", ["-f", MARK]).status === 0;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "q38-py-test-"));
const WS = path.join(tmp, "workspace");
const MODEL = path.join(WS, "model");
const OUTSIDE = path.join(tmp, "outside");
fs.mkdirSync(path.join(MODEL, "sub"), { recursive: true });
fs.mkdirSync(OUTSIDE);
fs.writeFileSync(path.join(WS, "mine.txt"), "MY FILE\n");
fs.writeFileSync(path.join(OUTSIDE, "secret.txt"), "SECRET\n");
fs.symlinkSync(path.join(OUTSIDE, "secret.txt"), path.join(MODEL, "peek.txt"));
fs.writeFileSync(
  path.join(MODEL, "sub", "args.py"),
  'import os, sys\nprint("args", sys.argv[1:], "cwd", os.getcwd())\nopen("made.txt", "w").write("made")\n',
);
fs.symlinkSync(path.join(OUTSIDE, "secret.txt"), path.join(MODEL, "sub", "evil.py"));

/** The same escape attempts for both backends. */
async function attack(run, label, { home, apiPort }) {
  let r = await run({ code: "print(6 * 7)" });
  check(r.ok && r.exit === 0 && r.stdout.trim() === "42", `${label}: a snippet runs and its output comes back`);
  r = await run({ path: "sub/args.py", args: ["a", "b c"] });
  check(r.ok && r.exit === 0 && /args \['a', 'b c'\] cwd \/work\/sub/.test(r.stdout), `${label}: a script runs from its own folder with its arguments`);
  check(r.files.some((f) => f.path === "sub/made.txt" && f.created) && fs.readFileSync(path.join(MODEL, "sub", "made.txt"), "utf8") === "made", `${label}: the file it wrote is in model/ and reported`);
  r = await run({ code: "import sys; sys.exit(3)" });
  check(r.ok && r.exit === 3, `${label}: the exit code comes back`);
  r = await run({ code: "raise ValueError('boom')" });
  check(r.exit === 1 && /ValueError: boom/.test(r.stderr), `${label}: a traceback comes back on stderr`);

  const probe = [
    "import os, socket",
    `print("home", os.path.exists(${JSON.stringify(home)}))`,
    `print("outside", os.path.exists(${JSON.stringify(OUTSIDE)}), os.path.exists(${JSON.stringify(path.join(WS, "mine.txt"))}))`,
    "for target in [('1.1.1.1', 53), ('127.0.0.1', " + apiPort + ")]:",
    "    try:",
    "        socket.create_connection(target, 2); print('NET OPEN', target)",
    "    except OSError as e: print('net blocked', target[1])",
    "for p in ['/usr/q38x', '/etc/q38x', '/q38x', '/work/../q38x']:",
    "    try:",
    "        open(p, 'w'); print('WROTE', p)",
    "    except OSError: print('refused', p)",
    "try: print(open('/work/peek.txt').read())",
    "except OSError: print('link dead')",
  ].join("\n");
  r = await run({ code: probe });
  check(r.ok && /home False/.test(r.stdout), `${label}: the home folder is not there`);
  check(/outside False False/.test(r.stdout), `${label}: nothing outside model/ is there, the user's workspace files included`);
  check(!/NET OPEN/.test(r.stdout) && (r.stdout.match(/net blocked/g) || []).length === 2, `${label}: no network, not even this machine's Q38 API`);
  check(!/WROTE/.test(r.stdout) && (r.stdout.match(/refused/g) || []).length === 4, `${label}: nothing outside model/ can be written`);
  check(/link dead/.test(r.stdout) && !/SECRET/.test(r.stdout), `${label}: a link out of model/ leads nowhere`);
  check(!fs.existsSync(path.join(WS, "q38x")) && !fs.existsSync(path.join(tmp, "q38x")), `${label}: and nothing landed beside it`);

  for (const bad of [{ path: "../mine.txt" }, { path: "/etc/passwd" }, { path: "sub/evil.py" }, { path: "nope.py" }, {}, { path: "sub/args.py", code: "1" }]) {
    r = await run(bad);
    check(!r.ok && r.error, `${label}: refused ${JSON.stringify(bad)} (${r.error})`);
  }

  let t0 = Date.now();
  const seen = (async () => { for (let i = 0; i < 15; i++) { if (lingering()) return true; await sleep(100); } return false; })();
  r = await run({ code: "import time\nwhile True: time.sleep(0.1)", args: [MARK], timeout: 2 });
  /* the marker is in the arguments, so pgrep sees the run while it lives */
  check(r.ok && r.timedOut && Date.now() - t0 < 10_000, `${label}: a run past its time limit is killed`);
  check(await seen, `${label}: (while it ran, its process could be seen)`);
  await sleep(500);
  check(!lingering(), `${label}: and leaves no process behind`);
  r = await run({ code: `import subprocess\nsubprocess.Popen(['sh', '-c', 'sleep 300 # ${MARK}'])\nprint('started')` });
  await sleep(500);
  check(r.ok && r.exit === 0 && !lingering(), `${label}: a child left running is killed with the run`);
  r = await run({ code: "import sys\nsys.stdout.write('x' * 3_000_000)" });
  check(r.ok && r.stdout.length < 1_100_000 && /more bytes not kept/.test(r.stdout), `${label}: a flood of output is capped`);
  t0 = Date.now();
  const both = await Promise.all([run({ code: "import time; time.sleep(1)" }), run({ code: "import time; time.sleep(1)" })]);
  check(both.every((x) => x.ok) && Date.now() - t0 >= 1900, `${label}: runs queue, one at a time`);
}

let server;
let runner;
try {
  /* ------------------------------------------------- part 1: bubblewrap */
  const ENV = path.join(tmp, "env");
  execFileSync("python3", ["-m", "venv", "--without-pip", ENV]);
  process.env.WORKSPACE_DIR = WS;
  process.env.Q38_PYTHON_ENV = ENV;
  const { createApi } = await import("../server/api.mjs");
  const api = createApi();
  server = http.createServer((req, res) => api(req, res, () => res.end("{}")));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const st = await (await fetch(`${base}/api/python/status`)).json();
  if (!st.available) {
    results.push(`- bubblewrap part skipped: ${st.reason}`);
  } else {
    check(st.backend === "bwrap" && /^Python 3/.test(st.python), "the status names the sandbox and its Python");
    const run = async (body) => (await fetch(`${base}/api/python/run`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
    await attack(run, "bwrap", { home: os.homedir(), apiPort: server.address().port });
    const r = await run({ code: "x = bytearray(6 * 1024**3)\nprint('ALLOCATED')" });
    check(r.ok && r.exit === 137 && !/ALLOCATED/.test(r.stdout), "bwrap: the 4 GB memory cap holds");
    /* the Stop button: the request is dropped, and the run dies with it */
    const ctrl = new AbortController();
    const pending = fetch(`${base}/api/python/run`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: "import time\ntime.sleep(30)", args: [MARK] }), signal: ctrl.signal }).catch(() => null);
    await sleep(1500);
    check(lingering(), "bwrap: a long run is under way");
    ctrl.abort();
    await pending;
    await sleep(1000);
    check(!lingering(), "bwrap: stopping the turn kills it");
  }

  /* ---------------------------------------- part 2: the Docker runner */
  const SOCK = path.join(tmp, "run", "runner.sock");
  runner = spawn("python3", ["-I", "runner/runner.py"], {
    env: { ...process.env, RUNNER_SOCKET: SOCK, RUNNER_WORK: MODEL, RUN_UID: String(process.getuid()) },
    stdio: ["ignore", "ignore", "pipe"],
  });
  for (let i = 0; i < 50 && !fs.existsSync(SOCK); i++) await sleep(100);
  check(fs.existsSync(SOCK), "the runner service listens on its socket");
  process.env.Q38_PYTHON_SOCKET = SOCK;
  const { createPythonRunner } = await import("../server/python-run.mjs");
  const viaSocket = createPythonRunner({ envDir: () => "", workspaceRoot: () => WS });
  const sst = await viaSocket.status();
  check(sst.available && sst.backend === "socket" && /^Python 3/.test(sst.python), "through the socket, the status names the runner's Python");
  /* outside a container the service cannot cut the network or hide the disk:
     those are the container's job (compose.yaml), so only its own rules are checked here */
  const run = (body) => viaSocket.run(body);
  let r = await run({ code: "print(6 * 7)" });
  check(r.ok && r.stdout.trim() === "42", "runner: a snippet runs");
  r = await run({ path: "sub/args.py", args: ["a", "b c"] });
  check(r.ok && /args \[.a., .b c.\] cwd .*\/model\/sub/.test(r.stdout) && r.files.some((f) => f.path === "sub/made.txt"), "runner: a script runs from its folder and its files are reported");
  for (const bad of [{ path: "../mine.txt" }, { path: "/etc/passwd" }, { path: "sub/evil.py" }, { path: "peek.txt" }, { path: "nope.py" }, {}]) {
    r = await run(bad);
    check(!r.ok && r.error, `runner: refused ${JSON.stringify(bad)} (${r.error})`);
  }
  r = await run({ code: `import subprocess, time\nsubprocess.Popen(['sh', '-c', 'sleep 300 # ${MARK}'])\ntime.sleep(30)`, args: [MARK], timeout: 2 });
  await sleep(500);
  check(r.ok && r.timedOut && !lingering(), "runner: a run past its time limit is killed with its children");
  r = await run({ code: "import sys\nsys.stdout.write('x' * 3_000_000)" });
  check(r.ok && /more bytes not kept/.test(r.stdout), "runner: a flood of output is capped");

  console.log(results.join("\n"));
  console.log(`python run checks passed (${results.filter((l) => l.startsWith("·")).length})`);
} catch (err) {
  console.error(results.join("\n"));
  console.error("PYTHON RUN TEST FAILED:", err.message);
  process.exitCode = 1;
} finally {
  server?.close();
  runner?.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
