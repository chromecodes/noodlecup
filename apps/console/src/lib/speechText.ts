/** Pure markdown-to-speech stripper: natural reading, no symbols read aloud. */
export function speechText(markdown: string): string {
  let text = markdown ?? "";
  // Display/inline math -> spoken placeholder
  text = text.replace(/\$\$[\s\S]*?\$\$/g, " formula omitted. ");
  text = text.replace(/\$[^$\n]+\$/g, " formula omitted. ");
  // Fenced code blocks (closed or streaming-unclosed tail) -> placeholder
  text = text.replace(/```[\s\S]*?```/g, " code block omitted. ");
  text = text.replace(/```[\s\S]*$/g, " code block omitted. ");
  // Images -> alt text; links -> link text; bare urls removed
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, (_m, alt) => (alt ? `${alt}. ` : ""));
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  text = text.replace(/https?:\/\/[^\s)]+/g, "");
  text = text.replace(/\]\([^)]*\)/g, "");
  // Alert/callout tags
  text = text.replace(/\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/gi, "$1:");
  // Inline code keeps its text
  text = text.replace(/`([^`]*)`/g, "$1");
  // Blockquote / heading / list markers, table pipes, emphasis
  text = text.replace(/^\s{0,3}>\s?/gm, "");
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, "");
  text = text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "");
  text = text.replace(/^\s*[-*_]{3,}\s*$/gm, " ");
  text = text.replace(/\|/g, ", ");
  text = text.replace(/(\*\*|__)(.*?)\1/g, "$2");
  text = text.replace(/(\*|_)(.*?)\1/g, "$2");
  text = text.replace(/~~(.*?)~~/g, "$1");
  text = text.replace(/[*_~`#]/g, "");
  text = text.replace(/\s+/g, " ").trim();
  return text;
}
