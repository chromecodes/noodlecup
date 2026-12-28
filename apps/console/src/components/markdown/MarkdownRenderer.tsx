import { Children, createContext, isValidElement, useContext, useMemo, type ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components, type UrlTransform } from "react-markdown";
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
import { parseCallout, type CalloutKind } from "./parseCallout.js";
import {
  FileReferenceLink,
  type OpenFileInPanelHandler,
  type OpenInAppHandler,
} from "../FileReferenceLink.js";
import { cn } from "../../lib/cn.js";
import {
  FILE_LINK_SCHEME,
  fileBasename,
  parseFileLinkHref,
  parseInlineCodeFileReference,
  parseMarkdownFileHref,
  shouldPreserveLinkHref,
} from "../../lib/fileLinks.js";
import { THREAD_LINK_SCHEME, parseThreadLinkHref } from "../../lib/subagents.js";
import { resolveInAppBrowserUrl } from "../../lib/browserUrl.js";
import { decorateProseText } from "../../lib/markdownDecorators.js";

/**
 * react-markdown's default urlTransform rewrites every custom/local scheme
 * (`file:`, `noodlecup-file:`, `noodlecup-thread:`) to `""`, which made file
 * links inert before our `a` renderer ever ran. Preserve those schemes and
 * delegate everything else (https/mailto/unsafe) to the default sanitizer.
 */
const markdownUrlTransform: UrlTransform = (url) =>
  shouldPreserveLinkHref(url) ? url : defaultUrlTransform(url);

/** True while rendering children of a fenced/indented `<pre>` block. */
const InPreContext = createContext(false);

export interface MarkdownRendererProps {
  text: string;
  streaming?: boolean;
  /** Active project root path — used to resolve `file://` URIs into relative paths. */
  projectRootPath?: string | null;
  /** Opens `noodlecup-file://` / `file://` links inside the right-panel Files tab. */
  onOpenFileInPanel?: OpenFileInPanelHandler;
  /** Fallback IDE launcher for references outside the project root (or when panel handler is absent). */
  onOpenFileReference?: OpenInAppHandler;
  /** Opens `noodlecup-thread://<id>` links inside the active workspace. */
  onOpenThread?: (threadId: string) => void;
  /** Opens `http(s)` / `//` links inside the right-panel in-app Browser tab. */
  onOpenUrl?: (url: string) => void;
}

