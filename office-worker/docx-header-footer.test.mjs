import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { inspectDocx } from "./docx.mjs";

const NS =
  `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ` +
  `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const para = (text, ppr = "") => `<w:p><w:pPr>${ppr}</w:pPr>${text ? `<w:r><w:t>${text}</w:t></w:r>` : ""}</w:p>`;
const part = (tag, body) => `<?xml version="1.0"?><w:${tag} ${NS}>${body}</w:${tag}>`;
const ref = (kind, type, id) => `<w:${kind}Reference w:type="${type}" r:id="${id}"/>`;
const sectPr = (inner = "", margin = `w:top="1000" w:bottom="1000"`) =>
  `<w:sectPr>${inner}<w:pgSz w:w="11906" w:h="16838"/>` +
  `<w:pgMar ${margin} w:right="1800" w:left="1800" w:header="851" w:footer="992"/></w:sectPr>`;

const fldChar = (type) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
/** 复杂域：begin / 代码 / separate / 结果 / end 各占一个 run。 */
const field = (code, result) =>
  `${fldChar("begin")}<w:r><w:instrText>${code}</w:instrText></w:r>${fldChar("separate")}` +
  `<w:r><w:t>${result}</w:t></w:r>${fldChar("end")}`;
const framePr = (attrs) => `<w:framePr ${attrs}/>`;
const CENTER_FRAME = `w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="center" w:y="1"`;

/**
 * parts：{ 关系 id: [zip 内文件名, "header" | "footer", 部件 XML] }；extra：{ zip 内路径: 内容 }（部件自己的关系、图片）。
 */
async function inspect(body, parts = {}, settings = "", extra = {}) {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  const rels = Object.entries(parts)
    .map(([id, [file, kind]]) => `<Relationship Id="${id}" Type="${REL}/${kind}" Target="${file}"/>`)
    .join("");
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`,
  );
  for (const [file, , xml] of Object.values(parts)) zip.file(`word/${file}`, xml);
  for (const [path, content] of Object.entries(extra)) zip.file(path, content);
  if (settings) zip.file("word/settings.xml", `<?xml version="1.0"?><w:settings ${NS}>${settings}</w:settings>`);
  zip.file("word/document.xml", `<?xml version="1.0"?><w:document ${NS}><w:body>${body}</w:body></w:document>`);
  const buffer = await zip.generateAsync({ type: "nodebuffer" });
  return inspectDocx({ docx_base64: buffer.toString("base64") });
}

const HEADER = ["header1.xml", "header", part("hdr", para("页眉"))];
const FOOTER = ["footer1.xml", "footer", part("ftr", para("页脚"))];

