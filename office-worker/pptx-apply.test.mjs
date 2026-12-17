import { describe, expect, it } from "vitest";
import { applyPptxChangeSet, inspectPptx } from "./pptx.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError, failurePayload } from "./worker-errors.mjs";
import { SLIDE1, buildPptx, nth, readPart, slideXml, tableFrame, textShape } from "./test-fixtures.mjs";

const BOLD_RED = '<a:rPr lang="zh-CN" b="1"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:rPr>';
const PLAIN = '<a:rPr lang="zh-CN" sz="1800"/>';
const TITLE_P = `<a:p><a:pPr algn="ctr"/><a:r>${BOLD_RED}<a:t>Hello </a:t></a:r><a:r>${PLAIN}<a:t>world</a:t></a:r><a:endParaRPr lang="zh-CN"/></a:p>`;
const BODY = textShape("2", TITLE_P) + textShape("3", "<a:p><a:r><a:t>one</a:t></a:r></a:p><a:p><a:r><a:t>two</a:t></a:r></a:p>");
const TABLE = tableFrame("7", [[`<a:p><a:r>${BOLD_RED}<a:t>A1</a:t></a:r></a:p>`, "<a:p><a:r><a:t>B1</a:t></a:r></a:p>"]]);

async function deck(shapes = BODY + TABLE) {
  return buildPptx([slideXml(shapes)]);
}

async function apply(ops, base64) {
  const pptx_base64 = base64 ?? (await deck());
  const result = await applyPptxChangeSet({ pptx_base64, change_set: { doc_kind: "pptx", ops } });
  return readPart(result.pptx_base64, SLIDE1);
}

async function rejection(ops) {
  const error = await apply(ops).then(
    () => null,
    (e) => e,
  );
  expect(error).toBeInstanceOf(OfficeWorkerError);
  return error;
}

const op = (kind, extra) => ({ kind, slide_index: 0, ...extra });

describe("pptx inspect", () => {
  it("returns shape_id / paragraph_id / run_id matching the front-end model", async () => {
    const result = await inspectPptx({ pptx_base64: await deck() });
    const shapes = result.slides[0].shapes;
    expect(shapes.map((s) => [s.shape_id, s.kind])).toEqual([
      ["2", "text"],
      ["3", "text"],
      ["7", "table"],
    ]);
    // a:pPr 是子元素 0，所以两个 run 是 r1 / r2（与 DOMParser children 序号一致）。
    expect(shapes[0].paragraphs[0]).toEqual({
      paragraph_id: "2-p0",
      text: "Hello world",
      runs: [
        { run_id: "2-p0-r1", text: "Hello " },
        { run_id: "2-p0-r2", text: "world" },
      ],
    });
    expect(shapes[2].paragraphs.map((p) => p.paragraph_id)).toEqual(["7-r0c0-p0", "7-r0c1-p0"]);
    expect(result.slides[0].texts).toContain("A1");
  });
});

