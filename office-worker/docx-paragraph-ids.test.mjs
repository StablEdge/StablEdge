// 正文段落 w14:paraId 输出（docx-paragraph-ids.mjs）：前端据此发稳定 key，线上 id 仍是 p<n>。
import { describe, expect, it } from "vitest";
import { inspectDocx } from "./docx.mjs";
import { bodyParaIds, normalizeParaId } from "./docx-paragraph-ids.mjs";
import { buildDocx } from "./test-fixtures.mjs";

const para = (text, paraId) =>
  `<w:p${paraId ? ` w14:paraId="${paraId}" w14:textId="77777777"` : ""}><w:r><w:t>${text}</w:t></w:r></w:p>`;
const cell = (xml) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${xml}</w:tc>`;
const table = (xml) => `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr>${cell(xml)}</w:tr></w:tbl>`;

async function paragraphsOf(bodyXml) {
  const model = await inspectDocx({ docx_base64: await buildDocx(bodyXml) });
  return model.blocks.filter((block) => block.kind === "paragraph").map((block) => [block.id, block.paraId ?? null]);
}

describe("normalizeParaId", () => {
  it("pads to 8 upper-case hex digits and rejects out-of-range or non-hex values", () => {
    expect(normalizeParaId("1a2b")).toBe("00001A2B");
    expect(normalizeParaId("7FFFFFFF")).toBe("7FFFFFFF");
    expect(normalizeParaId("80000000")).toBe("");
    expect(normalizeParaId("12345G78")).toBe("");
    expect(normalizeParaId("123456789")).toBe("");
    expect(normalizeParaId(undefined)).toBe("");
  });
});

describe("body paragraph paraId", () => {
  it("unique paraIds are output, positional ids stay p<n>", async () => {
    const body = para("a", "0000000A") + para("b", "0000000b") + para("c");
    expect(await paragraphsOf(body)).toEqual([
      ["p0", "0000000A"],
      ["p1", "0000000B"],
      ["p2", null],
    ]);
  });

  it("an old file without any paraId outputs none (no extra field at all)", async () => {
    const model = await inspectDocx({ docx_base64: await buildDocx(para("a") + para("b")) });
    expect(model.blocks.every((block) => !("paraId" in block))).toBe(true);
  });

  it("a duplicated paraId is dropped on every copy, other paragraphs keep theirs", async () => {
    const body = para("a", "00000010") + para("b", "00000010") + para("c", "00000011");
    expect(await paragraphsOf(body)).toEqual([
      ["p0", null],
      ["p1", null],
      ["p2", "00000011"],
    ]);
  });

  it("a paraId shared with a table-cell paragraph counts as duplicated; cell paragraphs get none", async () => {
    const body = para("a", "00000020") + table(para("in cell", "00000020")) + para("b", "00000021");
    expect(await paragraphsOf(body)).toEqual([
      ["p0", null],
      ["p1", "00000021"],
    ]);
    const model = await inspectDocx({ docx_base64: await buildDocx(body) });
    const cellParagraphs = model.blocks.find((block) => block.kind === "table").rows[0].cells[0].paragraphs ?? [];
    expect(cellParagraphs.every((paragraph) => !("paraId" in paragraph))).toBe(true);
  });

  it("invalid paraIds are ignored", async () => {
    expect(await paragraphsOf(para("a", "80000000") + para("b", "XYZ"))).toEqual([
      ["p0", null],
      ["p1", null],
    ]);
  });

  it("parsing the same file twice gives identical ids and paraIds", async () => {
    const docx = await buildDocx(para("a", "00000031") + para("b") + para("c", "00000033"));
    const ids = async () =>
      (await inspectDocx({ docx_base64: docx })).blocks.map((block) => [block.id, block.paraId ?? null]);
    expect(await ids()).toEqual(await ids());
  });

  it("deleting a paragraph leaves the other paragraphs' paraIds unchanged", async () => {
    const full = [para("a", "00000041"), para("b", "00000042"), para("c", "00000043")];
    const before = new Map((await paragraphsOf(full.join(""))).map(([, paraId]) => [paraId, true]));
    const after = await paragraphsOf(full[0] + full[2]);
    expect(after.map(([, paraId]) => paraId)).toEqual(["00000041", "00000043"]);
    expect(after.every(([, paraId]) => before.has(paraId))).toBe(true);
  });

  it("bodyParaIds lines up with the body paragraphs only", () => {
    const xml = `<w:body>${para("a", "00000051")}${table(para("x", "00000052"))}${para("b")}</w:body>`;
    expect(bodyParaIds(xml)).toEqual(["00000051", null]);
  });
});
