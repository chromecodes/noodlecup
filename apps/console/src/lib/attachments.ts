export interface DraftAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: "image" | "file";
  /** Object URL for local thumbnail preview (images only). */
  previewUrl?: string;
  /** UTF-8 text content for small text/code files inlined into the prompt. */
  textContent?: string;
  /** Original File handle — kept so the composer can upload it to the server. */
  sourceFile?: File;
  /** True once `POST /api/threads/:id/attachments` accepted this file. */
  uploaded?: boolean;
}

/**
 * Base64-encode a File for `api.uploadAttachment()` (chunked to keep the
 * call stack safe on large binaries). Pure async — no DOM APIs beyond File.
 */
export async function fileToBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

const MAX_INLINE_TEXT_BYTES = 128 * 1024;
const TEXT_EXT_RE = /\.(md|txt|json|ya?ml|toml|ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|c|cc|cpp|h|hpp|css|html|xml|sql|sh|bash|zsh|env|csv|log)$/i;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isTextLikeFile(file: { name: string; type: string }): boolean {
  if (file.type.startsWith("text/")) return true;
  if (file.type === "application/json" || file.type === "application/xml" || file.type === "application/javascript") return true;
  return TEXT_EXT_RE.test(file.name);
}

export async function fileToDraftAttachment(file: File): Promise<DraftAttachment> {
  const isImage = file.type.startsWith("image/");
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const att: DraftAttachment = {
    id,
    name: file.name,
    mimeType: file.type || "application/octet-stream",
    size: file.size,
    kind: isImage ? "image" : "file",
  };
  att.sourceFile = file;
  if (isImage) {
    att.previewUrl = URL.createObjectURL(file);
  } else if (isTextLikeFile(file) && file.size <= MAX_INLINE_TEXT_BYTES) {
    att.textContent = await file.text();
  }
  return att;
}

/** Combine prompt text with attached file/image context cleanly for the bridge. */
export function formatMessageWithAttachments(text: string, attachments: DraftAttachment[]): string {
  const trimmed = text.trim();
  if (attachments.length === 0) return trimmed;

  const blocks = attachments.map((att) => {
    if (att.textContent !== undefined) {
      return `Attached file \`${att.name}\` (${formatBytes(att.size)}):\n\`\`\`\n${att.textContent}\n\`\`\``;
    }
    if (att.kind === "image") {
      return att.uploaded
        ? `[Attached image: ${att.name} (${att.mimeType}, ${formatBytes(att.size)}) — uploaded to this thread]`
        : `[Attached image: ${att.name} (${att.mimeType}, ${formatBytes(att.size)}) — binary upload unavailable, described inline]`;
    }
    return att.uploaded
      ? `[Attached file: ${att.name} (${att.mimeType}, ${formatBytes(att.size)}) — uploaded to this thread]`
      : `[Attached file: ${att.name} (${att.mimeType}, ${formatBytes(att.size)}) — binary content not inlined]`;
  });

  return trimmed ? `${trimmed}\n\n${blocks.join("\n\n")}` : blocks.join("\n\n");
}
