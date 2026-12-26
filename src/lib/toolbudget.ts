import { CHARS_PER_TOKEN, estimateTokens, messagesTokens, type ContextBudget } from "./context.ts";
import { DOC_MAX_ADDS_PER_TURN, DOC_MAX_READS_PER_TURN, DOC_MAX_SEARCHES_PER_TURN } from "./library.ts";
import { GH_MAX_READS_PER_TURN, GH_MAX_SEARCHES_PER_TURN, GH_MAX_TREES_PER_TURN } from "./github.ts";
import { SKILL_MAX_LOADS_PER_TURN, SKILL_MAX_SEARCHES_PER_TURN } from "./skills.ts";
import type { ChatMessage, Timings } from "./types.ts";
import { MAX_TOOL_HOPS, WEB_MAX_FETCHES_PER_TURN, WEB_MAX_SEARCHES_PER_TURN } from "./web.ts";
import { PY_MAX_RUNS_CAP, PY_MAX_RUNS_PER_TURN, clampPythonMaxRuns } from "./python.ts";
import { WS_MAX_READS_PER_TURN, WS_MAX_WRITES_PER_TURN } from "./workspace.ts";

/**
 * What one reply may spend on tools: rounds, calls per tool, and room in the
 * window. The first two scale with the "tool budget" setting; the room does not,
 * so a larger budget can never push the prompt past the context.
 */

/** How many times one turn may go to the memory on disk before it has to answer. */
const MAX_RECALL_HOPS = 2;
/** Below this much free room a lookup is not worth running. */
export const MIN_RESULT_ROOM = 300;

export type ToolLimits = { rounds: number; caps: Record<string, number> };
export type ToolLimitOverrides = { pythonMaxRuns?: unknown };

/** Settings come off disk, so anything but 2 or 4 is the normal budget. */
export function budgetScale(value: unknown): 1 | 2 | 4 {
  return value === 2 || value === 4 ? value : 1;
}

export function toolLimits(setting: unknown, overrides?: ToolLimitOverrides): ToolLimits {
  const k = budgetScale(setting);
  const customPy = clampPythonMaxRuns(overrides?.pythonMaxRuns);
  const pythonRun = customPy > 0 ? customPy : PY_MAX_RUNS_PER_TURN * k;
  return {
    rounds: Math.max(MAX_TOOL_HOPS * k, pythonRun),
    caps: {
      recall: MAX_RECALL_HOPS * k,
      web_search: WEB_MAX_SEARCHES_PER_TURN * k,
      web_fetch: WEB_MAX_FETCHES_PER_TURN * k,
      skill_search: SKILL_MAX_SEARCHES_PER_TURN * k,
      skill_load: SKILL_MAX_LOADS_PER_TURN * k,
      doc_search: DOC_MAX_SEARCHES_PER_TURN * k,
      doc_read: DOC_MAX_READS_PER_TURN * k,
      github_search: GH_MAX_SEARCHES_PER_TURN * k,
      github_tree: GH_MAX_TREES_PER_TURN * k,
      github_read: GH_MAX_READS_PER_TURN * k,
      workspace_read: WS_MAX_READS_PER_TURN * k,
      python_run: pythonRun,
      /* these change the disk, so they do not scale */
      doc_add: DOC_MAX_ADDS_PER_TURN,
      workspace_write: WS_MAX_WRITES_PER_TURN,
    },
  };
}

/** These change the disk, so their caps stay put whatever the setting. */
const UNSCALED = new Set(["doc_add", "workspace_write"]);

/**
 * Prompt tokens the tools may fill. With no known window there is nothing to
 * check against: the fallback size is a guess, far under what most servers run.
 */
export function toolWindow(budget: ContextBudget): number {
  return budget.source === "fallback" ? Infinity : budget.budget;
}

/** Why the tool loop ended while the model was still asking. */
export type ToolStop = { by: "window" } | { by: "rounds" } | { by: "caps"; names: string[] };

/** The stop in words: for the model, for the banner, and for the turn trace. */
export function stopText(
  stop: ToolStop,
  rounds: number,
  setting: unknown,
  overrides?: ToolLimitOverrides,
): { why: string; notice: string; note: string } {
  if (stop.by === "window") {
    return {
      why: "The context window is nearly full.",
      notice: "Tools stopped: the context window is nearly full. The reply uses what was read so far; send another message to go on.",
      note: "tools stopped: the context window is nearly full",
    };
  }
  const names = stop.by === "caps" ? [...new Set(stop.names)] : [];
  const canRaiseBudget = budgetScale(setting) < 4 && (!names.length || names.some((n) => !UNSCALED.has(n)));
  const currentPy = toolLimits(setting, overrides).caps.python_run;
  const canRaisePython = names.includes("python_run") && currentPy < PY_MAX_RUNS_CAP;
  const what = names.length ? `${names.join(", ")} reached the limit for one reply` : `this reply used all ${rounds} rounds of tool calls`;
  const raiseHint = canRaiseBudget
    ? ", or raise the tool budget in Setup"
    : canRaisePython
      ? ", or raise the Python run limit in Setup"
      : "";
  return {
    why: "The tool budget for this turn is used up.",
    notice: `Tools stopped: ${what}. Send another message to go on${raiseHint}.`,
    note: `tools stopped: the tool budget was used up${names.length ? ` (${names.join(", ")})` : ""}`,
  };
}

