// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { parseGraphicShapes } from "../model/pptxGraphicShapes";
import { parseThemeEffectStyles } from "../model/pptxOoxmlStyle";
import type { PptxTheme } from "../model/pptxTheme";

const THEME_XML =
  '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
  "<a:themeElements><a:fmtScheme><a:effectStyleLst>" +
  "<a:effectStyle><a:effectLst/></a:effectStyle>" +
  '<a:effectStyle><a:effectLst><a:outerShdw blurRad="40000" dist="20000" dir="5400000">' +
  '<a:srgbClr val="000000"><a:alpha val="40000"/></a:srgbClr>' +
  "</a:outerShdw></a:effectLst></a:effectStyle>" +
  "</a:effectStyleLst></a:fmtScheme></a:themeElements></a:theme>";

const BASE_THEME: PptxTheme = {
  colors: { dk1: "#000000", lt1: "#ffffff" },
  majorLatin: null,
  minorLatin: null,
};

function theme(): PptxTheme {
  return { ...BASE_THEME, effectStyles: parseThemeEffectStyles(THEME_XML, BASE_THEME) };
}

function slide(shapes: string): string {
  return (
    '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><p:spTree>' +
    shapes +
    "</p:spTree></p:cSld></p:sld>"
  );
}

const SP_EMPTY_EFFECTLST =
  '<p:sp><p:nvSpPr><p:cNvPr id="1" name="emptyEffect"/></p:nvSpPr>' +
  '<p:spPr><a:effectLst/></p:spPr><p:style><a:effectRef idx="2"/></p:style></p:sp>';

const SP_REF_ONLY =
  '<p:sp><p:nvSpPr><p:cNvPr id="2" name="refOnly"/></p:nvSpPr>' +
  '<p:spPr/><p:style><a:effectRef idx="2"/></p:style></p:sp>';

describe("parseGraphicShapes effectRef shadow gating", () => {
  it("does not apply theme effectRef shadow when an explicit (empty) effectLst is present", () => {
    const [shape] = parseGraphicShapes(slide(SP_EMPTY_EFFECTLST), theme());
    expect(shape.effects).toBeNull();
  });

  it("falls back to theme effectRef shadow only when no effectLst is present", () => {
    const [shape] = parseGraphicShapes(slide(SP_REF_ONLY), theme());
    expect(shape.effects?.outerShadow).toMatchObject({ blurEmu: 40000, distanceEmu: 20000 });
  });
});
