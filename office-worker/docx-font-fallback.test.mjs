import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";

import { inspectDocx } from "./docx.mjs";
import { createFontFallback, parseFontTable, systemFontMapFrom } from "./docx-font-fallback.mjs";
import { documentFonts } from "./docx-font-usage.mjs";
import { parseThemeFonts, themeEastAsiaScript } from "./docx-theme.mjs";
import { buildDocx } from "./test-fixtures.mjs";

// 假系统：只装了下面几款字体（大小写不敏感，任一家族名命中）；放进 vi.hoisted 是因为 vi.mock 工厂要用它。
const { fakeFace } = vi.hoisted(() => {
  const FACES = [
    { families: ["SimSun", "宋体"], cjk: true, metrics: { ascent: 0.859, descent: 0.141 } },
    { families: ["NSimSun", "新宋体"], cjk: true, metrics: { ascent: 0.859, descent: 0.141 } },
    { families: ["FangSong", "仿宋"], cjk: true, metrics: { ascent: 0.859, descent: 0.141 } },
    { families: ["Times New Roman"], cjk: false, metrics: { ascent: 0.891, descent: 0.216 } },
    { families: ["Arial"], cjk: false, metrics: { ascent: 0.905, descent: 0.212 } },
    { families: ["Courier New"], cjk: false, metrics: { ascent: 0.833, descent: 0.3 } },
    { families: ["Microsoft JhengHei UI"], cjk: true, metrics: { ascent: 1.0, descent: 0.25 } },
  ];
  function fakeFace(name) {
    const lower = String(name ?? "").toLowerCase();
    const face = FACES.find((f) => f.families.some((family) => family.toLowerCase() === lower));
    return face ? { family: face.families[0], families: face.families, cjk: face.cjk, metrics: face.metrics } : null;
  }
  return { fakeFace };
});

// inspectDocx 查字体装没装也走假系统，结果不随本机字体变（Linux 门禁容器里没有中文字体）。
vi.mock("./docx-fonts.mjs", async (importOriginal) => ({ ...(await importOriginal()), installedFontFace: fakeFace }));

const fakeMetrics = (names) => Object.fromEntries(names.filter(fakeFace).map((name) => [name, fakeFace(name).metrics]));

const SYSTEM = systemFontMapFrom({
  substitutes: [
    ["FangSong_GB2312", "FangSong"],
    ["Helvetica", "Arial"],
    ["Arial CYR,204", "Arial,204"],
  ],
  mapper: [
    ["DEFAULT", String(0x86)],
    ["NSimSun", String(0x8086)],
    ["SimSun", String(0x86)],
    ["@SimSun", String(0x86)],
    ["TIMES NEW ROMAN", String(0x4000)],
    ["ARIAL", "0"],
    ["COURIER NEW", String(0x8000)],
  ],
  familyFallback: [["MingLiU_HKSCS", "Microsoft JhengHei UI"]],
});

const FONT_TABLE = parseFontTable(
  [
    '<w:font w:name="Sans X"><w:charset w:val="00"/><w:family w:val="swiss"/><w:pitch w:val="variable"/></w:font>',
    '<w:font w:name="Serif X"><w:charset w:val="00"/><w:family w:val="roman"/><w:pitch w:val="variable"/></w:font>',
    '<w:font w:name="Mono X"><w:charset w:val="00"/><w:family w:val="modern"/><w:pitch w:val="fixed"/></w:font>',
    '<w:font w:name="Hei X"><w:charset w:val="86"/><w:family w:val="modern"/><w:pitch w:val="fixed"/></w:font>',
    '<w:font w:name="Alt X"><w:altName w:val="Arial"/><w:charset w:val="86"/></w:font>',
  ].join(""),
);