/** Decorate only direct string children inside prose elements (never touches code/links/math). */
function decorateChildren(children: ReactNode): ReactNode {
  return Children.map(children, (child) => {
    if (typeof child !== "string") return child;
    const segments = decorateProseText(child);
    if (segments.length === 0 || (segments.length === 1 && segments[0]!.kind === "text")) {
      return child;
    }
    return segments.map((seg, i) => {
      if (seg.kind === "paren") {
        return (
          <span key={i} className="md-paren">
            {seg.text}
          </span>
        );
      }
      if (seg.kind === "metric-up") {
        return (
          <span key={i} className="font-medium text-[var(--success-text)]">
            {seg.text}
          </span>
        );
      }
      if (seg.kind === "metric-down") {
        return (
          <span key={i} className="font-medium text-[var(--destructive-text)]">
            {seg.text}
          </span>
        );
      }
      return seg.text;
    });
  });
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

interface MarkdownRenderCtx {
  deferFence: boolean;
  deferMath: boolean;
  streaming: boolean;
  projectRootPath?: string | null;
  onOpenFileInPanel?: OpenFileInPanelHandler;
  onOpenFileReference?: OpenInAppHandler;
  onOpenThread?: (threadId: string) => void;
  onOpenUrl?: (url: string) => void;
}

const MarkdownRenderContext = createContext<MarkdownRenderCtx>({
  deferFence: false,
  deferMath: false,
  streaming: false,
});

/**
 * Module-level component map for `react-markdown`: NEVER recreated on render
 * or callback-identity churn. Dynamic flags and handlers are read through
 * `MarkdownRenderContext`, so `<MermaidBlock>`, `<ChartBlock>`, `<MathBlock>`,
 * and `<RichCodeBlock>` reconcile in place instead of unmounting/remounting.
 */
const MARKDOWN_COMPONENTS: Components = {
  pre: function PreBlock({ children }) {
    const ctx = useContext(MarkdownRenderContext);
    const codeEl = Children.toArray(children)[0];
    const className = isValidElement(codeEl) ? String((codeEl.props as { className?: string }).className ?? "") : "";
    const lang = fenceLang(className);
    const code = nodeText(children).replace(/\n$/, "");

    if (lang === "mermaid") {
      return <BlockErrorBoundary label="Invalid diagram source" fallback={<RichCodeBlock code={code} lang={lang} />}><MermaidBlock code={code} defer={ctx.deferFence} /></BlockErrorBoundary>;
    }
    if (lang === "chart") {
      return <BlockErrorBoundary label="Invalid chart spec" fallback={<RichCodeBlock code={code} lang={lang} />}><ChartBlock code={code} defer={ctx.deferFence} /></BlockErrorBoundary>;
    }
    if (lang === "math") {
      return <BlockErrorBoundary><MathBlock tex={code} display defer={ctx.deferFence} /></BlockErrorBoundary>;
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
            <MarkdownContent
              text={transformCallouts(bodyText)}
              deferFence={ctx.deferFence}
              deferMath={ctx.deferMath}
              streaming={ctx.streaming}
              projectRootPath={ctx.projectRootPath}
              {...(ctx.onOpenFileInPanel ? { onOpenFileInPanel: ctx.onOpenFileInPanel } : {})}
              {...(ctx.onOpenFileReference ? { onOpenFileReference: ctx.onOpenFileReference } : {})}
              {...(ctx.onOpenThread ? { onOpenThread: ctx.onOpenThread } : {})}
              {...(ctx.onOpenUrl ? { onOpenUrl: ctx.onOpenUrl } : {})}
            />
          </CalloutBlock>
        </BlockErrorBoundary>
      );
    }
    return (
      <RichCodeBlock code={code} lang={lang || undefined}>
        <pre>
          <InPreContext.Provider value={true}>{children}</InPreContext.Provider>
        </pre>
      </RichCodeBlock>
    );
  },
  code: function CodeSpan({ className: codeClassName, children: codeChildren }) {
    const inPre = useContext(InPreContext);
    const ctx = useContext(MarkdownRenderContext);
    // Inline `path/to/file.ts` spans render as file pills (with the
    // active theme's file icon) even in read-only scopes that have no
    // open handlers — FileReferenceLink degrades to a static pill.
    if (!inPre) {
      const raw = nodeText(codeChildren);
      const ref = parseInlineCodeFileReference(raw, ctx.projectRootPath);
      if (ref) {
        return (
          <FileReferenceLink
            reference={ref}
            displayLabel={raw.trim()}
            {...(ctx.onOpenFileInPanel ? { onOpenFile: ctx.onOpenFileInPanel } : {})}
            {...(ctx.onOpenFileReference ? { onOpenInApp: ctx.onOpenFileReference } : {})}
          />
        );
      }
    }
    return <code className={codeClassName}>{codeChildren}</code>;
  },
  table: ({ children }) => {
    const rows = extractRows(children);
    return <RichTable rows={rows}>{children}</RichTable>;
  },
  p: ({ children }) => <p>{decorateChildren(children)}</p>,
  li: ({ children }) => <li>{decorateChildren(children)}</li>,
  td: ({ children }) => <td>{decorateChildren(children)}</td>,
  th: ({ children }) => <th>{decorateChildren(children)}</th>,
  blockquote: ({ children }) => <blockquote>{children}</blockquote>,
  a: function AnchorLink({ href, children }) {
    const ctx = useContext(MarkdownRenderContext);
    // `noodlecup-thread://` links open cloned subagent or parent threads directly.
    if (href !== undefined && href.startsWith(`${THREAD_LINK_SCHEME}://`)) {
      const targetThreadId = parseThreadLinkHref(href);
      if (targetThreadId && ctx.onOpenThread) {
        return (
          <button
            type="button"
            onClick={() => ctx.onOpenThread?.(targetThreadId)}
            className="inline cursor-pointer font-medium text-[var(--primary)] underline decoration-[var(--border)] underline-offset-2 transition hover:decoration-[var(--primary)]"
          >
            {children}
          </button>
        );
      }
    }
    // `noodlecup-file://` links from linkifyFileReferences open in Files tab (or IDE menu).
    if (href !== undefined && href.startsWith(`${FILE_LINK_SCHEME}://`)) {
      const ref = parseFileLinkHref(href);
      if (ref) {
        return (
          <FileReferenceLink
            reference={ref}
            {...(ctx.onOpenFileInPanel ? { onOpenFile: ctx.onOpenFileInPanel } : {})}
            {...(ctx.onOpenFileReference ? { onOpenInApp: ctx.onOpenFileReference } : {})}
          />
        );
      }
    }
    // Local file links (`file://`, plain absolute `/path/to/file.ts:42`,
    // or relative `src/app.ts:42`) render with a file-type icon and open
    // in the right-panel Files tab (or IDE menu when outside project).
    const fileRef = parseMarkdownFileHref(href, ctx.projectRootPath);
    if (fileRef) {
      const childText = nodeText(children).trim();
      const label = childText || fileBasename(fileRef.path);
      return (
        <FileReferenceLink
          reference={fileRef}
          displayLabel={label}
          {...(ctx.onOpenFileInPanel ? { onOpenFile: ctx.onOpenFileInPanel } : {})}
          {...(ctx.onOpenFileReference ? { onOpenInApp: ctx.onOpenFileReference } : {})}
        />
      );
    }
    const externalUrl = resolveInAppBrowserUrl(href);
    if (externalUrl) {
      return (
        <a
          href={externalUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => {
            if (!ctx.onOpenUrl) return;
            // Preserve modifier-clicks and middle-click for opening externally.
            if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            e.preventDefault();
            ctx.onOpenUrl(externalUrl);
          }}
        >
          {children}
        </a>
      );
    }
    return (
      <a
        href={href}
        onClick={(e) => {
          // Never allow non-http(s) / unrecognized links in chat markdown to trigger a full app reload.
          if (!href || !href.startsWith("#")) e.preventDefault();
        }}
      >
        {children}
      </a>
    );
  },
  span: function MathSpan({ className, children }) {
    const ctx = useContext(MarkdownRenderContext);
    if (className && /(^|\s)math(\s|$)/.test(className) && !className.includes("math-display")) {
      return <BlockErrorBoundary><MathBlock tex={nodeText(children)} defer={ctx.streaming} /></BlockErrorBoundary>;
    }
    return <span className={className}>{children}</span>;
  },
  div: function MathDiv({ className, children, node: _node, ...rest }) {
    const ctx = useContext(MarkdownRenderContext);
    if (className && className.includes("math-display")) {
      return <BlockErrorBoundary><MathBlock tex={nodeText(children)} display defer={ctx.deferMath} /></BlockErrorBoundary>;
    }
    return <div className={cn(className)} {...rest}>{children}</div>;
  },
  input: ({ type, checked, disabled }) => {
    if (type === "checkbox") {
      return <input type="checkbox" checked={!!checked} disabled={disabled ?? true} readOnly={!disabled} className="mr-1.5 align-middle accent-[var(--primary)]" />;
    }
    return <input type={type} checked={checked} disabled={disabled} />;
  },
};

