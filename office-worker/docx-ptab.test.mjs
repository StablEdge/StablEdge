import { describe, expect, it } from "vitest";

import { inspectDocx } from "./docx.mjs";
import { buildDocx } from "./test-fixtures.mjs";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const ptab = (alignment, relativeTo = "margin", leader = "none") =>
  `<w:r><w:ptab w:relativeTo="${relativeTo}" w:alignment="${alignment}" w:leader="${leader}"/></w:r>`;
const text = (value) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const p = (inner, pPr = "") => `<w:p><w:pPr>${pPr}</w:pPr>${inner}</w:p>`;
/** 版心宽 12240 − 1080 − 1080 = 10080 twips。 */
const SECT =
  '<w:sectPr><w:headerReference w:type="default" r:id="rIdH"/><w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="720" w:footer="720"/></w:sectPr>';

async function inspect(body, headerBody) {
  const parts = {
    "word/_rels/document.xml.rels": `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdH" Type="${REL}/header" Target="header1.xml"/></Relationships>`,
    "word/header1.xml": `<?xml version="1.0"?><w:hdr ${NS}>${headerBody}</w:hdr>`,
  };
  return inspectDocx({ docx_base64: await buildDocx(body, "", parts, { bodySectPr: SECT }) });
}

describe("绝对位置制表符 ptab（WPS 实测 t_tdf166436）", () => {
  it("页眉里按版心换算成居中 / 右对齐停靠点，文本里是普通 \\t", async () => {
    const result = await inspect(p(text("正文")), p(text("Index") + ptab("center") + ptab("right") + text("2025")));
    const block = result.headerFooter.parts[0].blocks[0];
    expect(block.text).toBe("Index\t\t2025");
    expect(block.style.tabs).toEqual([
      { kind: "center", posTwips: 5040, leader: null },
      { kind: "right", posTwips: 10080, leader: null },
    ]);
  });

  it("相对缩进时停在缩进之间；前导符照写；段里有普通制表符时并进原有制表位", async () => {
    const indent = '<w:ind w:left="1000" w:right="2000"/>';
    const tabs = '<w:tabs><w:tab w:val="left" w:pos="3000"/></w:tabs>';
    const body =
      p(text("A") + ptab("right", "indent", "dot") + text("B"), indent) +
      p(text("A") + "<w:r><w:tab/></w:r>" + text("B") + ptab("center") + text("C"), tabs) +
      p(text("没有 ptab"), tabs);
    const [indented, mixed, plain] = (await inspect(body, p(text("页眉")))).blocks.map((b) => b.style.tabs);
    expect(indented).toEqual([{ kind: "right", posTwips: 8080, leader: "dot" }]);
    expect(mixed).toEqual([
      { kind: "left", posTwips: 3000, leader: null },
      { kind: "center", posTwips: 5040, leader: null },
    ]);
    expect(plain).toEqual([{ kind: "left", posTwips: 3000, leader: null }]);
  });
});
