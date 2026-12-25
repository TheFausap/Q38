/**
 * The tool briefing: a few lines at the top of the system message saying
 * which tools this turn has and that they are real.
 *
 * Tools reach the model only as JSON schemas rendered by the chat template.
 * A model trained to say "I cannot browse" will often say exactly that —
 * especially in a long reasoning mode, and especially once the transcript
 * already holds one such refusal — unless it is told in plain words that the
 * tools exist. The briefing is written from the tools actually offered on the
 * turn, so it never promises one that is not there.
 */
import { limitsText, type ToolLimits } from "./toolbudget.ts";

type ToolDef = { function?: { name?: string } };

const PURPOSE: Record<string, string> = {
  web_search: "search the web",
  web_fetch: "read a web page",
  doc_add: "download a PDF or long document into the library (and OCR it when asked)",
  doc_search: "search the library's documents",
  doc_read: "read a document's outline or a whole section",
  skill_load: "load a procedure manual for a library or method",
  skill_search: "find a procedure manual",
  recall: "read earlier conversation back off the disk",
  github_search: "search GitHub code or repositories",
  github_tree: "list a GitHub repository's files",
  github_read: "read a file from a GitHub repository, a slice of lines at a time",
  workspace_read: "read back, or list, the files you wrote into the workspace",
  python_run: "run Python (numpy, scipy, sympy, matplotlib, torch, transformers) in a sandbox and read its output",
  workspace_write: "write a text file into the user's workspace (under model/)",
};

/**
 * Skills worth opening before a kind of work, named in the briefing when they
 * are installed. A model given skill_load and a catalogue rarely opens one on
 * its own; told when, it does. Order: the most general first.
 */
const SKILL_WHEN: { skill: string; when: string }[] = [
  { skill: "numerical-verification", when: "before numerical or mathematical work: a derivation you will rely on, a script that measures or simulates something, a claim that a quantity scales as A^k or n^k, or a pass/fail threshold" },
  { skill: "sympy", when: "before symbolic algebra, calculus or solving equations exactly" },
  { skill: "statistical-power", when: "before choosing how many trials, samples or seeds a test needs" },
  { skill: "statistical-analysis", when: "before choosing or reporting a statistical test" },
  { skill: "uncertainty-and-units", when: "before propagating errors or checking physical units" },
];

/** The briefing's line on when to load a skill, for the skills installed. */
export function skillCues(installed: string[]): string {
  const have = new Set(installed);
  const cues = SKILL_WHEN.filter((c) => have.has(c.skill));
  if (!cues.length) return "";
  return [
    "Load the matching skill with skill_load before you start, unless it is already loaded earlier in this conversation:",
    ...cues.map((c) => `- ${c.skill}: ${c.when}`),
    "Then follow it; say which skill you used.",
  ].join("\n");
}

export function toolNames(tools: unknown[] | undefined): string[] {
  return (tools ?? [])
    .map((t) => (t as ToolDef)?.function?.name)
    .filter((n): n is string => typeof n === "string" && n.length > 0);
}

/** The briefing for these tools, or "" when there are none. */
export function toolBriefing(tools: unknown[] | undefined, limits?: ToolLimits, skills: string[] = []): string {
  const names = toolNames(tools);
  if (!names.length) return "";
  const has = (n: string) => names.includes(n);
  const lines = [
    "## Tools available in this conversation",
    "You are connected to tools that the workbench runs for you. Call them by name; their results come back to you in this conversation.",
    ...names.map((n) => `- ${n}: ${PURPOSE[n] ?? "see its description"}`),
  ];
  const can: string[] = [];
  if (has("web_search") || has("web_fetch")) can.push("you DO have internet access through web_search and web_fetch");
  if (has("github_read")) can.push("you CAN read GitHub repositories — public and the user's private ones — through github_tree and github_read");
  if (has("workspace_write")) can.push("you CAN write files into the user's workspace through workspace_write");
  if (has("python_run")) can.push("you CAN run Python and see its output through python_run");
  if (has("doc_add")) can.push("you CAN download and read PDFs and papers through doc_add, then doc_search and doc_read");
  if (can.length) {
    lines.push(
      "",
      `Because of these tools, ${can.join(", and ")}. Never tell the user that you cannot browse, ` +
        "download, open links or read papers — call the tool instead. If a tool call fails, say what failed and why.",
    );
  }
  if (has("doc_add")) {
    lines.push(
      "To work from a paper: doc_add(url) once, then doc_search for the passage or doc_read for a section, " +
        "and quote it with section and page. Answer about a paper from what you read, not from memory.",
    );
  }
  if (has("github_read")) {
    lines.push(
      "To work from a repository: github_tree to see its layout, then github_read the files you need; " +
        "a long file comes back in slices, so read on with the line it gives you instead of guessing the rest. " +
        "Cite files as owner/repo/path:line. When the user wants to keep or work on a file, github_read it with save: true.",
    );
  }
  if (has("workspace_write")) {
    lines.push(
      "When the user asks you to write, save or create a file, call workspace_write with the whole file as content " +
        "instead of only showing it in your reply; then say where it went (./workspace/model/<path>). " +
        (has("workspace_read")
          ? "To change a file you wrote earlier, workspace_read it first, then write it again with mode overwrite. "
          : "To change a file you wrote earlier, write it again with mode overwrite. ") +
        "Put a file's text straight into the call instead of drafting it in your thinking, and never say a file " +
        "was written before the call has come back.",
    );
  }
  if (has("python_run")) {
    lines.push(
      "Run code instead of guessing what it prints: compute numbers and thresholds with python_run rather than in your " +
        "head, and run a script you wrote before telling the user it works. Report what the run printed, not what you " +
        "expected it to print; if it failed, fix it and run it again.",
    );
  }
  if (has("skill_load")) {
    const cues = skillCues(skills);
    if (cues) lines.push("", cues);
  }
  const budget = limits ? limitsText(names, limits) : "";
  if (budget) lines.push("", budget);
  return lines.join("\n");
}
