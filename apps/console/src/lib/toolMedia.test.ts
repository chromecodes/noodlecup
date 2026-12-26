import { describe, expect, it } from "vitest";
import { extractToolImages } from "./toolMedia.js";

const TINY_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

describe("extractToolImages", () => {
  it("extracts a direct browser_screenshot JSON payload", () => {
    const output = JSON.stringify({
      mimeType: "image/png",
      path: "/tmp/shot.png",
      data: TINY_PNG_B64,
    });
    const imgs = extractToolImages(output, "browser_screenshot");
    expect(imgs).toHaveLength(1);
    expect(imgs[0]).toMatchObject({
      mimeType: "image/png",
      path: "/tmp/shot.png",
      src: `data:image/png;base64,${TINY_PNG_B64}`,
    });
  });

  it("extracts MCP content[] image blocks and structuredContent without duplicates", () => {
    const output = JSON.stringify({
      content: [{ type: "image", mimeType: "image/png", data: TINY_PNG_B64 }],
      structuredContent: { mimeType: "image/png", data: TINY_PNG_B64, path: "/tmp/dup.png" },
    });
    const imgs = extractToolImages(output, "mcp__noodlecup-browser__browser_screenshot");
    expect(imgs).toHaveLength(1);
    expect(imgs[0]?.alt).toContain("browser_screenshot");
  });

  it("extracts multiple captures from browser_preview_verify", () => {
    const output = JSON.stringify({
      captures: [
        { viewport: "desktop", colorScheme: "dark", mimeType: "image/png", data: TINY_PNG_B64 },
        { viewport: "mobile", colorScheme: "light", mimeType: "image/webp", data: "UklGRg==" },
      ],
    });
    const imgs = extractToolImages(output, "browser_preview_verify");
    expect(imgs).toHaveLength(2);
    expect(imgs[0]?.alt).toBe("desktop · dark");
    expect(imgs[1]?.alt).toBe("mobile · light");
    expect(imgs[1]?.downloadName).toMatch(/\.webp$/);
  });

  it("extracts safe html_render artifact image URLs and rejects SVG/external URLs", () => {
    const rendered = extractToolImages(
      JSON.stringify({ artifactId: "art_abc123", imagePath: "/home/u/.noodlecup/artifacts/art_abc123.png" }),
      "html_render",
    );
    expect(rendered).toHaveLength(1);
    expect(rendered[0]?.src).toBe("/api/artifacts/art_abc123/image");

    const svg = extractToolImages(JSON.stringify({ mimeType: "image/svg+xml", data: "PHN2Zz48L3N2Zz4=" }));
    expect(svg).toHaveLength(0);

    const ext = extractToolImages(JSON.stringify({ imageUrl: "https://evil.example/x.png" }));
    expect(ext).toHaveLength(0);

    const traversal = extractToolImages("/api/artifacts/../../etc/passwd/image");
    expect(traversal).toHaveLength(0);
  });
});
