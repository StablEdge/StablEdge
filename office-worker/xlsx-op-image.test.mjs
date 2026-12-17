import { beforeAll, describe, expect, it } from "vitest";
import { OFFICE_WORKER_ERROR } from "./worker-errors.mjs";
import { buildFixtureBase64 } from "./xlsx-fixture.test-helper.mjs";
import { applyInsertImage } from "./xlsx-op-image.mjs";
import { memoryParts } from "./xlsx-op-parts.test-helper.mjs";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const point = (col, row) => ({ col, colOffEmu: 0, row, rowOffEmu: 0 });
const ANCHOR = { type: "oneCell", editAs: null, from: point(1, 2), to: null, ext: { cx: 952500, cy: 476250 }, pos: null };
const op = (extra = {}) => ({ sheet_id: "1", anchor: ANCHOR, media_base64: PNG.toString("base64"), mime: "image/png", ...extra });
const codeOf = (fn) => {
  try {
    fn();
  } catch (error) {
    return error.code;
  }
  return null;
};

describe("xlsx_insert_image", () => {
  let base64;
  beforeAll(async () => {
    base64 = await buildFixtureBase64();
  });

  it("creates a drawing for a sheet without one and stores the bytes untouched", async () => {
    const { parts, ctx, files } = await memoryParts(base64);
    expect(applyInsertImage(parts, op({ name: "Logo", alt_text: "a & b" }), ctx).layoutChanged).toEqual(["1"]);
    expect(Buffer.compare(files.get("xl/media/image1.png"), PNG)).toBe(0);
    const drawing = files.get("xl/drawings/drawing1.xml");
    expect(drawing).toContain('name="Logo" descr="a &amp; b"');
    expect(drawing).toContain("<xdr:oneCellAnchor>");
    expect(files.get("xl/drawings/_rels/drawing1.xml.rels")).toContain('Target="../media/image1.png"');
    expect(files.get("xl/worksheets/_rels/sheet1.xml.rels")).toContain('Target="../drawings/drawing1.xml"');
    expect(files.get("xl/worksheets/sheet1.xml")).toMatch(/<drawing [^>]*r:id="rId\d+"\/>/);
    const ct = files.get("[Content_Types].xml");
    expect(ct).toContain('Extension="png"');
    expect(ct).toContain('PartName="/xl/drawings/drawing1.xml"');
  });

  it("appends to the existing drawing with fresh ids and a default name", async () => {
    const { parts, ctx, files } = await memoryParts(base64);
    applyInsertImage(parts, op(), ctx);
    applyInsertImage(parts, op(), ctx);
    const drawing = files.get("xl/drawings/drawing1.xml");
    expect([...drawing.matchAll(/cNvPr id="(\d+)"/g)].map((m) => m[1])).toEqual(["1", "2"]);
    expect(drawing).toMatch(/name="\S+ 2"/);
    expect(files.has("xl/media/image2.png")).toBe(true);
    expect(files.has("xl/drawings/drawing2.xml")).toBe(false);
  });

  it("rejects bad payloads and unresolved paths before writing", async () => {
    const { parts, ctx, writes } = await memoryParts(base64);
    expect(codeOf(() => applyInsertImage(parts, op({ mime: "image/svg+xml" }), ctx))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect(codeOf(() => applyInsertImage(parts, op({ mime: "image/jpeg" }), ctx))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect(codeOf(() => applyInsertImage(parts, op({ media_base64: undefined, image_path: "C:/a.png" }), ctx))).toBe(
      OFFICE_WORKER_ERROR.OP_UNSUPPORTED,
    );
    expect(codeOf(() => applyInsertImage(parts, op({ anchor: { ...ANCHOR, ext: null } }), ctx))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect(writes).toEqual([]);
  });
});
