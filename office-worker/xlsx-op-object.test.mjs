import { beforeAll, describe, expect, it } from "vitest";
import { OFFICE_WORKER_ERROR } from "./worker-errors.mjs";
import { buildFixtureBase64 } from "./xlsx-fixture.test-helper.mjs";
import { applyDeleteObject, applyMoveObject } from "./xlsx-op-object.mjs";
import { memoryParts } from "./xlsx-op-parts.test-helper.mjs";

const SHEET = "xl/worksheets/sheet1.xml";
const SHEET_RELS = "xl/worksheets/_rels/sheet1.xml.rels";
const DRAWING = "xl/drawings/drawing1.xml";
const DRAWING_RELS = "xl/drawings/_rels/drawing1.xml.rels";
const CHART = "xl/charts/chart1.xml";
const CHART_RELS = "xl/charts/_rels/chart1.xml.rels";
const STYLE = "xl/charts/style1.xml";
const MEDIA = "xl/media/image1.png";
const DRAWING_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing";
const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";

const geom = (col) =>
  `<xdr:from><xdr:col>${col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>` +
  `<xdr:to><xdr:col>${col + 2}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>4</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>`;
const picBody = (id, rel) =>
  `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${id}" name="p${id}"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="${rel}"/></xdr:blipFill></xdr:pic>`;
const pic = (id, rel, col) =>
  `<xdr:twoCellAnchor editAs="oneCell">${geom(col)}${picBody(id, rel)}<xdr:clientData/></xdr:twoCellAnchor>`;
const chart = (id, rel, col) =>
  `<xdr:twoCellAnchor>${geom(col)}<xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="${id}" name="c${id}"/></xdr:nvGraphicFramePr>` +
  `<a:graphic><a:graphicData><c:chart r:id="${rel}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`;
const group = (id, childId, rel, col) =>
  `<xdr:twoCellAnchor>${geom(col)}<xdr:grpSp><xdr:nvGrpSpPr><xdr:cNvPr id="${id}" name="g${id}"/></xdr:nvGrpSpPr>` +
  `${picBody(childId, rel)}</xdr:grpSp><xdr:clientData/></xdr:twoCellAnchor>`;
const rel = (id, type, target) => `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`;

/** 夹具第一张表挂一份 drawing：图片 2（rId1）、图表 3（rId2）、图片 4 与图片 2 共用媒体（rId3）、组合 5（内含图片 6）。 */
function addDrawing(parts) {
  parts.write(SHEET, parts.read(SHEET).replace("</worksheet>", '<drawing r:id="rIdD"/></worksheet>'));
  parts.write(SHEET_RELS, `<Relationships xmlns="${REL_NS}">${rel("rIdD", DRAWING_REL, "../drawings/drawing1.xml")}</Relationships>`);
  parts.write(
    DRAWING,
    `<xdr:wsDr xmlns:xdr="x" xmlns:a="a" xmlns:r="r" xmlns:c="c">${pic(2, "rId1", 1)}${chart(3, "rId2", 5)}${pic(4, "rId3", 9)}${group(5, 6, "rId4", 12)}</xdr:wsDr>`,
  );
  parts.write(
    DRAWING_RELS,
    `<Relationships xmlns="${REL_NS}">${rel("rId1", "t/image", "../media/image1.png")}${rel("rId2", "t/chart", "../charts/chart1.xml")}` +
      `${rel("rId3", "t/image", "../media/image1.png")}${rel("rId4", "t/image", "../media/image2.png")}</Relationships>`,
  );
  parts.write(CHART, "<c:chartSpace/>");
  parts.write(CHART_RELS, `<Relationships xmlns="${REL_NS}">${rel("rId1", "t/chartStyle", "style1.xml")}</Relationships>`);
  parts.write(STYLE, "<cs:chartStyle/>");
  parts.write(MEDIA, "png");
  parts.write("xl/media/image2.png", "png");
  const ct = parts.read("[Content_Types].xml");
  parts.write(
    "[Content_Types].xml",
    ct.replace("</Types>", `<Override PartName="/${CHART}" ContentType="chart"/><Override PartName="/${STYLE}" ContentType="style"/></Types>`),
  );
}

const point = (col, row) => ({ col, colOffEmu: 0, row, rowOffEmu: 0 });
const moveTo = (col) => ({ type: "twoCell", editAs: "oneCell", from: point(col, 2), to: point(col + 3, 6), ext: null, pos: null });
const codeOf = (fn) => {
  try {
    fn();
  } catch (error) {
    return error.code;
  }
  return null;
};

describe("xlsx object ops", () => {
  let base64;
  beforeAll(async () => {
    base64 = await buildFixtureBase64();
  });
  const setup = async () => {
    const memory = await memoryParts(base64);
    addDrawing(memory.parts);
    return memory;
  };

  it("moves a top-level object and keeps its content", async () => {
    const { parts, ctx } = await setup();
    const result = applyMoveObject(parts, { sheet_id: "1", object_id: `${DRAWING}#2`, anchor: moveTo(20) }, ctx);
    expect(result.layoutChanged).toEqual(["1"]);
    const xml = parts.read(DRAWING);
    expect(xml).toContain("<xdr:col>20</xdr:col>");
    expect(xml).toContain('r:embed="rId1"');
  });

  it("deletes a chart with its own parts but keeps shared media", async () => {
    const { parts, ctx } = await setup();
    applyDeleteObject(parts, { sheet_id: "1", object_id: `${DRAWING}#3` }, ctx);
    expect(parts.has(CHART)).toBe(false);
    expect(parts.has(CHART_RELS)).toBe(false);
    expect(parts.has(STYLE)).toBe(false);
    expect(parts.read("[Content_Types].xml")).not.toContain(CHART);
    applyDeleteObject(parts, { sheet_id: "1", object_id: `${DRAWING}#2` }, ctx);
    expect(parts.has(MEDIA)).toBe(true);
    applyDeleteObject(parts, { sheet_id: "1", object_id: `${DRAWING}#4` }, ctx);
    expect(parts.has(MEDIA)).toBe(false);
    expect(parts.read(DRAWING_RELS)).not.toContain("rId3");
  });

  it("deletes a whole group but rejects its children", async () => {
    const { parts, ctx } = await setup();
    const child = { sheet_id: "1", object_id: `${DRAWING}#6` };
    expect(codeOf(() => applyDeleteObject(parts, child, ctx))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    applyDeleteObject(parts, { sheet_id: "1", object_id: `${DRAWING}#5` }, ctx);
    expect(parts.has("xl/media/image2.png")).toBe(false);
  });

  it("rejects ids from another sheet and bad anchors before writing", async () => {
    const { parts, ctx, writes } = await setup();
    const before = writes.length;
    expect(codeOf(() => applyDeleteObject(parts, { sheet_id: "2", object_id: `${DRAWING}#2` }, ctx))).toBe(
      OFFICE_WORKER_ERROR.TARGET_NOT_FOUND,
    );
    const bad = { ...moveTo(1), to: point(0, 0) };
    expect(codeOf(() => applyMoveObject(parts, { sheet_id: "1", object_id: `${DRAWING}#2`, anchor: bad }, ctx))).toBe(
      OFFICE_WORKER_ERROR.OP_INVALID,
    );
    expect(writes.length).toBe(before);
  });
});
