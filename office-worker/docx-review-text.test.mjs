// 文本口径往返：inspect 的段落 text（最终版视图：含 ins / moveTo，不含 del / moveFrom）就是写入路径
// （docx_replace_paragraph_text → docx-run-text.mjs）读到的 text。
import { describe, expect, it } from "vitest";
import { applyDocxChangeSet, inspectDocx } from "./docx.mjs";
import { DOCUMENT_PART, buildDocx, readPart } from "./test-fixtures.mjs";

const rev = (id) => `w:id="${id}" w:author="A" w:date="2026-01-01T00:00:00Z"`;
const t = (text) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const DELETED = `<w:del ${rev(2)}><w:r><w:delText>old</w:delText></w:r><w:r><w:tab/></w:r></w:del>`;
const MOVED_AWAY = `<w:moveFrom ${rev(3)}>${t("moved")}</w:moveFrom>`;

const PARAGRAPHS = {
  insertAndDelete: `<w:p>${t("Keep ")}<w:ins ${rev(1)}>${t("added ")}</w:ins>${DELETED}${t("end")}</w:p>`,
  moveFromWithTab: `<w:p>${t("A")}${MOVED_AWAY}<w:r><w:tab/></w:r>${t("B")}</w:p>`,
  moveTo: `<w:p><w:moveTo ${rev(4)}>${t("arrived")}</w:moveTo>${t(" here")}</w:p>`,
  nested: `<w:p><w:ins ${rev(5)}>${t("in")}<w:del ${rev(6)}><w:r><w:delText>out</w:delText></w:r></w:del></w:ins></w:p>`,
  onlyDeleted: `<w:p>${DELETED}</w:p>`,
  hyperlinkInsert: `<w:p><w:hyperlink r:id="rId1"><w:ins ${rev(7)}>${t("link")}</w:ins></w:hyperlink>${MOVED_AWAY}</w:p>`,
};

async function paragraphAfter(docx_base64, text) {
  const ops = [{ kind: "docx_replace_paragraph_text", paragraph_id: "p0", text }];
  const result = await applyDocxChangeSet({ docx_base64, change_set: { doc_kind: "docx", ops } });
  return result.docx_base64;
}

describe("inspect text equals the text the write path reads", () => {
  it.each(Object.entries(PARAGRAPHS))("%s: writing back the inspected text is a no-op", async (_, body) => {
    const docx = await buildDocx(body);
    const { text } = (await inspectDocx({ docx_base64: docx })).blocks[0];
    const after = await paragraphAfter(docx, text);
    expect(await readPart(after, DOCUMENT_PART)).toBe(await readPart(docx, DOCUMENT_PART));
  });

  it.each(Object.entries(PARAGRAPHS))("%s: an edit made on the inspected text reads back exactly", async (_, body) => {
    const docx = await buildDocx(body);
    const before = (await inspectDocx({ docx_base64: docx })).blocks[0];
    const edited = `${before.text}!`;
    const after = (await inspectDocx({ docx_base64: await paragraphAfter(docx, edited) })).blocks[0];
    expect(after.text).toBe(edited);
    // 被删除的 run 不参与编辑：删除文字原样保留。
    const deleted = (block) => block.runs.map((r) => r.deletedText).filter((x) => x !== undefined);
    expect(deleted(after)).toEqual(deleted(before));
  });

  it("final-view text of the fixtures", async () => {
    const texts = {};
    for (const [name, body] of Object.entries(PARAGRAPHS)) {
      texts[name] = (await inspectDocx({ docx_base64: await buildDocx(body) })).blocks[0].text;
    }
    expect(texts).toEqual({
      insertAndDelete: "Keep added end",
      moveFromWithTab: "A\tB",
      moveTo: "arrived here",
      nested: "in",
      onlyDeleted: "",
      hyperlinkInsert: "link",
    });
  });

  it("an edit never rewrites deleted or moved-away runs", async () => {
    const docx = await buildDocx(PARAGRAPHS.insertAndDelete);
    const xml = await readPart(await paragraphAfter(docx, "Keep changed end"), DOCUMENT_PART);
    expect(xml).toContain(DELETED);
    const moved = await readPart(await paragraphAfter(await buildDocx(PARAGRAPHS.moveFromWithTab), "X\tB"), DOCUMENT_PART);
    expect(moved).toContain(MOVED_AWAY);
  });
});
