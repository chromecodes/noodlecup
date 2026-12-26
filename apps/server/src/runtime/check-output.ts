/** Maximum parsed check-failure lines returned to an agent. */
export const MAX_ERROR_LINES = 50;

/**
 * Parse compact file:line error lines from TypeScript / Vitest / ESLint
 * output. Non-error lines are dropped; each line is capped at 240 chars.
 */
export function parseCheckErrors(output: string): string[] {
  const errors: string[] = [];
  const lines = output.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (
      /error TS\d+:/i.test(line) ||
      /^FAIL\s+/.test(line) ||
      /^AssertionError:/i.test(line) ||
      /\.(ts|tsx|js|jsx|mjs|cjs):\d+:\d+/.test(line) ||
      /\.(ts|tsx|js|jsx)\(\d+,\d+\):\s*error/i.test(line)
    ) {
      errors.push(line.slice(0, 240));
      if (errors.length >= MAX_ERROR_LINES) break;
    }
  }
  return errors;
}
