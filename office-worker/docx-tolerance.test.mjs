import { describe, expect, it } from "vitest";

import { inspectDocx } from "./docx.mjs";
import { borderSizeEighthPt, normalizeHex } from "./docx-xml.mjs";
import { buildDocx } from "./test-fixtures.mjs";

const para = (text, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}<w:r><w:t>${text}</w:t></w:r></w:p>`;
// 没有 basedOn 的那个当默认段落样式（w:default="1"，OOXML 只认这个属性，不认 styleId 叫 Normal）。
const style = (id, pPr, basedOn = "") =>
  `<w:style w:type="paragraph"${basedOn ? "" : ' w:default="1"'} w:styleId="${id}">${basedOn ? `<w:basedOn w:val="${basedOn}"/>` : ""}<w:pPr>${pPr}</w:pPr></w:style>`;

async function inspect(body, styles = "") {
  return inspectDocx({ docx_base64: await buildDocx(body, styles) });
}

describe("颜色值容错（normalizeHex）", () => {
  it("6 位照旧、带 # 去掉、大写", () => {
    expect(normalizeHex("ff00ff")).toBe("FF00FF");
    expect(normalizeHex("#ff00ff")).toBe("FF00FF");
  });

  it("不足 6 位按数值左补 0（WPS 口径：#f00ff 画蓝、#fffff 画青）", () => {
    expect(normalizeHex("#f00ff")).toBe("0F00FF");
    expect(normalizeHex("#fffff")).toBe("0FFFFF");
    expect(normalizeHex("0")).toBe("000000");
  });

  it("auto、空、超长、非十六进制仍然不是颜色", () => {
    for (const value of ["auto", "", "#", "1234567", "zz00ff", null, undefined]) {
      expect(normalizeHex(value)).toBe("");
    }
  });
});

describe("边框粗细容错（borderSizeEighthPt）", () => {
  it("写了 0 或不足 2 时按最细的 2；没写或不是数字时用回退值", () => {
    expect(borderSizeEighthPt('<w:top w:val="single" w:sz="0"/>', null)).toBe(2);
    expect(borderSizeEighthPt('<w:top w:val="single" w:sz="1"/>', null)).toBe(2);
    expect(borderSizeEighthPt('<w:top w:val="single" w:sz="12"/>', null)).toBe(12);
    expect(borderSizeEighthPt('<w:top w:val="single"/>', null)).toBeNull();
    expect(borderSizeEighthPt('<w:top w:val="single" w:sz="x"/>', 4)).toBe(4);
  });

  it("单元格边框 sz=0 照画（不再被当成没有边框）", async () => {
    const tc =
      '<w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="0" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr>' +
      `${para("甲")}</w:tc>`;
    const doc = await inspect(`<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr>${tc}</w:tr></w:tbl>`);
    const cell = doc.blocks[0].rows[0].cells[0];
    expect(cell.style.borderTop).toMatchObject({ sizeEighthPt: 2, style: "single" });
  });
});

describe("段落底纹（pPr/shd）", () => {
  it("直接格式与样式链都读出 shadingColor，不规范的颜色也认", async () => {
    const styles = style("Normal", '<w:shd w:fill="#f00ff"/>') + style("Title", '<w:shd w:fill="ff00ff"/>', "Normal");
    const doc = await inspect(
      para("正文") + para("标题", '<w:pStyle w:val="Title"/>') + para("直接", '<w:shd w:val="clear" w:fill="00FF00"/>'),
      styles,
    );
    expect(doc.blocks.map((block) => block.style.shadingColor)).toEqual(["0F00FF", "FF00FF", "00FF00"]);
  });

  it("没写底纹不带字段；fill=auto 或 val=nil 取消继承来的底纹", async () => {
    const styles = style("Normal", '<w:shd w:fill="FFFF00"/>');
    const doc = await inspect(
      para("继承") + para("自动", '<w:shd w:val="clear" w:fill="auto"/>') + para("取消", '<w:shd w:val="nil"/>'),
      styles,
    );
    expect(doc.blocks[0].style.shadingColor).toBe("FFFF00");
    expect(doc.blocks[1].style.shadingColor ?? null).toBeNull();
    expect(doc.blocks[2].style.shadingColor ?? null).toBeNull();
    const plain = await inspect(para("无"));
    expect("shadingColor" in plain.blocks[0].style).toBe(false);
  });

  it("段落标记 rPr 里的 w:shd 不算段落底纹", async () => {
    const doc = await inspect(para("字", '<w:rPr><w:shd w:val="clear" w:fill="FF0000"/></w:rPr>'));
    expect(doc.blocks[0].style.shadingColor ?? null).toBeNull();
  });
});
