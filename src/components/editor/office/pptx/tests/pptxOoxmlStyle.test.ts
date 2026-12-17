// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import {
  colorStyleFromContainer,
  directChildByTag,
  firstByTag,
  parseBodyAutofit,
  parseBodyWrap,
  parseGradientFill,
  parseLineStyle,
  parseParagraphMetrics,
  parseThemeEffectStyles,
  resolveEffectRef,
} from "../model/pptxOoxmlStyle";
import type { PptxTheme } from "../model/pptxTheme";

const THEME: PptxTheme = {
  colors: { dk1: "#000000", lt1: "#ffffff", accent1: "#336699" },
  majorLatin: null,
  minorLatin: null,
};

function root(xml: string): Element {
  return new DOMParser().parseFromString(
    xml.replace("<a:", "<a:").replace("<root", '<root xmlns:a="urn:a"'),
    "application/xml",
  ).documentElement;
}

describe("pptxOoxmlStyle DrawingML parsing", () => {
  it("parses alpha on color nodes", () => {
    const solid = root(
      '<root><a:solidFill><a:srgbClr val="ff0000"><a:alpha val="50000"/></a:srgbClr></a:solidFill></root>',
    ).firstElementChild;
    expect(solid).not.toBeNull();
    if (!solid) return;
    expect(colorStyleFromContainer(solid, THEME)).toEqual({ hex: "#ff0000", alpha: 0.5 });
  });

  it("parses line width, dash and cap", () => {
    const line = root(
      '<root><a:ln w="25400" cap="rnd"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill><a:prstDash val="dash"/></a:ln></root>',
    ).firstElementChild;
    expect(line).not.toBeNull();
    if (!line) return;
    expect(parseLineStyle(line, THEME)).toEqual({
      color: { hex: "#336699", alpha: 1 },
      widthEmu: 25400,
      dash: "dash",
      cap: "rnd",
    });
  });

  it("parses gradient stops and angle", () => {
    const fill = root(
      '<root><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="000000"/></a:gs><a:gs pos="100000"><a:srgbClr val="ffffff"/></a:gs></a:gsLst><a:lin ang="5400000"/></a:gradFill></root>',
    ).firstElementChild;
    expect(fill).not.toBeNull();
    if (!fill) return;
    expect(parseGradientFill(fill, THEME)).toEqual({
      kind: "linear",
      angleDeg: 90,
      stops: [
        { position: 0, color: { hex: "#000000", alpha: 1 } },
        { position: 1, color: { hex: "#ffffff", alpha: 1 } },
      ],
    });
  });

  it("returns null for noFill lines", () => {
    expect(
      parseLineStyle(firstByTag(root("<root><a:ln><a:noFill /></a:ln></root>"), "a:ln"), THEME),
    ).toBeNull();
  });

  it("does not treat a border solidFill as the shape fill", () => {
    const spPr = root(
      '<root><a:noFill/><a:ln><a:solidFill><a:srgbClr val="ff0000"/></a:solidFill></a:ln></root>',
    );
    expect(directChildByTag(spPr, "a:solidFill")).toBeNull();
    expect(firstByTag(spPr, "a:solidFill")).not.toBeNull();
  });

  it("parses bodyPr wrap (P4)", () => {
    expect(
      parseBodyWrap(firstByTag(root('<root><a:bodyPr wrap="none"/></root>'), "a:bodyPr")),
    ).toBe("none");
    expect(
      parseBodyWrap(firstByTag(root('<root><a:bodyPr wrap="square"/></root>'), "a:bodyPr")),
    ).toBe("square");
    expect(parseBodyWrap(firstByTag(root("<root><a:bodyPr/></root>"), "a:bodyPr"))).toBe("square");
  });

  it("parses normAutofit fontScale and lnSpcReduction as ratios (P4)", () => {
    const bodyPr = firstByTag(
      root(
        '<root><a:bodyPr><a:normAutofit fontScale="92500" lnSpcReduction="10000"/></a:bodyPr></root>',
      ),
      "a:bodyPr",
    );
    expect(parseBodyAutofit(bodyPr)).toEqual({ fontScale: 0.925, lineSpaceReduction: 0.1 });
  });

  it("returns null autofit when no normAutofit present (P4)", () => {
    expect(parseBodyAutofit(firstByTag(root("<root><a:bodyPr/></root>"), "a:bodyPr"))).toBeNull();
  });

  it("does not bleed lnSpc spcPct into spaceBefore/After when spcBef/spcAft are absent", () => {
    const pPr = firstByTag(
      root('<root><a:pPr><a:lnSpc><a:spcPct val="110000"/></a:lnSpc></a:pPr></root>'),
      "a:pPr",
    );
    const metrics = parseParagraphMetrics(pPr);
    expect(metrics.lineSpacingPct).toBe(110);
    expect(metrics.spaceBeforePct).toBeNull();
    expect(metrics.spaceAfterPct).toBeNull();
  });

  it("reads spaceBefore/After only from their own spc wrappers", () => {
    const pPr = firstByTag(
      root(
        "<root><a:pPr>" +
          '<a:lnSpc><a:spcPct val="120000"/></a:lnSpc>' +
          '<a:spcBef><a:spcPts val="600"/></a:spcBef>' +
          '<a:spcAft><a:spcPct val="50000"/></a:spcAft>' +
          "</a:pPr></root>",
      ),
      "a:pPr",
    );
    const metrics = parseParagraphMetrics(pPr);
    expect(metrics.lineSpacingPct).toBe(120);
    expect(metrics.spaceBeforePt).toBe(6);
    expect(metrics.spaceBeforePct).toBeNull();
    expect(metrics.spaceAfterPct).toBe(50);
  });

  it("resolves theme effectRef shadows by 1-based index", () => {
    const themeXml =
      '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
      "<a:themeElements><a:fmtScheme><a:effectStyleLst>" +
      "<a:effectStyle><a:effectLst/></a:effectStyle>" +
      '<a:effectStyle><a:effectLst><a:outerShdw blurRad="40000" dist="20000" dir="5400000">' +
      '<a:srgbClr val="000000"><a:alpha val="40000"/></a:srgbClr>' +
      "</a:outerShdw></a:effectLst></a:effectStyle>" +
      "</a:effectStyleLst></a:fmtScheme></a:themeElements></a:theme>";
    const theme: PptxTheme = { ...THEME, effectStyles: parseThemeEffectStyles(themeXml, THEME) };

    const resolved = resolveEffectRef(root('<root><a:effectRef idx="2"/></root>'), theme);

    expect(resolved?.outerShadow).toMatchObject({
      color: { hex: "#000000", alpha: 0.4 },
      blurEmu: 40000,
      distanceEmu: 20000,
      directionDeg: 90,
    });
  });
});