describe("系统字体映射解析", () => {
  it("FontMapper 低 8 位为字符集，0x8000 等宽、0x4000 衬线；@ 竖排名跳过；替换表去掉 ,字符集 后缀", () => {
    expect(SYSTEM.defaultCharset).toBe(0x86);
    expect(SYSTEM.mapper.map((m) => m.name)).toEqual(["NSimSun", "SimSun", "TIMES NEW ROMAN", "ARIAL", "COURIER NEW"]);
    expect(SYSTEM.mapper[0]).toMatchObject({ charset: 0x86, fixed: true });
    expect(SYSTEM.mapper[2]).toMatchObject({ charset: 0, serif: true, fixed: false });
    expect(SYSTEM.mapper[4]).toMatchObject({ charset: 0, serif: false, fixed: true });
    expect(SYSTEM.substitutes).toContainEqual(["Arial CYR", "Arial"]);
  });

  it("WPS 安装根目录原样保留；空串或缺省时为 null", () => {
    expect(systemFontMapFrom({ layoutAppRoot: " C:\\WPS\\12.1 " }).layoutAppRoot).toBe("C:\\WPS\\12.1");
    expect(systemFontMapFrom({ layoutAppRoot: "" }).layoutAppRoot).toBeNull();
    expect(SYSTEM.layoutAppRoot).toBeNull();
  });

  it("fontTable 字符集按十六进制读", () => {
    expect(FONT_TABLE.get("hei x")).toEqual({ charset: 0x86, pitch: "fixed", family: "modern", altName: null });
    expect(FONT_TABLE.get("alt x").altName).toBe("Arial");
  });
});

describe("缺字体回退栈", () => {
  const resolve = createFontFallback(SYSTEM, FONT_TABLE, { face: fakeFace });

  it("已安装且含 CJK 的字体不追加回退", () => {
    expect(resolve("宋体", "eastAsia")).toEqual([]);
    expect(resolve("Arial", "latin")).toEqual([]);
  });

  it("东亚槽位上不含 CJK 代码页的西文字体，追加系统缺省字符集字体", () => {
    expect(resolve("Times New Roman", "eastAsia")).toEqual(["SimSun"]);
    expect(resolve("Times New Roman", "latin")).toEqual([]);
  });

  it("替换表别名按目标字体的本地化家族名展开（仿宋_GB2312 → FangSong）", () => {
    expect(resolve("FangSong_GB2312", "eastAsia")[0]).toBe("FangSong");
    expect(resolve("仿宋_GB2312", "eastAsia")[0]).toBe("FangSong");
  });

  it("FontMapperFamilyFallback 命中", () => {
    expect(resolve("MingLiU_HKSCS", "eastAsia")[0]).toBe("Microsoft JhengHei UI");
  });

  it("按 fontTable 类别从 FontMapper 选同字符集字体：无衬线 / 衬线 / 等宽", () => {
    expect(resolve("Sans X", "latin")).toEqual(["Arial", "SimSun"]);
    expect(resolve("Serif X", "latin")).toEqual(["Times New Roman", "SimSun"]);
    expect(resolve("Mono X", "latin")).toEqual(["Courier New", "SimSun"]);
    expect(resolve("Hei X", "eastAsia")).toEqual(["NSimSun", "SimSun"]);
  });

  it("类别未知时同字符集优先不带等宽位的登记（SimSun 先于 NSimSun）", () => {
    expect(resolve("Unknown CJK", "eastAsia")).toEqual(["SimSun"]);
    expect(resolve("Times New Roman", "eastAsia")).toEqual(["SimSun"]);
  });

  it("文档 fontTable 的 altName 排在系统回退之前", () => {
    expect(resolve("Alt X", "eastAsia")).toEqual(["Arial", "SimSun"]);
  });

  it("fontTable 未登记：东亚槽位按系统缺省字符集，西文槽位一律按 ANSI（CJK 名也一样），类别未知取无衬线", () => {
    expect(resolve("某某黑体", "latin")).toEqual(["Arial", "SimSun"]);
    expect(resolve("某某黑体", "eastAsia")).toEqual(["SimSun"]);
    expect(resolve("某某黑体", "cs")).toEqual(["SimSun"]);
    expect(resolve("Unknown Face", "eastAsia")).toEqual(["SimSun"]);
    expect(resolve("Unknown Face", "latin")).toEqual(["Arial", "SimSun"]);
    // fontTable 登记了字符集时西文槽位照登记的字符集选。
    expect(resolve("Hei X", "latin")).toEqual(["NSimSun", "SimSun"]);
  });

  it("系统映射读不到时只剩最后的宋体", () => {
    const bare = createFontFallback(systemFontMapFrom(null), new Map(), { face: fakeFace });
    expect(bare("Whatever", "latin")).toEqual(["SimSun"]);
  });
});

