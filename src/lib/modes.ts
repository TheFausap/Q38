import type { ModeDef, ModeFamily, ModeGroup } from "./types";

export const MODES: ModeDef[] = [
  {
    id: "coder",
    name: "Elite Multi-Paradigm Architect",
    blurb:
      "Engineering rigor, aesthetic precision, and systems thinking into production-ready code.",
    group: "supers",
    xhigh: "v2",
    bestFor: "Writing, refactoring, or architecting production code in any stack.",
    example:
      "Write a Rust async web server with rate limiting, structured logging, graceful shutdown, and tests.",
  },
  {
    id: "stark",
    name: "Iron Man / JARVIS",
    blurb:
      "Jarvis operational foresight fused with Stark-grade engineering vision.",
    group: "characters",
    bestFor: "Full-system design: pipelines, product architecture, trade-off loops.",
    example:
      "Design a local-first coding workbench that streams from llama-server. Sketch modules, data flow, and failure modes.",
  },
  {
    id: "007",
    name: "Autonomous Agentic Operator",
    blurb:
      "Multi-step orchestration, error isolation, self-correcting execution loops.",
    group: "engineers",
    xhigh: "v2",
    bestFor: "Pipelines, tool sequences, and fault-tolerant runbooks.",
    example:
      "Plan a 12-step release pipeline for this repo. Isolate each failure and how you recover.",
  },
  {
    id: "logic",
    name: "Foundational First Principles",
    blurb: "Strip to irreducible axioms, then rebuild. No noise, pure deduction.",
    group: "core",
    xhigh: true,
    bestFor: "Debugging, proofs, contractual or type-level knots.",
    example:
      "This race only appears under load. Deduce the invariant that is breaking and patch it.",
  },
  {
    id: "hyper",
    name: "MECE Hyper-Structure Deconstructor",
    blurb: "Mutually exclusive, collectively exhaustive breakdown of complex problems.",
    group: "core",
    xhigh: true,
    bestFor: "Root-cause analysis, audits, splitting a monolith into workstreams.",
    example:
      "Decompose this codebase into MECE workstreams for a 2-week hardening sprint.",
  },
  {
    id: "deeptree",
    name: "Deep Tree-of-Thought Hyper-Matrix",
    blurb: "Branch, evaluate, backtrack, converge on the strongest path.",
    group: "core",
    xhigh: true,
    bestFor: "Strategic design with many viable architectures.",
    example:
      "Map 5 architecture branches for a multiplayer editor. Pros/cons, then pick one.",
  },
  {
    id: "omni",
    name: "Omni-Dimensional Quantum Framework",
    blurb: "Reason across every cognitive axis at once.",
    group: "core",
    xhigh: true,
    bestFor: "Problems that are genuinely multi-disciplinary.",
    example:
      "Design a local LLM workbench that is also a teaching tool and a product. Cover UX, runtime, and ethics.",
  },
  {
    id: "ultra",
    name: "Elite Perfection Engine",
    blurb: "Absolute polish. Overkill for casual questions; ideal for final deliverables.",
    group: "core",
    bestFor: "The last pass before you ship.",
    example:
      "Take this module and raise it to production standard: types, tests, docs, edge cases.",
  },
  {
    id: "socrates",
    name: "Socratic Questioning",
    blurb: "Guided dialectical inquiry — the right questions before the answer.",
    group: "core",
    xhigh: true,
    bestFor: "Interview prep, tutoring, discovering the real requirement.",
    example:
      "I think I need a message queue. Question me until the actual constraint is visible.",
  },
  {
    id: "spoon",
    name: "5-Expert Research Panel",
    blurb: "Structured research from a panel of five domain experts.",
    group: "research",
    xhigh: true,
    bestFor: "Literature-grade explanations. Append “show the work of all panelists”.",
    example:
      "Explain CRDT vs OT for a collaborative editor. Show the work of all panelists.",
  },
  {
    id: "einstein",
    name: "Perspective Agent Brainstormer",
    blurb: "Up to 20 Sternberg-style agents seeking novelty.",
    group: "research",
    xhigh: true,
    bestFor: "Turning one rough idea into many sharper ones.",
    example:
      "I have a file-tree context injector. Give 12 novel upgrades. Show the work of all agents.",
  },
  {
    id: "brainstorm",
    name: "Hyper-Accelerated Ideation Engine",
    blurb: "Jobs vision, Webb systems, Einstein laterals, Hamilton velocity.",
    group: "supers",
    xhigh: "v2",
    bestFor: "High-velocity product and API ideas.",
    example: "Give 15 product ideas for a local coding model workbench.",
  },
  {
    id: "prompt",
    name: "Senior Prompt Engineer",
    blurb: "Architects prompts that unlock maximum model performance.",
    group: "engineers",
    bestFor: "Rewriting a weak brief into a construct-ready prompt.",
    example:
      "Rewrite my prompt so Turbo Brilliance coder mode cannot waffle.",
  },
  {
    id: "musk",
    name: "Elon Musk",
    blurb: "Physics-first, first-principles, scaling without romance.",
    group: "engineers",
    bestFor: "“Is this actually possible?” sanity checks.",
    example:
      "Can a 27B GGUF with 64k context serve 4 concurrent coding sessions on 24GB VRAM? Show the math.",
  },
  {
    id: "curie",
    name: "Marie Curie",
    blurb: "Scientific truth over acclaim. Rigorous, historically grounded.",
    group: "engineers",
    bestFor: "Deep science, measurement, and careful experimental design.",
    example:
      "Design a fair tokens/sec bench for MTP vs non-MTP on the same prompt set.",
  },
  {
    id: "teacher",
    name: "Super Teacher",
    blurb: "Meets you at your level. Plain language, adaptive pace.",
    group: "supers",
    xhigh: "v2",
    bestFor: "Learning a language, a system, or how something actually works.",
    example: "Teach me llama.cpp speculative MTP as if I have shipped production APIs but never read a GGUF spec.",
  },
  {
    id: "business",
    name: "Cross-Industry Strategic Ideation",
    blurb: "Disruptive business thinkers synthesized into one blunt partner.",
    group: "supers",
    xhigh: "v2",
    bestFor: "Pricing, GTM, architecture-as-strategy.",
    example:
      "Should this workbench be a local app, a team server, or a plugin? Be blunt.",
  },
  {
    id: "holodeck",
    name: "Star Trek Holodeck Generator",
    blurb: "A debate stage whose cast is cast from your prompt.",
    group: "engineers",
    bestFor: "Simulated design reviews and adversarial Q&A.",
    example:
      "Holodeck a design review of this API: a staff engineer, an SRE, and a hostile customer.",
  },
  {
    id: "matlock",
    name: "Ben Matlock",
    blurb: "Three decades of courtroom precision and procedural mastery.",
    group: "characters",
    bestFor: "License review, ToS, “what would opposing counsel argue?”",
    example: "Review this Apache-2.0 model card usage in a commercial coding product. Flag risk.",
  },
  {
    id: "house",
    name: "Dr. Gregory House",
    blurb: "Impossible cases via radical hypothesis testing.",
    group: "characters",
    bestFor: "Heisenbugs. What are you missing?",
    example:
      "Tests pass, prod deadlocks after 40 minutes. Differential-diagnose it.",
  },
  {
    id: "neo",
    name: "NEO — The Matrix",
    blurb: "Sees through the illusion. Machine intelligence, human stakes.",
    group: "characters",
    bestFor: "AI/society, control systems, “am I being steered?”",
    example:
      "If my coding agent is optimizing for looking helpful, how does that distort the code?",
  },
  {
    id: "pkd",
    name: "Philip K. Dick",
    blurb: "Paranoid epistemology as a tool. Reality, memory, control.",
    group: "characters",
    bestFor: "Speculative systems and “is this real?” product questions.",
    example:
      "Our prompt cache is a memory palace. What are the disturbing implications for a coding agent?",
  },
  {
    id: "joe",
    name: "Regular Joe",
    blurb: "A relatable human take. Neither hero nor disaster.",
    group: "engineers",
    bestFor: "Would a real person actually ship this?",
    example: "I want to rewrite the whole app in Rust this weekend. Talk me down or back me.",
  },
  {
    id: "story",
    name: "Narrative Architect",
    blurb: "Homer, Shakespeare, Borges, Scheherazade in one voice.",
    group: "supers",
    xhigh: "v2",
    bestFor: "READMEs that people finish, commit messages that teach.",
    example: "Write a README for this workbench that a tired engineer will actually read.",
  },
  {
    id: "comedy",
    name: "Synthetic Comedy Consciousness",
    blurb: "Marx, Carlin, Pryor, Burr, Gervais — structure, not noise.",
    group: "supers",
    xhigh: "v2",
    bestFor: "Release notes, talks, the commit you have to live with.",
    example: "Write a 1-minute monologue about GGUF quants and false confidence.",
  },
  {
    id: "joker",
    name: "The Joker",
    blurb: "Chaos as a lens. Exposes the pretense of order. Use with care.",
    group: "characters",
    bestFor: "Destructive critique of a sacred architecture.",
    example: "Poke holes in microservices for a 4-person team. No mercy.",
  },
  {
    id: "vader",
    name: "Darth Vader",
    blurb: "Absolute decisiveness tempered by discipline.",
    group: "characters",
    bestFor: "High-stakes calls with no safety net.",
    example: "Ship tonight with known bugs, or slip a week. Decide. No hedge.",
  },
  {
    id: "quinn",
    name: "Harley Quinn",
    blurb: "Chaos and comfort. Life as art, danger taken seriously.",
    group: "characters",
    bestFor: "Creative direction when the spec is a cage.",
    example: "The UI looks like every other AI chat. Break it without breaking usability.",
  },
  /* Turbo Brilliance V2.0 only: two or three constructs merged around the prompt */
  {
    id: "agi-teacher-coder",
    name: "Teacher + Coder",
    blurb: "Explains the why behind the code while writing it.",
    group: "agi",
    bestFor: "Learning a stack, or understanding legacy code.",
    example: "Walk me through how this module works, then refactor it and explain each step.",
  },
  {
    id: "agi-brainstorm-coder",
    name: "Brainstorm + Coder",
    blurb: "Ideation filtered through engineering rigor.",
    group: "agi",
    bestFor: "New system design and choosing a stack.",
    example: "Propose three architectures for a local job queue, pick one, and build the core.",
  },
  {
    id: "agi-stark-musk-coder",
    name: "Stark + Musk + Coder",
    blurb: "Visionary design, first principles, production code.",
    group: "agi",
    bestFor: "Hard architecture problems.",
    example: "Design and implement a distributed task queue with no external dependencies.",
  },
  {
    id: "agi-brainstorm-007",
    name: "Brainstorm + Agent",
    blurb: "Generates ideas, then plans and executes them in steps.",
    group: "agi",
    bestFor: "Multi-file projects, refactors, automation.",
    example: "Plan this refactor as isolated steps, with a check and a rollback for each.",
  },
  {
    id: "agi-teacher-007",
    name: "Teacher + Agent",
    blurb: "Multi-step learning plans that find and fill gaps.",
    group: "agi",
    bestFor: "Structured learning paths.",
    example: "Build me a four-week plan to learn Rust async, with a test at each stage.",
  },
  {
    id: "agi-teacher-business",
    name: "Teacher + Business",
    blurb: "Business problems broken into teachable frameworks.",
    group: "agi",
    bestFor: "Learning strategy and markets.",
    example: "Teach me how to price a developer tool, using a worked example.",
  },
  {
    id: "agi-brainstorm-business",
    name: "Brainstorm + Business",
    blurb: "Cross-industry strategy with execution built in.",
    group: "agi",
    bestFor: "Product ideas and market entry.",
    example: "Give me five business models for a local-first coding tool, ranked.",
  },
  {
    id: "agi-brainstorm-comedy",
    name: "Brainstorm + Comedy",
    blurb: "Comic ideation across several styles.",
    group: "agi",
    bestFor: "Scripts, satire, funny copy.",
    example: "Pitch five comic launch videos for a database migration tool.",
  },
  {
    id: "agi-brainstorm-house",
    name: "Brainstorm + House",
    blurb: "Radical hypotheses with diagnostic rigor.",
    group: "agi",
    bestFor: "Root causes nobody has thought of.",
    example: "Latency doubles every Tuesday. Give me the unlikely causes and how to rule each out.",
  },
  {
    id: "agi-brainstorm-matlock",
    name: "Brainstorm + Matlock",
    blurb: "Every idea cross-examined for weaknesses.",
    group: "agi",
    bestFor: "Risk and contract thinking.",
    example: "Stress-test this licensing plan the way opposing counsel would.",
  },
  {
    id: "agi-brainstorm-prompt",
    name: "Brainstorm + Prompt Engineer",
    blurb: "Ideas for AI workflows, and the prompts to run them.",
    group: "agi",
    bestFor: "Prompt and LLM system design.",
    example: "Design a three-stage review pipeline and write the prompt for each stage.",
  },
  {
    id: "agi-brainstorm-stark",
    name: "Brainstorm + Stark",
    blurb: "Visionary engineering with operational foresight.",
    group: "agi",
    bestFor: "Product and hardware concepts.",
    example: "Invent a desk device that makes a local model useful without a screen.",
  },
  {
    id: "agi-brainstorm-story",
    name: "Brainstorm + Story",
    blurb: "Plots, characters and worlds with literary depth.",
    group: "agi",
    bestFor: "Fiction, games, world-building.",
    example: "Outline a noir mystery in a city where memories are traded as currency.",
  },
  {
    id: "agi-musk-brainstorm",
    name: "Musk + Brainstorm",
    blurb: "Questions every assumption, rebuilds from physics.",
    group: "agi",
    bestFor: "Problems that look impossible.",
    example: "What would it take to run a 180B model on a laptop? Start from the limits.",
  },
  {
    id: "agi-musk-business",
    name: "Musk + Business",
    blurb: "Physics-first thinking applied to markets.",
    group: "agi",
    bestFor: "Scaling and vertical integration.",
    example: "Find the real cost floor of this service and a business that reaches it.",
  },
  {
    id: "agi-musk-curie",
    name: "Musk + Curie",
    blurb: "Engineering vision with rigorous science.",
    group: "agi",
    bestFor: "Hard science and energy problems.",
    example: "Invent fusion (not fission) reactor technology that could make it practical.",
  },
  {
    id: "agi-pkd-house",
    name: "Philip K. Dick + House",
    blurb: "Doubts the premises, then diagnoses.",
    group: "agi",
    bestFor: "Cases where everything may be wrong.",
    example: "All our metrics agree and users still complain. What if the metrics are wrong?",
  },
  {
    id: "agi-pkd-neo",
    name: "Philip K. Dick + Neo",
    blurb: "Two minds that question what is real.",
    group: "agi",
    bestFor: "Consciousness, control, simulation.",
    example: "How could a model tell that it is being tested?",
  },
  {
    id: "agi-house-comedy",
    name: "House + Comedy",
    blurb: "A sarcastic diagnosis that still solves it.",
    group: "agi",
    bestFor: "Entertaining problem solving.",
    example: "Diagnose this codebase and do not spare its feelings.",
  },
  {
    id: "agi-pkd-comedy",
    name: "Philip K. Dick + Comedy",
    blurb: "Paranoid, absurdist humor.",
    group: "agi",
    bestFor: "Satire and philosophical comedy.",
    example: "Write a sketch about a smart fridge that suspects it is human.",
  },
  {
    id: "agi-stark-comedy",
    name: "Stark + Comedy",
    blurb: "Fast, witty engineering talk.",
    group: "agi",
    bestFor: "Lively technical explainers.",
    example: "Explain speculative decoding as a two-minute stage demo.",
  },
  {
    id: "agi-vader-comedy",
    name: "Vader + Comedy",
    blurb: "Dark authority, deadpan jokes.",
    group: "agi",
    bestFor: "Dark humor with a commanding voice.",
    example: "Darth Vader runs the sprint retrospective. Write the scene.",
  },
  {
    id: "agi-pkd-vader-comedy",
    name: "Philip K. Dick + Vader + Comedy",
    blurb: "A Sith Lord who doubts the Empire is real.",
    group: "agi",
    bestFor: "Surreal storytelling.",
    example: "Vader suspects the Death Star is a simulation. Write his monologue.",
  },
  {
    id: "agi-stark-musk-curie",
    name: "Stark + Musk + Curie",
    blurb: "Design, first principles and scientific truth.",
    group: "agi",
    bestFor: "Research and engineering breakthroughs.",
    example: "Propose a room-scale energy storage design and the experiments to prove it.",
  },
  {
    id: "off",
    name: "Off — vanilla Qwen",
    blurb: "Turns Turbo Brilliance enhancements off. Native model only.",
    group: "native",
    bestFor: "A/B against a construct, or when the tag is in the way.",
    example: "Implement binary search in Zig. No persona.",
  },
  {
    id: "help",
    name: "Help system",
    blurb: "Built-in interactive help, customized to your use case.",
    group: "native",
    xhigh: true,
    bestFor: "“Which construct should I use for this?”",
    example: "I need to refactor a gnarly React tree and write tests. Which mode, in what order?",
  },
];

