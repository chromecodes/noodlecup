import type { ITheme } from "@xterm/xterm";

/** Resolve a CSS theme variable to a concrete color usable by xterm's canvas. */
export function resolveColor(styles: CSSStyleDeclaration, probe: HTMLElement, name: string): string {
  const raw = styles.getPropertyValue(name).trim();
  if (!raw) return "";
  probe.style.color = `var(${name})`;
  const resolved = getComputedStyle(probe).color;
  probe.style.color = "";
  return resolved || raw;
}

/** Build the xterm theme entirely from Noodlecup CSS tokens (no hex literals). */
export function readTerminalTheme(probe: HTMLElement): ITheme {
  const styles = getComputedStyle(document.documentElement);
  const color = (name: string) => resolveColor(styles, probe, name);
  const background = color("--surface-recessed");
  const foreground = color("--readback-foreground");
  const primary = color("--primary");
  const destructive = color("--destructive");
  const success = color("--success");
  const warning = color("--warning");
  const muted = color("--muted-foreground");
  const selection = color("--surface-selected") || muted;
  return {
    background,
    foreground,
    cursor: primary,
    cursorAccent: background,
    selectionBackground: selection,
    selectionForeground: foreground,
    black: muted,
    brightBlack: muted,
    red: destructive,
    brightRed: destructive,
    green: success,
    brightGreen: success,
    yellow: warning,
    brightYellow: warning,
    blue: primary,
    brightBlue: primary,
    magenta: primary,
    brightMagenta: primary,
    cyan: success,
    brightCyan: success,
    white: foreground,
    brightWhite: foreground,
  };
}
