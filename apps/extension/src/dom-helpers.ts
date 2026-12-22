/**
 * Pure DOM snapshot, ref, markdown and table helpers for the extension.
 * The parser/formatting logic is dependency-free and tested offline; the two
 * `*InPage` functions are self-contained so they can be injected directly via
 * `chrome.scripting.executeScript` without closing over module scope.
 */

import { htmlToMarkdown } from "../../../packages/browser/src/html.js";
import { extractHtml } from "../../../packages/browser/src/extract.js";
import type {
  ExtractResult,
  SnapshotNode,
  SnapshotOptions,
  SnapshotResult,
} from "../../../packages/browser/src/types.js";

export { htmlToMarkdown, extractHtml };

export const MAX_SNAPSHOT_NODES = 500;
export const MAX_SNAPSHOT_DEPTH = 20;
export const DEFAULT_SNAPSHOT_NODES = 120;
export const DEFAULT_SNAPSHOT_DEPTH = 8;
export const MAX_WAIT_MS = 15_000;
export const MAX_SNAPSHOT_TEXT_LENGTH = 120;

export interface RawDomNode {
  tag: string;
  role?: string;
  ariaLabel?: string;
  labelText?: string;
  placeholder?: string;
  title?: string;
  alt?: string;
  href?: string;
  inputType?: string;
  ariaHidden?: boolean;
  hidden?: boolean;
  text?: string;
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  children?: RawDomNode[];
}

export interface SnapshotRefPath {
  ref: string;
  path: number[];
}

export interface SnapshotPlan {
  nodes: SnapshotNode[];
  text: string;
  refs: SnapshotRefPath[];
}

/** Convert a snapshot ref (`e1` or `[e1]`) to a CSS selector; other values pass through. */
export function refToSelector(refOrSelector: string): string {
  const trimmed = refOrSelector.trim();
  const refMatch = /^\[?(e\d+)\]?$/.exec(trimmed);
  if (refMatch?.[1]) return `[data-noodlecup-ref="${refMatch[1]}"]`;
  return refOrSelector;
}

export function clampSnapshotLimits(opts: SnapshotOptions = {}): { maxNodes: number; maxDepth: number } {
  const maxNodes =
    typeof opts.maxNodes === "number" && Number.isFinite(opts.maxNodes)
      ? Math.min(MAX_SNAPSHOT_NODES, Math.max(1, Math.floor(opts.maxNodes)))
      : DEFAULT_SNAPSHOT_NODES;
  const maxDepth =
    typeof opts.maxDepth === "number" && Number.isFinite(opts.maxDepth)
      ? Math.min(MAX_SNAPSHOT_DEPTH, Math.max(1, Math.floor(opts.maxDepth)))
      : DEFAULT_SNAPSHOT_DEPTH;
  return { maxNodes, maxDepth };
}

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

const SKIP_TAGS = new Set(["script", "style", "noscript", "template", "svg", "head", "meta", "link", "title"]);

export function roleForRawNode(node: RawDomNode): string {
  const explicit = (node.role ?? "").trim().toLowerCase();
  if (explicit) return explicit;
  const tag = (node.tag ?? "").toLowerCase();
  switch (tag) {
    case "a":
      return node.href ? "link" : "";
    case "button":
      return "button";
    case "input": {
      const type = (node.inputType ?? "text").toLowerCase();
      if (type === "hidden") return "";
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (type === "submit" || type === "button" || type === "reset" || type === "image") return "button";
      if (type === "range") return "slider";
      if (type === "file") return "file";
      return "textbox";
    }
    case "textarea":
      return "textbox";
    case "select":
      return "combobox";
    case "img":
      return "img";
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      return "heading";
    case "nav":
      return "navigation";
    case "main":
      return "main";
    case "header":
      return "banner";
    case "footer":
      return "contentinfo";
    case "section":
      return "region";
    case "article":
      return "article";
    case "form":
      return "form";
    case "table":
      return "table";
    case "ul":
    case "ol":
      return "list";
    case "summary":
      return "button";
    default:
      return "";
  }
}

export function nameForRawNode(node: RawDomNode): string {
  const limit = MAX_SNAPSHOT_TEXT_LENGTH;
  if (node.ariaLabel && node.ariaLabel.trim()) return collapse(node.ariaLabel).slice(0, limit);
  const tag = (node.tag ?? "").toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") {
    if (node.labelText && node.labelText.trim()) return collapse(node.labelText).slice(0, limit);
    const placeholder = node.placeholder ?? node.title ?? "";
    if (placeholder.trim()) return collapse(placeholder).slice(0, limit);
  }
  if (tag === "img") {
    const alt = node.alt ?? node.title ?? "";
    if (alt.trim()) return collapse(alt).slice(0, limit);
  }
  const text = collapse(node.text ?? "");
  if (text) return text.slice(0, limit);
  const fallback = node.title ?? node.placeholder ?? "";
  return collapse(fallback).slice(0, limit);
}

