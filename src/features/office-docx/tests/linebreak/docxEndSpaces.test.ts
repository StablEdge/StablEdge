import { describe, expect, it } from "vitest";

import { breakLines } from "../../linebreak/lineBreaker";
import { buildLineItems } from "../../linebreak/lineItems";
import { planLines } from "../../linebreak/linePlan";
import { charsOf, FLAGS, ITEM_FLAGS, SIZE } from "./__fixtures__/docxLineBreakerFixtures";

/** 每行最终占的宽度（含行尾空格；extras 是相对浏览器步进的增量）。 */
function lineWidths(text: string, width: number, keepEndSpaces: boolean, justified = false) {
  const items = buildLineItems(charsOf(text), ITEM_FLAGS);
  const flags = { ...FLAGS, justified };
  const starts = breakLines(items, [width], flags);
  const plans = planLines(items, starts, [width], flags, { distribute: false, keepEndSpaces });
  return plans.map((plan) =>
    plan.extras.reduce((sum, extra, k) => sum + items[plan.start + k]!.dom + extra, 0),
  );
}

describe("wordWrap=0：段末行尾空格占行宽（h3_trailing_space）", () => {
  it("没写 wordWrap：行尾空格压成 0 宽", () => {
    expect(lineWidths("中国    ", SIZE * 10, false)).toEqual([SIZE * 2]);
  });

  it("wordWrap=0：段末空格算进行宽，右对齐 / 居中跟着左移", () => {
    expect(lineWidths("中国    ", SIZE * 10, true)).toEqual([SIZE * 4]);
  });

  it("空格最多占满本行剩下的空", () => {
    expect(lineWidths("中国    ", SIZE * 3, true)).toEqual([SIZE * 3]);
  });

  it("只管段末行：折行处的空格照旧不占宽", () => {
    const [first, last] = lineWidths("中国中国 中国  ", SIZE * 4.5, true);
    expect(first).toBe(SIZE * 4);
    expect(last).toBe(SIZE * 3);
  });

  it("两端对齐的段落不受影响", () => {
    expect(lineWidths("中国    ", SIZE * 10, true, true)).toEqual([SIZE * 2]);
  });
});
