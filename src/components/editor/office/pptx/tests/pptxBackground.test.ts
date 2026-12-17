//@vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { parseSlideBackground } from "../model/pptxModel";
import type { PptxTheme } from "../model/pptxTheme";
import { backgroundSvgInput } from "../render/pptxBackground";

const THEME: PptxTheme = { colors: {}, majorLatin: null, minorLatin: null };

function slideDoc(bgInner: string): Document {
  const xml = `<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld>${bgInner}</p:cSld></p:sld>`;
  return new DOMParser().parseFromString(xml, "application/xml");
}

describe("parseSlideBackground", () => {
  it("解析 p:bgPr 纯色填充", () => {
    const doc = slideDoc(
      `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="1F2937"/></a:solidFill></p:bgPr></p:bg>`,
    );
    const bg = parseSlideBackground(doc, THEME);
    expect(bg?.color).toEqual({ hex: "#1f2937", alpha: 1 });
    expect(bg?.gradient).toBeNull();
  });

  it("解析 p:bgPr 渐变填充", () => {
    const doc = slideDoc(
      `<p:bg><p:bgPr><a:gradFill><a:gsLst>` +
        `<a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs>` +
        `<a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs>` +
        `</a:gsLst><a:lin ang="2700000"/></a:gradFill></p:bgPr></p:bg>`,
    );
    const bg = parseSlideBackground(doc, THEME);
    expect(bg?.color).toBeNull();
    expect(bg?.gradient?.kind).toBe("linear");
    expect(bg?.gradient?.stops).toHaveLength(2);
    expect(bg?.gradient?.angleDeg).toBe(45);
  });

  it("仅 p:bgRef（主题引用）暂返回 null", () => {
    const doc = slideDoc(`<p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>`);
    expect(parseSlideBackground(doc, THEME)).toBeNull();
  });

  it("无 p:bg 返回 null", () => {
    expect(parseSlideBackground(slideDoc(""), THEME)).toBeNull();
  });
});

describe("backgroundSvgInput", () => {
  it("无背景或空填充返回 null", () => {
    expect(backgroundSvgInput(null, 100, 50)).toBeNull();
    expect(backgroundSvgInput({ color: null, gradient: null }, 100, 50)).toBeNull();
  });

  it("纯色背景生成铺满整页的 graphic 输入", () => {
    const input = backgroundSvgInput(
      { color: { hex: "#1f2937", alpha: 1 }, gradient: null },
      960,
      540,
    );
    expect(input?.kind).toBe("graphic");
    expect(input?.box).toEqual({ leftPx: 0, topPx: 0, widthPx: 960, heightPx: 540 });
    if (input?.kind === "graphic") {
      expect(input.fillColor).toEqual({ hex: "#1f2937", alpha: 1 });
      expect(input.fillHex).toBe("#1f2937");
      expect(input.geometry).toBeNull();
    }
  });

  it("渐变背景透传 gradient", () => {
    const gradient = {
      kind: "linear" as const,
      angleDeg: 45,
      stops: [
        { position: 0, color: { hex: "#ff0000", alpha: 1 } },
        { position: 1, color: { hex: "#0000ff", alpha: 1 } },
      ],
    };
    const input = backgroundSvgInput({ color: null, gradient }, 200, 100);
    if (input?.kind === "graphic") {
      expect(input.gradient).toBe(gradient);
      expect(input.fillColor).toBeNull();
    }
  });
});
