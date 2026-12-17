import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { inspectDocx } from "./docx.mjs";

const NS = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`;
const SECT = `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr>`;
const AUTO = `w:beforeAutospacing="1" w:afterAutospacing="1"`;
const STYLES =
  `<?xml version="1.0"?><w:styles ${NS}>` +
  `<w:style w:type="paragraph" w:styleId="Web"><w:name w:val="Normal (Web)"/>` +
  `<w:pPr><w:spacing w:before="100" w:beforeAutospacing="1" w:after="100" w:afterAutospacing="1"/></w:pPr></w:style>` +
  `<w:style w:type="paragraph" w:styleId="Other"><w:name w:val="Other"/></w:style>` +
  `</w:styles>`;
const FIXED = `<?xml version="1.0"?><w:settings ${NS}><w:compat><w:doNotUseHTMLParagraphAutoSpacing/></w:compat></w:settings>`;

async function buildDocx({ body, settings = "", sect = SECT }) {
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
  if (settings) zip.file("word/settings.xml", settings);
  zip.file("word/document.xml", `<?xml version="1.0"?><w:document ${NS}><w:body>${body}${sect}</w:body></w:document>`);
  const buffer = await zip.generateAsync({ type: "nodebuffer" });
  return { docx_base64: buffer.toString("base64") };
}

/** 一段：ppr 是 w:pPr 里的 XML。 */
const para = (ppr = "", text = "字") => `<w:p><w:pPr>${ppr}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const spacing = (attrs) => `<w:spacing ${attrs}/>`;
const num = (numId, lvl = 0) => `<w:numPr><w:ilvl w:val="${lvl}"/><w:numId w:val="${numId}"/></w:numPr>`;
const margins = (blocks) => blocks.map((b) => [b.style.marginTopTwips, b.style.marginBottomTwips]);

const CTX = `<w:contextualSpacing/>`;
/** 同样式：带 contextual 的段后 200 → 段前 300；不同样式的段后 200 → 带 contextual 的段前 300；两段都带。 */
const CTX_BODY =
  para(CTX + spacing(`w:after="200"`)) +
  para(spacing(`w:before="300"`)) +
  para(`<w:pStyle w:val="Other"/>` + spacing(`w:after="200"`)) +
  para(CTX + spacing(`w:before="300"`)) +
  para(CTX + spacing(`w:after="200"`)) +
  para(CTX + spacing(`w:before="300"`));

describe("contextualSpacing 结算（WPS 实测 y34）", () => {
  it("同样式相邻段：本段朝向它的段距不加；前段段后被去掉时后段段前减去前段原来的段后；不同样式照常", async () => {
    const result = await inspectDocx(await buildDocx({ body: CTX_BODY }));
    expect(margins(result.blocks)).toEqual([
      [null, 0],
      [100, null],
      [null, 200],
      [300, 0],
      [0, 0],
      [0, null],
    ]);
  });

  it("写了 doNotUseHTMLParagraphAutoSpacing：去掉的那一侧按 0，其余相加（后段段前加进前段段后）", async () => {
    const result = await inspectDocx(await buildDocx({ body: CTX_BODY, settings: FIXED }));
    expect(margins(result.blocks)).toEqual([
      [null, 0],
      [300, null],
      [null, 500],
      [300, 0],
      [0, 0],
      [0, null],
    ]);
  });

  it("两段都是自动段距、前段带 contextualSpacing：两段之间为 0", async () => {
    const result = await inspectDocx(
      await buildDocx({ body: para(`<w:pStyle w:val="Other"/>`) + para(CTX + spacing(AUTO)) + para(spacing(AUTO)) }),
    );
    expect(margins(result.blocks)).toEqual([
      [null, null],
      [280, 0],
      [0, 280],
    ]);
  });
});

