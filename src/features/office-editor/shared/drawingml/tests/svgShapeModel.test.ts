import { describe, expect, it } from "vitest";
import { pathForPresetGeometry } from "../geometry";
import { buildSvgShapeDocument } from "../svgShapeModel";
import { svgDocumentMarkup } from "../svgMarkup";

describe("DrawingML SVG shape model", () => {
  it("falls back unknown preset geometry to a rectangle", () => {
    expect(pathForPresetGeometry({ preset: "unknown", adjustments: {} }, 10, 20)).toBe(
      "M0 0H10V20H0Z",
    );
  });

  it("uses the per-shape adj value for rounded rectangle radius", () => {
    // adj=10000 → 10% of min(w,h)=100 → r=10
    expect(
      pathForPresetGeometry({ preset: "roundRect", adjustments: { adj: 10000 } }, 200, 100),
    ).toContain("M10 0");
    // 无 adj 时按 PowerPoint 默认 16.667% → r≈16.667
    const dflt = pathForPresetGeometry({ preset: "roundRect", adjustments: {} }, 200, 100);
    expect(dflt.startsWith("M16.667")).toBe(true);
  });

  function shadowMarkup(scale: number): string {
    return svgDocumentMarkup(
      buildSvgShapeDocument(
        [
          {
            kind: "graphic",
            key: "g-shadow",
            box: { leftPx: 0, topPx: 0, widthPx: 100, heightPx: 50 },
            fillColor: { hex: "#3366cc", alpha: 1 },
            fillHex: "#3366cc",
            gradient: null,
            line: null,
            effects: {
              outerShadow: {
                kind: "outer",
                color: { hex: "#000000", alpha: 0.4 },
                blurEmu: 40000,
                distanceEmu: 20000,
                directionDeg: 90,
              },
              innerShadow: null,
              glow: null,
              softEdge: null,
            },
            geometry: { preset: "roundRect", adjustments: {} },
            transform: { rotationDeg: 0, flipH: false, flipV: false },
          },
        ],
        100,
        50,
        scale,
      ),
    );
  }

  it("composes outer shadow with html-parser-safe primitives (no feDropShadow)", () => {
    const markup = shadowMarkup(1);
    // feDropShadow 经 HTML 解析会失效，必须用合成基元
    expect(markup).not.toContain("feDropShadow");
    expect(markup).toContain("<feGaussianBlur");
    expect(markup).toContain("<feOffset");
    expect(markup).toContain('flood-color="#000000"');
    expect(markup).toContain('flood-opacity="0.4"');
    expect(markup).toMatch(/filter="url\(#[^"]+\)"/);
  });

  it("scales shadow blur/offset with the canvas scale (zoom)", () => {
    const small = shadowMarkup(0.001);
    const large = shadowMarkup(0.002);
    const blurAt = (m: string) =>
      Number(/<feGaussianBlur in="SourceAlpha" stdDeviation="([^"]+)"/.exec(m)?.[1]);
    const dyAt = (m: string) => Number(/<feOffset[^>]*dy="([^"]+)"/.exec(m)?.[1]);
    expect(blurAt(large)).toBeCloseTo(blurAt(small) * 2, 6);
    expect(dyAt(large)).toBeCloseTo(dyAt(small) * 2, 6);
  });

  it("maps blurRad to half stdDeviation and dist to full offset (PowerPoint parity)", () => {
    // fixture：blurRad=40000 dist=20000 dir=90° → 正下方（同 PowerPoint 主题阴影语义）
    const scale = 0.001;
    const m = shadowMarkup(scale);
    const stdDev = Number(/<feGaussianBlur in="SourceAlpha" stdDeviation="([^"]+)"/.exec(m)?.[1]);
    const dy = Number(/<feOffset[^>]*dy="([^"]+)"/.exec(m)?.[1]);
    const dx = Number(/<feOffset[^>]*dx="([^"]+)"/.exec(m)?.[1]);
    // σ = blurRad * scale * 0.5
    expect(stdDev).toBeCloseTo(40000 * scale * 0.5, 6);
    // dir=90° → dx≈0，dy=dist*scale
    expect(dx).toBeCloseTo(0, 6);
    expect(dy).toBeCloseTo(20000 * scale, 6);
  });

  it("scopes defs ids per svg instance to avoid thumbnail/editor collisions", () => {
    const baseInput = {
      kind: "graphic" as const,
      key: "same-shape",
      box: { leftPx: 0, topPx: 0, widthPx: 100, heightPx: 50 },
      fillColor: { hex: "#3366cc", alpha: 1 },
      fillHex: "#3366cc",
      gradient: null,
      line: null,
      effects: {
        outerShadow: {
          kind: "outer" as const,
          color: { hex: "#000000", alpha: 0.4 },
          blurEmu: 40000,
          distanceEmu: 20000,
          directionDeg: 90,
        },
        innerShadow: null,
        glow: null,
        softEdge: null,
      },
      geometry: { preset: "rect", adjustments: {} },
      transform: { rotationDeg: 0, flipH: false, flipV: false },
    };
    const thumb = svgDocumentMarkup(
      buildSvgShapeDocument([baseInput], 100, 50, 0.001, "thumb-instance"),
    );
    const editor = svgDocumentMarkup(
      buildSvgShapeDocument([baseInput], 100, 50, 0.002, "editor-instance"),
    );
    expect(thumb).toContain('id="se-dml-thumb-instance-same-shape-filter"');
    expect(thumb).toContain('filter="url(#se-dml-thumb-instance-same-shape-filter)"');
    expect(editor).toContain('id="se-dml-editor-instance-same-shape-filter"');
    expect(editor).toContain('filter="url(#se-dml-editor-instance-same-shape-filter)"');
  });

  it("casts ONE merged-outline shadow for grouped members (no per-child seam)", () => {
    const groupEffects = {
      outerShadow: {
        kind: "outer" as const,
        color: { hex: "#000000", alpha: 0.4 },
        blurEmu: 50800,
        distanceEmu: 38100,
        directionDeg: 45,
      },
      innerShadow: null,
      glow: null,
      softEdge: null,
    };
    const member = (key: string, leftPx: number) => ({
      kind: "graphic" as const,
      key,
      box: { leftPx, topPx: 0, widthPx: 100, heightPx: 100 },
      fillColor: { hex: "#eeeeee", alpha: 1 },
      fillHex: "#eeeeee",
      gradient: null,
      line: null,
      effects: null, // 组内本体不各自投影
      geometry: { preset: "roundRect", adjustments: {} },
      transform: { rotationDeg: 0, flipH: false, flipV: false },
      groupKey: "grp-7",
      groupEffects,
    });
    const markup = svgDocumentMarkup(
      buildSvgShapeDocument([member("g-a", 0), member("g-b", 60)], 200, 100, 1, "ed"),
    );
    // 整组仅一处 shadowOnly 滤镜（不并入本体 SourceGraphic）
    const grpFilters = markup.match(/id="se-dml-ed-grp-7-grpshadow"/g) ?? [];
    expect(grpFilters).toHaveLength(1);
    // 该滤镜不含本体合并（无 SourceGraphic 的 feMerge），即只投影
    const filterBlock =
      /<filter id="se-dml-ed-grp-7-grpshadow"[\s\S]*?<\/filter>/.exec(markup)?.[0] ?? "";
    expect(filterBlock).not.toContain("SourceGraphic");
    // 成员本体自身不带阴影滤镜
    expect(markup).not.toContain("g-a-filter");
    expect(markup).not.toContain("g-b-filter");
  });

  it("builds svg markup with defs and shape nodes", () => {
    const doc = buildSvgShapeDocument(
      [
        {
          kind: "graphic",
          key: "g-1",
          box: { leftPx: 0, topPx: 0, widthPx: 100, heightPx: 50 },
          fillColor: { hex: "#ff0000", alpha: 0.5 },
          fillHex: "#ff0000",
          gradient: null,
          line: { color: { hex: "#000000", alpha: 1 }, widthEmu: 12700, dash: "dash", cap: "rnd" },
          effects: null,
          geometry: { preset: "triangle", adjustments: {} },
          transform: { rotationDeg: 0, flipH: false, flipV: false },
        },
      ],
      100,
      50,
      0.01,
    );
    const markup = svgDocumentMarkup(doc);
    expect(markup).toContain("<svg");
    expect(markup).toContain("stroke-dasharray");
    expect(markup).toContain('fill="#ff0000"');
    expect(markup).toContain('fill-opacity="0.5"');
  });
});
