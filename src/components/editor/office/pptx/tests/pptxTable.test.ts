// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { parseTables } from "../model/pptxTable";
import type { PptxTheme } from "../model/pptxTheme";

const THEME: PptxTheme = {
  colors: { dk1: "#000000", lt1: "#ffffff" },
  majorLatin: null,
  minorLatin: null,
};

const NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const TABLE_URI = "http://schemas.openxmlformats.org/drawingml/2006/table";

function slide(graphicFrames: string): Document {
  return new DOMParser().parseFromString(
    `<p:sld ${NS}><p:cSld><p:spTree>${graphicFrames}</p:spTree></p:cSld></p:sld>`,
    "application/xml",
  );
}

const SAMPLE = `
<p:graphicFrame>
  <p:nvGraphicFramePr><p:cNvPr id="5" name="T"/></p:nvGraphicFramePr>
  <p:xfrm><a:off x="100" y="200"/><a:ext cx="4000" cy="2000"/></p:xfrm>
  <a:graphic><a:graphicData uri="${TABLE_URI}">
    <a:tbl>
      <a:tblGrid><a:gridCol w="1000"/><a:gridCol w="3000"/></a:tblGrid>
      <a:tr h="500">
        <a:tc><a:txBody><a:p><a:r><a:t>H1</a:t></a:r></a:p></a:txBody>
          <a:tcPr><a:solidFill><a:srgbClr val="1A56DB"/></a:solidFill></a:tcPr></a:tc>
        <a:tc><a:txBody><a:p><a:r><a:t>H2</a:t></a:r></a:p></a:txBody></a:tc>
      </a:tr>
      <a:tr h="1500">
        <a:tc gridSpan="2"><a:txBody><a:p><a:r><a:t>merged</a:t></a:r></a:p></a:txBody></a:tc>
        <a:tc hMerge="1"><a:txBody><a:p/></a:txBody></a:tc>
      </a:tr>
    </a:tbl>
  </a:graphicData></a:graphic>
</p:graphicFrame>`;

describe("parseTables", () => {
  it("parses geometry, grid, cell fill and text", () => {
    const tables = parseTables(slide(SAMPLE), THEME);
    expect(tables).toHaveLength(1);
    const t = tables[0];
    expect(t.shapeId).toBe("5");
    expect([t.xEmu, t.yEmu, t.cxEmu, t.cyEmu]).toEqual([100, 200, 4000, 2000]);
    expect(t.colWidthsEmu).toEqual([1000, 3000]);
    expect(t.rowHeightsEmu).toEqual([500, 1500]);
    expect(t.rows[0][0].fillColor?.hex.toLowerCase()).toBe("#1a56db");
    expect(t.rows[0][0].paragraphs[0].runs.map((r) => r.text).join("")).toBe("H1");
    expect(t.rows[0][1].fillColor).toBeNull();
  });

  it("captures gridSpan and marks hMerge continuation cells as merged", () => {
    const t = parseTables(slide(SAMPLE), THEME)[0];
    expect(t.rows[1][0].colSpan).toBe(2);
    expect(t.rows[1][0].merged).toBe(false);
    expect(t.rows[1][1].merged).toBe(true);
  });

  it("ignores graphicFrame whose graphicData is not a table", () => {
    const chart = SAMPLE.replace(
      TABLE_URI,
      "http://schemas.openxmlformats.org/drawingml/2006/chart",
    );
    expect(parseTables(slide(chart), THEME)).toHaveLength(0);
  });
});