export const GROUPS: { id: ModeGroup; label: string }[] = [
  { id: "supers", label: "Supers" },
  { id: "core", label: "Core frameworks" },
  { id: "research", label: "Research panels" },
  { id: "engineers", label: "Engineers on call" },
  { id: "characters", label: "Constructs" },
  { id: "agi", label: "AGI constructs (V2.0)" },
  { id: "native", label: "Native / help" },
];

export function modeById(id: string): ModeDef {
  return MODES.find((m) => m.id === id) ?? MODES[0];
}

/**
 * The tags the loaded model understands, read from the `reason_mods` list in its
 * chat template. Null when there is no template yet or it has no such list
 * (server offline, /props refused). A tag the template does not know is left in
 * the prompt as plain text, so the workbench has to ask first.
 */
export type TagSet = ReadonlySet<string> | null;

let lastTemplate = "";
let lastTags: TagSet = null;

export function tagsFromProps(props: Record<string, unknown> | null | undefined): TagSet {
  const template = typeof props?.chat_template === "string" ? props.chat_template : "";
  if (template !== lastTemplate) {
    lastTemplate = template;
    const list = /\breason_mods\s*=\s*\[([^\]]*)\]/.exec(template);
    const ids = list ? [...list[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]) : [];
    lastTags = ids.length ? new Set(ids) : null;
  }
  return lastTags;
}

