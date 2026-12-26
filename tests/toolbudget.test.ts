/**
 * What one reply may spend on tools.
 *
 *   node --import ./tests/ts-resolve.mjs --experimental-strip-types tests/toolbudget.test.ts
 */
import assert from "node:assert/strict";
import { estimateTokens } from "../src/lib/context.ts";
import { toolBriefing } from "../src/lib/toolbrief.ts";
import { readText } from "../src/lib/workspace.ts";
import { PY_MAX_RUNS_CAP, clampPythonMaxRuns, memoryLabel, pythonTools, runMemory, runText, trimOutput } from "../src/lib/python.ts";
import { budgetScale, constructTokens, dropNoCallMarker, fitResult, missedCall, missedCallNudge, NO_CALL_MARKER, plansCall, stopText, toolLimits, toolWindow, thinkingWasCut, windowUsed } from "../src/lib/toolbudget.ts";

const user = (content: string) => ({ id: "u", role: "user" as const, content });

const one = toolLimits(1);
const four = toolLimits(4);
assert.equal(one.rounds, 6);
assert.equal(one.caps.doc_search, 4);
assert.equal(toolLimits(2).rounds, 12);
assert.equal(four.caps.doc_read, 16);
assert.equal(four.caps.workspace_write, one.caps.workspace_write, "writes do not scale");
assert.equal(four.caps.doc_add, one.caps.doc_add, "nor do downloads");
for (const bad of [undefined, null, "4", 3, 0, NaN, 1000]) assert.equal(budgetScale(bad), 1);

const tools = [{ function: { name: "doc_search" } }, { function: { name: "doc_read" } }];
const brief = toolBriefing(tools, toolLimits(2));
assert.match(brief, /at most 12 rounds/);
assert.match(brief, /doc_search 8, doc_read 8\./);
assert.doesNotMatch(brief, /web_search/, "only the tools on offer");
assert.equal(toolBriefing([], one), "");

assert.equal(constructTokens([user("hello")]), 0);
assert.equal(constructTokens([user("{REASON:ioff} hello")]), 0);
/* never under what the V2.0 template was measured to add */
assert.ok(constructTokens([user("{REASON:coder} x")]) >= 2717);
assert.ok(constructTokens([user("{REASON:iagi-teacher-coder} x")]) >= 5905);
assert.ok(constructTokens([user("{REASON:agi-pkd-vader-comedy} x")]) >= 7512);
assert.equal(constructTokens([user("{REASON:agi-musk-curie} x"), user("{REASON:off} y")]), 0, "the last tag wins");

const sent = { messages: [user("{REASON:coder} hi")], system: ["s".repeat(3600)], trail: [], reply: "r".repeat(360) };
assert.equal(windowUsed({ prompt_n: 13, cache_n: 2704, predicted_n: 3 }, sent), 2720, "cached tokens are in the window too");
assert.ok(windowUsed({}, sent) >= 1000 + 2800 + 100, "with no counts: an estimate of everything sent");

assert.deepEqual(fitResult("short", 100), { text: "short", cut: false });
const cut = fitResult("x".repeat(10_000), 500);
assert.ok(cut.cut && estimateTokens(cut.text) <= 500 && /Cut here/.test(cut.text));

const window = { nCtx: 24_576, reserve: 8192, margin: 192, budget: 16_192 };
assert.equal(toolWindow({ ...window, source: "fallback" }), Infinity, "a guessed window never stops a tool");
assert.equal(toolWindow({ ...window, source: "props" }), 16_192);
assert.equal(toolWindow({ ...window, source: "settings" }), 16_192);
assert.equal(fitResult("x".repeat(10_000), Infinity).cut, false);

assert.match(stopText({ by: "rounds" }, 6, 1).notice, /all 6 rounds.*raise the tool budget/);
assert.doesNotMatch(stopText({ by: "rounds" }, 24, 4).notice, /raise/, "4x is the top");
assert.match(stopText({ by: "caps", names: ["doc_read", "doc_read"] }, 6, 1).notice, /: doc_read reached.*raise/);
assert.doesNotMatch(stopText({ by: "caps", names: ["doc_add", "workspace_write"] }, 6, 1).notice, /raise/, "raising does not help these");
assert.match(stopText({ by: "window" }, 6, 1).notice, /context window is nearly full/);

const cutLine = "\n\nI have thought about this long enough; time to give my answer.\n";
const ws = ["recall", "workspace_write"];
assert.ok(thinkingWasCut(`draft${cutLine}`));
assert.ok(!thinkingWasCut(`${cutLine} and then it went on`), "only where the thinking ends");
assert.equal(missedCall(`then workspace_write it${cutLine}`, "files written", ws), "cut");
assert.equal(missedCall(`hmm${cutLine}`, "  ", ws), "cut", "cut and silent");
assert.equal(missedCall(`as I recall${cutLine}`, "The answer is 4.", ws), null, "a plain answer is left alone");
assert.equal(missedCall("then workspace_write it", "files written", ws), "planned");

