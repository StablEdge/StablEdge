// 回归：没有批注 / 修订的老文档，inspect 输出与本期（批注修订只读模型）改动前完全一致。
// 快照生成于改动前的基线代码；本期新增、对所有表格都输出的可选字段（cell.paragraphs）比较前剔除。
import { describe, expect, it } from "vitest";
import { inspectDocx } from "./docx.mjs";
import { buildDocx } from "./test-fixtures.mjs";

const STYLES = [
  '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="21"/></w:rPr></w:rPrDefault>',
  '<w:pPrDefault><w:pPr><w:spacing w:line="312" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>',
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr><w:color w:val="333333"/></w:rPr></w:style>',
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/>',
  '<w:spacing w:before="240" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>',
  '<w:style w:type="character" w:styleId="Emph"><w:rPr><w:i/><w:u w:val="single"/></w:rPr></w:style>',
  '<w:style w:type="table" w:styleId="Grid"><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:color="000000"/>',
  '<w:insideH w:val="single" w:sz="4"/></w:tblBorders><w:tblCellMar><w:left w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr>',
  '<w:tblStylePr w:type="firstRow"><w:rPr><w:b/></w:rPr><w:tcPr><w:shd w:val="clear" w:fill="D9E2F3"/></w:tcPr></w:tblStylePr>',
  "</w:style>",
].join("");

const NUMBERING = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
  '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/>',
  '<w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
].join("");

const NUM = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
const CELL = (xml, tcPr = "") => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${tcPr}</w:tcPr>${xml}</w:tc>`;
const TEXT_P = (text, rPr = "") => `<w:p><w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

const TABLE = [
  '<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/><w:jc w:val="center"/><w:tblLook w:firstRow="1" w:noVBand="1"/></w:tblPr>',
  '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>',
  '<w:tr><w:trPr><w:trHeight w:val="400"/></w:trPr>',
  CELL(TEXT_P("H1")),
  CELL(TEXT_P("H2 spans"), '<w:gridSpan w:val="2"/>'),
  "</w:tr><w:tr>",
  CELL(`${TEXT_P("line 1")}<w:p/>${TEXT_P("line 3", '<w:rPr><w:color w:val="FF0000"/></w:rPr>')}`),
  CELL(`<w:p><w:pPr><w:jc w:val="right"/>${NUM}</w:pPr><w:r><w:t>numbered in cell</w:t></w:r></w:p>`),
  CELL('<w:p><w:r><w:t>a</w:t><w:tab/><w:t>b</w:t></w:r></w:p>', '<w:shd w:val="clear" w:fill="FFFF00"/>'),
  "</w:tr></w:tbl>",
].join("");

const BODY = [
  '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Title</w:t></w:r></w:p>',
  `<w:p><w:pPr>${NUM}</w:pPr><w:r><w:t>first item</w:t></w:r></w:p>`,
  `<w:p><w:pPr>${NUM}</w:pPr><w:r><w:t xml:space="preserve">second </w:t></w:r><w:r><w:rPr><w:rStyle w:val="Emph"/></w:rPr><w:t>item</w:t></w:r></w:p>`,
  "<w:p/>",
  '<w:p><w:r><w:t>Page </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r>',
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>3</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>',
  '<w:p><w:hyperlink r:id="rId9"><w:r><w:rPr><w:color w:val="0563C1"/></w:rPr><w:t>link</w:t></w:r></w:hyperlink><w:r><w:br/><w:t>next line</w:t></w:r></w:p>',
  TABLE,
  `<w:p><w:pPr>${NUM}</w:pPr><w:r><w:t>third item after table</w:t></w:r></w:p>`,
  '<w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/>',
  '<w:docGrid w:type="lines" w:linePitch="312"/></w:sectPr></w:pPr></w:p>',
  '<w:p><w:r><w:br w:type="page"/></w:r><w:r><w:rPr><w:b/><w:sz w:val="28"/></w:rPr><w:t>landscape section</w:t></w:r></w:p>',
].join("");

