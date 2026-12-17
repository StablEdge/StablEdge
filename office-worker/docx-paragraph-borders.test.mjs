import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { inspectDocx } from "./docx.mjs";

const NS = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`;
const SECT = `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr>`;

/** 一条边：side 是 top / left / bottom / right / between；attrs 是 w:val 之外的属性。 */
const side = (name, val = "single", attrs = `w:sz="4" w:space="1" w:color="auto"`) => `<w:${name} w:val="${val}" ${attrs}/>`;
const pBdr = (...sides) => `<w:pBdr>${sides.join("")}</w:pBdr>`;
const BOX = [side("top"), side("left"), side("bottom"), side("right")];
const BETWEEN = side("between", "single", `w:sz="12" w:space="3" w:color="auto"`);
const STYLES =
  `<?xml version="1.0"?><w:styles ${NS}>` +
  `<w:style w:type="paragraph" w:styleId="Boxed"><w:name w:val="Boxed"/><w:pPr>${pBdr(side("top"), side("bottom"))}</w:pPr></w:style>` +
  `</w:styles>`;

async function inspectBlocks(body) {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  zip.file("word/styles.xml", STYLES);
  zip.file("word/document.xml", `<?xml version="1.0"?><w:document ${NS}><w:body>${body}${SECT}</w:body></w:document>`);
  const buffer = await zip.generateAsync({ type: "nodebuffer" });
  return (await inspectDocx({ docx_base64: buffer.toString("base64") })).blocks;
}

/** 正文各块的 style.borders（表格、没有边框的段落是 undefined）。 */
const inspect = async (body) => (await inspectBlocks(body)).map((block) => block.style?.borders);

/** 一段：ppr 是 w:pPr 里的 XML；text 为空就是空段。 */
const para = (ppr = "", text = "字") => `<w:p><w:pPr>${ppr}</w:pPr>${text ? `<w:r><w:t>${text}</w:t></w:r>` : ""}</w:p>`;
const edge = (sizeEighthPt, spacePt, widthPt, style = "single") => ({ style, color: null, sizeEighthPt, spacePt, widthPt });
const THIN = edge(4, 1, 0.5);

describe("段落边框结算（WPS 实测 y43）", () => {
  it("没有边框的段落不带 borders；单独一段照写的边输出，线高按线型由 sz 换算", async () => {
    const borders = await inspect(
      para() +
        para(pBdr(side("top", "single", `w:sz="12" w:space="6" w:color="FF0000"`), side("bottom"))) +
        para() +
        para(pBdr(side("bottom", "double", `w:sz="12" w:space="1"`))) +
        para() +
        para(pBdr(side("bottom", "wave", `w:sz="4" w:space="0"`))) +
        para() +
        para(pBdr(side("bottom", "single", ""))),
    );
    expect(borders[0]).toBeUndefined();
    expect(borders[1]).toEqual({ top: { ...edge(12, 6, 1.5), color: "FF0000" }, bottom: THIN });
    expect(borders[3]).toEqual({ bottom: edge(12, 1, 4.5, "double") });
    expect(borders[5]).toEqual({ bottom: edge(4, 0, 2.75, "wave") });
    // 没写 sz 的单线按 sz = 2。
    expect(borders[7]).toEqual({ bottom: edge(2, 0, 0.25) });
  });

  it("立体线的线高分两段：sz < 24 是 w + 1.5，sz ≥ 24 是 w + 3（y43_pbdr_e）", async () => {
    const bottom = (val, sz) => para(pBdr(side("bottom", val, `w:sz="${sz}" w:space="1"`)));
    const cases = [
      ["threeDEmboss", 4, 2],
      ["threeDEmboss", 22, 4.25],
      ["threeDEmboss", 24, 6],
      ["threeDEngrave", 12, 3],
      ["threeDEngrave", 48, 9],
    ];
    const borders = await inspect(cases.map(([val, sz]) => bottom(val, sz) + para()).join(""));
    cases.forEach(([val, sz, widthPt], k) => {
      expect(borders[k * 2]).toEqual({ bottom: edge(sz, 1, widthPt, val) });
    });
  });

  it("四条边都相同的相邻段并成一组：上边框只在组首、下边框只在组尾，组内的段带 pageTop；空段照样并入", async () => {
    const borders = await inspect(para(pBdr(...BOX)) + para(pBdr(...BOX), "") + para(pBdr(...BOX)) + para());
    expect(borders).toEqual([
      { top: THIN, left: THIN, right: THIN },
      { left: THIN, right: THIN, pageTop: THIN },
      { left: THIN, right: THIN, pageTop: THIN, bottom: THIN },
      undefined,
    ]);
  });

  it("between：写了的段在下方画 between 线（space 用组上边框的），后一段也写了时上方再留一个 space", async () => {
    const withBetween = para(pBdr(...BOX, BETWEEN));
    const borders = await inspect(withBetween + withBetween + para(pBdr(...BOX)));
    const line = edge(12, 1, 1.5);
    expect(borders).toEqual([
      { top: THIN, left: THIN, right: THIN, bottom: line },
      { left: THIN, right: THIN, pageTop: THIN, padTopPt: 1, bottom: line },
      { left: THIN, right: THIN, pageTop: THIN, bottom: THIN },
    ]);
  });

  it("边不同、边框盒左缘或右缩进不同就不并；左缘 = left − hanging，首行缩进不影响", async () => {
    const box = pBdr(...BOX);
    const whole = { top: THIN, left: THIN, right: THIN, bottom: THIN };
    const split = await inspect(
      para(box) +
        para(box + `<w:ind w:left="420"/>`) +
        para(pBdr(side("top"), side("left"), side("bottom"), side("right", "single", `w:sz="12" w:space="1"`))) +
        para(box + `<w:ind w:right="420"/>`),
    );
    expect(split).toEqual([whole, whole, { ...whole, right: edge(12, 1, 1.5) }, whole]);
    const merged = await inspect(
      para(box + `<w:ind w:left="420" w:firstLine="420"/>`) + para(box + `<w:ind w:left="840" w:hanging="420"/>`),
    );
    expect(merged).toEqual([
      { top: THIN, left: THIN, right: THIN },
      { left: THIN, right: THIN, pageTop: THIN, bottom: THIN },
    ]);
  });

  it("样式里的边框会继承，段落把某条边写成 nil / none 就取消那一条", async () => {
    const borders = await inspect(
      para(`<w:pStyle w:val="Boxed"/>`) +
        para() +
        para(`<w:pStyle w:val="Boxed"/>` + pBdr(side("bottom", "nil", ""))) +
        para() +
        para(`<w:pStyle w:val="Boxed"/>` + pBdr(side("top", "none", `w:sz="0" w:space="0"`), side("bottom", "nil", ""))),
    );
    expect(borders).toEqual([{ top: THIN, bottom: THIN }, undefined, { top: THIN }, undefined, undefined]);
  });

  it("nil / none 但带 space 的下边：组尾多占 2s，组有真的上边框时 s；后面紧跟带边框的段时不占（y43_pbdr_c / _d）", async () => {
    const voidBottom = (val, attrs) => side("bottom", val, attrs);
    const NIL_4_4 = voidBottom("nil", `w:sz="4" w:space="4"`);
    const NONE_0_8 = voidBottom("none", `w:sz="0" w:space="8"`);
    const borders = await inspect(
      para(pBdr(NONE_0_8)) +
        para() +
        para(pBdr(NIL_4_4)) +
        para(pBdr(NIL_4_4)) +
        para() +
        para(pBdr(side("top", "single", `w:sz="4" w:space="4"`), NIL_4_4)) +
        para() +
        para(pBdr(NIL_4_4)) +
        para(pBdr(side("bottom", "single", `w:sz="4" w:space="4"`))) +
        para(pBdr(side("top", "none", `w:sz="0" w:space="8"`))) +
        para(pBdr(voidBottom("nil", `w:sz="4" w:space="0"`))),
    );
    const pad = (sizeEighthPt, spacePt, style = "nil") => ({ bottom: edge(sizeEighthPt, spacePt, 0, style) });
    expect(borders).toEqual([
      pad(0, 16, "none"),
      undefined,
      undefined,
      pad(4, 8),
      undefined,
      { top: edge(4, 4, 0.5), ...pad(4, 4) },
      undefined,
      undefined,
      { bottom: edge(4, 4, 0.5) },
      undefined,
      undefined,
    ]);
  });

  it("单元格里的段落各自成组，不和正文的段落并", async () => {
    const box = para(pBdr(...BOX));
    const table =
      `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>` +
      `<w:tr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${box}${box}</w:tc></w:tr></w:tbl>`;
    const blocks = await inspectBlocks(box + table + box);
    const whole = { top: THIN, left: THIN, right: THIN, bottom: THIN };
    expect(blocks[0].style.borders).toEqual(whole);
    expect(blocks[2].style.borders).toEqual(whole);
    expect(blocks[1].rows[0].cells[0].paragraphs.map((p) => p.style.borders)).toEqual([
      { top: THIN, left: THIN, right: THIN },
      { left: THIN, right: THIN, pageTop: THIN, bottom: THIN },
    ]);
  });
});
