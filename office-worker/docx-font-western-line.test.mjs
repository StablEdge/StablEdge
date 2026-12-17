import JSZip from "jszip";
import { describe, expect, it } from "vitest";

import { systemFontMapFrom } from "./docx-font-fallback.mjs";
import { documentFonts } from "./docx-font-usage.mjs";
import { measuredWesternFromEastAsian } from "./docx-layout-metrics-data.mjs";

// 缺字体的 westernLineFont（WPS bb1–bb5 实测：西文字由西文回退画时，有字的纯西文行按它的行高）。
const FACES = {
  simsun: { ascent: 0.859, descent: 0.141, hasCjkName: true },
  arial: { ascent: 0.905, descent: 0.212, hasCjkName: false },
  "microsoft yahei": { ascent: 1.06, descent: 0.26, hasCjkName: true },
};
const fakeFace = (name) => {
  const lower = String(name ?? "").toLowerCase();
  const key = lower === "宋体" ? "simsun" : lower;
  if (!FACES[key]) return null;
  const family = key === "simsun" ? "SimSun" : key === "arial" ? "Arial" : "Microsoft YaHei";
  return { family, families: [family], cjk: FACES[key].hasCjkName, metrics: FACES[key] };
};
const fakeMetrics = (names) => Object.fromEntries(names.filter(fakeFace).map((name) => [name, fakeFace(name).metrics]));
const SYSTEM = systemFontMapFrom({
  mapper: [
    ["DEFAULT", String(0x86)],
    ["SimSun", String(0x86)],
    ["ARIAL", "0"],
  ],
});
const OPTIONS = { system: SYSTEM, face: fakeFace, metricsFor: fakeMetrics, measuredMetrics: new Map(), layoutMetrics: new Map() };
const para = (style) => [{ kind: "paragraph", runs: [{ style }] }];
const run = async (blocks, extra = {}) => documentFonts(blocks, { defaultRun: {} }, new JSZip(), "", { ...OPTIONS, ...extra });

describe("缺字体的 westernLineFont", () => {
  it("同名字体兼作东亚 / 西文：度量取东亚回退，附西文回退字体名", async () => {
    const out = await run(para({ fontFamily: "某某舒体", latinFontFamily: "某某舒体" }));
    expect(out.fontMetrics["某某舒体"]).toEqual({ ...FACES.simsun, westernLineFont: "Arial" });
  });

  it("实测登记为「西文字母仍由东亚回退来画」的字体不附", async () => {
    const out = await run(para({ fontFamily: "某某舒体", latinFontFamily: "某某舒体" }), {
      westernFromEastAsian: new Set(["某某舒体"]),
    });
    expect(out.fontMetrics["某某舒体"]).toEqual(FACES.simsun);
  });

  it("只在西文槽位用到的缺字体：度量本来就取西文回退，不附", async () => {
    const out = await run(para({ fontFamily: "宋体", latinFontFamily: "某某舒体" }));
    expect(out.fontMetrics["某某舒体"]).toEqual(FACES.arial);
  });

  it("只在东亚槽位用到、或已安装的字体不附", async () => {
    const out = await run(para({ fontFamily: "某某舒体", latinFontFamily: "Arial" }));
    expect(out.fontMetrics["某某舒体"]).toEqual(FACES.simsun);
    expect(out.fontMetrics.Arial).toEqual(FACES.arial);
  });

  it("例外表随实测度量开关：关闭时为空集，表名按小写比较", () => {
    expect(measuredWesternFromEastAsian(false).size).toBe(0);
    expect(measuredWesternFromEastAsian(true).has("隶书")).toBe(true);
  });
});
