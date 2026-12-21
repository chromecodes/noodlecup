export type CalloutKind = "note" | "tip" | "important" | "warning" | "caution";

export interface ParsedCallout {
  kind: CalloutKind;
  title: string;
  body: string;
}

const TITLES: Record<CalloutKind, string> = {
  note: "Note",
  tip: "Tip",
  important: "Important",
  warning: "Warning",
  caution: "Caution",
};

/** Parse a GitHub alert header (`[!NOTE]` etc.) from the first line of text. */
export function parseCallout(text: string): ParsedCallout | null {
  const match = text.match(/^\s*>?\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*([^\n]*)$/im);
  if (!match) return null;
  const kind = match[1]!.toLowerCase() as CalloutKind;
  const customTitle = (match[2] ?? "").trim();
  const rest = text.slice(match.index! + match[0].length).replace(/^\n+/, "");
  // Strip leading blockquote markers left on body lines.
  const body = rest.split("\n").map((l) => l.replace(/^\s*>\s?/, "")).join("\n").trim();
  return { kind, title: customTitle || TITLES[kind], body };
}

export function calloutKindTitle(kind: CalloutKind): string {
  return TITLES[kind];
}
