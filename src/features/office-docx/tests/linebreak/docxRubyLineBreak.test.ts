import { describe, expect, it } from "vitest";

import { canBreakBefore, registerGluedPositions } from "../../linebreak/chars";
import { breakLines } from "../../linebreak/lineBreaker";
import { buildLineItems } from "../../linebreak/lineItems";
import { charsOf, FLAGS, ITEM_FLAGS, SIZE } from "./__fixtures__/docxLineBreakerFixtures";

/** 注音 run（linebreak/rubyChars）整个不拆：第二个字起标 glue，断行只能落在注音 run 前后。 */
describe("注音不拆行", () => {
  it("登记过的位置前不断，别的字串不受影响", () => {
    const chars = ["あ", "鬼", "門", "い"];
    registerGluedPositions(chars, new Set([2]));
    expect(canBreakBefore(chars, 2, true)).toBe(false);
    expect(canBreakBefore(chars, 1, true)).toBe(true);
    expect(canBreakBefore(["あ", "鬼", "門", "い"], 2, true)).toBe(true);
  });

  it("行尾放不下整个注音 run 时整个挪到下一行", () => {
    const width = SIZE * 2.5;
    const plain = buildLineItems(charsOf("あ鬼門い"), ITEM_FLAGS);
    expect(breakLines(plain, [width], FLAGS)).toEqual([0, 2]);
    const chars = charsOf("あ鬼門い").map((c, index) => (index === 2 ? { ...c, glue: true } : c));
    const glued = buildLineItems(chars, ITEM_FLAGS);
    expect(glued[2]?.glue).toBe(true);
    // 「鬼門」整个挪到第 2 行（不在 2 处断开）；行宽 2.5 字，「い」再放不下，落到第 3 行。
    expect(breakLines(glued, [width], FLAGS)).toEqual([0, 1, 3]);
  });
});
