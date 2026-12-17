import { describe, expect, it } from "vitest";
import { OFFICE_WORKER_ERROR } from "./worker-errors.mjs";
import {
  listTopLevelAnchors,
  objectIdOf,
  parseObjectId,
  removeObject,
  replaceObjectAnchor,
  validateAnchor,
} from "./xlsx-object-edit.mjs";

const PIC = (id, rel, geom = '<xdr:from><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>3</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>5</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>') =>
  `<xdr:twoCellAnchor editAs="oneCell">\n  ${geom}\n  <xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${id}" name="图片 ${id}"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="${rel}"/></xdr:blipFill></xdr:pic><xdr:clientData/></xdr:twoCellAnchor>`;
const GROUP =
  '<xdr:oneCellAnchor><xdr:from><xdr:col>8</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>2</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="100" cy="200"/>' +
  '<xdr:grpSp><xdr:nvGrpSpPr><xdr:cNvPr id="7" name="组合 7"/></xdr:nvGrpSpPr><xdr:sp><xdr:nvSpPr><xdr:cNvPr id="5" name="矩形 5"/></xdr:nvSpPr></xdr:sp>' +
  '<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="6" name="图片 6"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId1"/></xdr:blipFill></xdr:pic></xdr:grpSp><xdr:clientData/></xdr:oneCellAnchor>';
const DRAWING = `<xdr:wsDr xmlns:xdr="x" xmlns:a="a">${PIC(2, "rId1")}${GROUP}${PIC(3, "rId2")}</xdr:wsDr>`;

const point = (col, row, colOffEmu = 0, rowOffEmu = 0) => ({ col, colOffEmu, row, rowOffEmu });
const twoCell = (from, to, editAs = "oneCell") => ({ type: "twoCell", editAs, from, to, ext: null, pos: null });

const codeOf = (fn) => {
  try {
    fn();
  } catch (error) {
    return error.code;
  }
  return null;
};

