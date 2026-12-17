import { describe, expect, it } from "vitest";

import { wordArtVertical } from "../../ui/docxWordArtFit";

// 框高 100：WPS 实测（docx-hf-wm）字号 / 基线，模型残差在 3 以内。
describe("wordArtVertical", () => {
  it("拉丁大写：字号约等于框高，基线在框高 0.72 处", () => {
    const v = wordArtVertical(100, { top: 0.6348, bottom: 0.0029 }); // Calibri HHHH：WPS 字号 101.0、基线 72.3
    expect(v.emPx).toBeGreaterThan(98);
    expect(v.emPx).toBeLessThan(104);
    expect(v.baselinePx).toBeGreaterThan(70);
    expect(v.baselinePx).toBeLessThan(74);
  });

  it("汉字墨迹高，字号缩到框高的约 0.9", () => {
    const v = wordArtVertical(100, { top: 0.8203, bottom: 0.0977 }); // 宋体 中国中国：WPS 字号 89.6、基线 74.5
    expect(v.emPx).toBeGreaterThan(87);
    expect(v.emPx).toBeLessThan(92);
    expect(v.baselinePx).toBeGreaterThan(73);
    expect(v.baselinePx).toBeLessThan(77);
  });

  it("只有小写时字号放大到约 1.15 倍框高", () => {
    const v = wordArtVertical(100, { top: 0.4668, bottom: 0.0029 }); // Calibri xxxx：WPS 字号 115.4
    expect(v.emPx).toBeGreaterThan(112);
    expect(v.emPx).toBeLessThan(120);
  });

  it("量不到墨迹时按拉丁大写，结果与框高成比例", () => {
    const a = wordArtVertical(100, null);
    const b = wordArtVertical(200, null);
    expect(b.emPx).toBeCloseTo(a.emPx * 2, 6);
    expect(b.baselinePx).toBeCloseTo(a.baselinePx * 2, 6);
    expect(a.baselinePx).toBeLessThan(100);
  });

  it("trim 时墨迹上下贴满框高", () => {
    // 宋体 中国中国 + v-text-kern：WPS 字号 108.9、基线 89.4
    const v = wordArtVertical(100, { top: 0.8203, bottom: 0.0977 }, true);
    expect(v.emPx).toBeCloseTo(100 / 0.918, 3);
    expect(v.baselinePx).toBeCloseTo((100 * 0.8203) / 0.918, 3);
    // Calibri HHHH + trim：WPS 字号 156.8
    expect(wordArtVertical(100, { top: 0.6348, bottom: 0.0029 }, true).emPx).toBeGreaterThan(155);
  });

  it("trim 但墨迹量不出高度时退回普通铺法", () => {
    expect(wordArtVertical(100, { top: 0, bottom: 0 }, true)).toEqual(
      wordArtVertical(100, { top: 0, bottom: 0 }),
    );
  });
});
