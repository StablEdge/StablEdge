// 带格式修订（w:rPrChange / w:pPrChange）的段落：改写文字后 XML 仍须合法、修订原样保留；
// inspect 只取当前格式，不把修订前的旧格式当成当前格式。
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { applyDocxChangeSet, inspectDocx } from "./docx.mjs";
import { DOCUMENT_PART, buildDocx, nth, readPart } from "./test-fixtures.mjs";

const REV = 'w:author="A" w:date="2026-01-01T00:00:00Z"';
const RPR_CHANGE = `<w:rPrChange w:id="1" ${REV}><w:rPr><w:i/></w:rPr></w:rPrChange>`;
/** 当前加粗，修订前是斜体。 */
const BOLD_WAS_ITALIC = `<w:rPr><w:b/>${RPR_CHANGE}</w:rPr>`;
const REVISED = `<w:p><w:r>${BOLD_WAS_ITALIC}<w:t>abc</w:t></w:r></w:p>`;
const MARK_RPR = `<w:rPr><w:sz w:val="40"/><w:rPrChange w:id="2" ${REV}><w:rPr><w:i/><w:sz w:val="20"/></w:rPr></w:rPrChange></w:rPr>`;
const PPR_CHANGE = `<w:pPrChange w:id="3" ${REV}><w:pPr><w:jc w:val="center"/></w:pPr></w:pPrChange>`;
const EMPTY_REVISED_MARK = `<w:p><w:pPr>${MARK_RPR}${PPR_CHANGE}</w:pPr></w:p>`;
const SIMPLE_FIELD = '<w:fldSimple w:instr=" DATE "><w:r><w:t>2026</w:t></w:r></w:fldSimple>';
const OLD_RUN = `<w:rPrChange w:id="4" ${REV}><w:rPr><w:b/><w:i/><w:color w:val="FF0000"/></w:rPr></w:rPrChange>`;
const OLD_PARA = `<w:pPrChange w:id="5" ${REV}><w:pPr><w:jc w:val="center"/><w:spacing w:line="480" w:lineRule="auto"/></w:pPr></w:pPrChange>`;
/** 当前只有字号 15pt；修订前是加粗、斜体、红字。 */
const SIZED_RPR = `<w:rPr><w:sz w:val="30"/>${OLD_RUN}</w:rPr>`;
/** 当前没有段落格式；修订前是居中、两倍行距。 */
const PLAIN_PPR = `<w:pPr>${OLD_PARA}</w:pPr>`;
const PLAIN_PARA = "<w:p><w:r><w:t>x</w:t></w:r></w:p>";
const CURRENT_CELL_STYLE = { bold: false, color: null, sizeHalfPt: 30, align: null, lineTwips: null, lineRule: null };

const parser = new new JSDOM("").window.DOMParser();

function expectWellFormed(xml) {
  const doc = parser.parseFromString(xml, "application/xml");
  expect(doc.getElementsByTagName("parsererror").length, xml).toBe(0);
}

async function apply(body, text) {
  const docx_base64 = await buildDocx(body);
  const ops = [{ kind: "docx_replace_paragraph_text", paragraph_id: "p0", text }];
  const result = await applyDocxChangeSet({ docx_base64, change_set: { doc_kind: "docx", ops } });
  const xml = await readPart(result.docx_base64, DOCUMENT_PART);
  expectWellFormed(xml);
  return xml;
}

async function inspect(body, stylesBody = "") {
  return inspectDocx({ docx_base64: await buildDocx(body, stylesBody) });
}

function table(cellXml, tblPr = "") {
  return `<w:tbl><w:tblPr>${tblPr}</w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>${cellXml}</w:tc></w:tr></w:tbl>`;
}

async function inspectCellStyle(cellXml, tblPr = "", stylesBody = "") {
  const model = await inspect(table(cellXml, tblPr), stylesBody);
  return model.blocks[0].rows[0].cells[0].style;
}

describe("docx replace_paragraph_text with run format revisions", () => {
  it("editing a run carrying w:rPrChange keeps valid XML and the revision intact", async () => {
    const xml = await apply(REVISED, "abX");
    expect(nth(xml, "w:p")).toBe(`<w:p><w:r>${BOLD_WAS_ITALIC}<w:t xml:space="preserve">abX</w:t></w:r></w:p>`);
  });

  it.each([
    ["append", "abc!", "abc!"],
    ["prepend", "!abc", "!abc"],
  ])("insertAtBoundary (%s) into a run carrying w:rPrChange keeps valid XML", async (_, text, runText) => {
    const xml = await apply(REVISED, text);
    expect(nth(xml, "w:p")).toBe(`<w:p><w:r>${BOLD_WAS_ITALIC}<w:t xml:space="preserve">${runText}</w:t></w:r></w:p>`);
  });

  it("mergeLocal borrowing the format of a run carrying w:rPrChange keeps valid XML", async () => {
    const xml = await apply(`<w:p>${SIMPLE_FIELD}<w:r>${BOLD_WAS_ITALIC}<w:t>x</w:t></w:r></w:p>`, "tomorrow");
    expect(xml).toContain(`<w:r>${BOLD_WAS_ITALIC}<w:t xml:space="preserve">tomorrow</w:t></w:r>`);
  });

  it("empty paragraph whose mark rPr carries w:rPrChange: new run takes the current mark format only", async () => {
    const xml = await apply(EMPTY_REVISED_MARK, "Title");
    expect(nth(xml, "w:p")).toBe(
      `<w:p><w:pPr>${MARK_RPR}${PPR_CHANGE}</w:pPr><w:r><w:rPr><w:sz w:val="40"/></w:rPr><w:t xml:space="preserve">Title</w:t></w:r></w:p>`,
    );
  });
});

