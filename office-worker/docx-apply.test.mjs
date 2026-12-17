import { describe, expect, it } from "vitest";
import { applyDocxChangeSet, inspectDocx } from "./docx.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError, failurePayload } from "./worker-errors.mjs";
import { DOCUMENT_PART, buildDocx, nth, readPart } from "./test-fixtures.mjs";

const BOLD = "<w:rPr><w:b/></w:rPr>";
const RED = '<w:rPr><w:color w:val="FF0000"/></w:rPr>';
const MARK = '<w:pPr><w:pStyle w:val="Heading1"/><w:rPr><w:sz w:val="40"/><w:ins w:id="1" w:author="a" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:pPr>';
const MIXED = `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r>${BOLD}<w:t>Hello </w:t></w:r><w:r>${RED}<w:t>red</w:t></w:r><w:r><w:t xml:space="preserve"> tail</w:t></w:r></w:p>`;
const IMAGE_RUN = '<w:r><w:drawing><wp:inline><a:blip r:embed="rId5"/></wp:inline></w:drawing></w:r>';
const WITH_IMAGE = `<w:p><w:r>${BOLD}<w:t>Pic:</w:t></w:r>${IMAGE_RUN}<w:r>${RED}<w:t>after</w:t></w:r></w:p>`;
const FIELD = `<w:p><w:r>${RED}<w:t>Page </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r>${BOLD}<w:t>3</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`;
const SIMPLE_FIELD = `<w:p><w:fldSimple w:instr=" DATE "><w:r>${BOLD}<w:t>2026</w:t></w:r></w:fldSimple></w:p>`;
const EMPTY_MARK = `<w:p>${MARK}</w:p>`;

async function apply(body, ops) {
  const docx_base64 = await buildDocx(body);
  const result = await applyDocxChangeSet({ docx_base64, change_set: { doc_kind: "docx", ops } });
  return readPart(result.docx_base64, DOCUMENT_PART);
}

const replace = (paragraph_id, text) => ({ kind: "docx_replace_paragraph_text", paragraph_id, text });

async function rejection(body, ops) {
  const error = await apply(body, ops).then(
    () => null,
    (e) => e,
  );
  expect(error).toBeInstanceOf(OfficeWorkerError);
  return error;
}

