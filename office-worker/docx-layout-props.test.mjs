import { describe, expect, it } from "vitest";

import { inspectDocx } from "./docx.mjs";
import { fontMetricsFor } from "./docx-fonts.mjs";
import { parseLayoutSettings, resolveTabStops } from "./docx-layout-props.mjs";
import { buildDocx } from "./test-fixtures.mjs";

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

function para(pPr, rPr = "", text = "字") {
  return `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:rPr>${rPr}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
}

async function inspect(body, stylesBody = "", parts = {}) {
  return inspectDocx({ docx_base64: await buildDocx(body, stylesBody, parts) });
}

const paragraphsOf = (result) => result.blocks.filter((b) => b.kind === "paragraph");

describe("段落断行开关", () => {
  it("显式关闭、样式继承都进模型；没写时不输出字段", async () => {
    const styles =
      '<w:style w:type="paragraph" w:styleId="NoSpace"><w:pPr><w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/></w:pPr></w:style>';
    const result = await inspect(
      [
        para('<w:kinsoku w:val="0"/><w:overflowPunct w:val="0"/><w:adjustRightInd w:val="0"/>'),
        para('<w:pStyle w:val="NoSpace"/>'),
        para('<w:pStyle w:val="NoSpace"/><w:autoSpaceDE/>'),
        para(""),
      ].join(""),
      styles,
    );
    const [a, b, c, d] = paragraphsOf(result).map((p) => p.style);
    expect(a).toMatchObject({ kinsoku: false, overflowPunct: false, adjustRightInd: false });
    expect(b).toMatchObject({ autoSpaceDE: false, autoSpaceDN: false });
    expect(c).toMatchObject({ autoSpaceDE: true, autoSpaceDN: false });
    for (const key of ["kinsoku", "overflowPunct", "autoSpaceDE", "autoSpaceDN", "adjustRightInd", "tabs"]) {
      expect(key in d).toBe(false);
    }
  });

  it("wordWrap=0 进模型（段落自己写、样式继承都算）；没写时不输出", async () => {
    const styles =
      '<w:style w:type="paragraph" w:styleId="Sign"><w:pPr><w:wordWrap w:val="0"/></w:pPr></w:style>';
    const result = await inspect(
      [
        para('<w:wordWrap w:val="0"/><w:jc w:val="right"/>', "", "落款    "),
        para('<w:pStyle w:val="Sign"/>'),
        para(""),
      ].join(""),
      styles,
    );
    const [a, b, c] = paragraphsOf(result).map((p) => p.style);
    expect(a.wordWrap).toBe(false);
    expect(b.wordWrap).toBe(false);
    expect("wordWrap" in c).toBe(false);
  });

  it("制表位沿样式链合并：后层覆盖同位置、clear 去掉前层，按位置排序", async () => {
    const styles = [
      '<w:style w:type="paragraph" w:styleId="A"><w:pPr><w:tabs><w:tab w:val="left" w:pos="420"/><w:tab w:val="right" w:pos="8000"/></w:tabs></w:pPr></w:style>',
      '<w:style w:type="paragraph" w:styleId="B"><w:basedOn w:val="A"/><w:pPr><w:tabs><w:tab w:val="clear" w:pos="420"/><w:tab w:val="center" w:pos="4000"/></w:tabs></w:pPr></w:style>',
    ].join("");
    const result = await inspect(
      para('<w:pStyle w:val="B"/><w:tabs><w:tab w:val="decimal" w:leader="dot" w:pos="2000"/></w:tabs>'),
      styles,
    );
    expect(paragraphsOf(result)[0].style.tabs).toEqual([
      { kind: "decimal", posTwips: 2000, leader: "dot" },
      { kind: "center", posTwips: 4000, leader: null },
      { kind: "right", posTwips: 8000, leader: null },
    ]);
  });

  it("全部被 clear 时不输出 tabs", () => {
    expect(resolveTabStops([{ kind: "left", posTwips: 420 }, { kind: "clear", posTwips: 420 }])).toEqual([]);
    expect(resolveTabStops(undefined)).toEqual([]);
  });
});

describe("run 字距属性", () => {
  it("字符间距 / 缩放 / kern 进模型，显式 0 覆盖样式；没写时不输出", async () => {
    const styles = [
      '<w:docDefaults><w:rPrDefault><w:rPr><w:kern w:val="2"/></w:rPr></w:rPrDefault></w:docDefaults>',
      '<w:style w:type="character" w:styleId="Wide"><w:rPr><w:spacing w:val="20"/><w:w w:val="80"/></w:rPr></w:style>',
    ].join("");
    const result = await inspect(
      [
        para("", '<w:rStyle w:val="Wide"/>'),
        para("", '<w:rStyle w:val="Wide"/><w:spacing w:val="0"/><w:w w:val="100%"/>'),
        para("", '<w:spacing w:val="-10"/><w:kern w:val="0"/>'),
      ].join(""),
      styles,
    );
    const [a, b, c] = paragraphsOf(result).map((p) => p.runs[0].style);
    expect(a).toMatchObject({ characterSpacingTwips: 20, characterScale: 80, kernHalfPt: 2 });
    expect(b).toMatchObject({ characterSpacingTwips: 0, characterScale: 100, kernHalfPt: 2 });
    expect(c).toMatchObject({ characterSpacingTwips: -10, kernHalfPt: 0 });
    expect("characterScale" in c).toBe(false);
  });

  it("东亚语言沿 docDefaults → 样式 → run 继承，run 上显式写的覆盖；没写时不输出", async () => {
    const defaults =
      '<w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="en-US" w:eastAsia="en-US" w:bidi="ar-SA"/></w:rPr></w:rPrDefault></w:docDefaults>';
    const result = await inspect(
      [para(""), para("", '<w:lang w:eastAsia="zh-CN"/>'), para("", '<w:lang w:val="fr-FR"/>')].join(""),
      defaults,
    );
    const [a, b, c] = paragraphsOf(result).map((p) => p.runs[0].style);
    expect(a.langEastAsia).toBe("en-US");
    expect(b.langEastAsia).toBe("zh-CN");
    expect(c.langEastAsia).toBe("en-US");
    expect("langEastAsia" in paragraphsOf(await inspect(para("")))[0].runs[0].style).toBe(false);
  });

  it("段落 w:spacing（段距）不会被当成字符间距", async () => {
    const result = await inspect(para('<w:spacing w:before="120" w:after="0"/>'));
    expect("characterSpacingTwips" in paragraphsOf(result)[0].runs[0].style).toBe(false);
  });
});

describe("layoutSettings（word/settings.xml）", () => {
  const settings = (body) => ({ "word/settings.xml": `<w:settings ${W_NS}>${body}</w:settings>` });

  it("兼容模式、标点挤压、默认制表位", async () => {
    const result = await inspect(
      para(""),
      "",
      settings(
        '<w:defaultTabStop w:val="420"/><w:characterSpacingControl w:val="compressPunctuation"/><w:compat><w:compatSetting w:val="15" w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word"/></w:compat>',
      ),
    );
    expect(result.layoutSettings).toEqual({
      compatMode: 15,
      characterSpacingControl: "compressPunctuation",
      defaultTabStopTwips: 420,
    });
  });

  it("只写了部分时只输出写了的；没有 settings.xml 时不输出", async () => {
    expect(parseLayoutSettings(`<w:settings ${W_NS}><w:characterSpacingControl w:val="doNotCompress"/></w:settings>`)).toEqual({
      characterSpacingControl: "doNotCompress",
    });
    expect(parseLayoutSettings(`<w:settings ${W_NS}><w:zoom w:percent="100"/></w:settings>`)).toBeNull();
    expect(parseLayoutSettings(`<w:settings ${W_NS}><w:noPunctuationKerning/></w:settings>`)).toEqual({
      noPunctuationKerning: true,
    });
    expect(
      parseLayoutSettings(`<w:settings ${W_NS}><w:noPunctuationKerning w:val="0"/></w:settings>`),
    ).toEqual({ noPunctuationKerning: false });
    expect(
      parseLayoutSettings(`<w:settings ${W_NS}><w:compat><w:useAltKinsokuLineBreakRules/></w:compat></w:settings>`),
    ).toEqual({ useAltKinsokuLineBreakRules: true });
    expect(
      parseLayoutSettings(
        `<w:settings ${W_NS}><w:compat><w:useAltKinsokuLineBreakRules w:val="0"/></w:compat></w:settings>`,
      ),
    ).toEqual({ useAltKinsokuLineBreakRules: false });
    expect("layoutSettings" in (await inspect(para("")))).toBe(false);
  });
});

describe("显式分页符（WPS 实测 tdf154478）", () => {
  it("分页符在文字之前：段前分页 + leadingPageBreak；只有分页符或在文字之后：段后分页，不标", async () => {
    const br = '<w:r><w:br w:type="page"/></w:r>';
    const result = await inspect(
      [
        `<w:p>${br}</w:p>`,
        `<w:p>${br}<w:r><w:t>目录</w:t></w:r></w:p>`,
        `<w:p><w:r><w:t>正文</w:t></w:r>${br}</w:p>`,
        para('<w:pageBreakBefore/>'),
      ].join(""),
    );
    const [onlyBreak, leading, trailing, property] = paragraphsOf(result).map((p) => p.style);
    expect(onlyBreak).toMatchObject({ pageBreakAfter: true });
    expect(leading).toMatchObject({ pageBreakBefore: true, leadingPageBreak: true });
    expect(trailing).toMatchObject({ pageBreakAfter: true });
    expect(property).toMatchObject({ pageBreakBefore: true });
    for (const style of [onlyBreak, trailing, property]) expect("leadingPageBreak" in style).toBe(false);
  });
});

describe("hasBoldFace", () => {
  it.runIf(process.platform === "win32")("同族装有粗体字面才为 true（Arial 有、宋体没有）", () => {
    const metrics = fontMetricsFor(["Arial", "SimSun"]);
    if (metrics.Arial) expect(metrics.Arial.hasBoldFace).toBe(true);
    if (metrics.SimSun) expect(metrics.SimSun.hasBoldFace).toBe(false);
    expect(Object.keys(metrics).length).toBeGreaterThan(0);
  });
});
