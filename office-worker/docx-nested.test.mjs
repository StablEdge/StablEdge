import { describe, expect, it } from "vitest";

import { applyDocxChangeSet, inspectDocx } from "./docx.mjs";
import { paragraphUnits } from "./docx-run-text.mjs";
import { maskNested, scanBlocks } from "./docx-nested.mjs";
import { buildDocx, readPart } from "./test-fixtures.mjs";

const para = (text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const txbx = (...texts) => `<w:txbxContent>${texts.map(para).join("")}</w:txbxContent>`;

/** DrawingML 浮动文本框（wps），放在 mc:Choice；mc:Fallback 是同内容的 VML 文本框。 */
function anchoredTextBox(text, { fallback = true } = {}) {
  const choice =
    `<mc:Choice Requires="wps"><w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">` +
    `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>127000</wp:posOffset></wp:positionH>` +
    `<wp:positionV relativeFrom="paragraph"><wp:posOffset>254000</wp:posOffset></wp:positionV>` +
    `<wp:extent cx="1270000" cy="635000"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="1" name="Text Box 1"/>` +
    `<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:spPr>` +
    `<a:solidFill><a:srgbClr val="FFEEDD"/></a:solidFill><a:ln w="9525"><a:solidFill><a:srgbClr val="112233"/></a:solidFill></a:ln></wps:spPr>` +
    `<wps:txbx>${txbx(text)}</wps:txbx><wps:bodyPr lIns="0" tIns="0" rIns="0" bIns="0"/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice>`;
  const vml = `<mc:Fallback><w:pict><v:shape style="position:absolute;margin-left:10pt;margin-top:20pt;width:100pt;height:50pt"><v:textbox>${txbx(text)}</v:textbox></v:shape></w:pict></mc:Fallback>`;
  return `<w:r><mc:AlternateContent>${choice}${fallback ? vml : ""}</mc:AlternateContent></w:r>`;
}

async function inspect(body) {
  return inspectDocx({ docx_base64: await buildDocx(body) });
}

describe("成对扫描：文本框", () => {
  const body = `<w:p><w:r><w:t>正文前</w:t></w:r>${anchoredTextBox("框内文字")}<w:r><w:t>正文后</w:t></w:r></w:p>${para("下一段")}`;

  it("文本框段落不截断外层段落、不冒充顶层段落；Fallback 不重复读", async () => {
    const result = await inspect(body);
    const paragraphs = result.blocks.filter((b) => b.kind === "paragraph");
    expect(paragraphs.map((p) => [p.id, p.text])).toEqual([
      ["p0", "正文前正文后"],
      ["p1", "下一段"],
    ]);
    // 段落 text 与其 run text 各出现一次：整个模型里只有文本框里那一段。
    expect(JSON.stringify(result.blocks).match(/框内文字/g)).toHaveLength(2);
    expect(paragraphs[0].anchors[0].blocks).toHaveLength(1);
  });

  it("文本框成为段落的锚定对象：位置、尺寸、环绕、内边距、填充与线条", async () => {
    const [p0] = (await inspect(body)).blocks;
    expect(p0.anchors).toHaveLength(1);
    expect(p0.anchors[0]).toMatchObject({
      id: "p0-a0",
      kind: "textBox",
      wrap: "none",
      behindDoc: false,
      widthEmu: 1270000,
      heightEmu: 635000,
      horizontal: { relativeFrom: "column", offsetEmu: 127000, align: null },
      vertical: { relativeFrom: "paragraph", offsetEmu: 254000, align: null },
      insetsEmu: { left: 0, top: 0, right: 0, bottom: 0 },
      fillColor: "FFEEDD",
      lineColor: "112233",
      lineWidthEmu: 9525,
    });
    expect(p0.anchors[0].blocks.map((b) => [b.id, b.text])).toEqual([["p0-a0-p0", "框内文字"]]);
  });

  it("只有 Fallback 时用 VML 文本框：position:absolute 的 margin 偏移、缺省参照栏 / 段落", async () => {
    const vmlOnly = `<w:p><w:r><mc:AlternateContent><mc:Fallback><w:pict><v:shape style="position:absolute;margin-left:10pt;margin-top:20pt;width:100pt;height:50pt;mso-position-horizontal-relative:page"><v:textbox inset="0,0,0,0">${txbx("甲", "乙")}</v:textbox><w10:wrap type="topAndBottom"/></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>`;
    const [p0] = (await inspect(vmlOnly)).blocks;
    expect(p0.text).toBe("");
    expect(p0.anchors[0]).toMatchObject({
      kind: "textBox",
      wrap: "topAndBottom",
      widthEmu: 100 * 12700,
      heightEmu: 50 * 12700,
      horizontal: { relativeFrom: "page", offsetEmu: 10 * 12700 },
      vertical: { relativeFrom: "paragraph", offsetEmu: 20 * 12700 },
      insetsEmu: { left: 0, top: 0, right: 0, bottom: 0 },
      fillColor: "ffffff",
      lineColor: "000000",
    });
    expect(p0.anchors[0].blocks.map((b) => b.text)).toEqual(["甲", "乙"]);
  });

  it("写入路径与 inspect 同口径：改外层段落文字，文本框 XML 原样保留；p1 仍是下一段", async () => {
    const base64 = await buildDocx(body);
    const out = await applyDocxChangeSet({
      docx_base64: base64,
      change_set: { ops: [{ kind: "docx_replace_paragraph_text", paragraph_id: "p1", text: "改后" }] },
    });
    const xml = await readPart(out.docx_base64, "word/document.xml");
    expect(xml).toContain(anchoredTextBox("框内文字"));
    expect(xml).toContain("改后");
    expect(xml).not.toContain("下一段");
    const units = paragraphUnits(scanBlocks(xml)[0].xml);
    expect(units.map((u) => u.text).join("")).toBe("正文前正文后");
    expect(units.find((u) => u.xml.includes("w:drawing"))?.editable).toBe(false);
  });

  it("遮蔽等长：偏移不变", () => {
    const xml = `<w:p>${anchoredTextBox("框")}</w:p>`;
    expect(maskNested(xml)).toHaveLength(xml.length);
    expect(maskNested(xml)).not.toContain("框");
    expect(maskNested(para("无嵌套"))).toBe(para("无嵌套"));
  });
});

describe("成对扫描：嵌套表格", () => {
  const cell = (inner) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${inner}</w:tc>`;
  const table = (rows) => `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>`;
  const inner = table(`<w:tr>${cell(para("内1"))}${cell(para("内2"))}</w:tr><w:tr>${cell(para("内3"))}${cell(para("内4"))}</w:tr>`);
  const body = `${table(`<w:tr>${cell(para("外前") + inner + para("外后"))}${cell(para("右"))}</w:tr>`)}${para("表后")}`;

  it("外层表格的行 / 单元格不被嵌套表格截断；嵌套表格进 cell.blocks", async () => {
    const result = await inspect(body);
    expect(result.blocks.map((b) => [b.kind, b.id])).toEqual([
      ["table", "tbl0"],
      ["paragraph", "p0"],
    ]);
    const [table0] = result.blocks;
    expect(table0.rows).toHaveLength(1);
    expect(table0.rows[0].cells).toHaveLength(2);
    const [left, right] = table0.rows[0].cells;
    expect(left.paragraphs.map((p) => [p.id, p.text])).toEqual([
      ["tbl0-r0c0-p0", "外前"],
      ["tbl0-r0c0-p1", "外后"],
    ]);
    expect(left.blocks.map((b) => [b.kind, b.id])).toEqual([
      ["paragraph", "tbl0-r0c0-p0"],
      ["table", "tbl0-r0c0-tbl0"],
      ["paragraph", "tbl0-r0c0-p1"],
    ]);
    const nested = left.blocks[1];
    expect(nested.rows.map((r) => r.cells.map((c) => c.text))).toEqual([
      ["内1", "内2"],
      ["内3", "内4"],
    ]);
    expect(nested.rows[1].cells[0].paragraphs[0].id).toBe("tbl0-r0c0-tbl0-r1c0-p0");
    expect(right.text).toBe("右");
    expect("blocks" in right).toBe(false);
  });
});
