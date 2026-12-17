import { readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

type AnchoredOverlay = {
  path: string;
  line: number;
  className: string;
};

const SOURCE_ROOT = resolve("src");
const EDGE_ANCHORS = ["top-full", "bottom-full", "left-full"] as const;

/**
 * Overlay inventory exceptions:
 * - modal/lightbox: viewport overlays (`fixed inset-*`), not trigger-anchored menus;
 * - tooltip: non-interactive hints, preferably the shared/Radix tooltip primitive;
 * - hover preview: non-interactive, pointer-events-none content disclosed by hover.
 *
 * Interactive trigger-anchored menus are intentionally absent: they must use an
 * OverlayShell derivative instead of being added to this list.
 */
const OVERLAY_CATEGORY_EXCEPTIONS = [
  { category: "modal/lightbox", interactive: true, positioning: "fixed inset-*" },
  { category: "tooltip", interactive: false, positioning: "tooltip primitive" },
  { category: "hover-preview", interactive: false, positioning: "absolute edge anchor" },
] as const;

const MANUAL_EDGE_EXCEPTIONS: readonly {
  path: string;
  reason: string;
  requiredTokens: readonly string[];
}[] = [
  {
    path: "features/chat/composer/ComposerResizeGrip.tsx",
    reason:
      "hover-preview: the drag-time stop label above the resize grip is non-interactive (pointer-events-none)",
    requiredTokens: ["pointer-events-none"],
  },
];

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    if (!entry.isFile() || !/\.[jt]sx$/.test(entry.name) || /\.test\.[jt]sx$/.test(entry.name)) {
      return [];
    }
    return [path];
  });
}

function manualEdgeOverlays(): AnchoredOverlay[] {
  const classNamePattern = /className\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*`([^`]*)`\s*\})/gs;
  const overlays: AnchoredOverlay[] = [];

  for (const file of sourceFiles(SOURCE_ROOT)) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(classNamePattern)) {
      const className = match[1] ?? match[2] ?? match[3] ?? "";
      const tokens = new Set(className.split(/\s+/));
      if (!tokens.has("absolute") || !EDGE_ANCHORS.some((anchor) => tokens.has(anchor))) continue;
      overlays.push({
        path: relative(SOURCE_ROOT, file).replaceAll("\\", "/"),
        line: source.slice(0, match.index).split("\n").length,
        className,
      });
    }
  }

  return overlays;
}

describe("overlay architecture inventory", () => {
  it("registers the non-dropdown overlay categories explicitly", () => {
    expect(OVERLAY_CATEGORY_EXCEPTIONS.map(({ category }) => category)).toEqual([
      "modal/lightbox",
      "tooltip",
      "hover-preview",
    ]);
  });

  it("rejects new hand-positioned absolute edge menus", () => {
    const overlays = manualEdgeOverlays();
    const violations = overlays.filter(
      (overlay) => !MANUAL_EDGE_EXCEPTIONS.some((exception) => exception.path === overlay.path),
    );

    expect(
      violations,
      "Interactive absolute top-full/bottom-full/left-full overlays must migrate to an OverlayShell derivative.",
    ).toEqual([]);
  });

  it("keeps every manual edge exception narrow and non-interactive", () => {
    const overlays = manualEdgeOverlays();

    for (const exception of MANUAL_EDGE_EXCEPTIONS) {
      const matches = overlays.filter((overlay) => overlay.path === exception.path);
      expect(matches, `${exception.path}: ${exception.reason}`).toHaveLength(1);
      for (const token of exception.requiredTokens) {
        expect(matches[0]?.className.split(/\s+/), exception.reason).toContain(token);
      }
    }
  });
});
