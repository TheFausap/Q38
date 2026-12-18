/**
 * workspace_write: the model's one way to put a file on disk.
 *
 * Files land under ./workspace/model/… (server/workspace-write.mjs), the
 * model's own folder, the same way github_read's saves land under github/….
 * It can create, replace and append to files there, and nothing outside it.
 *
 * Pure: no fetch, no DOM. The request lives in `lib/api.ts`.
 */

export type WorkspaceWriteOutcome = {
  ok: boolean;
  /** where it landed, relative to ./workspace (always model/…) */
  path?: string;
  mode?: "create" | "overwrite" | "append";
  created?: boolean;
  bytes?: number;
  lines?: number;
  /** the whole file after the write, when small enough to pin */
  content?: string;
  /** a create that hit a taken name */
  exists?: boolean;
  error?: string;
};

/** A read of the model's own files: one slice of a file, or the list of them. */
export type WorkspaceReadOutcome = {
  ok: boolean;
  path?: string;
  content?: string;
  /** 1-based lines this slice covers, and how many the file has */
  start?: number;
  end?: number;
  total?: number;
  bytes?: number;
  /** a single line too long to hand back whole */
  cutLine?: boolean;
  /** paths relative to model/ */
  files?: { path: string; bytes: number }[];
  error?: string;
};

/** Reads one turn may make on the normal tool budget. */
export const WS_MAX_READS_PER_TURN = 8;

/** Writes one turn may make. */
export const WS_MAX_WRITES_PER_TURN = 8;

export const WORKSPACE_TOOLS = [
  {
    type: "function",
    function: {
      name: "workspace_read",
      description:
        "Read back a file you wrote earlier with workspace_write, exactly as it is on disk now, or list your files " +
        "when path is left out. Use it before you change a file, instead of rebuilding its text from memory. " +
        "A long file comes in slices: read on with the start line it gives you.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "file path inside the workspace's model/ folder, e.g. src/retry.py; leave out to list the files" },
          start: { type: "integer", description: "first line to read (default 1)" },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "workspace_write",
      description:
        "Write a text file into the user's workspace, where they can open it and pin it to later turns. " +
        "Use it when the user asks you to write, save, create or export a file — code, notes, a config, " +
        "a report — instead of only pasting it in the reply. Files go under model/ in the workspace; " +
        "path is relative to that, e.g. notes/plan.md or src/retry.py. Write the whole file in content. " +
        "mode 'create' (default) fails if the file exists; use 'overwrite' to replace a file you wrote " +
        "earlier, or 'append' to add to its end.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "file path inside the workspace's model/ folder, e.g. notes/plan.md" },
          content: { type: "string", description: "the full text of the file (or the text to add, with append)" },
          mode: {
            type: "string",
            enum: ["create", "overwrite", "append"],
            description: "create (default, fails if it exists), overwrite, or append",
          },
        },
        required: ["path", "content"],
      },
    },
  },
];

/** What the model reads back after a write. */
export function writeText(args: { path?: string }, out: WorkspaceWriteOutcome): string {
  if (!out.ok) {
    return [
      `### Could not write ${out.path || args.path || "that file"}`,
      `${out.error || "no reason given"}.`,
      out.exists ? "Call workspace_write again with mode overwrite or append if that is what you meant." : "",
    ]
      .filter(Boolean)
      .join("\n");
  }
  const verb = out.mode === "append" ? (out.created ? "Created" : "Appended to") : out.created ? "Created" : "Replaced";
  return [
    `### ${verb} ${out.path}`,
    `${out.lines} line${out.lines === 1 ? "" : "s"}, ${out.bytes} bytes, now in the user's workspace at ./workspace/${out.path}.`,
    "Tell the user where the file is; do not paste its whole content again unless they ask.",
  ].join("\n");
}

function fileList(files: { path: string; bytes: number }[]): string {
  return files.map((f) => `- ${f.path} (${f.bytes} bytes)`).join("\n");
}

/** What the model reads back after a read. */
export function readText(args: { path?: string }, out: WorkspaceReadOutcome): string {
  if (!out.ok) {
    return [
      `### Could not read ${out.path || args.path || "the workspace"}`,
      `${out.error || "no reason given"}.`,
      out.files?.length ? `Your files:\n${fileList(out.files)}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (out.files) {
    return out.files.length ? `### Your files in ./workspace/model\n${fileList(out.files)}` : "### No files yet\nNothing has been written to ./workspace/model.";
  }
  if (!out.total) return `### ${out.path}\nThe file is empty.`;
  const more = (out.end ?? 0) < out.total;
  const head = `### ${out.path} · lines ${out.start}–${out.end} of ${out.total}`;
  const body = out.content ?? "";
  /* a fence longer than any in the file, so its own fences do not close it */
  const fence = "`".repeat(Math.max(3, ...[...body.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return [
    head,
    more ? `There is more: call workspace_read again with start ${(out.end ?? 0) + 1}.` : "",
    out.cutLine ? "This line is too long to show whole; it is cut." : "",
    `${fence}\n${body}\n${fence}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** One line for the notice bar under the chat. */
export function writeNotice(out: WorkspaceWriteOutcome, asked: string): string {
  if (!out.ok) return `The model could not write ${out.path || asked || "a file"}: ${out.error || "no reason given"}`;
  const how = out.mode === "append" && !out.created ? "appended to" : out.created ? "written" : "replaced";
  return `${out.path} → ${how} in ./workspace by the model · tick it in the tree to pin it`;
}