describe("docx inspect ignores pre-revision formatting", () => {
  it("run style comes from the current rPr, not the one inside w:rPrChange", async () => {
    const model = await inspect(REVISED);
    const run = model.blocks[0].runs[0];
    expect(run.text).toBe("abc");
    expect(run.style.bold).toBe(true);
    expect(run.style.italic).toBe(false);
  });

  it("paragraph style and mark run style ignore w:pPrChange / w:rPrChange", async () => {
    const model = await inspect(EMPTY_REVISED_MARK);
    const block = model.blocks[0];
    expect(block.style.align).toBe("left");
    expect(block.runs[0].style.italic).toBe(false);
    expect(block.runs[0].style.sizeHalfPt).toBe(40);
  });
});

describe("docx inspect ignores pre-revision formatting in table cells", () => {
  it("cell run style ignores w:rPrChange", async () => {
    const style = await inspectCellStyle(`<w:p><w:r>${SIZED_RPR}<w:t>x</w:t></w:r></w:p>`);
    expect(style).toMatchObject({ bold: false, color: null, sizeHalfPt: 30 });
  });

  it("cell paragraph align and line spacing ignore w:pPrChange", async () => {
    const style = await inspectCellStyle(`<w:p>${PLAIN_PPR}<w:r><w:t>x</w:t></w:r></w:p>`);
    expect(style).toMatchObject({ align: null, lineTwips: null, lineRule: null });
  });
});

describe("docx inspect ignores pre-revision formatting in styles.xml", () => {
  it("docDefaults rPr / pPr ignore w:rPrChange / w:pPrChange", async () => {
    const defaults = `<w:docDefaults><w:rPrDefault>${SIZED_RPR}</w:rPrDefault><w:pPrDefault>${PLAIN_PPR}</w:pPrDefault></w:docDefaults>`;
    const model = await inspect(PLAIN_PARA, defaults);
    const block = model.blocks[0];
    expect(block.runs[0].style).toMatchObject({ bold: false, italic: false, color: "", sizeHalfPt: 30 });
    expect(block.style).toMatchObject({ align: "left", lineTwips: null, lineRule: null });
    expect(model.page.defaultLineTwips).toBeNull();
  });

  it("paragraph style definition ignores w:rPrChange / w:pPrChange", async () => {
    const style = `<w:style w:type="paragraph" w:styleId="Body">${PLAIN_PPR}${SIZED_RPR}</w:style>`;
    const body = '<w:p><w:pPr><w:pStyle w:val="Body"/></w:pPr><w:r><w:t>x</w:t></w:r></w:p>';
    const block = (await inspect(body, style)).blocks[0];
    expect(block.runs[0].style).toMatchObject({ bold: false, italic: false, color: "", sizeHalfPt: 30 });
    expect(block.style).toMatchObject({ align: "left", lineTwips: null, lineRule: null });
  });

  it("table style base rPr / pPr ignore w:rPrChange / w:pPrChange", async () => {
    const style = `<w:style w:type="table" w:styleId="Grid">${PLAIN_PPR}${SIZED_RPR}</w:style>`;
    const cellStyle = await inspectCellStyle(PLAIN_PARA, '<w:tblStyle w:val="Grid"/>', style);
    expect(cellStyle).toMatchObject(CURRENT_CELL_STYLE);
  });

  it("table style conditional (w:tblStylePr) rPr / pPr ignore w:rPrChange / w:pPrChange", async () => {
    const style = `<w:style w:type="table" w:styleId="Header"><w:rPr><w:sz w:val="30"/></w:rPr><w:tblStylePr w:type="firstRow">${PLAIN_PPR}${SIZED_RPR}</w:tblStylePr></w:style>`;
    const tblPr = '<w:tblStyle w:val="Header"/><w:tblLook w:firstRow="1"/>';
    const cellStyle = await inspectCellStyle(PLAIN_PARA, tblPr, style);
    expect(cellStyle).toMatchObject(CURRENT_CELL_STYLE);
  });
});