export function valueForRawNode(node: RawDomNode): string | undefined {
  const tag = (node.tag ?? "").toLowerCase();
  if (tag === "input") {
    const type = (node.inputType ?? "text").toLowerCase();
    if (type === "password" || type === "checkbox" || type === "radio" || type === "hidden" || type === "file") {
      return undefined;
    }
  } else if (tag !== "textarea" && tag !== "select") {
    return undefined;
  }
  if (!node.value) return undefined;
  return node.value.slice(0, MAX_SNAPSHOT_TEXT_LENGTH);
}

/**
 * Build a deterministic snapshot plan from a serialized DOM tree. Refs are
 * assigned in pre-order (`e1`, `e2`, ...) to role-bearing nodes, matching the
 * managed driver's snapshot semantics. `refs` carries child-index paths used
 * to write `data-noodlecup-ref` attributes back into the live page.
 */
export function planSnapshot(tree: RawDomNode, opts: SnapshotOptions = {}): SnapshotPlan {
  const { maxNodes, maxDepth } = clampSnapshotLimits(opts);
  const nodes: SnapshotNode[] = [];
  const lines: string[] = [];
  const refs: SnapshotRefPath[] = [];

  const visit = (node: RawDomNode, depth: number, path: number[]): void => {
    if (nodes.length >= maxNodes || depth > maxDepth) return;
    const tag = (node.tag ?? "").toLowerCase();
    if (SKIP_TAGS.has(tag)) return;
    if (node.ariaHidden === true || node.hidden === true) return;
    if (tag === "input" && (node.inputType ?? "").toLowerCase() === "hidden") return;

    const role = roleForRawNode(node);
    if (role) {
      const ref = `e${nodes.length + 1}`;
      const name = nameForRawNode(node);
      const value = valueForRawNode(node);
      const checked =
        tag === "input" &&
        ((node.inputType ?? "text").toLowerCase() === "checkbox" ||
          (node.inputType ?? "text").toLowerCase() === "radio")
          ? Boolean(node.checked)
          : undefined;
      const disabled = node.disabled === true ? true : undefined;
      const href = tag === "a" ? node.href : undefined;
      const snapshotNode: SnapshotNode = {
        ref,
        role,
        depth,
        ...(name ? { name } : {}),
        ...(value !== undefined ? { value } : {}),
        ...(checked !== undefined ? { checked } : {}),
        ...(disabled ? { disabled: true } : {}),
        ...(href ? { href } : {}),
      };
      nodes.push(snapshotNode);
      refs.push({ ref, path: [...path] });
      const parts = [`[${ref}] ${role}`];
      if (name) parts.push(`"${name}"`);
      if (value !== undefined) parts.push(`value="${value}"`);
      if (checked === true) parts.push("checked");
      if (disabled) parts.push("disabled");
      if (href) parts.push(`href=${href}`);
      lines.push(`${"  ".repeat(Math.min(depth, 8))}${parts.join(" ")}`);
      if (nodes.length >= maxNodes) return;
    }
    if (depth >= maxDepth) return;
    const children = node.children ?? [];
    for (let i = 0; i < children.length; i += 1) {
      if (nodes.length >= maxNodes) return;
      const child = children[i];
      if (!child) continue;
      visit(child, depth + 1, [...path, i]);
    }
  };

  const rootChildren = tree.children ?? [];
  for (let i = 0; i < rootChildren.length; i += 1) {
    if (nodes.length >= maxNodes) break;
    const child = rootChildren[i];
    if (!child) continue;
    visit(child, 0, [i]);
  }
  return { nodes, text: lines.join("\n"), refs };
}

export function snapshotFromTree(tree: RawDomNode, opts: SnapshotOptions = {}): { nodes: SnapshotNode[]; text: string } {
  const plan = planSnapshot(tree, opts);
  return { nodes: plan.nodes, text: plan.text };
}

/** Extract structured tables/lists/links from page HTML with a title fallback. */
export function extractFromPageHtml(html: string, fallbackTitle?: string): ExtractResult {
  const result = extractHtml(html);
  if (!result.title && fallbackTitle) result.title = fallbackTitle;
  return result;
}