describe("文档字体用量 → 度量与回退", () => {
  async function zipWith(fontTableXml) {
    const zip = new JSZip();
    if (fontTableXml) zip.file("word/fontTable.xml", `<w:fonts>${fontTableXml}</w:fonts>`);
    return zip;
  }

  const blocks = [
    {
      kind: "paragraph",
      runs: [{ style: { fontFamily: "仿宋_GB2312", latinFontFamily: "Times New Roman" } }],
    },
    {
      kind: "table",
      rows: [{ cells: [{ paragraphs: [{ runs: [{ style: { fontFamily: "Mono X", latinFontFamily: "Mono X" } }] }] }] }],
    },
  ];

  it("缺字体的度量取回退栈第一个已安装字体；回退字体本身也下发度量", async () => {
    const zip = await zipWith('<w:font w:name="Mono X"><w:charset w:val="00"/><w:pitch w:val="fixed"/></w:font>');
    const out = await documentFonts(blocks, { defaultRun: {} }, zip, "", {
      system: SYSTEM,
      face: fakeFace,
      metricsFor: fakeMetrics,
    });
    expect(out.fontFallbacks["仿宋_GB2312"][0]).toBe("FangSong");
    expect(out.fontFallbacks["Mono X"][0]).toBe("Courier New");
    expect(out.fontFallbacks["Times New Roman"]).toBeUndefined();
    expect(out.fontMetrics["仿宋_GB2312"]).toEqual(fakeFace("FangSong").metrics);
    expect(out.fontMetrics["Mono X"]).toEqual(fakeFace("Courier New").metrics);
    expect(out.fontMetrics.FangSong).toBeDefined();
    expect("latinFontFallbacks" in out).toBe(false); // 西文栈都与合并栈相同
  });

  it("缺字体同时用在东亚与西文槽位：西文另出一条栈（汉字 SimSun、西文 Arial），行高度量附 westernLineFont", async () => {
    const both = [{ kind: "paragraph", runs: [{ style: { fontFamily: "某某黑体", latinFontFamily: "某某黑体" } }] }];
    const options = { system: SYSTEM, face: fakeFace, metricsFor: fakeMetrics, measuredMetrics: new Map() };
    const out = await documentFonts(both, { defaultRun: {} }, await zipWith(""), "", { ...options, layoutMetrics: new Map() });
    expect([out.fontFallbacks["某某黑体"], out.latinFontFallbacks]).toEqual([["SimSun", "Arial"], { 某某黑体: ["Arial", "SimSun"] }]);
    expect([out.fontMetrics["某某黑体"], Boolean(out.fontMetrics.Arial)]).toEqual([{ ...fakeFace("SimSun").metrics, westernLineFont: "Arial" }, true]);
  });

  it("缺字体先用 WPS 排版度量表，表里没有的仍取回退栈度量；已安装字体不受影响", async () => {
    const layout = { unitsPerEm: 256, winAscent: 221, winDescent: 64, hheaAscent: 221, hheaDescent: -64, lineGap: 24, hasCjkName: true };
    const layoutMetrics = new Map([
      ["仿宋_gb2312", layout],
      ["宋体", { ...layout, winAscent: 999 }],
    ]);
    const zip = await zipWith('<w:font w:name="Mono X"><w:charset w:val="00"/><w:pitch w:val="fixed"/></w:font>');
    const withSong = [...blocks, { kind: "paragraph", runs: [{ style: { fontFamily: "宋体" } }] }];
    const out = await documentFonts(withSong, { defaultRun: {} }, zip, "", {
      system: SYSTEM,
      face: fakeFace,
      metricsFor: fakeMetrics,
      layoutMetrics,
      // 这条只测 WPS 度量表与回退栈的先后，自有实测表置空（它排在前面，另有单测）。
      measuredMetrics: new Map(),
    });
    expect(out.fontMetrics["仿宋_GB2312"]).toBe(layout);
    expect(out.fontFallbacks["仿宋_GB2312"][0]).toBe("FangSong");
    expect(out.fontMetrics["Mono X"]).toEqual(fakeFace("Courier New").metrics);
    expect(out.fontMetrics["宋体"]).toEqual(fakeFace("SimSun").metrics);
  });

  it("全文都不缺字体时不输出 fontFallbacks", async () => {
    const plain = [{ kind: "paragraph", runs: [{ style: { fontFamily: "宋体", latinFontFamily: "Arial" } }] }];
    const out = await documentFonts(plain, { defaultRun: {} }, await zipWith(""), "", {
      system: SYSTEM,
      face: fakeFace,
      metricsFor: fakeMetrics,
    });
    expect("fontFallbacks" in out).toBe(false);
    expect(Object.keys(out.fontMetrics).sort()).toEqual(["Arial", "宋体"]);
  });
});

