import { describe, expect, it, vi } from "vitest";
import {
  HTML_INLINE_RESOURCE_MAX_BYTES,
  HTML_INLINE_TOTAL_MAX_BYTES,
  inlineHtmlResources,
  inlineHtmlResourcesWithDeps,
  resolveLocalRef,
} from "./htmlInline";

describe("resolveLocalRef", () => {
  it("resolves relative refs against the html folder and leaves remote ones alone", () => {
    expect(resolveLocalRef("D:\\site", "assets/a.png")).toBe("D:\\site\\assets\\a.png");
    expect(resolveLocalRef("D:\\site\\pages", "../img/b%20c.png?v=1")).toBe(
      "D:\\site\\img\\b c.png",
    );
    expect(resolveLocalRef("D:\\site", "https://x.com/a.png")).toBeNull();
    expect(resolveLocalRef("D:\\site", "data:image/png;base64,AA")).toBeNull();
    expect(resolveLocalRef("D:\\site", "#top")).toBeNull();
  });
});

describe("inlineHtmlResources", () => {
  it("inlines images, stylesheets and css urls as data urls", async () => {
    const readDataUrl = vi.fn(async (path: string) => `data:x;${path}`);
    const readText = vi.fn(async () => ".hero{background:url('bg.png')}");
    const html =
      '<html><head><link rel="stylesheet" href="css/site.css"></head>' +
      '<body><img src="assets/a.png"><img src="https://x.com/r.png"></body></html>';

    const out = await inlineHtmlResources(html, "D:\\site\\index.html", {
      readDataUrl,
      readText,
      statSize: async () => 1024,
    });

    expect(out).toContain('src="data:x;D:\\site\\assets\\a.png"');
    expect(out).toContain('src="https://x.com/r.png"');
    expect(out).toContain('url("data:x;D:\\site\\css\\bg.png")');
    expect(out).not.toContain("<link");
    expect(readText).toHaveBeenCalledWith("D:\\site\\css\\site.css");
  });

  it("keeps the original link for a resource over the per-file limit without reading it", async () => {
    const readDataUrl = vi.fn(async (path: string) => `data:x;${path}`);
    const readText = vi.fn(async () => "body{}");
    const sizes: Record<string, number> = {
      "D:\\site\\big.png": HTML_INLINE_RESOURCE_MAX_BYTES + 1,
      "D:\\site\\big.css": HTML_INLINE_RESOURCE_MAX_BYTES + 1,
      "D:\\site\\small.png": 10,
    };
    const html =
      '<html><head><link rel="stylesheet" href="big.css"></head>' +
      '<body><img src="big.png"><img src="small.png"></body></html>';

    const out = await inlineHtmlResources(html, "D:\\site\\index.html", {
      readDataUrl,
      readText,
      statSize: async (path) => sizes[path] ?? 0,
    });

    expect(out).toContain('src="big.png"');
    expect(out).toContain('href="big.css"');
    expect(out).toContain('src="data:x;D:\\site\\small.png"');
    expect(readDataUrl).not.toHaveBeenCalledWith("D:\\site\\big.png");
    expect(readText).not.toHaveBeenCalled();
  });

  it("stops inlining once the total budget is used up", async () => {
    const readDataUrl = vi.fn(async (path: string) => `data:x;${path}`);
    const each = HTML_INLINE_RESOURCE_MAX_BYTES;
    const fit = Math.floor(HTML_INLINE_TOTAL_MAX_BYTES / each);
    const names = Array.from({ length: fit + 2 }, (_, i) => `p${i}.png`);
    const html = `<html><body>${names.map((n) => `<img src="${n}">`).join("")}</body></html>`;

    const out = await inlineHtmlResources(html, "D:\\site\\index.html", {
      readDataUrl,
      readText: vi.fn(),
      statSize: async () => each,
    });

    expect(readDataUrl).toHaveBeenCalledTimes(fit);
    expect((out.match(/src="data:x;/g) ?? []).length).toBe(fit);
    expect((out.match(/src="p\d+\.png"/g) ?? []).length).toBe(2);
  });

  it("keeps the original link when stat fails", async () => {
    const readDataUrl = vi.fn(async (path: string) => `data:x;${path}`);
    const out = await inlineHtmlResources(
      '<html><body><img src="gone.png"></body></html>',
      "D:\\site\\index.html",
      {
        readDataUrl,
        readText: vi.fn(),
        statSize: () => Promise.reject(new Error("missing")),
      },
    );
    expect(out).toContain('src="gone.png"');
    expect(readDataUrl).not.toHaveBeenCalled();
  });
});

describe("inlineHtmlResourcesWithDeps", () => {
  it("returns the local files it read, including css url() refs and missing files", async () => {
    const { html, deps } = await inlineHtmlResourcesWithDeps(
      '<html><head><link rel="stylesheet" href="css/site.css"></head>' +
        '<body><img src="a.png"><img src="gone.png"><img src="https://x.com/r.png"></body></html>',
      "D:\\site\\index.html",
      {
        readDataUrl: async (path: string) => `data:x;${path}`,
        readText: async () => ".hero{background:url('bg.png')}",
        statSize: async (path) =>
          path.endsWith("gone.png") ? Promise.reject(new Error("missing")) : 10,
      },
    );
    expect(html).toContain('src="data:x;D:\\site\\a.png"');
    expect([...deps].sort()).toEqual(
      [
        "D:\\site\\a.png",
        "D:\\site\\css\\bg.png",
        "D:\\site\\css\\site.css",
        "D:\\site\\gone.png",
      ].sort(),
    );
  });
});