describe("pptx apply hit paths keep formatting", () => {
  it("replace_paragraph_text edits only the changed run", async () => {
    const xml = await apply([op("pptx_replace_paragraph_text", { shape_id: "2", paragraph_id: "2-p0", text: "Hello there" })]);
    const p = nth(xml, "a:p");
    expect(p).toContain(`<a:r>${BOLD_RED}<a:t>Hello </a:t></a:r>`);
    expect(p).toContain(`<a:r>${PLAIN}<a:t>there</a:t></a:r>`);
    expect(p).toContain('<a:pPr algn="ctr"/>');
    expect(p).toContain('<a:endParaRPr lang="zh-CN"/>');
  });

  it("table cell paragraph is located by cell id and keeps run format", async () => {
    const xml = await apply([op("pptx_replace_paragraph_text", { shape_id: "7", paragraph_id: "7-r0c0-p0", text: "A1x" })]);
    expect(xml).toContain(`<a:r>${BOLD_RED}<a:t>A1x</a:t></a:r>`);
    expect(xml).toContain("<a:t>B1</a:t>");
  });

  it("set_run_style only touches given fields and keeps other children in schema order", async () => {
    const xml = await apply([
      op("pptx_set_run_style", { shape_id: "2", paragraph_id: "2-p0", run_id: "2-p0-r1", italic: true, bold: true, font_family: "Arial" }),
    ]);
    expect(nth(xml, "a:r", 0)).toContain(
      '<a:rPr lang="zh-CN" b="1" i="1"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:latin typeface="Arial"/></a:rPr>',
    );
    expect(nth(xml, "a:r", 1)).toContain(PLAIN);
  });

  it("set_paragraph_style rewrites algn without dropping runs", async () => {
    const xml = await apply([op("pptx_set_paragraph_style", { shape_id: "3", paragraph_id: "3-p1", align: "r" })]);
    expect(nth(xml, "a:p", 2)).toBe('<a:p><a:pPr algn="r"/><a:r><a:t>two</a:t></a:r></a:p>');
  });

  it("set_shape_style applies to every run of the text box", async () => {
    const xml = await apply([op("pptx_set_shape_style", { shape_id: "3", bold: true, color_hex: "#00ff00", align: "ctr" })]);
    const fill = '<a:solidFill><a:srgbClr val="00FF00"/></a:solidFill>';
    expect(nth(xml, "a:p", 1)).toBe(`<a:p><a:pPr algn="ctr"/><a:r><a:rPr b="1">${fill}</a:rPr><a:t>one</a:t></a:r><a:endParaRPr b="1">${fill}</a:endParaRPr></a:p>`);
    expect(nth(xml, "a:p", 0)).toBe(TITLE_P);
  });

  it("replace_text keeps each paragraph's format and appends extra lines", async () => {
    const xml = await apply([op("pptx_replace_text", { shape_id: "3", text: "one\nTWO\nthree" })]);
    expect(nth(xml, "a:p", 2)).toBe("<a:p><a:r><a:t>TWO</a:t></a:r></a:p>");
    expect(nth(xml, "a:p", 3)).toBe("<a:p><a:r><a:t>three</a:t></a:r></a:p>");
  });

  it("run ids from the original file stay valid when style and text ops are mixed", async () => {
    const xml = await apply([
      op("pptx_replace_paragraph_text", { shape_id: "2", paragraph_id: "2-p0", text: "Hi world" }),
      op("pptx_set_run_style", { shape_id: "2", paragraph_id: "2-p0", run_id: "2-p0-r2", italic: true }),
    ]);
    expect(xml).toContain('<a:rPr lang="zh-CN" sz="1800" i="1"/><a:t>world</a:t>');
    expect(xml).toContain("<a:t>Hi </a:t>");
  });
});

describe("pptx apply miss paths fail loudly", () => {
  const cases = [
    ["slide", op("pptx_replace_text", { slide_index: 5, shape_id: "2", text: "x" })],
    ["shape", op("pptx_replace_text", { shape_id: "99", text: "x" })],
    ["paragraph", op("pptx_replace_paragraph_text", { shape_id: "2", paragraph_id: "2-p9", text: "x" })],
    ["paragraph of another shape", op("pptx_replace_paragraph_text", { shape_id: "2", paragraph_id: "3-p0", text: "x" })],
    ["cell", op("pptx_replace_paragraph_text", { shape_id: "7", paragraph_id: "7-r3c0-p0", text: "x" })],
    ["run", op("pptx_set_run_style", { shape_id: "2", paragraph_id: "2-p0", run_id: "2-p0-r0", bold: true })],
  ];
  it.each(cases)("missing %s → OFFICE_TARGET_NOT_FOUND", async (_label, badOp) => {
    const error = await rejection([badOp]);
    expect(error.code).toBe(OFFICE_WORKER_ERROR.TARGET_NOT_FOUND);
    expect(failurePayload(1, error).code).toBe("OFFICE_TARGET_NOT_FOUND");
  });

  it("one bad op rejects the whole batch (no partial write)", async () => {
    const good = op("pptx_replace_text", { shape_id: "3", text: "changed" });
    const error = await rejection([good, op("pptx_replace_text", { shape_id: "404", text: "x" })]);
    expect(error.code).toBe(OFFICE_WORKER_ERROR.TARGET_NOT_FOUND);
  });

  it("unknown kind and shape ops on tables → OFFICE_OP_UNSUPPORTED", async () => {
    expect((await rejection([op("pptx_delete_slide", {})])).code).toBe(OFFICE_WORKER_ERROR.OP_UNSUPPORTED);
    expect((await rejection([op("pptx_replace_text", { shape_id: "7", text: "x" })])).code).toBe(
      OFFICE_WORKER_ERROR.OP_UNSUPPORTED,
    );
  });

  it("plain Error without code still maps to the legacy generic failure", () => {
    expect(failurePayload(2, new Error("boom"))).toEqual({ id: 2, ok: false, error: "boom" });
  });
});
