import { describe, expect, it } from "vitest";

import { inspectDocx } from "./docx.mjs";
import { parseLayoutSettings } from "./docx-layout-props.mjs";
import { buildDocx } from "./test-fixtures.mjs";

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const TABLE_NORMAL = (left) =>
  '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr>' +
  `<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="${left}" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="${left}" w:type="dxa"/></w:tblCellMar>` +
  '</w:tblPr></w:style><w:style w:type="table" w:styleId="Grid"><w:basedOn w:val="TableNormal"/></w:style>';

function table(tblPr, rows) {
  return `<w:tbl><w:tblPr>${tblPr}</w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>`;
}

function row(trPr = "", tcPr = "") {
  return `<w:tr>${trPr ? `<w:trPr>${trPr}</w:trPr>` : ""}<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${tcPr}</w:tcPr><w:p><w:r><w:t>字</w:t></w:r></w:p></w:tc></w:tr>`;
}

async function tablesOf(body, styles = "") {
  const result = await inspectDocx({ docx_base64: await buildDocx(body, styles) });
  return result.blocks.filter((b) => b.kind === "table");
}

const marginsOf = (t) => {
  const s = t.rows[0].cells[0].style;
  return [s.paddingLeftTwips, s.paddingRightTwips];
};

describe("单元格缺省边距（y1–y4 WPS 实测）", () => {
  it("没写 tblStyle / 样式不存在：左右 108，不读默认表格样式的值", async () => {
    for (const left of [0, 300]) {
      const [plain, missing, styled] = await tablesOf(
        table("", row()) + table('<w:tblStyle w:val="Nope"/>', row()) + table('<w:tblStyle w:val="Grid"/>', row()),
        TABLE_NORMAL(left),
      );
      expect(marginsOf(plain)).toEqual([108, 108]);
      expect(marginsOf(missing)).toEqual([108, 108]);
      expect(marginsOf(styled)).toEqual([left, left]);
    }
  });

  it("直接 tblCellMar / tcMar 覆盖缺省值；样式表里没有表格样式时不补", async () => {
    const [direct, cell] = await tablesOf(
      table('<w:tblCellMar><w:left w:w="0" w:type="dxa"/></w:tblCellMar>', row()) +
        table("", row("", '<w:tcMar><w:right w:w="400" w:type="dxa"/></w:tcMar>')),
      TABLE_NORMAL(108),
    );
    expect(marginsOf(direct)).toEqual([0, 108]);
    expect(marginsOf(cell)).toEqual([108, 400]);
    const [bare] = await tablesOf(table("", row()));
    expect(marginsOf(bare)).toEqual([null, null]);
  });
});

describe("表格版式字段", () => {
  it("tblLayout、行高规则、标题行、不跨页、纵向合并、垂直对齐只在写了时输出", async () => {
    const [fixed, plain] = await tablesOf(
      table(
        '<w:tblLayout w:type="fixed"/>',
        row('<w:tblHeader/><w:trHeight w:val="600" w:hRule="exact"/>', '<w:vMerge w:val="restart"/><w:vAlign w:val="center"/>') +
          row('<w:cantSplit/><w:trHeight w:val="300" w:hRule="auto"/>', "<w:vMerge/>") +
          row('<w:trHeight w:val="300"/><w:cantSplit w:val="0"/>'),
      ) + table("", row()),
    );
    expect(fixed.layout).toBe("fixed");
    expect(fixed.rows[0]).toMatchObject({ heightTwips: 600, heightRule: "exact", header: true });
    expect(fixed.rows[0].cells[0]).toMatchObject({ vMerge: "restart", style: { verticalAlign: "center" } });
    expect(fixed.rows[1]).toMatchObject({ heightRule: "auto", cantSplit: true });
    expect(fixed.rows[1].cells[0].vMerge).toBe("continue");
    const last = fixed.rows[2];
    for (const key of ["heightRule", "header", "cantSplit"]) expect(key in last).toBe(false);
    expect("vMerge" in last.cells[0]).toBe(false);
    expect("verticalAlign" in last.cells[0].style).toBe(false);
    expect("layout" in plain).toBe(false);
  });
});

describe("adjustLineHeightInTable", () => {
  it("写了为 true、val=0 为 false、没写不输出", () => {
    const parse = (body) => parseLayoutSettings(`<w:settings ${W_NS}>${body}</w:settings>`);
    expect(parse("<w:compat><w:adjustLineHeightInTable/></w:compat>")).toEqual({ adjustLineHeightInTable: true });
    expect(parse('<w:compat><w:adjustLineHeightInTable w:val="0"/></w:compat>')).toEqual({
      adjustLineHeightInTable: false,
    });
    expect(parse('<w:zoom w:percent="100"/>')).toBeNull();
  });
});