describe("页眉 / 页脚部件（只为版面，WPS 实测 y47）", () => {
  it("文档没有页眉页脚时不输出任何相关字段", async () => {
    const result = await inspect(para("正文") + sectPr());
    expect(result.headerFooter).toBeUndefined();
    expect(result.sections[0].headerFooter).toBeUndefined();
  });

  it("按节输出引用到的部件序号、页眉页脚距边界；块的 id 带 hf 前缀，不与正文冲突", async () => {
    const result = await inspect(
      para("正文") + sectPr(ref("header", "default", "rIdH") + ref("footer", "default", "rIdF")),
      { rIdH: HEADER, rIdF: FOOTER },
    );
    expect(result.headerFooter.parts.map((p) => p.kind)).toEqual(["header", "footer"]);
    expect(result.headerFooter.parts.map((p) => p.blocks.map((b) => b.id))).toEqual([["hf0-p0"], ["hf1-p0"]]);
    expect(result.headerFooter.evenAndOdd).toBeUndefined();
    expect(result.sections[0].headerFooter).toEqual({
      headerTwips: 851,
      footerTwips: 992,
      header: { primary: 0 },
      footer: { primary: 1 },
    });
    expect(result.blocks.map((b) => b.id)).not.toContain("hf0-p0");
  });

  it("后一节没写引用时沿用前一节的；首页不同、起始页码、奇偶页不同照写的输出", async () => {
    const first = sectPr(ref("header", "default", "rIdH") + ref("header", "even", "rIdE") + `<w:titlePg/>`);
    const result = await inspect(
      para("第一节", first) + para("第二节") + sectPr(ref("header", "first", "rIdT") + `<w:pgNumType w:start="1"/>`),
      {
        rIdH: HEADER,
        rIdE: ["header2.xml", "header", part("hdr", para("偶数页"))],
        rIdT: ["header3.xml", "header", part("hdr", para("首页") + para("第二行"))],
      },
      `<w:evenAndOddHeaders/>`,
    );
    expect(result.headerFooter.evenAndOdd).toBe(true);
    expect(result.sections.map((s) => s.headerFooter)).toEqual([
      { headerTwips: 851, footerTwips: 992, titlePage: true, header: { primary: 0, even: 1 }, footer: {} },
      { headerTwips: 851, footerTwips: 992, pageNumberStart: 1, header: { primary: 0, even: 1, first: 2 }, footer: {} },
    ]);
    expect(result.headerFooter.parts[2].blocks).toHaveLength(2);
  });

  it("图文框段落（常见的居中页码）不占高度，不在 blocks 里（y47_hf_border_frame），另外输出到 frames", async () => {
    const framed = para("1", framePr(CENTER_FRAME));
    const result = await inspect(para("正文") + sectPr(ref("footer", "default", "rIdF")), {
      rIdF: ["footer1.xml", "footer", part("ftr", framed + para(""))],
    });
    const footer = result.headerFooter.parts[0];
    expect(footer.blocks).toHaveLength(1);
    expect(footer.blocks[0].id).toBe("hf0-p0");
    expect(footer.frames).toEqual([
      {
        before: 0,
        yTwips: 1,
        hAnchor: "margin",
        vAnchor: "text",
        xAlign: "center",
        wrap: "around",
        blocks: [expect.objectContaining({ id: "hf0-f0-p0", text: "1" })],
      },
    ]);
    expect(footer.images).toBeUndefined();
  });

  it("连着的、framePr 相同的段落是一个框；before 是框后面那个流块的序号；长度取整（hf_frame）", async () => {
    const side = framePr(
      `w:w="720" w:h="13392" w:hRule="exact" w:hSpace="187" w:wrap="around" w:vAnchor="page" ` +
        `w:hAnchor="margin" w:x="-964" w:y="1441.4" w:anchorLock="1"`,
    );
    const center = framePr(CENTER_FRAME);
    const body =
      para("前") + para("a", center) + para("b", center) + para("c", side) + para("后") + para("d", center);
    const result = await inspect(para("正文") + sectPr(ref("header", "default", "rIdH")), {
      rIdH: ["header1.xml", "header", part("hdr", body)],
    });
    const header = result.headerFooter.parts[0];
    expect(header.blocks.map((b) => [b.id, b.text])).toEqual([
      ["hf0-p0", "前"],
      ["hf0-p1", "后"],
    ]);
    expect(header.frames.map((f) => [f.before, f.blocks.map((b) => b.text).join("")])).toEqual([
      [1, "ab"],
      [1, "c"],
      [2, "d"],
    ]);
    expect(header.frames[0].blocks.map((b) => b.id)).toEqual(["hf0-f0-p0", "hf0-f0-p1"]);
    const { blocks, ...layout } = header.frames[1];
    expect(blocks.map((b) => b.id)).toEqual(["hf0-f1-p0"]);
    expect(layout).toEqual({
      before: 1,
      widthTwips: 720,
      heightTwips: 13392,
      heightRule: "exact",
      wrap: "around",
      vAnchor: "page",
      hAnchor: "margin",
      xTwips: -964,
      yTwips: 1441,
    });
  });

  it("页码域：部件与正文里的结果 run 都带 field（含单元格、图文框里的），text 仍是文件里的旧值", async () => {
    const numbered = `<w:p><w:r><w:t>第</w:t></w:r>${field(" PAGE ", "7")}<w:r><w:t>/</w:t></w:r>${field("NUMPAGES \\* ROMAN", "IX")}</w:p>`;
    const cell = `<w:tbl><w:tr><w:tc><w:p>${field("SECTIONPAGES", "2")}</w:p></w:tc></w:tr></w:tbl>`;
    const framed = `<w:p><w:pPr>${framePr(CENTER_FRAME)}</w:pPr>${field("PAGE", "7")}</w:p>`;
    const result = await inspect(
      `<w:p>${field("PAGE", "3")}</w:p>` + sectPr(ref("footer", "default", "rIdF")),
      { rIdF: ["footer1.xml", "footer", part("ftr", numbered + cell + framed)] },
    );
    const footer = result.headerFooter.parts[0];
    const fields = (paragraph) => paragraph.runs.filter((run) => run.field).map((run) => [run.text, run.field]);
    expect(footer.blocks[0].text).toBe("第7/IX");
    expect(fields(footer.blocks[0])).toEqual([
      ["7", { kind: "page" }],
      ["IX", { kind: "numPages", format: "upperRoman" }],
    ]);
    expect(fields(footer.blocks[1].rows[0].cells[0].paragraphs[0])).toEqual([["2", { kind: "sectionPages" }]]);
    expect(fields(footer.frames[0].blocks[0])).toEqual([["7", { kind: "page" }]]);
    expect(result.blocks[0].text).toBe("3");
    // 正文里的页码域 WPS 同样按所在页重算（第二笔 ④）。
    expect(fields(result.blocks[0])).toEqual([["3", { kind: "page" }]]);
  });

  it("节的页码格式（w:pgNumType/@w:fmt）照原值输出，没写不输出", async () => {
    const first = sectPr(ref("footer", "default", "rIdF") + `<w:pgNumType w:fmt="upperRoman" w:start="3"/>`);
    const result = await inspect(para("第一节", first) + para("第二节") + sectPr(`<w:pgNumType w:start="1"/>`), {
      rIdF: FOOTER,
    });
    expect(result.sections.map((s) => s.headerFooter.pageNumberFormat)).toEqual(["upperRoman", undefined]);
    expect(result.sections.map((s) => s.headerFooter.pageNumberStart)).toEqual([3, 1]);
  });

  it("部件里的图片按部件自己的关系文件取，输出在部件的 images 里，不进正文的 images", async () => {
    const picture =
      `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="457200"/><a:graphic><a:graphicData>` +
      `<pic:pic><pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill></pic:pic>` +
      `</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
    const partRels =
      `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="${REL}/image" Target="media/logo.png"/></Relationships>`;
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const result = await inspect(
      para("正文") + sectPr(ref("header", "default", "rIdH") + ref("footer", "default", "rIdF")),
      { rIdH: ["header1.xml", "header", part("hdr", picture)], rIdF: FOOTER },
      "",
      { "word/_rels/header1.xml.rels": partRels, "word/media/logo.png": png },
    );
    const [header, footer] = result.headerFooter.parts;
    expect(header.images).toEqual([
      expect.objectContaining({
        id: "hf0-img0",
        relationshipId: "rId1",
        path: "word/media/logo.png",
        mime: "image/png",
        drawable: true,
        dataBase64: png.toString("base64"),
      }),
    ]);
    expect(header.blocks[0].runs[0].images).toEqual([{ relationshipId: "rId1", widthEmu: 914400, heightEmu: 457200 }]);
    expect(footer.images).toBeUndefined();
    expect(result.images).toEqual([]);
  });

  it("上下边距写成负数：边距取绝对值，那一侧标成正文区固定（y47_hf_negative）", async () => {
    const result = await inspect(
      para("正文") + sectPr(ref("header", "default", "rIdH"), `w:top="-1000" w:bottom="1200"`),
      { rIdH: HEADER },
    );
    expect(result.sections[0].page.margin.topTwips).toBe(1000);
    expect(result.sections[0].page.margin.bottomTwips).toBe(1200);
    expect(result.sections[0].headerFooter.topFixed).toBe(true);
    expect(result.sections[0].headerFooter.bottomFixed).toBeUndefined();
  });
});
