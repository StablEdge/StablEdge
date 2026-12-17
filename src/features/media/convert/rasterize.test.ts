import { describe, expect, it } from "vitest";
import { RASTER_MAX_EDGE_PX, SVG_FALLBACK_SIZE } from "./imageConvertConstants";
import {
  clampRasterSize,
  rasterSizeOf,
  svgIntrinsicSize,
  svgLengthPx,
  svgTextOfDataUrl,
} from "./rasterize";

const NO_NATURAL = { naturalWidth: 0, naturalHeight: 0 };

function svgDataUrl(svg: string, base64 = true): string {
  return base64
    ? `data:image/svg+xml;base64,${btoa(svg)}`
    : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

describe("svgLengthPx", () => {
  it("reads unitless, px and absolute units", () => {
    expect(svgLengthPx("120")).toBe(120);
    expect(svgLengthPx(" 64px ")).toBe(64);
    expect(svgLengthPx("1in")).toBe(96);
    expect(svgLengthPx("72pt")).toBe(96);
  });

  it("treats missing, relative and invalid lengths as unknown", () => {
    expect(svgLengthPx(null)).toBeNull();
    expect(svgLengthPx("100%")).toBeNull();
    expect(svgLengthPx("2em")).toBeNull();
    expect(svgLengthPx("0")).toBeNull();
    expect(svgLengthPx("auto")).toBeNull();
  });
});

describe("svgIntrinsicSize", () => {
  it("prefers explicit width and height", () => {
    expect(svgIntrinsicSize('<svg width="200" height="100" viewBox="0 0 20 10">')).toEqual({
      width: 200,
      height: 100,
    });
  });

  it("derives the missing side from the viewBox ratio", () => {
    expect(svgIntrinsicSize('<svg viewBox="0 0 40 20" width="80">')).toEqual({
      width: 80,
      height: 40,
    });
    expect(svgIntrinsicSize("<svg viewBox='0,0,40,20' height='10'>")).toEqual({
      width: 20,
      height: 10,
    });
  });

  it("falls back to the viewBox size and ignores attributes like stroke-width", () => {
    expect(
      svgIntrinsicSize('<?xml version="1.0"?><svg stroke-width="3" viewBox="0 0 24 24">'),
    ).toEqual({ width: 24, height: 24 });
  });

  it("returns null without any size information", () => {
    expect(svgIntrinsicSize('<svg width="100%">')).toBeNull();
    expect(svgIntrinsicSize("<div></div>")).toBeNull();
  });
});

describe("svgTextOfDataUrl", () => {
  const svg = '<svg width="10" height="20"></svg>';

  it("decodes base64 and percent-encoded SVG data URLs", () => {
    expect(svgTextOfDataUrl(svgDataUrl(svg))).toBe(svg);
    expect(svgTextOfDataUrl(svgDataUrl(svg, false))).toBe(svg);
  });

  it("ignores other sources", () => {
    expect(svgTextOfDataUrl("data:image/png;base64,AA")).toBeNull();
    expect(svgTextOfDataUrl("blob:abc")).toBeNull();
  });
});

describe("rasterSizeOf", () => {
  it("rasterizes SVG at its declared size even when the browser reports another", () => {
    const src = svgDataUrl('<svg viewBox="0 0 640 480"></svg>');
    expect(rasterSizeOf(src, { naturalWidth: 300, naturalHeight: 150 })).toEqual({
      width: 640,
      height: 480,
    });
  });

  it("uses the natural size for bitmaps and a default for size-less SVG", () => {
    const bitmap = rasterSizeOf("data:image/png;base64,AA", { naturalWidth: 3, naturalHeight: 4 });
    expect(bitmap).toEqual({ width: 3, height: 4 });
    expect(rasterSizeOf(svgDataUrl("<svg></svg>"), NO_NATURAL)).toEqual(SVG_FALLBACK_SIZE);
  });

  it("throws for a bitmap without any size", () => {
    expect(() => rasterSizeOf("data:image/png;base64,AA", NO_NATURAL)).toThrow();
  });
});

describe("clampRasterSize", () => {
  it("rounds to whole pixels and keeps at least one pixel", () => {
    expect(clampRasterSize({ width: 10.4, height: 0.2 })).toEqual({ width: 10, height: 1 });
  });

  it("scales huge images down proportionally", () => {
    const clamped = clampRasterSize({ width: RASTER_MAX_EDGE_PX * 2, height: RASTER_MAX_EDGE_PX });
    expect(clamped).toEqual({ width: RASTER_MAX_EDGE_PX, height: RASTER_MAX_EDGE_PX / 2 });
  });
});
