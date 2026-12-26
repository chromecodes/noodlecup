import { Children, isValidElement, useMemo, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeHighlight from "rehype-highlight";
import { BlockErrorBoundary } from "./BlockErrorBoundary.js";
import { CalloutBlock } from "./CalloutBlock.js";
import { ChartBlock } from "./ChartBlock.js";
import { HtmlArtifactCard } from "./HtmlArtifactCard.js";
import { MathBlock } from "./MathBlock.js";
import { MermaidBlock } from "./MermaidBlock.js";
import { RichCodeBlock } from "./RichCodeBlock.js";
import { RichTable } from "./RichTable.js";
import { HeadingSection } from "./HeadingSection.js";
import { splitMarkdownByHeadings } from "./headingSections.js";
import { parseCallout, type CalloutKind } from "./parseCallout.js";
import { FileReferenceLink, type OpenInAppHandler } from "../FileReferenceLink.js";
import { cn } from "../../lib/cn.js";
import { FILE_LINK_SCHEME, parseFileLinkHref } from "../../lib/fileLinks.js";

export interface MarkdownRendererProps {
  text: string;
  streaming?: boolean;
  /**
   * Phase T9 D1 seam: opens `noodlecup-file://` links (and ```html-artifact
   * fences render via {@link HtmlArtifactCard}). When absent, file references
   * degrade to calm non-clickable code spans.
   */
  onOpenFileReference?: OpenInAppHandler;
}

/** Flatten a React node tree to its text content (for copy / extraction). */
function nodeText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join("");
  if (isValidElement(node)) return nodeText((node.props as { children?: ReactNode }).children);
  return "";
}

/** Recursively extract table rows (cells as text) from rendered children. */
function extractRows(node: ReactNode, rows: string[][] = []): string[][] {
  if (Array.isArray(node)) { node.forEach((n) => extractRows(n, rows)); return rows; }
  if (!isValidElement(node)) return rows;
  const type = node.type as unknown;
  if (type === "tr") {
    const cells = Children.toArray((node.props as { children?: ReactNode }).children)
      .map((c) => nodeText(c).trim());
    if (cells.length > 0) rows.push(cells);
    return rows;
  }
  extractRows((node.props as { children?: ReactNode }).children, rows);
  return rows;
}

const CALLOUT_RE = /^>?\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i;

/**
 * Rewrite GitHub-alert blockquotes into ```callout-<kind> fences so the
 * regular code path renders them. Title line is stored first inside the fence.
 */
export function transformCallouts(markdown: string): string {
  const lines = markdown.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const m = lines[i]!.match(/^\s*>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i) ?? lines[i]!.match(CALLOUT_RE);
    const isBlockquote = /^\s*>/.test(lines[i]!);
    if (m && isBlockquote) {
      const kind = m[1]!.toLowerCase();
      const title = (m[2] ?? "").trim();
      const body: string[] = [];
      i += 1;
      while (i < lines.length && /^\s*>/.test(lines[i]!)) {
        body.push(lines[i]!.replace(/^\s*>\s?/, ""));
        i += 1;
      }
      out.push("```callout-" + kind, title, ...body, "```");
    } else {
      out.push(lines[i]!);
      i += 1;
    }
  }
  return out.join("\n");
}

function fenceLang(className?: string): string {
  const m = (className ?? "").match(/language-([\w-]+)/);
  return m ? m[1]! : "";
}

interface ContentProps {
  text: string;
  deferFence: boolean;
  deferMath: boolean;
  streaming: boolean;
}

/**
 * Inner markdown rendering. The `components` map is memoized on the defer
 * flags only — a fresh map every render would remount visual blocks
 * (mermaid/chart/math) on each streaming frame and cause flicker.
 */
