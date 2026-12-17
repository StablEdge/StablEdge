import { describe, expect, it } from "vitest";

import type { DocxParagraphBorderEdge } from "../../../../generated/commands";
import { borderBoxAttr, paragraphBorderCss } from "../../ui/docxParagraphBorders";

const PX_PER_PT = 96 / 72;

function edge(partial: Partial<DocxParagraphBorderEdge> = {}): DocxParagraphBorderEdge {
  return { style: "single", color: null, sizeEighthPt: 4, spacePt: 1, widthPt: 0.5, ...partial };
}

describe("paragraphBorderCss（段落边框，WPS 实测 y43）", () => {
  it("没有边框时返回 null", () => {
    expect(paragraphBorderCss(null, {}, false)).toBeNull();
    expect(paragraphBorderCss(undefined, {}, true)).toBeNull();
  });

  it("上下边框各占 space + 线高，用内边距留出来；线画成背景层", () => {
    const css = paragraphBorderCss(
      { top: edge({ sizeEighthPt: 12, spacePt: 6, widthPt: 1.5 }), bottom: edge() },
      {},
      false,
    )!;
    expect(css.style.paddingTop).toBeCloseTo(7.5 * PX_PER_PT, 6);
    expect(css.style.paddingBottom).toBeCloseTo(1.5 * PX_PER_PT, 6);
    expect(css.bottomPx).toBeCloseTo(1.5 * PX_PER_PT, 6);
    expect(css.growPx).toBe(0);
    expect(css.marginLeft).toBeUndefined();
    expect(css.marginRight).toBeUndefined();
    // 1.5 磅的线取整成 2px；0.5 磅的线至少画 1px。
    expect(css.style.backgroundSize).toBe("100% 2px, 100% 1px");
    expect(css.style.backgroundPosition).toBe("0 0px, 0 calc(100% - 0px)");
    expect(css.style.backgroundRepeat).toBe("no-repeat");
    expect(String(css.style.backgroundImage)).toContain("currentColor");
  });

  it("nil / none 的下边只留高度不画线（y43_pbdr_c / _d）", () => {
    const css = paragraphBorderCss(
      { bottom: edge({ style: "none", sizeEighthPt: 0, spacePt: 8, widthPt: 0 }) },
      {},
      false,
    )!;
    expect(css.style.paddingBottom).toBeCloseTo(8 * PX_PER_PT, 6);
    expect(css.bottomPx).toBeCloseTo(8 * PX_PER_PT, 6);
    expect(css.style.backgroundImage).toBeUndefined();
  });

  it("左右边框画在文字区外面：外边距向外让出 space + 线宽，再用内边距补回来", () => {
    const css = paragraphBorderCss(
      { left: edge({ spacePt: 4 }), right: edge({ spacePt: 4, color: "FF0000" }) },
      { marginLeft: "28px", marginRight: "14px" },
      false,
    )!;
    const pad = 4.5 * PX_PER_PT;
    expect(css.style.paddingLeft).toBeCloseTo(pad, 6);
    expect(css.style.paddingRight).toBeCloseTo(pad, 6);
    expect(css.marginLeft).toBe(`calc(28px - 0px - ${pad}px)`);
    expect(css.marginRight).toBe(`calc(14px - ${pad}px)`);
    expect(css.style.paddingTop).toBeUndefined();
    expect(css.style.backgroundSize).toBe("1px 100%, 1px 100%");
    expect(css.style.backgroundPosition).toBe("0px 0, calc(100% - 0px) 0");
    expect(String(css.style.backgroundImage)).toContain("#FF0000");
  });

  it("悬挂缩进：边框盒的左缘让到伸出去的首行外面", () => {
    const css = paragraphBorderCss(
      { left: edge({ spacePt: 4 }) },
      { marginLeft: "40px", hanging: "20px" },
      false,
    )!;
    const pad = 4.5 * PX_PER_PT;
    expect(css.style.paddingLeft).toBe(`calc(20px + ${pad}px)`);
    expect(css.marginLeft).toBe(`calc(40px - 20px - ${pad}px)`);
  });

  it("组内的段落：平时不画上边框，排到页首时改画组的上边框，并把多出的高度告诉分页", () => {
    const borders = { pageTop: edge({ sizeEighthPt: 12, spacePt: 6, widthPt: 1.5 }) };
    const inFlow = paragraphBorderCss(borders, {}, false)!;
    expect(inFlow.style.paddingTop).toBeUndefined();
    expect(inFlow.style.backgroundImage).toBeUndefined();
    expect(inFlow.growPx).toBeCloseTo(7.5 * PX_PER_PT, 6);
    expect(borderBoxAttr(inFlow)).toBe(`${inFlow.growPx} 0`);
    const atTop = paragraphBorderCss(borders, {}, true)!;
    expect(atTop.style.paddingTop).toBeCloseTo(7.5 * PX_PER_PT, 6);
    expect(atTop.style.backgroundSize).toBe("100% 2px");
  });

  it("组内带 between 的段：上方留组上边框的 space，排到页首时只多出线高", () => {
    const top = edge();
    const css = paragraphBorderCss({ pageTop: top, padTopPt: 1, bottom: edge() }, {}, false)!;
    expect(css.style.paddingTop).toBeCloseTo(PX_PER_PT, 6);
    expect(css.growPx).toBeCloseTo(0.5 * PX_PER_PT, 6);
    expect(css.bottomPx).toBeCloseTo(1.5 * PX_PER_PT, 6);
  });

  it("双线类在线高范围的内外两侧各画一条；虚线 / 点线用重复渐变", () => {
    const double = paragraphBorderCss(
      { bottom: edge({ style: "double", sizeEighthPt: 12, spacePt: 1, widthPt: 4.5 }) },
      {},
      false,
    )!;
    // 线高 4.5 磅 = 6px：两条 2px 的线，中间空 2px。
    expect(double.style.backgroundSize).toBe("100% 2px, 100% 2px");
    expect(double.style.backgroundPosition).toBe("0 calc(100% - 0px), 0 calc(100% - 4px)");
    const dashed = paragraphBorderCss({ top: edge({ style: "dashed" }) }, {}, false)!;
    expect(String(dashed.style.backgroundImage)).toContain("repeating-linear-gradient(90deg");
    const dotted = paragraphBorderCss({ left: edge({ style: "dotted" }) }, {}, false)!;
    expect(String(dotted.style.backgroundImage)).toContain("repeating-linear-gradient(180deg");
  });

  it("borderBoxAttr：没有要告诉分页的不写", () => {
    expect(borderBoxAttr(null)).toBeUndefined();
    expect(borderBoxAttr(paragraphBorderCss({ left: edge() }, {}, false))).toBeUndefined();
    const bottom = paragraphBorderCss({ bottom: edge() }, {}, false)!;
    expect(borderBoxAttr(bottom)).toBe(`0 ${bottom.bottomPx}`);
  });
});
