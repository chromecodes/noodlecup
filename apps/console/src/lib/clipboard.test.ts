import { afterEach, describe, expect, it, vi } from "vitest";
import { copyToClipboard } from "./clipboard.js";

describe("copyToClipboard", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("uses navigator.clipboard.writeText when available", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    expect(await copyToClipboard("hello")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("hello");
  });

  it("falls back to document.execCommand when navigator.clipboard is missing (HTTP LAN)", async () => {
    vi.stubGlobal("navigator", {});
    const fakeTextarea = {
      value: "",
      style: {} as Record<string, string>,
      setAttribute: vi.fn(),
      select: vi.fn(),
      setSelectionRange: vi.fn(),
    };
    const appendChild = vi.fn();
    const removeChild = vi.fn();
    const execCommand = vi.fn().mockReturnValue(true);
    vi.stubGlobal("document", {
      activeElement: null,
      body: { appendChild, removeChild },
      createElement: vi.fn().mockReturnValue(fakeTextarea),
      execCommand,
    });

    expect(await copyToClipboard("lan-text")).toBe(true);
    expect(fakeTextarea.value).toBe("lan-text");
    expect(fakeTextarea.select).toHaveBeenCalled();
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(removeChild).toHaveBeenCalledWith(fakeTextarea);
  });

  it("falls back when navigator.clipboard.writeText rejects", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("NotAllowedError"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const execCommand = vi.fn().mockReturnValue(true);
    vi.stubGlobal("document", {
      activeElement: null,
      body: { appendChild: vi.fn(), removeChild: vi.fn() },
      createElement: vi.fn().mockReturnValue({
        value: "",
        style: {},
        setAttribute: vi.fn(),
        select: vi.fn(),
        setSelectionRange: vi.fn(),
      }),
      execCommand,
    });

    expect(await copyToClipboard("fallback")).toBe(true);
    expect(execCommand).toHaveBeenCalledWith("copy");
  });

  it("returns false cleanly when no clipboard API exists", async () => {
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("document", { body: null });
    expect(await copyToClipboard("nope")).toBe(false);
  });
});
