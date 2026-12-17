import { describe, expect, it } from "vitest";

import { parseTableFloat } from "./docx-table-float.mjs";

describe("parseTableFloat", () => {
  it("没有 tblpPr 时不是浮动表格", () => {
    expect(parseTableFloat('<w:tblW w:w="0" w:type="auto"/>')).toBeNull();
    expect(parseTableFloat("")).toBeNull();
  });

  it("照文件原值输出定位属性（x1–x13 的写法）", () => {
    const tblPr =
      '<w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="page" w:horzAnchor="margin" w:tblpY="6091"/>' +
      '<w:tblOverlap w:val="never"/>';
    expect(parseTableFloat(tblPr)).toEqual({
      yTwips: 6091,
      leftFromTextTwips: 180,
      rightFromTextTwips: 180,
      hAnchor: "margin",
      vAnchor: "page",
      overlap: "never",
    });
  });

  it("负偏移与对齐写法（t_floattable_negative_height）", () => {
    const tblPr = '<w:tblpPr w:vertAnchor="text" w:tblpXSpec="center" w:tblpY="-9.4"/>';
    expect(parseTableFloat(tblPr)).toEqual({ yTwips: -9, vAnchor: "text", xAlign: "center" });
  });

  it("只写了 vertAnchor 也算浮动表格（t_floattable_del_empty）", () => {
    expect(parseTableFloat('<w:tblpPr w:vertAnchor="text"/>')).toEqual({ vAnchor: "text" });
  });

  it("不是数字的长度不输出", () => {
    expect(parseTableFloat('<w:tblpPr w:tblpX="abc" w:tblpY="100"/>')).toEqual({ yTwips: 100 });
  });
});
