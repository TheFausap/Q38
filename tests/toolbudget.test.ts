/**
 * What one reply may spend on tools.
 *
 *   node --import ./tests/ts-resolve.mjs --experimental-strip-types tests/toolbudget.test.ts
 */
import assert from "node:assert/strict";
import { estimateTokens } from "../src/lib/context.ts";
import { toolBriefing } from "../src/lib/toolbrief.ts";
import { budgetScale, constructTokens, fitResult, toolLimits, windowUsed } from "../src/lib/toolbudget.ts";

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

console.log("tool budget checks passed");