function MarkdownContent({
  text,
  deferFence,
  deferMath,
  streaming,
  projectRootPath,
  onOpenFileInPanel,
  onOpenFileReference,
  onOpenThread,
  onOpenUrl,
}: ContentProps & {
  projectRootPath?: string | null;
  onOpenFileInPanel?: OpenFileInPanelHandler;
  onOpenFileReference?: OpenInAppHandler;
  onOpenThread?: (threadId: string) => void;
  onOpenUrl?: (url: string) => void;
}) {
  const ctx = useMemo<MarkdownRenderCtx>(
    () => ({
      deferFence,
      deferMath,
      streaming,
      projectRootPath,
      onOpenFileInPanel,
      onOpenFileReference,
      onOpenThread,
      onOpenUrl,
    }),
    [deferFence, deferMath, streaming, projectRootPath, onOpenFileInPanel, onOpenFileReference, onOpenThread, onOpenUrl],
  );

  return (
    <MarkdownRenderContext.Provider value={ctx}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeHighlight]}
        urlTransform={markdownUrlTransform}
        components={MARKDOWN_COMPONENTS}
      >
        {text}
      </ReactMarkdown>
    </MarkdownRenderContext.Provider>
  );
}

export function MarkdownRenderer({
  text,
  streaming = false,
  projectRootPath,
  onOpenFileInPanel,
  onOpenFileReference,
  onOpenThread,
  onOpenUrl,
}: MarkdownRendererProps) {
  const fenceCount = (text.match(/```/g) ?? []).length;
  const deferFence = streaming && fenceCount % 2 === 1;
  const dollarCount = (text.match(/\$\$/g) ?? []).length;
  const deferMath = streaming && dollarCount % 2 === 1;

  const transformedText = useMemo(() => transformCallouts(text), [text]);

  return (
    <MarkdownContent
      text={transformedText}
      deferFence={deferFence}
      deferMath={deferMath}
      streaming={streaming}
      projectRootPath={projectRootPath}
      {...(onOpenFileInPanel ? { onOpenFileInPanel } : {})}
      {...(onOpenFileReference ? { onOpenFileReference } : {})}
      {...(onOpenThread ? { onOpenThread } : {})}
      {...(onOpenUrl ? { onOpenUrl } : {})}
    />
  );
}
