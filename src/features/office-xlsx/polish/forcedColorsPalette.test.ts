// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  forcedPalette,
  isForcedColorsActive,
  readForcedCanvasPalette,
  readSystemColors,
  subscribeForcedColors,
  watchForcedColors,
  type XlsxMatchMedia,
} from "./forcedColorsPalette";

function fakeMatchMedia(initial: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    matches: initial,
    addEventListener: (_type: "change", listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: "change", listener: () => void) => listeners.delete(listener),
  };
  const matchMedia: XlsxMatchMedia = vi.fn((_q: string) => query);
  const flip = (value: boolean) => {
    query.matches = value;
    listeners.forEach((listener) => listener());
  };
  return { matchMedia, flip, listeners };
}

describe("forced-colors detection", () => {
  it("reads the media query and tolerates a missing matchMedia", () => {
    expect(isForcedColorsActive(fakeMatchMedia(true).matchMedia)).toBe(true);
    expect(isForcedColorsActive(fakeMatchMedia(false).matchMedia)).toBe(false);
    expect(isForcedColorsActive(undefined)).toBe(false);
  });

  it("notifies on contrast theme changes until unsubscribed", () => {
    const { matchMedia, flip, listeners } = fakeMatchMedia(false);
    const onChange = vi.fn();
    const stop = watchForcedColors(matchMedia, onChange);
    flip(true);
    expect(onChange).toHaveBeenLastCalledWith(true);
    stop();
    expect(listeners.size).toBe(0);
    flip(false);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(matchMedia).toHaveBeenCalledWith("(forced-colors: active)");
  });
});

describe("forcedPalette", () => {
  const sys = readSystemColors((keyword) => `sys(${keyword})`);

  it("resolves every system colour keyword, falling back to the keyword itself", () => {
    expect(sys.Highlight).toBe("sys(Highlight)");
    expect(readSystemColors(() => "").Canvas).toBe("Canvas");
  });

  it("maps drawing roles to system colours only and disables file fills", () => {
    const palette = forcedPalette(sys);
    expect(palette.background).toBe("sys(Canvas)");
    expect(palette.text).toBe("sys(CanvasText)");
    expect(palette.gridline).toBe("sys(GrayText)");
    expect(palette.selectionFill).toBe("sys(Highlight)");
    expect(palette.selectionText).toBe("sys(HighlightText)");
    expect(palette.marquee).toBe("sys(CanvasText)");
    expect(palette.activeBorderPx).toBe(3);
    expect(palette.drawCellFills).toBe(false);
    expect(palette.drawDataBars).toBe(false);
    const values = Object.values(palette)
      .flat()
      .filter((v): v is string => typeof v === "string");
    expect(values.every((v) => v.startsWith("sys("))).toBe(true);
  });
});

describe("canvas palette hooks for batch 1", () => {
  it("returns null outside forced colors and without a host", () => {
    const { matchMedia } = fakeMatchMedia(false);
    expect(readForcedCanvasPalette({ document, matchMedia })).toBeNull();
    expect(readForcedCanvasPalette(undefined)).toBeNull();
  });

  it("caches the system palette until the contrast theme changes", () => {
    const { matchMedia, flip } = fakeMatchMedia(true);
    const host = { document, matchMedia };
    const onChange = vi.fn();
    const stop = subscribeForcedColors(onChange, host);
    const first = readForcedCanvasPalette(host);
    expect(first?.drawCellFills).toBe(false);
    expect(readForcedCanvasPalette(host)).toBe(first);
    flip(true);
    expect(onChange).toHaveBeenCalled();
    expect(readForcedCanvasPalette(host)).not.toBe(first);
    expect(matchMedia).toHaveBeenCalledWith("(prefers-color-scheme: dark)");
    stop();
  });
});