/* the endings of real thinking that stopped short of the call */
for (const t of [
  "Phase-1 gate list, and the disclosure. That's honest and valuable.\n\nLet me write.\n",
  "Let me write the final code.\n\nI'll now produce both tool calls in one block.\n\nWord on length: keep prose tight.",
  "Let me write the full rev-5 script now. Keep line count reasonable.\n\nThen reply.\n",
  "Good enough. Write it.\n",
]) assert.ok(plansCall(t, ws), t);
for (const t of [
  "Everything checks out. Let me write the final answer.\n",
  "Now I write the reply: concise, table-driven.",
  "I'll write my response in two parts.",
  "So the sum is 12. As I recall, that matches.",
  `${"Let me write it. ".repeat(1)}${"filler ".repeat(400)}Done; answer now.`,
]) assert.ok(!plansCall(t, ws), t);

assert.match(missedCallNudge("planned"), new RegExp(NO_CALL_MARKER.replace(/[[\]]/g, "\\$&")));
assert.match(missedCallNudge("cut"), /cut your thinking short/);
assert.equal(dropNoCallMarker(`  ${NO_CALL_MARKER}\n`), "");
assert.equal(dropNoCallMarker("plain text"), "plain text");
assert.equal(four.caps.workspace_read, 4 * one.caps.workspace_read);

const slice = readText({}, { ok: true, path: "model/a.md", content: "```js\n1\n```", start: 1, end: 3, total: 9 });
assert.match(slice, /lines 1–3 of 9[\s\S]*start 4[\s\S]*\n````\n```js/, "its own fences stay inside");

assert.equal(four.caps.python_run, 4 * one.caps.python_run);
assert.equal(clampPythonMaxRuns(0), 0);
assert.equal(clampPythonMaxRuns(-5), 0);
assert.equal(clampPythonMaxRuns(NaN), 0);
assert.equal(clampPythonMaxRuns(12.8), 12);
assert.equal(clampPythonMaxRuns(999), PY_MAX_RUNS_CAP);
assert.equal(toolLimits(1, { pythonMaxRuns: 0 }).caps.python_run, 4);
const pyHigh = toolLimits(1, { pythonMaxRuns: 20 });
assert.equal(pyHigh.caps.python_run, 20, "custom pythonMaxRuns overrides the budget");
assert.equal(pyHigh.rounds, 20, "rounds expand to at least pythonMaxRuns");
assert.equal(pyHigh.caps.doc_search, 4, "other tools stay on the budget");
const pyLow = toolLimits(4, { pythonMaxRuns: 2 });
assert.equal(pyLow.caps.python_run, 2, "custom pythonMaxRuns can also lower the cap");
assert.equal(pyLow.rounds, 24, "rounds never shrink below the budget");
assert.match(stopText({ by: "caps", names: ["python_run"] }, 24, 4).notice, /raise the Python run limit in Setup/);
assert.doesNotMatch(
  stopText({ by: "caps", names: ["python_run"] }, PY_MAX_RUNS_CAP, 4, { pythonMaxRuns: PY_MAX_RUNS_CAP }).notice,
  /raise/,
  "no raise hint once at the hard cap",
);
const ran = runText("phase0/c.py", { ok: true, exit: 0, ms: 2345, stdout: "C1: PASS\n", stderr: "", files: [{ path: "phase0/p.png", bytes: 9, created: true }] });
assert.match(ran, /^### Ran phase0\/c\.py · exit 0 · 2\.3 s\nstdout:\n```text\nC1: PASS\n```[\s\S]*phase0\/p\.png \(9 bytes, new\)/);
assert.match(runText("x", { ok: true, exit: 137, ms: 1, stdout: "", stderr: "" }), /memory cap[\s\S]*printed nothing/);
assert.match(runText("x", { ok: true, exit: 137, ms: 1, timedOut: true }), /time limit/);
assert.match(runText("x", { ok: true, exit: 137, ms: 1 }, undefined, "16 GB"), /the 16 GB memory cap/);
assert.equal(memoryLabel("8G"), "8 GB");
assert.equal(memoryLabel(undefined), "4 GB");
const bw = { available: true, backend: "bwrap" as const, memory: "4G", memoryChoices: [4, 8] };
assert.equal(runMemory(bw, 8), "8 GB", "bubblewrap: Setup's choice is the cap");
assert.equal(runMemory(bw, 16), "4 GB", "a choice the host cannot hold is not what the run gets");
assert.equal(runMemory({ available: true, backend: "socket", memory: "8G" }, 16), "8 GB", "Docker: the container's limit, whatever Setup says");
assert.match(pythonTools(600, "8 GB")[0].function.description, /At most 10 minutes and 8 GB per run/);
assert.equal(runText("x", { ok: false, error: "no sandbox" }), "### Could not run x\nno sandbox.");
const long = runText("x", { ok: true, exit: 1, ms: 1, stdout: "o".repeat(50_000), stderr: "e".repeat(50_000) + "ValueError: last line" }, 20_000);
assert.ok(long.length < 21_000 && /ValueError: last line/.test(long) && /characters cut/.test(long), "a flood is cut to its start and end, the traceback kept");
assert.equal(trimOutput("abc", 10), "abc");

console.log("tool budget checks passed");
