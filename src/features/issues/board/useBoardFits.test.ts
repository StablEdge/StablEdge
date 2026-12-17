import { describe, expect, it } from "vitest";
import { boardFits, boardMinWidth } from "./useBoardFits";

describe("boardFits", () => {
  it("五个栏目都取最小宽时需要的总宽 = 栏宽 + 间距 + 左右留白", () => {
    expect(boardMinWidth(5)).toBe(5 * 192 + 4 * 8 + 32);
    expect(boardMinWidth(0)).toBe(0);
  });

  it("页面比最小总宽窄就放不下（改用列表），够宽就照常看板", () => {
    const need = boardMinWidth(5);
    expect(boardFits(need - 1, 5)).toBe(false);
    expect(boardFits(need, 5)).toBe(true);
    expect(boardFits(2400, 5)).toBe(true);
  });

  it("宽度还没量到时按放得下处理，不先闪列表", () => {
    expect(boardFits(0, 5)).toBe(true);
  });
});
