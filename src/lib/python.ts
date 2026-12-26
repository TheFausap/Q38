/**
 * python_run: the model runs Python in a sandbox (server/python-run.mjs).
 *
 * Pure: no fetch, no DOM. The request lives in `lib/api.ts`.
 */

export type PythonStatus = {
  available: boolean;
  backend?: "bwrap" | "socket";
  reason?: string;
  python?: string;
  packages?: string[];
  /** the cap runs get now: "8G" (bwrap) or what the Docker runner reports */
  memory?: string;
  /** the GB choices this host can hold (bwrap only: Docker's limit is the container's) */
  memoryChoices?: number[];
  hostMemoryGB?: number;
  seconds?: number;
};

/** The cap as the model and the user read it: "8G" → "8 GB". */
export function memoryLabel(memory?: string): string {
  const m = /^(\d+(?:\.\d+)?)\s*G(?:i?B)?$/i.exec(memory?.trim() ?? "");
  return m ? `${m[1]} GB` : memory?.trim() || "4 GB";
}

/** The cap the next run gets: Setup's choice when this sandbox takes it, else what the sandbox reported. */
export function runMemory(status: PythonStatus | null, choiceGB: number): string {
  if (status?.backend === "bwrap" && status.memoryChoices?.includes(choiceGB)) return `${choiceGB} GB`;
  return memoryLabel(status?.memory);
}

export type PythonRunOutcome = {
  ok: boolean;
  exit?: number;
  ms?: number;
  timedOut?: boolean;
  stopped?: boolean;
  /** why the run was stopped for what it wrote to ./workspace/model */
  overCap?: string;
  stdout?: string;
  stderr?: string;
  files?: { path: string; bytes: number; created: boolean }[];
  error?: string;
};

/** One run, as the reply keeps it for the reader. */
export type RunRecord = {
  /** the file run, or "snippet" */
  label: string;
  code?: string;
  exit?: number;
  ms?: number;
  timedOut?: boolean;
  /** what the model saw: output, files, or why it did not run */
  output: string;
};

/** Runs one turn may make on the normal tool budget. */
export const PY_MAX_RUNS_PER_TURN = 4;
/** Hard upper bound for the per-reply Python run limit in Setup. */
export const PY_MAX_RUNS_CAP = 100;
/** Characters of output the model gets back from one run. */
export const PY_OUTPUT_CHARS = 20_000;

/** 0 = follow the tool budget (4 / 8 / 16); otherwise a clamped positive integer. */
export function clampPythonMaxRuns(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.max(1, Math.min(PY_MAX_RUNS_CAP, Math.floor(n)));
}

/** The tool, with the time and memory limits the sandbox reported. */
export function pythonTools(seconds = 600, memory = "4 GB") {
  const limit = seconds % 60 === 0 && seconds >= 120 ? `${seconds / 60} minutes` : `${seconds} seconds`;
  return [
    {
      type: "function",
      function: {
        name: "python_run",
        description:
          "Run Python in a sandbox and get back its output. Either run a script you wrote with workspace_write (path, " +
          "relative to model/, run from its own folder) or a short snippet (code). numpy, scipy, sympy, matplotlib, " +
          "torch (CPU) and transformers are installed. No network, so transformers loads weights only from a folder " +
          "under model/, never by hub name. Only the model/ folder can be written, so save plots and results " +
          `there. At most ${limit} and ${memory} per run. Use it to check a calculation, test a script before handing it ` +
          "over, or compute a number instead of working it out in your head. For a long computation, pass a timeout " +
          "and print progress, so a run stopped at the limit still shows how far it got.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "a .py file under model/, e.g. phase0/checks.py" },
            code: { type: "string", description: "Python source to run, instead of path" },
            args: { type: "array", items: { type: "string" }, description: "command-line arguments" },
            timeout: { type: "integer", description: `seconds, at most ${seconds} (default ${seconds})` },
          },
          required: [],
        },
      },
    },
  ];
}

export const PYTHON_TOOLS = pythonTools();

/** A long output kept to its start and its end, where tracebacks and summaries are. */
export function trimOutput(text: string, max = PY_OUTPUT_CHARS): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.25);
  const tail = max - head;
  return `${text.slice(0, head)}\n[… ${text.length - max} characters cut …]\n${text.slice(-tail)}`;
}

function fenced(text: string): string {
  const fence = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${fence}text\n${text}\n${fence}`;
}

/** What the model reads back after a run. */
export function runText(label: string, out: PythonRunOutcome, max = PY_OUTPUT_CHARS, memory = "4 GB"): string {
  if (!out.ok) return `### Could not run ${label}\n${out.error || "no reason given"}.`;
  const secs = ((out.ms ?? 0) / 1000).toFixed(1);
  const why = out.timedOut
    ? " · stopped at the time limit"
    : out.stopped
      ? " · stopped by the user"
      : out.overCap
        ? ` · stopped: ${out.overCap}`
        : out.exit === 137
          ? ` · killed (most likely the ${memory} memory cap)`
          : "";
  const parts = [`### Ran ${label} · exit ${out.exit} · ${secs} s${why}`];
  const stdout = (out.stdout ?? "").trimEnd();
  const stderr = (out.stderr ?? "").trimEnd();
  /* stderr is where the traceback is: it gets its share first */
  const errRoom = stderr ? Math.min(stderr.length, Math.floor(max * (stdout ? 0.4 : 1))) : 0;
  if (stdout) parts.push(`stdout:\n${fenced(trimOutput(stdout, max - errRoom))}`);
  if (stderr) parts.push(`stderr:\n${fenced(trimOutput(stderr, errRoom))}`);
  if (!stdout && !stderr) parts.push("It printed nothing.");
  if (out.files?.length) {
    parts.push(
      `Files it wrote in ./workspace/model:\n${out.files
        .map((f) => `- ${f.path} (${f.bytes} bytes${f.created ? ", new" : ", changed"})`)
        .join("\n")}`,
    );
  }
  return parts.join("\n");
}
