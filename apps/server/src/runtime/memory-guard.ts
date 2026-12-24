/**
 * Secret-prefix guard for persistent project memory (Phase T3 blueprint §2.2).
 * Rejects writes that appear to contain API keys or private keys before they
 * ever reach SQLite.
 */
const SECRET_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: "OpenAI/Anthropic-style API key (sk-)", re: /\bsk-[A-Za-z0-9_-]{16,}/ },
  { label: "GitHub personal access token (ghp_)", re: /\bghp_[A-Za-z0-9]{20,}/ },
  { label: "Google API key (AIza)", re: /\bAIza[0-9A-Za-z_-]{20,}/ },
  { label: "NVIDIA API key (nvapi-)", re: /\bnvapi-[A-Za-z0-9_-]{16,}/ },
  { label: "AWS access key (AKIA)", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: "Private key header", re: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/ },
];

export function detectSecretInText(text: string): string | null {
  for (const { label, re } of SECRET_PATTERNS) {
    if (re.test(text)) return label;
  }
  return null;
}

export function assertMemoryHasNoSecrets(fields: {
  title?: string;
  summary?: string;
  body?: string;
  tags?: readonly string[];
}): void {
  const combined = [fields.title ?? "", fields.summary ?? "", fields.body ?? "", ...(fields.tags ?? [])].join("\n");
  const match = detectSecretInText(combined);
  if (match) {
    throw new Error(`Memory rejected: detected possible secret (${match}). Store credentials in SecretStore instead.`);
  }
}
