/**
 * Adaptive reveal pacing for smooth letter-by-letter streaming.
 * Pure module — zero React imports.
 */

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/**
 * Compute the next revealed character length given the current revealed length
 * and total target length. Advances 1–2 chars for calm steady streaming and
 * scales up smoothly when a large burst is buffered (or when finishing up).
 * Never splits a UTF-16 surrogate pair.
 */
export function nextRevealLength(
  target: string,
  currentLen: number,
  opts?: { finishing?: boolean; elapsedMs?: number },
): number {
  const len = target.length;
  // Already fully revealed — or the target shrank under us (e.g. a reset):
  // snap to the end instead of revealing stale prefixes.
  if (currentLen >= len) return len;

  const backlog = len - currentLen;
  const dt = Math.min(50, Math.max(8, opts?.elapsedMs ?? 16)) / 16;

  let step: number;
  if (opts?.finishing) {
    // Turn just ended: gracefully drain the remaining tail instead of snapping.
    step = Math.ceil(Math.max(2, backlog / 8) * dt);
  } else if (backlog <= 24) {
    // Calm letter-by-letter feel: at least one crisp character per frame.
    step = Math.max(1, 1 * dt);
  } else {
    // Large burst buffered: accelerate smoothly so latency stays low.
    step = Math.ceil(Math.max(1, backlog / 18) * dt);
  }

  let next = Math.min(len, currentLen + step);

  // Surrogate-pair guard: never stop on the high half of a UTF-16 pair so
  // emojis never render broken.
  if (next < len && isHighSurrogate(target.charCodeAt(next - 1))) {
    next = Math.min(len, next + 1);
  }

  return next;
}