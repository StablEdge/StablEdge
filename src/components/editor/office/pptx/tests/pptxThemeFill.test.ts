//@vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { applyColorMods, parseColorMods } from "../model/pptxColorTransform";
import { parseTheme, type PptxTheme } from "../model/pptxTheme";
import { resolveStyleFill } from "../model/pptxThemeFill";

function colorNode(inner: string): Element {
  const doc = new DOMParser().parseFromString(
    `<root xmlns:a="urn:a"><a:srgbClr val="0070c0">${inner}</a:srgbClr></root>`,
    "application/xml",
  );
  return doc.getElementsByTagName("a:srgbClr").item(0)!;
}

function styleEl(inner: string): Element {
  const doc = new DOMParser().parseFromString(
    `<root xmlns:p="urn:p" xmlns:a="urn:a"><p:style>${inner}</p:style></root>`,
    "application/xml",
  );
  return doc.getElementsByTagName("p:style").item(0)!;
}

const THEME_XML = `<a:theme xmlns:a="urn:a"><a:themeElements>
  <a:clrScheme><a:accent1><a:srgbClr val="0070c0"/></a:accent1></a:clrScheme>
  <a:fontScheme><a:majorFont><a:latin typeface="Arial"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/></a:minorFont></a:fontScheme>
  <a:fmtScheme>
    <a:fillStyleLst>
      <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      <a:gradFill><a:gsLst>
        <a:gs pos="0"><a:schemeClr val="phClr"><a:satMod val="130000"/></a:schemeClr></a:gs>
        <a:gs pos="100000"><a:schemeClr val="phClr"><a:tint val="50000"/></a:schemeClr></a:gs>
      </a:gsLst><a:lin ang="16200000"/></a:gradFill>
    </a:fillStyleLst>
    <a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
  </a:fmtScheme>
</a:themeElements></a:theme>`;

describe("applyColorMods", () => {
  it("shade 0.5 把通道折半（向黑）", () => {
    expect(applyColorMods("#ffffff", [{ op: "shade", v: 0.5 }]).hex).toBe("#808080");
  });

  it("tint 0.5 向白靠拢", () => {
    expect(applyColorMods("#000000", [{ op: "tint", v: 0.5 }]).hex).toBe("#808080");
  });

  it("alpha 直接作为不透明度", () => {
    expect(applyColorMods("#ffffff", [{ op: "alpha", v: 0.4 }]).alpha).toBeCloseTo(0.4, 6);
  });

  it("parseColorMods 按文档顺序解析并除以百分比单位", () => {
    expect(parseColorMods(colorNode(`<a:tint val="50000"/><a:satMod val="200000"/>`))).toEqual([
      { op: "tint", v: 0.5 },
      { op: "satMod", v: 2 },
    ]);
  });
});

describe("parseTheme fillStyles", () => {
  it("解析 fillStyleLst 模板（solid + gradient）", () => {
    const theme = parseTheme(THEME_XML);
    expect(theme.fillStyles?.[0]).toEqual({ kind: "solid", mods: [] });
    const grad = theme.fillStyles?.[1];
    expect(grad?.kind).toBe("gradient");
    if (grad?.kind === "gradient") {
      expect(grad.stops).toHaveLength(2);
      expect(grad.angleDeg).toBe(270);
      expect(grad.stops[1].mods).toEqual([{ op: "tint", v: 0.5 }]);
    }
    expect(theme.bgFillStyles?.[0]).toEqual({ kind: "solid", mods: [] });
  });
});

describe("resolveStyleFill", () => {
  const theme: PptxTheme = parseTheme(THEME_XML);

  it("fillRef idx=2 → 主题渐变，phClr 换成引用色", () => {
    const fill = resolveStyleFill(
      styleEl(`<a:fillRef idx="2"><a:schemeClr val="accent1"/></a:fillRef>`),
      theme,
    );
    expect(fill.color).toBeNull();
    expect(fill.gradient?.kind).toBe("linear");
    expect(fill.gradient?.stops).toHaveLength(2);
    // stop1 tint=0.5 → 比基色 #0070c0 更亮
    expect(fill.gradient?.stops[1].color.hex).not.toBe("#0070c0");
  });

  it("fillRef idx=1 → 主题纯色", () => {
    const fill = resolveStyleFill(
      styleEl(`<a:fillRef idx="1"><a:srgbClr val="ff0000"/></a:fillRef>`),
      theme,
    );
    expect(fill.gradient).toBeNull();
    expect(fill.color).toEqual({ hex: "#ff0000", alpha: 1 });
  });

  it("fillRef idx>=1001 → bgFillStyleLst", () => {
    const fill = resolveStyleFill(
      styleEl(`<a:fillRef idx="1001"><a:srgbClr val="00ff00"/></a:fillRef>`),
      theme,
    );
    expect(fill.color).toEqual({ hex: "#00ff00", alpha: 1 });
  });

  it("idx=0 / 无 style → 空填充", () => {
    expect(resolveStyleFill(styleEl(`<a:fillRef idx="0"/>`), theme)).toEqual({
      color: null,
      gradient: null,
    });
    expect(resolveStyleFill(null, theme)).toEqual({ color: null, gradient: null });
  });
});
