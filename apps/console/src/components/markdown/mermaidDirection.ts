export type MermaidDirection = "LR" | "TB" | "BT" | "RL";

const DIR_RE = /^(\s*(?:flowchart|graph)\s+)(TB|BT|LR|RL|TD|DT)(\s|$)/i;

/** Direction declared by a flowchart/graph source, normalized (TD→TB, DT→BT). */
export function parseMermaidDirection(code: string): MermaidDirection | null {
  const m = code.match(DIR_RE);
  if (!m) return null;
  const d = m[2]!.toUpperCase();
  if (d === "TD") return "TB";
  if (d === "DT") return "BT";
  return d as MermaidDirection;
}

/** Return the source with its flowchart direction swapped; unchanged when not a flowchart. */
export function withMermaidDirection(code: string, dir: MermaidDirection): string {
  if (!DIR_RE.test(code)) return code;
  return code.replace(DIR_RE, `$1${dir}$3`);
}

/** The opposite swap target: LR↔TB (the two reading directions UIs offer). */
export function swappedDirection(dir: MermaidDirection): MermaidDirection {
  return dir === "LR" ? "TB" : "LR";
}