function MarkdownContent({ text, deferFence, deferMath, streaming, onOpenFileReference }: ContentProps & { onOpenFileReference?: OpenInAppHandler }) {
  const components = useMemo<Components>(() => ({
        pre: ({ children }) => {
          const codeEl = Children.toArray(children)[0];
          const className = isValidElement(codeEl) ? String((codeEl.props as { className?: string }).className ?? "") : "";
          const lang = fenceLang(className);
          const code = nodeText(children).replace(/\n$/, "");

          if (lang === "mermaid") {
            return <BlockErrorBoundary label="Invalid diagram source" fallback={<RichCodeBlock code={code} lang={lang} />}><MermaidBlock code={code} defer={deferFence} /></BlockErrorBoundary>;
          }
          if (lang === "chart") {
            return <BlockErrorBoundary label="Invalid chart spec" fallback={<RichCodeBlock code={code} lang={lang} />}><ChartBlock code={code} defer={deferFence} /></BlockErrorBoundary>;
          }
          if (lang === "math") {
            return <BlockErrorBoundary><MathBlock tex={code} display defer={deferFence} /></BlockErrorBoundary>;
          }
          if (lang === "html-artifact") {
            // Phase T9.1: inline HTML artifact — sandboxed iframe (no
            // allow-same-origin), copy + fullscreen in the card header.
            return (
              <BlockErrorBoundary label="Invalid HTML artifact" fallback={<RichCodeBlock code={code} lang="html" />}>
                <HtmlArtifactCard html={code} title="HTML artifact" />
              </BlockErrorBoundary>
            );
          }
          if (lang.startsWith("callout-")) {
            const kind = lang.slice("callout-".length) as CalloutKind;
            const parsed = parseCallout(`[!${kind.toUpperCase()}] ${code}`);
            const nl = code.indexOf("\n");
            const titleLine = nl >= 0 ? code.slice(0, nl).trim() : "";
            const bodyText = nl >= 0 ? code.slice(nl + 1) : code;
            const title = titleLine || parsed?.title || kind;
            return (
              <BlockErrorBoundary>
                <CalloutBlock kind={kind} title={title} raw={code}>
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{bodyText}</ReactMarkdown>
                </CalloutBlock>
              </BlockErrorBoundary>
            );
          }
          return <RichCodeBlock code={code} lang={lang || undefined}><pre>{children}</pre></RichCodeBlock>;
        },
        code: ({ className, children }) => <code className={className}>{children}</code>,
        table: ({ children }) => {
          const rows = extractRows(children);
          return <RichTable rows={rows}>{children}</RichTable>;
        },
        a: ({ href, children }) => {
          // Phase T9 D1: `noodlecup-file://` links open the reference in an IDE.
          if (href !== undefined && href.startsWith(`${FILE_LINK_SCHEME}://`)) {
            const ref = parseFileLinkHref(href);
            if (ref) {
              return onOpenFileReference ? (
                <FileReferenceLink reference={ref} onOpenInApp={onOpenFileReference} />
              ) : (
                <code className="font-mono text-[0.9em] text-[var(--file-accent)]">{ref.raw}</code>
              );
            }
          }
          const external = href !== undefined && /^(https?:)?\/\//.test(href);
          return external
            ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
            : <a href={href}>{children}</a>;
        },
        span: ({ className, children }) => {
          if (className && /(^|\s)math(\s|$)/.test(className) && !className.includes("math-display")) {
            return <BlockErrorBoundary><MathBlock tex={nodeText(children)} defer={streaming} /></BlockErrorBoundary>;
          }
          return <span className={className}>{children}</span>;
        },
        div: ({ className, children, node: _node, ...rest }) => {
          if (className && className.includes("math-display")) {
            return <BlockErrorBoundary><MathBlock tex={nodeText(children)} display defer={deferMath} /></BlockErrorBoundary>;
          }
          return <div className={cn(className)} {...rest}>{children}</div>;
        },
        input: ({ type, checked, disabled }) => {
          if (type === "checkbox") {
            return <input type="checkbox" checked={!!checked} disabled={disabled ?? true} readOnly={!disabled} className="mr-1.5 align-middle accent-[var(--primary)]" />;
          }
          return <input type={type} checked={checked} disabled={disabled} />;
        },
      }), [deferFence, deferMath, streaming, onOpenFileReference]);

  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[rehypeHighlight]}
      components={components}
    >
      {text}
    </ReactMarkdown>
  );
}

export function MarkdownRenderer({ text, streaming = false, onOpenFileReference }: MarkdownRendererProps) {
  const fenceCount = (text.match(/```/g) ?? []).length;
  const deferFence = streaming && fenceCount % 2 === 1;
  const dollarCount = (text.match(/\$\$/g) ?? []).length;
  const deferMath = streaming && dollarCount % 2 === 1;

  const sections = useMemo(() => splitMarkdownByHeadings(transformCallouts(text)), [text]);

  return (
    <>
      {sections.map((section, i) =>
        section.heading ? (
          <HeadingSection key={`${section.heading.level}-${section.heading.title}-${i}`} level={section.heading.level} title={section.heading.title}>
            <MarkdownContent text={section.source} deferFence={deferFence} deferMath={deferMath} streaming={streaming} {...(onOpenFileReference ? { onOpenFileReference } : {})} />
          </HeadingSection>
        ) : (
          <MarkdownContent key={`intro-${i}`} text={section.source} deferFence={deferFence} deferMath={deferMath} streaming={streaming} {...(onOpenFileReference ? { onOpenFileReference } : {})} />
        ),
      )}
    </>
  );
}
