/**
 * What one reply may spend on tools.
 *
 *   node --import ./tests/ts-resolve.mjs --experimental-strip-types tests/toolbudget.test.ts
 */
import assert from "node:assert/strict";
import { estimateTokens } from "../src/lib/context.ts";
import { toolBriefing } from "../src/lib/toolbrief.ts";
import { readText } from "../src/lib/workspace.ts";
import { budgetScale, constructTokens, fitResult, missedCall, stopText, toolLimits, toolWindow, thinkingWasCut, windowUsed } from "../src/lib/toolbudget.ts";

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
assert.ok(missedCall(`then workspace_write it${cutLine}`, "files written", ws));
assert.ok(missedCall(`hmm${cutLine}`, "  ", ws), "cut and silent");
assert.ok(!missedCall(`as I recall${cutLine}`, "The answer is 4.", ws), "a plain answer is left alone");
assert.ok(!missedCall("then workspace_write it", "files written", ws), "nothing was cut");
assert.equal(four.caps.workspace_read, 4 * one.caps.workspace_read);

const slice = readText({}, { ok: true, path: "model/a.md", content: "```js\n1\n```", start: 1, end: 3, total: 9 });
assert.match(slice, /lines 1–3 of 9[\s\S]*start 4[\s\S]*\n````\n```js/, "its own fences stay inside");

console.log("tool budget checks passed");