describe("docx replace_paragraph_text keeps run formatting", () => {
  it("editing the middle run leaves other runs' rPr untouched", async () => {
    const xml = await apply(MIXED, [replace("p0", "Hello blue tail")]);
    const p = nth(xml, "w:p");
    expect(p).toContain(`<w:r>${BOLD}<w:t>Hello </w:t></w:r>`);
    expect(p).toContain(`<w:r>${RED}<w:t xml:space="preserve">blue</w:t></w:r>`);
    expect(p).toContain('<w:r><w:t xml:space="preserve"> tail</w:t></w:r>');
    expect(p).toContain('<w:jc w:val="center"/>');
  });

  it("an edit spanning runs: inserted text joins the first run, the rest keeps its own format", async () => {
    const xml = await apply(MIXED, [replace("p0", "Help!d tail")]);
    expect(xml).toContain(`<w:r>${BOLD}<w:t xml:space="preserve">Help!</w:t></w:r>`);
    expect(xml).toContain(`<w:r>${RED}<w:t xml:space="preserve">d</w:t></w:r>`);
    expect(xml).toContain('<w:r><w:t xml:space="preserve"> tail</w:t></w:r>');
  });

  it("image runs are never touched, text around them still editable", async () => {
    const before = await apply(WITH_IMAGE, [replace("p0", "Photo:after")]);
    expect(before).toContain(`<w:r>${BOLD}<w:t xml:space="preserve">Photo:</w:t></w:r>${IMAGE_RUN}<w:r>${RED}<w:t>after</w:t></w:r>`);
    const after = await apply(WITH_IMAGE, [replace("p0", "Pic:later")]);
    expect(after).toContain(`<w:r>${BOLD}<w:t>Pic:</w:t></w:r>${IMAGE_RUN}<w:r>${RED}<w:t xml:space="preserve">later</w:t></w:r>`);
    // 改动区间跨过图片：图片 run 没有文本贡献，仍原样留在原位。
    const across = await apply(WITH_IMAGE, [replace("p0", "Pix")]);
    expect(across).toContain(IMAGE_RUN);
  });

  it("field code runs stay; text outside the field edits in place", async () => {
    const xml = await apply(FIELD, [replace("p0", "Seite 3")]);
    expect(xml).toContain(`<w:r>${RED}<w:t xml:space="preserve">Seite </w:t></w:r>`);
    expect(xml).toContain('<w:instrText> PAGE </w:instrText>');
    expect(xml).toContain(`<w:r>${BOLD}<w:t>3</w:t></w:r>`);
    expect(xml).toContain('<w:fldChar w:fldCharType="end"/>');
  });

  it("fallback merge: editing a field result folds text into the first text run's format", async () => {
    const xml = await apply(SIMPLE_FIELD, [replace("p0", "tomorrow")]);
    // 域结果 run 不可按文本重建：去掉其文本，合并文本用该区间第一个可编辑 run，
    // 没有就用整段第一个文本 run 的格式（这里只有域 run，退到段落标记格式 → 空 rPr）。
    expect(xml).toContain('<w:fldSimple w:instr=" DATE ">');
    expect(xml).toContain('<w:t xml:space="preserve">tomorrow</w:t>');
    expect(xml).not.toContain("<w:t>2026</w:t>");
    const mixed = await apply(`<w:p><w:r>${RED}<w:t>on </w:t></w:r>${SIMPLE_FIELD.slice(5, -6)}</w:p>`, [replace("p0", "on Friday")]);
    expect(mixed).toContain(`<w:r>${RED}<w:t xml:space="preserve">Friday</w:t></w:r>`);
    expect(mixed).toContain(`<w:r>${RED}<w:t>on </w:t></w:r>`);
  });

  it("empty paragraph takes the paragraph mark format (minus revision marks)", async () => {
    const xml = await apply(EMPTY_MARK + "<w:p/>", [replace("p0", "Title"), replace("p1", "a\tb\nc")]);
    expect(nth(xml, "w:p", 0)).toContain('<w:r><w:rPr><w:sz w:val="40"/></w:rPr><w:t xml:space="preserve">Title</w:t></w:r>');
    expect(nth(xml, "w:p", 1)).toBe(
      '<w:p><w:r><w:t xml:space="preserve">a</w:t><w:tab/><w:t xml:space="preserve">b</w:t><w:br/><w:t xml:space="preserve">c</w:t></w:r></w:p>',
    );
  });

  it("round-trips through inspect with per-run styles", async () => {
    const docx_base64 = await buildDocx(MIXED);
    const out = await applyDocxChangeSet({ docx_base64, change_set: { doc_kind: "docx", ops: [replace("p0", "Hello blue tail")] } });
    const model = await inspectDocx({ docx_base64: out.docx_base64 });
    const runs = model.blocks[0].runs.map((r) => [r.text, r.style.bold, r.style.color]);
    expect(runs).toEqual([
      ["Hello ", true, ""],
      ["blue", false, "FF0000"],
      [" tail", false, ""],
    ]);
  });

  it("unchanged text is a no-op", async () => {
    const xml = await apply(MIXED, [replace("p0", "Hello red tail")]);
    expect(nth(xml, "w:p")).toBe(MIXED);
  });
});

describe("docx apply miss paths fail loudly", () => {
  it.each([["p5"], ["tbl0"], ["x"], [undefined]])("paragraph_id %s → OFFICE_TARGET_NOT_FOUND", async (id) => {
    const error = await rejection(MIXED, [replace(id, "x")]);
    expect(error.code).toBe(OFFICE_WORKER_ERROR.TARGET_NOT_FOUND);
    expect(failurePayload(1, error).code).toBe("OFFICE_TARGET_NOT_FOUND");
  });

  it("one bad op rejects the whole batch", async () => {
    const error = await rejection(MIXED, [replace("p0", "ok"), replace("p9", "x")]);
    expect(error.code).toBe(OFFICE_WORKER_ERROR.TARGET_NOT_FOUND);
  });

  it("unknown op kind → OFFICE_OP_UNSUPPORTED", async () => {
    const error = await rejection(MIXED, [{ kind: "docx_delete_table", id: "tbl0" }]);
    expect(error.code).toBe(OFFICE_WORKER_ERROR.OP_UNSUPPORTED);
  });

  it("plain Error without code keeps the legacy generic failure shape", async () => {
    const error = await applyDocxChangeSet({ docx_base64: Buffer.from("not a zip").toString("base64"), change_set: { ops: [] } }).catch((e) => e);
    expect(error).not.toBeInstanceOf(OfficeWorkerError);
    expect(failurePayload(3, error)).not.toHaveProperty("code");
  });
});
