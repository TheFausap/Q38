/**
 * Which {REASON:…} tags the workbench offers and sends, per template version.
 *
 *   node --experimental-strip-types tests/modes.test.ts
 */
import assert from "node:assert/strict";
import { modeById, modeSupported, MODES, reasonTag, tagsFromProps, turboVersion, xhighSupported } from "../src/lib/modes.ts";
import { currentSystemPrompt, DEFAULT_SYSTEM } from "../src/lib/types.ts";

const props = (ids: string[]) => ({
  chat_template: `{%- set reason_mods = [${ids.map((i) => `'${i}'`).join(", ")}] %}\n{%- set default_effort = 'xhigh' %}`,
});
const v1x = ["omni", "deeptree", "hyper", "socrates", "logic", "einstein", "spoon", "help"];
const v2x = ["coder", "007", "brainstorm", "business", "story", "teacher", "comedy"];
const plain = MODES.filter((m) => m.group !== "agi").map((m) => m.id);
const agi = MODES.filter((m) => m.group === "agi").map((m) => m.id);

assert.equal(agi.length, 24);
assert.equal(new Set(MODES.map((m) => m.id)).size, MODES.length, "ids are unique");
assert.deepEqual(MODES.filter((m) => m.xhigh === true).map((m) => m.id).sort(), [...v1x].sort());
assert.deepEqual(MODES.filter((m) => m.xhigh === "v2").map((m) => m.id).sort(), [...v2x].sort());

const v1 = tagsFromProps(props([...plain, ...v1x.map((i) => `x${i}`)]));
assert.equal(turboVersion(v1), "V1");
assert.ok(!MODES.some((m) => m.group === "agi" && modeSupported(m, v1)), "no AGI on V1");
assert.equal(reasonTag("xhigh", "coder", v1), "{REASON:coder}", "a missing x variant falls back");
assert.equal(reasonTag("xhigh", "logic", v1), "{REASON:xlogic}");
assert.equal(reasonTag("reasoning", "agi-musk-curie", v1), "", "never a tag the template would leave in the prompt");

const v2 = tagsFromProps(props([...plain, ...agi, "xultra", "high", ...[...v1x, ...v2x].map((i) => `x${i}`)]));
assert.equal(turboVersion(v2), "V2.0");
assert.ok(MODES.every((m) => modeSupported(m, v2)));
assert.equal(reasonTag("xhigh", "coder", v2), "{REASON:xcoder}");
assert.equal(reasonTag("instruct", "agi-musk-curie", v2), "{REASON:iagi-musk-curie}");
assert.equal(reasonTag("xhigh", "agi-musk-curie", v2), "{REASON:agi-musk-curie}", "AGI has no x variant");
assert.equal(reasonTag("xhigh", "ultra", v2), "{REASON:ultra}", "xultra is accepted by V2 but empty");
assert.ok(!xhighSupported(modeById("ultra"), v2));
assert.equal(reasonTag("xhigh", "help", v2), "{REASON:xhelp}");
assert.equal(reasonTag("instruct", "off", v2), "{REASON:off}");

const bare = tagsFromProps(props(["coder", "logic"]));
assert.equal(reasonTag("reasoning", "off", bare), "{REASON:off}", "off is sent even when the list leaves it out");
assert.ok(modeSupported(modeById("off"), bare));
assert.equal(reasonTag("reasoning", "help", bare), "");

for (const unknown of [null, undefined, {}, { chat_template: "{{ messages }}" }]) {
  assert.equal(tagsFromProps(unknown), null);
}
assert.ok(!modeSupported(modeById("agi-musk-curie"), null) && modeSupported(modeById("coder"), null), "unknown: the V1 list");
assert.ok(!xhighSupported(modeById("coder"), null) && xhighSupported(modeById("logic"), null));

assert.equal(reasonTag("xhigh", "coder", null), "{REASON:coder}", "unknown: no V2-only variant is sent either");
assert.equal(reasonTag("xhigh", "logic", null), "{REASON:xlogic}");

const rest = DEFAULT_SYSTEM.slice(DEFAULT_SYSTEM.indexOf(" Prefer complete"));
for (const name of ["Qwen3.8-27B Jumbo Fusion IQ 747-900 Turbo-Brilliance (NEO MTP)", "Qwen3.8-27B Turbo-Brilliance (NEO MAX MTP)"]) {
  assert.equal(currentSystemPrompt(`You are Q38, a coding workbench running DavidAU's ${name} via llama-server.${rest}`), DEFAULT_SYSTEM);
}
assert.equal(currentSystemPrompt("My own prompt."), "My own prompt.");

console.log("mode checks passed");