describe("rFonts 分槽继承", () => {
  const THEME = `<?xml version="1.0" encoding="UTF-8"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:fontScheme name="f"><a:majorFont><a:latin typeface="Cambria"/><a:ea typeface=""/><a:cs typeface="Times New Roman"/><a:font script="Hans" typeface="黑体"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface="Arial"/><a:font script="Hans" typeface="宋体"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`;

  async function runStyles(body, stylesBody = "") {
    const base64 = await buildDocx(body, stylesBody, { "word/theme/theme1.xml": THEME });
    const result = await inspectDocx({ docx_base64: base64 });
    return result.blocks.filter((b) => b.kind === "paragraph").map((b) => b.runs[0].style);
  }
  const run = (rPr) => `<w:p><w:r><w:rPr>${rPr}</w:rPr><w:t>字A</w:t></w:r></w:p>`;

  it("run 只改 ascii 时东亚槽位仍继承样式；只改 eastAsia 时西文槽位仍继承", async () => {
    const stylesBody =
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="仿宋"/></w:rPr></w:style>';
    const styles = await runStyles(
      [run('<w:rFonts w:ascii="Arial"/>'), run('<w:rFonts w:eastAsia="黑体"/>')].join(""),
      stylesBody,
    );
    expect(styles[0]).toMatchObject({ fontFamily: "仿宋", latinFontFamily: "Arial", hAnsiFontFamily: "Times New Roman" });
    expect(styles[1]).toMatchObject({ fontFamily: "黑体", latinFontFamily: "Times New Roman" });
    expect("hAnsiFontFamily" in styles[1]).toBe(false);
  });

  it("主题字体属性优先于字面名；cs 槽位与 hint 进模型", async () => {
    const styles = await runStyles(
      [
        run('<w:rFonts w:asciiTheme="minorHAnsi" w:ascii="Arial" w:eastAsiaTheme="majorEastAsia" w:cstheme="minorBidi"/>'),
        run('<w:rFonts w:hint="eastAsia" w:ascii="Arial" w:eastAsia="宋体"/>'),
      ].join(""),
    );
    expect(styles[0]).toMatchObject({ fontFamily: "黑体", latinFontFamily: "Calibri", csFontFamily: "Arial" });
    expect(styles[1]).toMatchObject({ fontHint: "eastAsia", fontFamily: "宋体", latinFontFamily: "Arial" });
    expect("fontHint" in styles[0]).toBe(false);
  });

  it("主题东亚字体按 settings 的 themeFontLang 东亚语言取脚本字体（ja-JP → Jpan），脚本字体没装时退回简体中文", async () => {
    // Jpan 登记用一个装了的（宋体）与一个不存在的字体，结果不依赖本机是否装了日文字体。
    const jpanTheme = THEME.replace(
      '<a:font script="Hans" typeface="黑体"/>',
      '<a:font script="Jpan" typeface="宋体"/><a:font script="Hans" typeface="黑体"/>',
    ).replace(
      '<a:font script="Hans" typeface="宋体"/>',
      '<a:font script="Jpan" typeface="NoSuchFont Jpan 甲"/><a:font script="Hans" typeface="宋体"/>',
    );
    const settings = `<?xml version="1.0"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:themeFontLang w:val="en-US" w:eastAsia="ja-JP"/></w:settings>`;
    const base64 = await buildDocx(run('<w:rFonts w:eastAsiaTheme="majorEastAsia"/>') + run('<w:rFonts w:eastAsiaTheme="minorEastAsia"/>'), "", {
      "word/theme/theme1.xml": jpanTheme,
      "word/settings.xml": settings,
    });
    const styles = (await inspectDocx({ docx_base64: base64 })).blocks.map((b) => b.runs[0].style);
    expect(styles[0].fontFamily).toBe("宋体");
    // minorFont 的 Jpan 字体没装：退回简体中文的登记。
    expect(styles[1].fontFamily).toBe("宋体");
    expect(styles[1].fontFamily).not.toBe("NoSuchFont Jpan 甲");
  });
});

