import { describe, expect, it } from "vitest";
import { OFFICE_WORKER_ERROR } from "./worker-errors.mjs";
import {
  IMAGE_MAX_BYTES,
  addRelationship,
  appendAnchor,
  decodeImagePayload,
  drawingPrefix,
  emptyDrawingXml,
  ensureContentTypeDefault,
  ensureContentTypeOverride,
  insertSheetDrawingRef,
  nextCNvPrId,
  nextMediaPath,
  nextPictureOrdinal,
  nextRelId,
  pictureAnchorXml,
} from "./xlsx-image-insert.mjs";
import { listTopLevelAnchors } from "./xlsx-object-edit.mjs";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString("base64");
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]).toString("base64");
const ANCHOR = {
  type: "twoCell",
  editAs: "oneCell",
  from: { col: 2, colOffEmu: 0, row: 1, rowOffEmu: 0 },
  to: { col: 4, colOffEmu: 9525, row: 6, rowOffEmu: 0 },
  ext: null,
  pos: null,
};

const codeOf = (fn) => {
  try {
    fn();
  } catch (error) {
    return error.code;
  }
  return null;
};

describe("decodeImagePayload", () => {
  it("accepts whitelisted types whose bytes match the mime", () => {
    const png = decodeImagePayload(PNG, "image/png");
    expect(png.ext).toBe("png");
    expect(png.bytes.length).toBe(12);
    expect(decodeImagePayload(WEBP, "IMAGE/WEBP").ext).toBe("webp");
  });

  it("rejects unknown mime, bad base64, mismatched content and oversized payloads", () => {
    expect(codeOf(() => decodeImagePayload(PNG, "image/svg+xml"))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect(codeOf(() => decodeImagePayload("not*base64", "image/png"))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect(codeOf(() => decodeImagePayload(PNG, "image/jpeg"))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect(codeOf(() => decodeImagePayload("", "image/png"))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    const huge = "A".repeat(Math.ceil(((IMAGE_MAX_BYTES + 16) * 4) / 3));
    expect(codeOf(() => decodeImagePayload(huge, "image/png"))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
  });
});

describe("id and path allocation", () => {
  it("allocates the next cNvPr id across all levels, rel id and media path", () => {
    expect(nextCNvPrId('<xdr:cNvPr id="2"/><xdr:grpSp><xdr:cNvPr id="9"/></xdr:grpSp>')).toBe("10");
    expect(nextCNvPrId("")).toBe("1");
    expect(nextRelId('<Relationship Id="rId1"/><Relationship Id="rId4"/>')).toBe("rId5");
    expect(nextMediaPath(["xl/media/image1.png", "xl/media/image7.jpeg", "xl/worksheets/sheet1.xml"], "png")).toBe("xl/media/image8.png");
    expect(nextMediaPath([], "gif")).toBe("xl/media/image1.gif");
  });
});

describe("drawing XML", () => {
  it("builds a picture anchor that the object editor can find", () => {
    const xml = pictureAnchorXml({ anchor: ANCHOR, cNvPrId: "4", name: "图片 1", altText: 'Q1 "sales"', relId: "rId3", sizeEmu: { cx: 952500, cy: 476250 } });
    const drawing = appendAnchor(emptyDrawingXml(), xml);
    const [anchor] = listTopLevelAnchors(drawing);
    expect(anchor?.cNvPrId).toBe("4");
    expect(anchor?.tag).toBe("twoCellAnchor");
    expect(xml).toContain('descr="Q1 &quot;sales&quot;"');
    expect(xml).toContain('r:embed="rId3"');
    expect(xml).toContain('<a:ext cx="952500" cy="476250"/>');
    expect(xml.startsWith('<xdr:twoCellAnchor editAs="oneCell"><xdr:from>')).toBe(true);
    expect(nextPictureOrdinal(drawing)).toBe(2);
  });

  it("follows the drawing's prefix and rejects invalid anchors", () => {
    expect(drawingPrefix('<wsDr xmlns="x"></wsDr>')).toBe("");
    expect(drawingPrefix(emptyDrawingXml())).toBe("xdr:");
    const bare = pictureAnchorXml({ anchor: ANCHOR, cNvPrId: "2", name: "p", altText: null, relId: "rId1", prefix: "" });
    expect(bare.startsWith('<twoCellAnchor editAs="oneCell"><from>')).toBe(true);
    expect(codeOf(() => pictureAnchorXml({ anchor: { ...ANCHOR, to: null }, cNvPrId: "2", name: "p", relId: "rId1" }))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect(codeOf(() => appendAnchor("<x/>", bare))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
  });
});

describe("package parts", () => {
  it("adds relationships, creating the rels part when missing", () => {
    const rel = '<Relationship Id="rId1" Type="t" Target="../media/image1.png"/>';
    expect(addRelationship("", rel)).toContain(`${rel}</Relationships>`);
    expect(addRelationship('<Relationships xmlns="r"><Relationship Id="rId9"/></Relationships>', rel)).toBe(
      `<Relationships xmlns="r"><Relationship Id="rId9"/>${rel}</Relationships>`,
    );
  });

  it("adds content-type defaults and overrides once", () => {
    const ct = '<Types xmlns="t"><Default Extension="PNG" ContentType="image/png"/></Types>';
    expect(ensureContentTypeDefault(ct, "png", "image/png")).toBe(ct);
    expect(ensureContentTypeDefault(ct, "gif", "image/gif")).toContain('<Default Extension="gif" ContentType="image/gif"/>');
    const withDrawing = ensureContentTypeOverride(ct, "xl/drawings/drawing2.xml", "d");
    expect(withDrawing).toContain('<Override PartName="/xl/drawings/drawing2.xml" ContentType="d"/></Types>');
    expect(ensureContentTypeOverride(withDrawing, "/xl/drawings/drawing2.xml", "d")).toBe(withDrawing);
  });

  it("inserts the sheet's drawing reference in schema order", () => {
    const sheet = '<worksheet xmlns="m" xmlns:r="r"><sheetData/><pageMargins/><legacyDrawing r:id="rId1"/><tableParts count="0"/></worksheet>';
    expect(insertSheetDrawingRef(sheet, "rId2")).toBe(
      '<worksheet xmlns="m" xmlns:r="r"><sheetData/><pageMargins/><drawing r:id="rId2"/><legacyDrawing r:id="rId1"/><tableParts count="0"/></worksheet>',
    );
    const plain = '<x:worksheet xmlns:x="m"><x:sheetData/></x:worksheet>';
    expect(insertSheetDrawingRef(plain, "rId1")).toBe(
      '<x:worksheet xmlns:x="m"><x:sheetData/><x:drawing xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1"/></x:worksheet>',
    );
    const already = '<worksheet><drawing r:id="rId1"/></worksheet>';
    expect(insertSheetDrawingRef(already, "rId5")).toBe(already);
  });
});
