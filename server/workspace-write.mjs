import fs from "node:fs";
import path from "node:path";
import { writeDurable } from "./durable.mjs";

/**
 * The model's one way to put a file on disk: workspace_write — and to read
 * its own files back: workspace_read, behind the same fence.
 *
 * Everything it writes lands under its own namespace, ./workspace/model/…,
 * the same way github_read's saves land under ./workspace/github/…. Inside
 * that folder the model may create, replace and append to its own files;
 * outside it — your files, the GitHub copies, anything else — it cannot
 * reach, whatever path it names.
 *
 *   workspace_write { path: "notes/plan.md", content: "…" }
 *     → ./workspace/model/notes/plan.md
 *
 * mode "create" (the default) refuses a name that is taken, so a model that
 * meant a new file never silently wipes an old one; "overwrite" and "append"
 * have to be asked for.
 */

/** The folder inside ./workspace that belongs to the model. */
export const MODEL_DIR = "model";
/** Largest file one write may leave behind (after an append, too). */
export const WS_WRITE_MAX_BYTES = 2 * 1024 * 1024;
/** Written files at most this size come back with their text, ready to pin. */
const WS_PIN_MAX_BYTES = 800_000;
const MAX_DEPTH = 8;
const MAX_SEGMENT = 120;
const MODES = new Set(["create", "overwrite", "append"]);

/**
 * A path the model named, as clean segments under MODEL_DIR. Throws with a
 * reason the model can act on. A leading "model/" (the model echoing back a
 * path it was given) is dropped rather than nested.
 */
export function modelPath(raw) {
  let s = String(raw ?? "").trim().replace(/\\/g, "/");
  if (!s) throw new Error("no path given — name the file, e.g. notes/plan.md");
  if (/^[a-z]:\//i.test(s) || s.startsWith("/") || s.startsWith("~")) {
    throw new Error(`"${s}" is an absolute path — give a path relative to the workspace, e.g. notes/plan.md`);
  }
  s = s.replace(/^(\.\/)+/, "");
  if (s.startsWith("workspace/")) s = s.slice("workspace/".length);
  if (s.startsWith(`${MODEL_DIR}/`)) s = s.slice(MODEL_DIR.length + 1);
  if (s.endsWith("/")) throw new Error(`"${s}" names a folder — name a file inside it`);
  const segs = s.split("/").filter((p) => p !== "" && p !== ".");
  if (!segs.length) throw new Error("no file named");
  for (const seg of segs) {
    if (seg === "..") throw new Error(`"${s}" climbs out with ".." — write inside the workspace`);
    if (/[\u0000-\u001f\u007f]/.test(seg)) throw new Error(`"${s}" contains control characters`);
    if (seg.length > MAX_SEGMENT) throw new Error(`a name in "${s}" is longer than ${MAX_SEGMENT} characters`);
  }
  if (segs.length > MAX_DEPTH) throw new Error(`"${s}" is nested more than ${MAX_DEPTH} folders deep`);
  return segs;
}

/** No symlink anywhere between the model's folder and the target. */
export function noLinksOnTheWay(base, segs) {
  let cur = base;
  for (const seg of segs) {
    cur = path.join(cur, seg);
    let st;
    try {
      st = fs.lstatSync(cur);
    } catch {
      return; // the rest does not exist yet: nothing further to follow
    }
    if (st.isSymbolicLink()) throw new Error("that path goes through a link — links in the model's folder are not followed");
  }
}