describe("object ids", () => {
  it("round-trips drawing path and cNvPr id", () => {
    expect(parseObjectId("xl/drawings/drawing1.xml#7")).toEqual({ drawingPath: "xl/drawings/drawing1.xml", cNvPrId: "7" });
    expect(objectIdOf("xl/drawings/drawing1.xml", "7")).toBe("xl/drawings/drawing1.xml#7");
    expect(codeOf(() => parseObjectId("#7"))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect(codeOf(() => parseObjectId("xl/drawings/drawing1.xml#x"))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
  });

  it("lists top-level anchors only, using the group's own id", () => {
    expect(listTopLevelAnchors(DRAWING).map((a) => [a.tag, a.cNvPrId])).toEqual([
      ["twoCellAnchor", "2"],
      ["oneCellAnchor", "7"],
      ["twoCellAnchor", "3"],
    ]);
  });
});

describe("validateAnchor", () => {
  it("accepts well-formed anchors of each type", () => {
    expect(() => validateAnchor(twoCell(point(0, 0), point(2, 3)))).not.toThrow();
    expect(() => validateAnchor({ type: "oneCell", editAs: null, from: point(1, 1), to: null, ext: { cx: 1, cy: 1 }, pos: null })).not.toThrow();
    expect(() => validateAnchor({ type: "absolute", editAs: null, from: null, to: null, ext: { cx: 1, cy: 1 }, pos: { x: 0, y: 5 } })).not.toThrow();
  });

  it("rejects missing fields, negative or fractional EMU, out-of-range cells and reversed corners", () => {
    const bad = [
      { type: "free" },
      twoCell(point(0, 0), null),
      twoCell(point(0, 0, -1), point(1, 1)),
      twoCell(point(0, 0, 0.5), point(1, 1)),
      twoCell(point(16384, 0), point(16384, 1)),
      twoCell(point(3, 0), point(2, 4)),
      twoCell(point(0, 0), point(1, 1), "sideways"),
      { type: "oneCell", editAs: null, from: point(0, 0), to: null, ext: null, pos: null },
    ];
    for (const anchor of bad) expect(codeOf(() => validateAnchor(anchor))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
  });
});

describe("replaceObjectAnchor", () => {
  it("rewrites geometry, keeps content and returns the previous anchor for undo", () => {
    const next = twoCell(point(4, 6, 9525, 19050), point(6, 9));
    const { xml, previous } = replaceObjectAnchor(DRAWING, "3", next);
    const [, , moved] = listTopLevelAnchors(xml);
    expect(moved?.xml).toContain('<xdr:twoCellAnchor editAs="oneCell"><xdr:from><xdr:col>4</xdr:col><xdr:colOff>9525</xdr:colOff><xdr:row>6</xdr:row><xdr:rowOff>19050</xdr:rowOff></xdr:from>');
    expect(moved?.xml).toContain('<a:blip r:embed="rId2"/>');
    expect(moved?.xml.match(/<xdr:from>/g)).toHaveLength(1);
    expect(previous).toBe(PIC(3, "rId2"));
    const reverted = replaceObjectAnchor(xml, "3", anchorFromFixture(previous)).xml;
    expect(listTopLevelAnchors(reverted)[2]?.xml.replace(/\s+</g, "<")).toBe(previous.replace(/\s+</g, "<"));
    expect(xml.startsWith(`<xdr:wsDr xmlns:xdr="x" xmlns:a="a">${PIC(2, "rId1")}${GROUP}`)).toBe(true);
  });

  it("changes the anchor type and drops editAs where the schema forbids it", () => {
    const absolute = { type: "absolute", editAs: "twoCell", from: null, to: null, ext: { cx: 10, cy: 20 }, pos: { x: 30, y: 40 } };
    const { xml } = replaceObjectAnchor(DRAWING, "7", absolute);
    const group = listTopLevelAnchors(xml)[1];
    expect(group?.tag).toBe("absoluteAnchor");
    expect(group?.xml.startsWith('<xdr:absoluteAnchor><xdr:pos x="30" y="40"/><xdr:ext cx="10" cy="20"/><xdr:grpSp>')).toBe(true);
    expect(group?.xml.endsWith("<xdr:clientData/></xdr:absoluteAnchor>")).toBe(true);
  });

  it("reports unknown objects as TARGET_NOT_FOUND", () => {
    expect(codeOf(() => replaceObjectAnchor(DRAWING, "99", twoCell(point(0, 0), point(1, 1))))).toBe(OFFICE_WORKER_ERROR.TARGET_NOT_FOUND);
    expect(codeOf(() => removeObject(DRAWING, "99"))).toBe(OFFICE_WORKER_ERROR.TARGET_NOT_FOUND);
  });

  it("refuses objects inside a group as OP_INVALID (only the whole group is editable)", () => {
    expect(codeOf(() => replaceObjectAnchor(DRAWING, "5", twoCell(point(0, 0), point(1, 1))))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect(codeOf(() => removeObject(DRAWING, "6"))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
  });
});

describe("removeObject", () => {
  it("removes the anchor and reports relationships nobody else uses", () => {
    const out = removeObject(DRAWING, "3");
    expect(listTopLevelAnchors(out.xml).map((a) => a.cNvPrId)).toEqual(["2", "7"]);
    expect(out.orphanRelIds).toEqual(["rId2"]);
  });

  it("keeps relationships still used by other objects", () => {
    expect(removeObject(DRAWING, "2").orphanRelIds).toEqual([]);
    expect(removeObject(removeObject(DRAWING, "2").xml, "7").orphanRelIds).toEqual(["rId1"]);
  });
});

/** 测试辅助：把旧锚点 XML 粗略解析回结构（只覆盖 PIC 夹具的 twoCell 形状）。 */
function anchorFromFixture(anchorXml) {
  const nums = [...anchorXml.matchAll(/<xdr:(col|colOff|row|rowOff)>(\d+)</g)].map((m) => Number(m[2]));
  return twoCell(point(nums[0], nums[2], nums[1], nums[3]), point(nums[4], nums[6], nums[5], nums[7]));
}