/** Build the markdown result shape from page contents. */
export function markdownFromPageHtml(
  input: { html: string; title: string; url: string },
): { url: string; title: string; markdown: string } {
  return {
    url: input.url,
    title: input.title,
    markdown: htmlToMarkdown(input.html),
  };
}

/**
 * Self-contained page function: serialize the DOM tree under document.body.
 * Must not reference module-level symbols (it is injected via executeScript).
 */
export function collectPageTreeInPage(maxDepth: number): RawDomNode {
  const skipTags = new Set(["script", "style", "noscript", "template", "svg", "head", "meta", "link", "title"]);
  const maxElements = 4000;
  let count = 0;
  const collapse = (value: string): string => value.replace(/\s+/g, " ").trim();

  const visit = (el: Element, depth: number): RawDomNode | null => {
    if (count >= maxElements || depth > maxDepth) return null;
    const tag = el.tagName.toLowerCase();
    if (skipTags.has(tag)) return { tag };
    count += 1;
    const node: RawDomNode = { tag };
    const role = el.getAttribute("role");
    if (role) node.role = role;
    const aria = el.getAttribute("aria-label");
    const labelledBy = el.getAttribute("aria-labelledby");
    const ariaParts: string[] = [];
    if (aria && aria.trim()) ariaParts.push(aria);
    if (labelledBy) {
      for (const id of labelledBy.split(/\s+/)) {
        if (!id) continue;
        const target = document.getElementById(id);
        if (target?.textContent) ariaParts.push(target.textContent);
      }
    }
    const ariaLabel = collapse(ariaParts.join(" "));
    if (ariaLabel) node.ariaLabel = ariaLabel.slice(0, 240);

    if (tag === "input" || tag === "textarea" || tag === "select") {
      const field = el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
      const labels = field.labels ? Array.from(field.labels) : [];
      const labelText = collapse(labels.map((label) => label.textContent ?? "").join(" "));
      if (labelText) node.labelText = labelText.slice(0, 240);
    }
    const placeholder = el.getAttribute("placeholder");
    if (placeholder) node.placeholder = placeholder;
    const title = el.getAttribute("title");
    if (title) node.title = title;
    if (tag === "img") {
      const alt = el.getAttribute("alt");
      if (alt) node.alt = alt;
    }
    if (tag === "a") {
      const href = el.getAttribute("href");
      if (href) node.href = href;
    }
    if (tag === "input") {
      const input = el as HTMLInputElement;
      const type = (input.type || "text").toLowerCase();
      node.inputType = type;
      if (type === "checkbox" || type === "radio") node.checked = input.checked;
      if (type !== "password" && type !== "checkbox" && type !== "radio" && type !== "hidden" && input.value) {
        node.value = input.value.slice(0, 240);
      }
    } else if (tag === "textarea" || tag === "select") {
      const value = (el as HTMLInputElement).value;
      if (value) node.value = value.slice(0, 240);
    }
    if ((el as HTMLButtonElement).disabled === true) node.disabled = true;
    if (el.getAttribute("aria-hidden") === "true") node.ariaHidden = true;
    if ((el as HTMLElement).hidden === true) node.hidden = true;
    if (el.textContent) {
      const text = collapse(el.textContent);
      if (text) node.text = text.slice(0, 240);
    }
    if (depth < maxDepth) {
      const children: RawDomNode[] = [];
      for (const child of Array.from(el.children)) {
        if (count >= maxElements) break;
        const serialized = visit(child, depth + 1);
        if (serialized) children.push(serialized);
      }
      if (children.length > 0) node.children = children;
    }
    return node;
  };

  const root = document.body ?? document.documentElement;
  const children: RawDomNode[] = [];
  if (root) {
    for (const child of Array.from(root.children)) {
      if (count >= maxElements) break;
      const serialized = visit(child, 0);
      if (serialized) children.push(serialized);
    }
  }
  return { tag: "#root", children };
}

/**
 * Self-contained page function: write `data-noodlecup-ref` attributes back to
 * the live DOM using the child-index paths from `planSnapshot`.
 */
export function applyRefsInPage(refs: SnapshotRefPath[]): boolean {
  const previous = Array.from(document.querySelectorAll("[data-noodlecup-ref]"));
  for (const el of previous) el.removeAttribute("data-noodlecup-ref");
  const root = document.body ?? document.documentElement;
  if (!root) return false;
  for (const item of refs) {
    let current: Element | undefined = root;
    for (const index of item.path) {
      if (!current) break;
      current = current.children[index];
    }
    if (current && current !== root) current.setAttribute("data-noodlecup-ref", item.ref);
  }
  return true;
}