/** The limits in words, for the tool briefing. */
export function limitsText(names: string[], limits: ToolLimits): string {
  const caps = names.filter((n) => limits.caps[n]).map((n) => `${n} ${limits.caps[n]}`);
  if (!caps.length) return "";
  return (
    `Limits for one reply: at most ${limits.rounds} rounds of tool calls, and per tool: ${caps.join(", ")}. ` +
    "Several calls made together count as one round, so make independent calls together, and do the most important ones first. " +
    "If something stays unread when the limits run out, say so; the user's next message starts with fresh limits."
  );
}

/**
 * Prompt tokens the chat template adds for the construct in force (the last tag
 * wins). Rounded up from what V2.0 measured: 2.3–2.8k for one persona, 5.9k for
 * two, 7.5k for three.
 */
export function constructTokens(messages: ChatMessage[]): number {
  let tag = "";
  for (const m of messages) {
    if (m.role === "user") tag = /\{REASON:([^}]+)\}/.exec(m.content)?.[1] ?? tag;
  }
  if (!tag || /^(i?off|x?high|medium|low)$/.test(tag)) return 0;
  const agi = /^i?agi-(.+)$/.exec(tag);
  return agi ? 1000 + 2500 * agi[1].split("-").length : 2800;
}

/**
 * Tokens in the window once a round has ended: what the server counted, or an
 * estimate of the whole prompt when it reported nothing. `prompt_n` leaves out
 * the part served from the prompt cache, so the two are added.
 */
export function windowUsed(
  timings: Timings,
  sent: { messages: ChatMessage[]; system: string[]; tools?: unknown[]; trail: unknown[]; reply: string },
): number {
  const reply = timings.predicted_n ?? estimateTokens(sent.reply);
  if (timings.prompt_n !== undefined) return timings.prompt_n + (timings.cache_n ?? 0) + reply;
  return (
    messagesTokens(sent.messages) +
    constructTokens(sent.messages) +
    sent.system.reduce((n, s) => n + estimateTokens(s), 0) +
    (sent.tools?.length ? estimateTokens(JSON.stringify(sent.tools)) : 0) +
    (sent.trail.length ? estimateTokens(JSON.stringify(sent.trail)) : 0) +
    reply
  );
}

/** A result cut to the room left, and marked as cut so it is not read as complete. */
export function fitResult(text: string, room: number): { text: string; cut: boolean } {
  if (estimateTokens(text) <= room) return { text, cut: false };
  const note = "\n\n[Cut here: the context window is nearly full. The rest was not read.]";
  const chars = Math.max(0, Math.floor(room * CHARS_PER_TOKEN) - note.length);
  return { text: text.slice(0, chars) + note, cut: true };
}

/**
 * Strata ends a model's thinking itself, to keep room for the answer (by
 * default once three quarters of max_tokens are spent), and writes this line
 * where it cut. The reply still finishes with "stop", so this is the only sign.
 */
export function thinkingWasCut(thinking: string): boolean {
  return /I have thought about this long enough; time to give my answer\.\s*$/.test(thinking);
}

/** How far back from the end of the thinking a plan to call still counts. */
const PLAN_TAIL = 1500;

/**
 * The end of the thinking says a call comes next: a tool on offer by name, or
 * "let me write", "both tool calls", "I'll save it"… Writing the answer is
 * not a call, so "let me write the final answer" does not count. Names without
 * "_" are ordinary words ("recall"), so they do not count either.
 */
export function plansCall(thinking: string, offered: string[]): boolean {
  const tail = thinking.slice(-PLAN_TAIL);
  if (offered.some((n) => n.includes("_") && tail.includes(n))) return true;
  const plan =
    /\b(?:tool calls?|(?:let me|let's|I'll|I will|I'm going to|now I)\s+(?:now\s+)?(?:write|save|call|produce|create|append|read|make)|write it|save it)\b(.{0,40})/gi;
  for (const m of tail.matchAll(plan)) {
    if (!/^[\s\w-]{0,20}?\b(?:answer|reply|response|summary|prose)\b/i.test(m[1])) return true;
  }
  return false;
}

/**
 * A round that made no call but stopped short of one: the server cut its
 * thinking (and it said nothing, or was working towards a tool), or its
 * thinking ended on a plan to call. Null when nothing looks missed.
 */
export function missedCall(thinking: string, reply: string, offered: string[]): "cut" | "planned" | null {
  if (thinkingWasCut(thinking) && (!reply.trim() || offered.some((n) => n.includes("_") && thinking.includes(n)))) return "cut";
  return plansCall(thinking, offered) ? "planned" : null;
}

/** What the model answers when no call was meant; the workbench removes it. */
export const NO_CALL_MARKER = "[[no-tool-call]]";

/** The marker out of a reply, with the space around it. */
export function dropNoCallMarker(text: string): string {
  return text.includes(NO_CALL_MARKER) ? text.split(NO_CALL_MARKER).join("").trim() : text;
}

/** Sent once after such a round, as a user turn the user does not see. */
export function missedCallNudge(why: "cut" | "planned"): string {
  return (
    "[Workbench note, not from the user] " +
    (why === "cut"
      ? "The server cut your thinking short to leave room for the answer, and your last message made no tool call. "
      : "Your thinking ended on a plan to call a tool, but your last message made no tool call. ") +
    "Nothing you planned there has happened: no file was written or changed. If the request still needs a tool call, " +
    "make it now, working from the draft in your thinking above rather than thinking it through again, and if you " +
    `reported something as done that was not, correct it. If you did not mean to call a tool, reply with exactly ${NO_CALL_MARKER} and nothing else.`
  );
}
