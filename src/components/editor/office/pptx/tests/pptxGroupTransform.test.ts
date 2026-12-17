// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { parseGraphicShapes } from "../model/pptxGraphicShapes";
import type { PptxTheme } from "../model/pptxTheme";

const THEME: PptxTheme = {
  colors: { dk1: "#000000", lt1: "#ffffff" },
  majorLatin: null,
  minorLatin: null,
};

function slide(inner: string): string {
  return `<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><p:spTree>${inner}</p:spTree></p:cSld></p:sld>`;
}

function gsp(id: string, x: number, y: number, cx: number, cy: number): string {
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="s${id}"/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm></p:spPr></p:sp>`
  );
}

function grpXfrm(o: number[], e: number[], co: number[], ce: number[]): string {
  return (
    "<p:grpSpPr><a:xfrm>" +
    `<a:off x="${o[0]}" y="${o[1]}"/><a:ext cx="${e[0]}" cy="${e[1]}"/>` +
    `<a:chOff x="${co[0]}" y="${co[1]}"/><a:chExt cx="${ce[0]}" cy="${ce[1]}"/>` +
    "</a:xfrm></p:grpSpPr>"
  );
}

describe("grpSp group transform", () => {
  it("leaves a shape without group ancestors unchanged (identity)", () => {
    const [s] = parseGraphicShapes(slide(gsp("1", 100, 200, 300, 400)), THEME);
    expect([s.xEmu, s.yEmu, s.cxEmu, s.cyEmu]).toEqual([100, 200, 300, 400]);
  });

  it("maps child coords through a single group (translate + scale)", () => {
    // 组：off(1000,2000) ext(4000,4000) chOff(0,0) chExt(2000,2000) → 2x 缩放 + 平移。
    const xml = slide(
      `<p:grpSp>${grpXfrm([1000, 2000], [4000, 4000], [0, 0], [2000, 2000])}${gsp("1", 100, 100, 500, 500)}</p:grpSp>`,
    );
    const [s] = parseGraphicShapes(xml, THEME);
    expect([s.xEmu, s.yEmu, s.cxEmu, s.cyEmu]).toEqual([1200, 2200, 1000, 1000]);
  });

  it("composes nested groups inner-to-outer", () => {
    // 外组 2x；内组 off(100,0) chOff(0,0) 同尺寸(1x)。child off(50,0) → 内 150 → 外 300。
    const inner = `<p:grpSp>${grpXfrm([100, 0], [500, 500], [0, 0], [500, 500])}${gsp("1", 50, 0, 100, 100)}</p:grpSp>`;
    const xml = slide(
      `<p:grpSp>${grpXfrm([0, 0], [2000, 2000], [0, 0], [1000, 1000])}${inner}</p:grpSp>`,
    );
    const [s] = parseGraphicShapes(xml, THEME);
    expect([s.xEmu, s.cxEmu]).toEqual([300, 200]);
  });

  it("falls back to identity when the group xfrm lacks chOff/chExt", () => {
    const xml = slide(
      `<p:grpSp><p:grpSpPr><a:xfrm><a:off x="1000" y="1000"/><a:ext cx="500" cy="500"/></a:xfrm></p:grpSpPr>${gsp("1", 100, 100, 200, 200)}</p:grpSp>`,
    );
    const [s] = parseGraphicShapes(xml, THEME);
    expect([s.xEmu, s.yEmu, s.cxEmu, s.cyEmu]).toEqual([100, 100, 200, 200]);
  });
});

describe("grpSp group-level shadow inheritance", () => {
  const groupShadow =
    '<a:effectLst><a:outerShdw blurRad="50800" dist="38100" dir="2700000">' +
    '<a:prstClr val="black"><a:alpha val="40000"/></a:prstClr></a:outerShdw></a:effectLst>';

  function grpWithEffect(child: string): string {
    const grpSpPr =
      "<p:grpSpPr><a:xfrm>" +
      '<a:off x="0" y="0"/><a:ext cx="1000" cy="1000"/>' +
      '<a:chOff x="0" y="0"/><a:chExt cx="1000" cy="1000"/>' +
      `</a:xfrm>${groupShadow}</p:grpSpPr>`;
    return `<p:grpSp>${grpSpPr}${child}</p:grpSp>`;
  }

  it("exposes group effectLst (prstClr black + alpha) as groupEffects, not own effects", () => {
    const [s] = parseGraphicShapes(slide(grpWithEffect(gsp("1", 0, 0, 100, 100))), THEME);
    // 组阴影走 groupEffects（交由 SVG 层合并轮廓投影），本体 effects 不被污染。
    expect(s.effects).toBeNull();
    expect(s.groupEffects?.outerShadow).toMatchObject({ color: { hex: "#000000", alpha: 0.4 } });
    expect(s.groupKey).not.toBeNull();
  });

  it("does not expose group shadow for shapes outside any group", () => {
    const [s] = parseGraphicShapes(slide(gsp("1", 0, 0, 100, 100)), THEME);
    expect(s.effects).toBeNull();
    expect(s.groupEffects).toBeNull();
    expect(s.groupKey).toBeNull();
  });

  it("keeps the child's own effectLst on effects independent of the group shadow", () => {
    const child =
      '<p:sp><p:nvSpPr><p:cNvPr id="1" name="s1"/></p:nvSpPr><p:spPr>' +
      '<a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></a:xfrm>' +
      '<a:effectLst><a:outerShdw><a:srgbClr val="FF0000"/></a:outerShdw></a:effectLst></p:spPr></p:sp>';
    const [s] = parseGraphicShapes(slide(grpWithEffect(child)), THEME);
    expect(s.effects?.outerShadow?.color.hex).toBe("#ff0000");
    expect(s.groupEffects?.outerShadow?.color.hex).toBe("#000000");
  });
});
