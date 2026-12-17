import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { inspectDocx } from "./docx.mjs";

async function buildDocx({ body, styles = "" }) {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  if (styles) zip.file("word/styles.xml", styles);
  zip.file(
    "word/document.xml",
    `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  );
  const buffer = await zip.generateAsync({ type: "nodebuffer" });
  return { docx_base64: buffer.toString("base64") };
}

const SECT = `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/><w:docGrid w:type="lines" w:linePitch="312"/></w:sectPr>`;

describe("docx 分页控制属性解析", () => {
  it("仅含分页符的空段 → pageBreakAfter（空行留本页，下一段起新页，WPS 实测语义）", async () => {
    const params = await buildDocx({
      body: `<w:p><w:r><w:t>第一页</w:t></w:r></w:p><w:p><w:r><w:br w:type="page"/></w:r></w:p><w:p><w:r><w:t>第二页</w:t></w:r></w:p>${SECT}`,
    });
    const result = await inspectDocx(params);
    expect(result.blocks[1].style.pageBreakAfter).toBe(true);
    expect(result.blocks[1].style.pageBreakBefore).toBe(null);
    // 分页符不应该在文本里留下换行。
    expect(result.blocks[1].text).toBe("");
    expect(result.blocks[0].style.pageBreakBefore).toBe(null);
  });

  it("分页符在本段文本之前且段内有文本 → pageBreakBefore", async () => {
    const params = await buildDocx({
      body: `<w:p><w:r><w:br w:type="page"/></w:r><w:r><w:t>次页正文</w:t></w:r></w:p>${SECT}`,
    });
    const result = await inspectDocx(params);
    expect(result.blocks[0].style.pageBreakBefore).toBe(true);
  });

  it("含内嵌 sectPr 的空段（分节标记）不进入 blocks，且节块数正确", async () => {
    const params = await buildDocx({
      body:
        `<w:p><w:r><w:t>第一节</w:t></w:r></w:p>` +
        `<w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:pPr></w:p>` +
        `<w:p><w:r><w:t>第二节</w:t></w:r></w:p>${SECT}`,
    });
    const result = await inspectDocx(params);
    expect(result.blocks.map((b) => b.text)).toEqual(["第一节", "第二节"]);
    expect(result.sections.map((s) => s.blockCount)).toEqual([1, 1]);
  });

  it("inspect 附带系统字体度量（win/hhea/lineGap + 东亚标记）", async () => {
    const params = await buildDocx({
      body: `<w:p><w:r><w:rPr><w:rFonts w:ascii="宋体" w:eastAsia="宋体"/></w:rPr><w:t>字</w:t></w:r></w:p>${SECT}`,
    });
    const result = await inspectDocx(params);
    expect(typeof result.fontMetrics).toBe("object");
    if (process.platform === "win32") {
      const simsun = result.fontMetrics["宋体"];
      expect(simsun).toBeTruthy();
      expect(simsun.unitsPerEm).toBeGreaterThan(0);
      expect(simsun.winAscent + simsun.winDescent).toBe(simsun.unitsPerEm);
      expect(simsun.hasCjkName).toBe(true);
    }
  });

  it("pageBreakBefore/keepNext/keepLines/widowControl/snapToGrid 含 val=0 关闭形式", async () => {
    const params = await buildDocx({
      body:
        `<w:p><w:pPr><w:pageBreakBefore/><w:keepNext/><w:keepLines/></w:pPr><w:r><w:t>A</w:t></w:r></w:p>` +
        `<w:p><w:pPr><w:pageBreakBefore w:val="0"/><w:keepNext w:val="0"/><w:widowControl w:val="0"/><w:snapToGrid w:val="0"/></w:pPr><w:r><w:t>B</w:t></w:r></w:p>${SECT}`,
    });
    const result = await inspectDocx(params);
    const [a, b] = result.blocks;
    expect(a.style.pageBreakBefore).toBe(true);
    expect(a.style.keepNext).toBe(true);
    expect(a.style.keepLines).toBe(true);
    expect(b.style.pageBreakBefore).toBe(false);
    expect(b.style.keepNext).toBe(false);
    expect(b.style.widowControl).toBe(false);
    expect(b.style.snapToGrid).toBe(false);
  });

  it("字符缩进与悬挂缩进解析，显式 0 覆盖样式继承", async () => {
    const styles = `<?xml version="1.0"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="1"><w:name w:val="Normal"/><w:pPr><w:ind w:firstLine="198" w:firstLineChars="200"/></w:pPr></w:style></w:styles>`;
    const params = await buildDocx({
      styles,
      body:
        `<w:p><w:r><w:t>继承样式缩进</w:t></w:r></w:p>` +
        `<w:p><w:pPr><w:ind w:left="0" w:leftChars="0" w:firstLine="0" w:firstLineChars="0"/></w:pPr><w:r><w:t>显式取消缩进</w:t></w:r></w:p>` +
        `<w:p><w:pPr><w:ind w:left="600" w:hanging="300"/></w:pPr><w:r><w:t>悬挂</w:t></w:r></w:p>${SECT}`,
    });
    const result = await inspectDocx(params);
    expect(result.blocks[0].style.firstLineIndentChars).toBe(200);
    expect(result.blocks[1].style.firstLineIndentChars).toBe(0);
    expect(result.blocks[1].style.leftIndentChars).toBe(0);
    expect(result.blocks[2].style.hangingIndentTwips).toBe(300);
  });

  it("docGrid type=lines 与 linePitch 落到 page", async () => {
    const params = await buildDocx({
      body: `<w:p><w:r><w:t>x</w:t></w:r></w:p>${SECT}`,
    });
    const result = await inspectDocx(params);
    expect(result.page.docGridType).toBe("lines");
    expect(result.page.docGridLinePitchTwips).toBe(312);
  });

  it("docGrid 缺 type 时 docGridType 为 null（无网格）", async () => {
    const params = await buildDocx({
      body: `<w:p><w:r><w:t>x</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/><w:docGrid w:linePitch="360"/></w:sectPr>`,
    });
    const result = await inspectDocx(params);
    expect(result.page.docGridType).toBe(null);
    expect(result.page.docGridLinePitchTwips).toBe(360);
    expect(result.page).not.toHaveProperty("docGridCharSpace");
  });

  it("docGrid charSpace（字符网格每字增量，1/4096 磅）落到 page，负值保留", async () => {
    const sect = (cs) =>
      `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/><w:docGrid w:type="linesAndChars" w:linePitch="312" w:charSpace="${cs}"/></w:sectPr>`;
    const result = await inspectDocx(await buildDocx({ body: `<w:p><w:pPr>${sect(2048)}</w:pPr></w:p><w:p/>${sect(-849)}` }));
    expect(result.sections.map((s) => [s.page.docGridType, s.page.docGridCharSpace])).toEqual([
      ["linesAndChars", 2048],
      ["linesAndChars", -849],
    ]);
  });
});
