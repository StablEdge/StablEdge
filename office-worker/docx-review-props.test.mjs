// 表格 / 节属性的格式修订（w:tcPrChange / w:tblPrChange / w:trPrChange / w:sectPrChange）：
// 里面套着同名的旧属性元素，非贪婪匹配会截在内层闭合处，把修订前的旧格式当成当前格式。
import { describe, expect, it } from "vitest";
import { inspectDocx } from "./docx.mjs";
import { buildDocx } from "./test-fixtures.mjs";

const REV = 'w:author="A" w:date="2026-01-01T00:00:00Z"';
const OLD_BORDER = '<w:top w:val="single" w:sz="12" w:color="FF0000"/>';

function table({ tblPr = "", trPr = "", tcPr = "" }) {
  return [
    `<w:tbl><w:tblPr>${tblPr}</w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>`,
    `<w:tr><w:trPr>${trPr}</w:trPr><w:tc><w:tcPr>${tcPr}</w:tcPr><w:p><w:r><w:t>x</w:t></w:r></w:p></w:tc>`,
    "<w:tc><w:p><w:r><w:t>y</w:t></w:r></w:p></w:tc></w:tr></w:tbl>",
  ].join("");
}

async function inspect(body, options = {}) {
  return inspectDocx({ docx_base64: await buildDocx(body, "", {}, options) });
}

const OLD_SECT = `<w:sectPrChange w:id="13" ${REV}><w:sectPr><w:pgSz w:w="16838" w:h="11906"/><w:pgMar w:top="2880" w:right="2880" w:bottom="2880" w:left="2880"/><w:docGrid w:type="lines" w:linePitch="400"/></w:sectPr></w:sectPrChange>`;
/** 当前只写了纸张大小（A4 竖向），修订前是横向、宽页边距、行网格。 */
const SECT_WITH_CHANGE = `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>${OLD_SECT}</w:sectPr>`;
const DEFAULT_MARGIN = { topTwips: 1440, rightTwips: 1440, bottomTwips: 1440, leftTwips: 1440 };

describe("docx inspect ignores pre-revision table / section properties", () => {
  it("w:tcPrChange: cell shading, borders and gridSpan come from the current tcPr only", async () => {
    const old = `<w:tcPrChange w:id="10" ${REV}><w:tcPr><w:tcW w:w="4000" w:type="dxa"/><w:gridSpan w:val="2"/><w:tcBorders>${OLD_BORDER}</w:tcBorders><w:shd w:val="clear" w:fill="FF0000"/></w:tcPr></w:tcPrChange>`;
    const model = await inspect(table({ tcPr: `<w:tcW w:w="2000" w:type="dxa"/>${old}` }));
    const cell = model.blocks[0].rows[0].cells[0];
    expect(cell.gridSpan).toBe(1);
    expect(cell.style).toMatchObject({ shadingColor: null, borderTop: null, widthTwips: 2000 });
  });

  it("w:tblPrChange: table alignment and borders come from the current tblPr only", async () => {
    const old = `<w:tblPrChange w:id="11" ${REV}><w:tblPr><w:jc w:val="center"/><w:tblBorders>${OLD_BORDER}</w:tblBorders></w:tblPr></w:tblPrChange>`;
    const model = await inspect(table({ tblPr: `<w:tblW w:w="0" w:type="auto"/>${old}` }));
    const block = model.blocks[0];
    expect(block.align).toBeNull();
    expect(block.rows[0].cells[0].style.borderTop).toBeNull();
  });

  it("w:trPrChange: row height comes from the current trPr only", async () => {
    const old = `<w:trPrChange w:id="12" ${REV}><w:trPr><w:trHeight w:val="900"/></w:trPr></w:trPrChange>`;
    const model = await inspect(table({ trPr: `<w:cantSplit/>${old}` }));
    expect(model.blocks[0].rows[0].heightTwips).toBeNull();
  });

  it("w:sectPrChange in the body sectPr: page margins / grid come from the current sectPr only", async () => {
    const model = await inspect("<w:p><w:r><w:t>x</w:t></w:r></w:p>", { bodySectPr: SECT_WITH_CHANGE });
    expect(model.page).toMatchObject({ widthTwips: 11906, heightTwips: 16838, margin: DEFAULT_MARGIN });
    expect(model.page.docGridLinePitchTwips).toBeNull();
    expect(model.sections.at(-1).page).toMatchObject({ widthTwips: 11906, margin: DEFAULT_MARGIN });
  });

  it("w:sectPrChange in a paragraph-embedded sectPr: that section's page ignores the old properties", async () => {
    const body = `<w:p><w:r><w:t>a</w:t></w:r></w:p><w:p><w:pPr>${SECT_WITH_CHANGE}</w:pPr></w:p><w:p><w:r><w:t>b</w:t></w:r></w:p>`;
    const model = await inspect(body);
    expect(model.sections).toHaveLength(2);
    expect(model.sections[0].page).toMatchObject({ widthTwips: 11906, margin: DEFAULT_MARGIN, docGridLinePitchTwips: null });
    expect(model.sections[0].blockCount).toBe(1);
  });
});