const LANDSCAPE = '<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="1000" w:right="1000" w:bottom="1000" w:left="1000"/></w:sectPr>';

/** 版式保真 2A 新增、只在带对应特性时输出的 run 样式字段（下划线类型 / 颜色）：比较前剔除。 */
const ADDED_RUN_STYLE_KEYS = ["underlineStyle", "underlineColor"];

function stripAddedRunStyleKeys(value) {
  if (Array.isArray(value)) value.forEach(stripAddedRunStyleKeys);
  else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (key === "style" && item && typeof item === "object") {
        for (const added of ADDED_RUN_STYLE_KEYS) delete item[added];
      }
      stripAddedRunStyleKeys(item);
    }
  }
}

/** 版式保真第二笔新增、带页码等域的 run 才输出的 run.field：比较前剔除，另有断言覆盖。 */
function stripRunFields(value) {
  if (Array.isArray(value)) value.forEach(stripRunFields);
  else if (value && typeof value === "object") {
    if (Array.isArray(value.runs)) for (const run of value.runs) delete run.field;
    Object.values(value).forEach(stripRunFields);
  }
}

/** 本期新增、老文档也会输出的可选字段：快照生成于改动前，比较前剔除。 */
function withoutAddedFields(model) {
  const clone = JSON.parse(JSON.stringify(model));
  stripAddedRunStyleKeys(clone);
  stripRunFields(clone);
  for (const block of clone.blocks) {
    // 版式保真 1a 新增、段首是分页符的段落才输出的 style.leadingPageBreak：另有断言覆盖。
    if (block.kind === "paragraph") delete block.style?.leadingPageBreak;
    if (block.kind !== "table") continue;
    for (const row of block.rows) for (const cell of row.cells) delete cell.paragraphs;
  }
  return clone;
}

/** 只在文档带批注 / 修订时才出现的字段：老文档里一个都不能有。 */
const REVIEW_KEYS = new Set([
  "comments",
  "revisions",
  "people",
  "revision",
  "parentRevision",
  "deletedText",
  "commentIds",
  "formatChange",
  "markRevision",
  "rowRevision",
  "cellRevision",
]);

function reviewKeysIn(value, found = new Set()) {
  if (Array.isArray(value)) value.forEach((item) => reviewKeysIn(item, found));
  else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (REVIEW_KEYS.has(key)) found.add(key);
      reviewKeysIn(item, found);
    }
  }
  return found;
}

async function inspectOld() {
  const docx = await buildDocx(BODY, STYLES, { "word/numbering.xml": NUMBERING }, { bodySectPr: LANDSCAPE });
  return inspectDocx({ docx_base64: docx });
}

describe("docx inspect of documents without comments / revisions", () => {
  // 用例名是快照的键，不能改（run.field、leadingPageBreak 的剔除见 withoutAddedFields）。
  it("output equals the pre-review-model snapshot (new optional cell.paragraphs aside)", async () => {
    expect(withoutAddedFields(await inspectOld())).toMatchSnapshot();
  });

  it("marks only the PAGE field result run with run.field (the stored text stays)", async () => {
    const page = (await inspectOld()).blocks.find((block) => block.text?.startsWith("Page "));
    const marked = page.runs.filter((run) => run.field);
    expect(marked.map((run) => [run.text, run.field])).toEqual([["3", { kind: "page" }]]);
  });

  it("marks only the paragraph that opens with a page break with style.leadingPageBreak", async () => {
    const marked = (await inspectOld()).blocks.filter((block) => block.style?.leadingPageBreak);
    expect(marked.map((block) => [block.text.includes("landscape section"), block.style.leadingPageBreak])).toEqual([
      [true, true],
    ]);
  });

  it("carries no comment / revision fields at all", async () => {
    expect([...reviewKeysIn(await inspectOld())]).toEqual([]);
  });
});