describe("段前 / 段后自动间距结算（WPS 实测 y33）", () => {
  it("自动 = 固定 280 twips，同时写的数值不用；只写一侧时另一侧不动", async () => {
    const result = await inspectDocx(
      await buildDocx({
        body:
          para() +
          para(spacing(AUTO)) +
          para(spacing(`w:before="600" w:beforeAutospacing="1"`)) +
          para(spacing(`w:after="100" w:afterAutospacing="1"`)) +
          para(),
      }),
    );
    expect(margins(result.blocks)).toEqual([
      [null, null],
      [280, 280],
      [280, null],
      [null, 280],
      [null, null],
    ]);
  });

  it("文档第一段：自动段前为 0，显式段前照常（y35）", async () => {
    const auto = await inspectDocx(await buildDocx({ body: para(spacing(AUTO)) + para() }));
    expect(margins(auto.blocks)).toEqual([
      [0, 280],
      [null, null],
    ]);
    const explicit = await inspectDocx(await buildDocx({ body: para(spacing(`w:before="300"`)) + para() }));
    expect(margins(explicit.blocks)[0]).toEqual([300, null]);
  });

  it("样式里写自动会继承；段落写 0 关掉后用段落自己的数值", async () => {
    const result = await inspectDocx(
      await buildDocx({
        body:
          para() +
          para(`<w:pStyle w:val="Web"/>`) +
          para(`<w:pStyle w:val="Web"/>` + spacing(`w:before="60" w:beforeAutospacing="0" w:after="40" w:afterAutospacing="0"`)) +
          para(`<w:pStyle w:val="Web"/>` + spacing(`w:beforeAutospacing="0"`)),
      }),
    );
    expect(margins(result.blocks)).toEqual([
      [null, null],
      [280, 280],
      [60, 40],
      [100, 280],
    ]);
  });

  it("同一个编号的相邻列表项之间自动段距为 0（级别不同也算），换编号照常；显式数值不受影响", async () => {
    const item = (numId, lvl, extra = AUTO) => para(num(numId, lvl) + spacing(extra));
    const result = await inspectDocx(
      await buildDocx({
        body:
          para() +
          item(1, 0) +
          item(1, 1) +
          item(2, 0) +
          para() +
          item(1, 0, `w:after="200"`) +
          item(1, 0, `w:before="300"`),
      }),
    );
    expect(margins(result.blocks)).toEqual([
      [null, null],
      [280, 0],
      [0, 280],
      [280, 280],
      [null, null],
      [null, 200],
      [300, null],
    ]);
  });

  it("单元格第一段的自动段前、最后一段的自动段后为 0；显式数值照常", async () => {
    const cell = (content) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
    const auto = para(spacing(AUTO));
    const table =
      `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>` +
      `<w:tr>${cell(auto)}${cell(auto + auto + auto)}</w:tr>` +
      `<w:tr>${cell(para() + auto + para())}${cell(para(spacing(`w:before="100" w:after="100"`)))}</w:tr></w:tbl>`;
    const result = await inspectDocx(await buildDocx({ body: table + para() }));
    const cells = result.blocks[0].rows.flatMap((row) => row.cells.map((c) => margins(c.paragraphs)));
    expect(cells).toEqual([
      [[0, 0]],
      [
        [0, 280],
        [280, 280],
        [280, 0],
      ],
      [
        [null, null],
        [280, 280],
        [null, null],
      ],
      [[100, 100]],
    ]);
  });

  it("写了 doNotUseHTMLParagraphAutoSpacing：自动标记不起作用，后段段前加进前段段后（后段自己的段前不变）", async () => {
    const result = await inspectDocx(
      await buildDocx({
        settings: FIXED,
        body:
          para(spacing(AUTO)) +
          para(`<w:pStyle w:val="Web"/>`) +
          para(`<w:pStyle w:val="Web"/>`) +
          para(spacing(`w:after="200"`)) +
          para(spacing(`w:before="300"`)) +
          para(),
      }),
    );
    expect(margins(result.blocks)).toEqual([
      [null, null],
      [100, 200],
      [100, 100],
      [null, 500],
      [300, null],
      [null, null],
    ]);
  });

  it("按行数写的段距：有行网格时一行 = linePitch，没有时 240；同时写的数值不用，行数写 0 用数值（y36）", async () => {
    const body =
      para() +
      para(spacing(`w:beforeLines="100" w:before="100" w:afterLines="50" w:after="999"`)) +
      para(spacing(`w:beforeLines="0" w:before="300"`)) +
      para(spacing(`w:beforeLines="150"`));
    const sectWith = (grid) => SECT.replace("</w:sectPr>", `${grid}</w:sectPr>`);
    const plain = await inspectDocx(await buildDocx({ body, sect: sectWith(`<w:docGrid w:linePitch="312"/>`) }));
    expect(margins(plain.blocks)).toEqual([
      [null, null],
      [240, 120],
      [300, null],
      [360, null],
    ]);
    const grid = await inspectDocx(
      await buildDocx({ body, sect: sectWith(`<w:docGrid w:type="lines" w:linePitch="400"/>`) }),
    );
    expect(margins(grid.blocks)).toEqual([
      [null, null],
      [400, 200],
      [300, null],
      [600, null],
    ]);
  });

  it("排在页首且保留段前时用的段前：先减去前一段的段后，前一段是没输出的空分节段时用它的段后（y44）", async () => {
    const topBefore = (blocks) => blocks.map((b) => b.style.pageTopBeforeTwips);
    const before = para(spacing(`w:before="300"`));
    const plain = await inspectDocx(
      await buildDocx({
        body: para() + before + para(spacing(`w:after="120"`)) + before + para(spacing(`w:after="400"`)) + before,
      }),
    );
    // 前一段没有段后：与段前相同，不输出。
    expect(topBefore(plain.blocks)).toEqual([undefined, undefined, undefined, 180, undefined, 0]);
    expect(margins(plain.blocks)[3]).toEqual([300, null]);
    const sectionMark = `<w:p><w:pPr>${spacing(`w:after="120"`)}${SECT}</w:pPr></w:p>`;
    const section = await inspectDocx(await buildDocx({ body: para() + sectionMark + before }));
    expect(topBefore(section.blocks)).toEqual([undefined, 180]);
    const fixed = await inspectDocx(
      await buildDocx({ body: para(spacing(`w:after="120"`)) + before, settings: FIXED }),
    );
    expect(topBefore(fixed.blocks)).toEqual([undefined, undefined]);
  });

  it("没写这个开关时显式段距原样输出（相邻取大由渲染层的外边距合并完成）", async () => {
    const result = await inspectDocx(
      await buildDocx({ body: para(spacing(`w:after="200"`)) + para(spacing(`w:before="300"`)) }),
    );
    expect(margins(result.blocks)).toEqual([
      [null, 200],
      [300, null],
    ]);
  });
});
