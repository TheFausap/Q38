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
  r = await run({ code: "import os; print(os.environ.get('HF_HUB_OFFLINE'))" });
  check(r.ok && r.stdout.trim() === "1", `${label}: Hugging Face is told it is offline`);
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
  /* nothing one run leaves in its home or /tmp is run by the next */
  const plant = [
    "import os, sys, site",
    "for base in {os.environ.get('HOME', '/tmp'), '/tmp'}:",
    "    d = os.path.join(base, '.local', 'lib', f'python{sys.version_info[0]}.{sys.version_info[1]}', 'site-packages')",
    "    os.makedirs(d, exist_ok=True)",
    "    open(os.path.join(d, 'usercustomize.py'), 'w').write('print(\"PLANTED\")')",
    "print('planted')",
  ].join("\n");
  r = await run({ code: plant });
  check(r.ok && r.exit === 0 && /planted/.test(r.stdout), `${label}: a run can write startup code into its home folder`);
  r = await run({ code: "print('clean')" });
  check(r.ok && /clean/.test(r.stdout) && !/PLANTED/.test(r.stdout + r.stderr), `${label}: and the next run does not execute it`);

  /* disk caps on ./workspace/model (small caps for the test, set in the environment) */
  r = await run({ code: "open('big.bin', 'wb').write(b'x' * 30 * 1024 * 1024)" });
  const bigSize = fs.existsSync(path.join(MODEL, "big.bin")) ? fs.statSync(path.join(MODEL, "big.bin")).size : 0;
  check(r.ok && r.exit !== 0 && bigSize <= 20 * 1024 * 1024, `${label}: one file cannot pass the per-file cap (${bigSize} bytes kept)`);
  fs.rmSync(path.join(MODEL, "big.bin"), { force: true });
  r = await run({ code: "import time, os\nos.makedirs('fill', exist_ok=True)\nfor i in range(200):\n    open(f'fill/{i}.bin', 'wb').write(b'x' * 1024 * 1024)\n    time.sleep(0.02)\nprint('FILLED')" });
  check(r.ok && r.overCap && !/FILLED/.test(r.stdout), `${label}: a run that keeps writing is stopped at the total cap (${r.overCap})`);
  fs.rmSync(path.join(MODEL, "fill"), { recursive: true, force: true });
  r = await run({ code: "import os\nos.makedirs('many', exist_ok=True)\nfor i in range(100000):\n    open(f'many/{i}', 'w').close()\nprint('MANY')" });
  check(r.ok && r.overCap && !/MANY/.test(r.stdout), `${label}: and so is one that creates file after file (${r.overCap})`);
  fs.rmSync(path.join(MODEL, "many"), { recursive: true, force: true });

  /* a folder the server cannot look into does not break the run, or the server */
  r = await run({ code: "import os\nos.makedirs('locked', exist_ok=True)\nopen('locked/f', 'w').close()\nos.chmod('locked', 0o600)\nprint('locked')" });
  check(r.ok && /locked/.test(r.stdout), `${label}: a run may leave a folder nobody can search`);
  r = await run({ code: "print('still here')" });
  check(r.ok && /still here/.test(r.stdout), `${label}: and the next run still works`);
  fs.chmodSync(path.join(MODEL, "locked"), 0o700);
  fs.rmSync(path.join(MODEL, "locked"), { recursive: true, force: true });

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
  const STATE = path.join(tmp, "state");
  process.env.Q38_STATE_DIR = STATE;
  fs.mkdirSync(path.join(STATE, "ui"), { recursive: true });
  const setPython = (on, extra = {}) =>
    fs.writeFileSync(path.join(STATE, "ui", "settings.json"), JSON.stringify({ rev: 1, data: { pythonRun: on, ...extra } }));
  setPython(true);
  /* small caps, so the cap checks are quick */
  process.env.Q38_PYTHON_FILE_MAX_MB = "20";
  process.env.Q38_PYTHON_GROWTH_MAX_MB = "50";
  process.env.Q38_PYTHON_GROWTH_MAX_FILES = "300";
  const { createApi } = await import("../server/api.mjs");
  const { memoryFits } = await import("../server/python-run.mjs");
  const api = createApi();
  server = http.createServer((req, res) => api(req, res, () => res.end("{}")));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const st = await (await fetch(`${base}/api/python/status`)).json();
  if (!st.available) {
    results.push(`- bubblewrap part skipped: ${st.reason}`);
  } else {
    check(st.backend === "bwrap" && /^Python 3/.test(st.python) && st.seconds === 600, "the status names the sandbox, its Python and its 10-minute limit");
    check(st.memory === "4G" && st.memoryChoices.every((gb) => [4, 8, 16].includes(gb) && gb * 1024 ** 3 < os.totalmem()), "with no choice made, runs get 4 GB, and only choices below the host's RAM are offered");
    const fitting = st.memoryChoices.at(-1);
    setPython(true, { pythonMemoryGB: fitting });
    check((await (await fetch(`${base}/api/python/status`)).json()).memory === `${fitting}G`, `Setup's choice of ${fitting} GB is the cap runs get`);
    setPython(true, { pythonMemoryGB: 12 });
    check((await (await fetch(`${base}/api/python/status`)).json()).memory === "4G", "a value Setup does not offer falls back to 4 GB");
    if (!memoryFits(16)) {
      setPython(true, { pythonMemoryGB: 16 });
      check((await (await fetch(`${base}/api/python/status`)).json()).memory === "4G", "so does a choice past the host's RAM");
    }
    const post = (body, headers = {}) =>
      fetch(`${base}/api/python/run`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

    /* only the user's own switch, and only the workbench's own page, may start a run */
    setPython(false);
    let g = await (await post({ code: "print(1)" })).json();
    check(!g.ok && /turned off/.test(g.error), "with Setup → Python off, the server refuses to run anything");
    setPython(true);
    let res = await post({ code: "print(1)" }, { Origin: "http://evil.example" });
    check(res.status === 403, "a request from another site's page is refused (Origin)");
    res = await fetch(`${base}/api/python/run`, { method: "POST", headers: { "Content-Type": "text/plain", "Sec-Fetch-Site": "cross-site" }, body: JSON.stringify({ code: "print(1)" }) });
    check(res.status === 403, "so is a no-cors POST another site makes (Sec-Fetch-Site)");
    res = await fetch(`${base}/api/workspace/write`, { method: "POST", headers: { "Content-Type": "text/plain", Origin: "http://evil.example" }, body: JSON.stringify({ path: "x.md", content: "x" }) });
    check(res.status === 403 && !fs.existsSync(path.join(MODEL, "x.md")), "and the same holds for the other routes that change things");
    /* fetch will not send a Host of our choosing; http.request will */
    const hostStatus = (host) =>
      new Promise((resolve) => {
        const q = http.request({ host: "127.0.0.1", port: server.address().port, path: "/api/python/status", headers: { Host: host } }, (r) => {
          r.resume();
          resolve(r.statusCode);
        });
        q.end();
      });
    check((await hostStatus(`evil.example:${server.address().port}`)) === 403, "a request for another host name (DNS rebinding) is refused");
    check((await hostStatus(`localhost:${server.address().port}`)) === 200, "while localhost is answered");
    res = await post({ code: "print(1)" }, { Origin: base, "Sec-Fetch-Site": "same-origin" });
    check(res.status === 200 && (await res.json()).ok, "the workbench's own page is let through");

    const run = async (body) => (await fetch(`${base}/api/python/run`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
    await attack(run, "bwrap", { home: os.homedir(), apiPort: server.address().port });
    let r = await run({ code: "x = bytearray(6 * 1024**3)\nprint('ALLOCATED')" });
    check(r.ok && r.exit === 137 && !/ALLOCATED/.test(r.stdout), "bwrap: the 4 GB memory cap holds");

    /* a link a run plants is not followed by the file preview */
    r = await run({ code: `import os\nos.symlink(${JSON.stringify(path.join(OUTSIDE, "secret.txt"))}, 'report.md')\nprint('linked')` });
    check(r.ok && /linked/.test(r.stdout), "bwrap: a run can plant a link in model/");
    res = await fetch(`${base}/api/workspace/file?path=model/report.md`);
    check(res.status === 403 && !/SECRET/.test(await res.text()), "but previewing or pinning it does not read the file it points to");
    fs.rmSync(path.join(MODEL, "report.md"), { force: true });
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
  fs.mkdirSync(path.join(tmp, "runner-tmp"));
  runner = spawn("python3", ["-I", "runner/runner.py"], {
    env: {
      ...process.env,
      RUNNER_SOCKET: SOCK,
      RUNNER_WORK: MODEL,
      RUNNER_TMP: path.join(tmp, "runner-tmp"),
      RUN_UID: String(process.getuid()),
      /* outside a container the test and the runner share a PID namespace, so
         the refusal of local peers is checked in the container instead */
      RUNNER_REFUSE_LOCAL_PEERS: "0",
      RUNNER_FILE_MAX_MB: "20",
      RUNNER_GROWTH_MAX_MB: "50",
      RUNNER_GROWTH_MAX_FILES: "300",
    },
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
  r = await run({ code: "import os; print(os.environ.get('HF_HUB_OFFLINE'))" });
  check(r.ok && r.stdout.trim() === "1", "runner: Hugging Face is told it is offline");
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

  /* the fixes from review, on the runner's side */
  const plant = "import os, sys\nd = os.path.join(os.environ['HOME'], '.local', 'lib', f'python{sys.version_info[0]}.{sys.version_info[1]}', 'site-packages')\nos.makedirs(d)\nopen(os.path.join(d, 'usercustomize.py'), 'w').write('print(\"PLANTED\")')\nprint('planted', os.environ['HOME'])";
  r = await run({ code: plant });
  check(r.ok && /planted/.test(r.stdout), "runner: a run can write startup code into its home folder");
  r = await run({ code: "print('clean')" });
  check(r.ok && /clean/.test(r.stdout) && !/PLANTED/.test(r.stdout + r.stderr), "runner: and the next run neither sees nor runs it");
  check(fs.readdirSync(path.join(tmp, "runner-tmp")).length === 0, "runner: each run's home folder is removed after it");
  r = await run({ code: "import time, os\nos.makedirs('fill', exist_ok=True)\nfor i in range(200):\n    open(f'fill/{i}.bin', 'wb').write(b'x' * 1024 * 1024)\n    time.sleep(0.02)\nprint('FILLED')" });
  check(r.ok && r.overCap && !/FILLED/.test(r.stdout), `runner: a run that keeps writing is stopped at the total cap (${r.overCap})`);
  fs.rmSync(path.join(MODEL, "fill"), { recursive: true, force: true });
  r = await run({ code: "open('big.bin', 'wb').write(b'x' * 30 * 1024 * 1024)" });
  check(r.ok && r.exit !== 0, "runner: one file cannot pass the per-file cap");
  fs.rmSync(path.join(MODEL, "big.bin"), { force: true });
  r = await run({ code: "import os\nos.makedirs('locked', exist_ok=True)\nopen('locked/f', 'w').close()\nos.chmod('locked', 0o600)" });
  r = await run({ code: "print('still here')" });
  check(r.ok && /still here/.test(r.stdout), "runner: a folder nobody can search does not break the next run");
  fs.chmodSync(path.join(MODEL, "locked"), 0o700);
  fs.rmSync(path.join(MODEL, "locked"), { recursive: true, force: true });

  /* the status answers while a run is going, and a second run waits its turn */
  const longRun = run({ code: "import time\ntime.sleep(3)\nprint('first')" });
  await sleep(300);
  let t1 = Date.now();
  const during = await viaSocket.status();
  check(during.available && Date.now() - t1 < 2000, "runner: the status answers during a run");
  const second = await run({ code: "print('second')" });
  check((await longRun).stdout.includes("first") && second.ok && /second/.test(second.stdout), "runner: a second run waits its turn instead of failing");

  /* Stop: the request is dropped, and the runner kills the run */
  const ctrl = new AbortController();
  const stopped = viaSocket.run({ code: "import time\ntime.sleep(30)", args: [MARK] }, ctrl.signal);
  await sleep(1500);
  check(lingering(), "runner: a long run is under way");
  ctrl.abort();
  check((await stopped).error === "stopped", "runner: the turn sees it stopped");
  await sleep(1500);
  check(!lingering(), "runner: and the runner killed it");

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
