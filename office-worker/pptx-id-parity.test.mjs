// @vitest-environment jsdom
/**
 * worker inspect 的 shape_id / paragraph_id / run_id 必须与前端 PPT 模型逐一相同：
 * 人工编辑的 ChangeSet 用前端模型的 id，Agent 的 ChangeSet 用 inspect 的 id，worker 只认一套。
 * 前端模型用 DOMParser，所以本文件跑在 jsdom 环境。
 */
import { describe, expect, it } from "vitest";
import { applyPptxChangeSet, createBlankPptx, inspectPptx } from "./pptx.mjs";
import { buildPptx, slideXml, tableFrame, textShape } from "./test-fixtures.mjs";
import { parsePptxFromDataUrl } from "../src/components/editor/office/pptx/model/pptxModel";

const MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const toDataUrl = (base64) => `data:${MIME};base64,${base64}`;
const key = (slide, shape, p, runs) => `${slide}|${shape}|${p}|${runs.join(",")}`;

async function frontEndIds(base64) {
  const model = await parsePptxFromDataUrl(toDataUrl(base64));
  const ids = [];
  for (const slide of model.slides) {
    const containers = [
      ...slide.shapes.map((s) => ({ id: s.shapeId, paragraphs: s.paragraphs })),
      ...slide.tables.map((t) => ({ id: t.shapeId, paragraphs: t.rows.flatMap((row) => row.flatMap((c) => c.paragraphs)) })),
    ];
    for (const c of containers) {
      for (const p of c.paragraphs) ids.push(key(slide.index, c.id, p.id, p.runs.map((r) => r.id)));
    }
  }
  return ids.sort();
}

async function workerIds(base64) {
  const result = await inspectPptx({ pptx_base64: base64 });
  return result.slides
    .flatMap((slide) =>
      slide.shapes.flatMap((shape) =>
        shape.paragraphs.map((p) => key(slide.index, shape.shape_id, p.paragraph_id, p.runs.map((r) => r.run_id))),
      ),
    )
    .sort();
}

describe("pptx worker id parity with front-end model", () => {
  it("blank deck from createBlank", async () => {
    const blank = await createBlankPptx({ title: "hi" });
    expect(await workerIds(blank.pptx_base64)).toEqual(await frontEndIds(blank.pptx_base64));
  });

  it("line breaks, empty paragraphs and table cells", async () => {
    const base64 = await buildPptx([
      slideXml(
        textShape(
          "2",
          '<a:p><a:pPr algn="ctr"/><a:r><a:t>a</a:t></a:r><a:br/><a:r><a:t>b</a:t></a:r></a:p><a:p/><a:p><a:endParaRPr/></a:p>',
        ) + tableFrame("7", [["<a:p><a:r><a:t>x</a:t></a:r></a:p><a:p/>", "<a:p/>"]]),
      ),
    ]);
    expect(await workerIds(base64)).toEqual(await frontEndIds(base64));
  });

  it("applied ChangeSet re-parses with the requested text and style", async () => {
    const blank = await createBlankPptx({ title: "hi" });
    const target = { slide_index: 0, shape_id: "2", paragraph_id: "2-p0" };
    const out = await applyPptxChangeSet({
      pptx_base64: blank.pptx_base64,
      change_set: {
        doc_kind: "pptx",
        ops: [
          { kind: "pptx_replace_paragraph_text", ...target, text: "新标题\n第二行" },
          {
            kind: "pptx_set_run_style",
            ...target,
            run_id: "2-p0-r1",
            bold: true,
            italic: false,
            underline: false,
            color_hex: "#112233",
            font_family: "Arial",
            font_size_hpt: 3200,
          },
          { kind: "pptx_set_shape_style", slide_index: 0, shape_id: "2", align: "ctr" },
        ],
      },
    });
    const model = await parsePptxFromDataUrl(toDataUrl(out.pptx_base64));
    const paragraph = model.slides[0].shapes[0].paragraphs[0];
    expect(paragraph.align).toBe("ctr");
    expect(paragraph.runs.map((r) => r.text)).toEqual(["新标题", "\n", "第二行"]);
    for (const run of paragraph.runs) {
      expect(run.style).toMatchObject({ bold: true, colorHex: "#112233", fontFamily: "Arial", fontSizeHpt: 3200 });
    }
    expect(await workerIds(out.pptx_base64)).toEqual(await frontEndIds(out.pptx_base64));
  });
});