describe("themeEastAsiaScript / parseThemeFonts", () => {
  const settings = (lang) => `<w:settings><w:themeFontLang w:val="en-US" w:eastAsia="${lang}"/></w:settings>`;

  it("东亚语言映射到主题脚本代码；没写或认不出时按简体中文", () => {
    expect(themeEastAsiaScript(settings("ja-JP"))).toBe("Jpan");
    expect(themeEastAsiaScript(settings("ko-KR"))).toBe("Hang");
    expect(themeEastAsiaScript(settings("zh-TW"))).toBe("Hant");
    expect(themeEastAsiaScript(settings("zh-HK"))).toBe("Hant");
    expect(themeEastAsiaScript(settings("zh-Hant"))).toBe("Hant");
    expect(themeEastAsiaScript(settings("zh-CN"))).toBe("Hans");
    expect(themeEastAsiaScript(settings("en-US"))).toBe("Hans");
    expect(themeEastAsiaScript("<w:settings/>")).toBe("Hans");
    expect(themeEastAsiaScript(undefined)).toBe("Hans");
  });

  it("a:ea 有值时不看脚本登记", () => {
    const xml = `<a:fontScheme><a:majorFont><a:latin typeface="L"/><a:ea typeface="EA"/><a:font script="Jpan" typeface="J"/></a:majorFont><a:minorFont><a:latin typeface="L2"/><a:ea typeface=""/><a:font script="Jpan" typeface="J2"/><a:font script="Hans" typeface="H2"/></a:minorFont></a:fontScheme>`;
    expect(parseThemeFonts(xml, "Jpan")).toMatchObject({ majorEa: "EA", minorEa: "J2" });
    expect(parseThemeFonts(xml)).toMatchObject({ majorEa: "EA", minorEa: "H2" });
  });

  it("脚本字体没装时退回简体中文；简体中文没登记时照用脚本字体", () => {
    const xml = `<a:fontScheme><a:majorFont><a:latin typeface="L"/><a:ea typeface=""/><a:font script="Jpan" typeface="J"/></a:majorFont><a:minorFont><a:latin typeface="L2"/><a:ea typeface=""/><a:font script="Jpan" typeface="J2"/><a:font script="Hans" typeface="H2"/></a:minorFont></a:fontScheme>`;
    const none = () => false;
    expect(parseThemeFonts(xml, "Jpan", none)).toMatchObject({ majorEa: "J", minorEa: "H2" });
    expect(parseThemeFonts(xml, "Jpan", (name) => name === "J2")).toMatchObject({ minorEa: "J2" });
  });
});
