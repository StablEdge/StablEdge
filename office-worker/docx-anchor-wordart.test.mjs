import { describe, expect, it } from "vitest";

import { vmlEffects } from "./docx-anchor-effects.mjs";

/** PowerPlusWaterMarkObject 式的 VML 艺术字；textpathAttrs 接在 style 之后（Word 的写法）。 */
function watermark(textStyle, textpathAttrs = "") {
  return (
    '<v:shape id="PowerPlusWaterMarkObject1" type="#_x0000_t136" style="width:412.4pt;height:247.45pt" o:allowincell="f">' +
    `<v:textpath style="${textStyle}" ${textpathAttrs} string="DRAFT"/></v:shape>`
  );
}

describe("VML 艺术字的 trim（按墨迹铺满框高）", () => {
  it("trim=t 时输出 trim", () => {
    const xml = watermark("font-family:&quot;Arial Black&quot;;font-size:1pt", 'trim="t" fitpath="t"');
    expect(vmlEffects(xml, "").wordArt).toMatchObject({
      text: "DRAFT",
      fontFamily: "Arial Black",
      trim: true,
    });
  });

  it("只开 v-text-kern 也按墨迹铺满（WPS 实测）", () => {
    const xml = watermark("font-family:&quot;Arial&quot;;font-size:1pt;v-text-kern:t");
    expect(vmlEffects(xml, "").wordArt?.trim).toBe(true);
  });

  it("普通水印（只有 fitpath 或什么都不写）不输出 trim", () => {
    expect(vmlEffects(watermark("font-family:&quot;宋体&quot;;font-size:1pt"), "").wordArt).not.toHaveProperty(
      "trim",
    );
    expect(
      vmlEffects(watermark("font-family:&quot;宋体&quot;;font-size:1pt", 'fitpath="t"'), "").wordArt,
    ).not.toHaveProperty("trim");
  });
});
