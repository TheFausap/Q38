#!/usr/bin/env node
/**
 * The Python environment python_run uses under npm start (the bwrap sandbox):
 * a venv in Q38's state folder with numpy, scipy, sympy, matplotlib,
 * transformers and the CPU build of PyTorch.
 *
 *   npm run python:setup               # everything (PyTorch adds about 1 GB)
 *   npm run python:setup -- --no-torch # without PyTorch
 *
 * Uses uv when it is installed, python3 -m venv and pip otherwise. The venv is
 * built on the system Python (/usr/bin/python3), because the sandbox only
 * mounts /usr and the venv itself. Q38_PYTHON_ENV moves it elsewhere.
 * In Docker the runner image has these packages already (runner/Dockerfile).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const state = process.env.Q38_STATE_DIR
  ? path.resolve(process.env.Q38_STATE_DIR)
  : path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "q38");
const env = process.env.Q38_PYTHON_ENV ? path.resolve(process.env.Q38_PYTHON_ENV) : path.join(state, "python-env");
const torch = !process.argv.includes("--no-torch");
const base = ["/usr/bin/python3", "/usr/local/bin/python3"].find((p) => fs.existsSync(p));
if (!base) {
  console.error("no system python3 in /usr/bin or /usr/local/bin — install it first");
  process.exit(1);
}
if (fs.realpathSync(base).startsWith(os.homedir())) {
  console.error(`${base} lives in your home folder, which the sandbox does not mount`);
  process.exit(1);
}

const sh = (cmd, args) => {
  console.log(`$ ${cmd} ${args.join(" ")}`);
  const r = spawnSync(cmd, args, { stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
const hasUv = spawnSync("uv", ["--version"]).status === 0;
const py = path.join(env, "bin", "python");
if (hasUv) sh("uv", ["venv", "--allow-existing", "--python", base, env]);
else sh(base, ["-m", "venv", env]);
const install = (pkgs, extra = []) =>
  hasUv ? sh("uv", ["pip", "install", "--python", py, ...pkgs, ...extra]) : sh(py, ["-m", "pip", "install", ...pkgs, ...extra]);
install(["numpy", "scipy", "sympy", "matplotlib", "transformers"]);
if (torch) install(["torch"], ["--index-url", "https://download.pytorch.org/whl/cpu"]);
console.log(`\nready: ${env}\nTurn it on in Q38: Setup → Python → let the model run Python.`);