/** Write one text file under ./workspace/model. Never throws; always an outcome. */
export function workspaceWrite({ path: rawPath, content, mode: rawMode } = {}, root) {
  let segs;
  try {
    segs = modelPath(rawPath);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  const mode = rawMode === undefined || rawMode === null || rawMode === "" ? "create" : String(rawMode).trim().toLowerCase();
  if (!MODES.has(mode)) return { ok: false, error: `mode "${rawMode}" is not one of create, overwrite, append` };
  if (typeof content !== "string") return { ok: false, error: "content must be text" };
  if (content.includes("\u0000")) return { ok: false, error: "content holds a NUL byte — only text files are written" };

  const rel = [MODEL_DIR, ...segs].join("/");
  const base = path.resolve(root, MODEL_DIR);
  const full = path.resolve(base, ...segs);
  const baseWithSep = base.endsWith(path.sep) ? base : base + path.sep;
  if (!full.startsWith(baseWithSep)) return { ok: false, error: "that path would leave the model's folder" };

  try {
    /* the model's folder itself must be a real folder, not a link elsewhere */
    if (fs.existsSync(base) && fs.lstatSync(base).isSymbolicLink()) {
      return { ok: false, error: "./workspace/model is a link; the model only writes into a real folder" };
    }
    noLinksOnTheWay(base, segs);
  } catch (err) {
    return { ok: false, error: err.message };
  }

  let existing = null;
  try {
    const st = fs.statSync(full);
    if (st.isDirectory()) return { ok: false, error: `${rel} is a folder — name a file inside it` };
    existing = st;
  } catch {
    existing = null;
  }
  if (existing && mode === "create") {
    return {
      ok: false,
      exists: true,
      path: rel,
      error: `${rel} already exists — pass mode "overwrite" to replace it or "append" to add to its end`,
    };
  }

  let text = content;
  if (mode === "append" && existing) {
    if (existing.size + Buffer.byteLength(content, "utf8") > WS_WRITE_MAX_BYTES) {
      return { ok: false, error: `appending would take ${rel} over the ${WS_WRITE_MAX_BYTES / 1024 / 1024} MB limit` };
    }
    const before = fs.readFileSync(full);
    if (before.includes(0)) return { ok: false, error: `${rel} is a binary file; only text files are appended to` };
    text = before.toString("utf8") + content;
  }
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > WS_WRITE_MAX_BYTES) {
    return { ok: false, error: `that is ${bytes} bytes, over the ${WS_WRITE_MAX_BYTES / 1024 / 1024} MB limit` };
  }

  try {
    writeDurable(full, text);
  } catch (err) {
    return { ok: false, error: `could not write ${rel}: ${err instanceof Error ? err.message : String(err)}` };
  }
  return {
    ok: true,
    path: rel,
    mode,
    created: !existing,
    bytes,
    lines: text.split("\n").length - (text.endsWith("\n") || text === "" ? 1 : 0),
    content: bytes <= WS_PIN_MAX_BYTES ? text : undefined,
  };
}

/** Most characters one read hands back; a longer file is read on by line. */
export const WS_READ_MAX_CHARS = 40_000;
const WS_LIST_MAX = 200;

/** Every file in the model's folder, links left out. */
function listModelFiles(base) {
  const files = [];
  const walk = (dir, depth) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (files.length >= WS_LIST_MAX) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory() && depth < MAX_DEPTH) walk(full, depth + 1);
      else if (e.isFile()) {
        files.push({ path: path.relative(base, full).split(path.sep).join("/"), bytes: fs.statSync(full).size });
      }
    }
  };
  walk(base, 1);
  return files;
}

/**
 * Read one of the model's own files back, or list them when no path is given.
 * The same fence as a write: ./workspace/model only, no links, text only.
 * Never throws; always an outcome.
 */
export function workspaceRead({ path: rawPath, start: rawStart } = {}, root) {
  const base = path.resolve(root, MODEL_DIR);
  try {
    if (!fs.existsSync(base)) {
      return rawPath ? { ok: false, error: "the model's folder is empty — nothing has been written yet" } : { ok: true, files: [] };
    }
    if (fs.lstatSync(base).isSymbolicLink()) {
      return { ok: false, error: "./workspace/model is a link; the model only reads a real folder" };
    }
    if (!String(rawPath ?? "").trim()) return { ok: true, files: listModelFiles(base) };

    const segs = modelPath(rawPath);
    noLinksOnTheWay(base, segs);
    const rel = [MODEL_DIR, ...segs].join("/");
    const full = path.resolve(base, ...segs);
    if (!full.startsWith(base + path.sep)) return { ok: false, error: "that path would leave the model's folder" };
    if (!fs.existsSync(full)) return { ok: false, path: rel, error: `${rel} does not exist`, files: listModelFiles(base) };
    const st = fs.statSync(full);
    if (!st.isFile()) return { ok: false, path: rel, error: `${rel} is not a file — name a file inside it`, files: listModelFiles(base) };
    if (st.size > WS_WRITE_MAX_BYTES) return { ok: false, path: rel, error: `${rel} is over the ${WS_WRITE_MAX_BYTES / 1024 / 1024} MB limit` };
    const raw = fs.readFileSync(full);
    if (raw.includes(0)) return { ok: false, path: rel, error: `${rel} is a binary file; only text files are read` };

    const lines = raw.toString("utf8").split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    const total = lines.length;
    const start = Math.max(1, Math.floor(Number(rawStart)) || 1);
    if (total && start > total) return { ok: false, path: rel, error: `${rel} has only ${total} lines` };
    const out = [];
    let chars = 0;
    for (let i = start - 1; i < total; i++) {
      if (out.length && chars + lines[i].length + 1 > WS_READ_MAX_CHARS) break;
      out.push(lines[i]);
      chars += lines[i].length + 1;
    }
    /* one line longer than the cap: cut it, and say so */
    const cutLine = out.length === 1 && out[0].length > WS_READ_MAX_CHARS;
    if (cutLine) out[0] = out[0].slice(0, WS_READ_MAX_CHARS);
    return { ok: true, path: rel, content: out.join("\n"), start, end: start - 1 + out.length, total, bytes: st.size, cutLine };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