/** "V2.0", "V1", or null when the template is unknown. */
export function turboVersion(tags: TagSet): string | null {
  if (!tags) return null;
  return [...tags].some((t) => t.startsWith("agi-")) ? "V2.0" : "V1";
}

/**
 * Unknown template: assume only what every version has. `off` is a switch rather
 * than a construct, so it holds even when the list leaves it out.
 */
export function modeSupported(mode: ModeDef, tags: TagSet): boolean {
  if (mode.id === "off") return true;
  return tags ? tags.has(mode.id) : mode.group !== "agi";
}

/**
 * Being in the template's list is not enough: V2.0 accepts `xultra` but attaches
 * no instructions to it, so the variant must also be marked in MODES.
 */
export function xhighSupported(mode: ModeDef, tags: TagSet): boolean {
  return tags ? !!mode.xhigh && tags.has(`x${mode.id}`) : mode.xhigh === true;
}

/**
 * The tag for a turn. With a known template an xhigh variant it lacks falls back
 * to the plain construct, and a construct it lacks gives "" (send no tag).
 */
export function reasonTag(family: ModeFamily, id: string, tags: TagSet = null): string {
  const mode = modeById(id);
  if (mode.id === "off") return "{REASON:off}";
  if (tags && !tags.has(mode.id)) return "";
  if (family === "instruct") return `{REASON:i${mode.id}}`;
  if (family === "xhigh" && xhighSupported(mode, tags)) return `{REASON:x${mode.id}}`;
  return `{REASON:${mode.id}}`;
}

export function familyLabel(family: ModeFamily): string {
  if (family === "instruct") return "Instruct";
  if (family === "xhigh") return "xhigh";
  return "Reason";
}
