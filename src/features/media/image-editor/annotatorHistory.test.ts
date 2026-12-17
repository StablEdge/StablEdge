import { describe, expect, it } from "vitest";
import { ANNOTATOR_HISTORY_LIMIT } from "./annotatorConstants";
import {
  canRedo,
  canUndo,
  changeCount,
  createAnnotatorHistory,
  recordChange,
  redoChange,
  undoChange,
} from "./annotatorHistory";

describe("annotatorHistory", () => {
  it("记录后可撤销、可重做", () => {
    let h = createAnnotatorHistory(1);
    h = recordChange(h, 2);
    h = recordChange(h, 3);
    expect(changeCount(h)).toBe(2);
    h = undoChange(h);
    expect(h.present).toBe(2);
    expect(canRedo(h)).toBe(true);
    h = redoChange(h);
    expect(h.present).toBe(3);
    expect(canRedo(h)).toBe(false);
  });

  it("新改动清空重做栈", () => {
    let h = undoChange(recordChange(createAnnotatorHistory(1), 2));
    h = recordChange(h, 5);
    expect(h.future).toEqual([]);
    expect(redoChange(h)).toBe(h);
  });

  it("同一引用不记历史", () => {
    const h = createAnnotatorHistory(1);
    expect(recordChange(h, 1)).toBe(h);
  });

  it("空栈撤销 / 重做原样返回，按钮状态为不可用", () => {
    const h = createAnnotatorHistory(1);
    expect(undoChange(h)).toBe(h);
    expect(redoChange(h)).toBe(h);
    expect(canUndo(h)).toBe(false);
    expect(canRedo(h)).toBe(false);
  });

  it("撤回到原样时改动数为 0", () => {
    const h = undoChange(recordChange(createAnnotatorHistory(1), 2));
    expect(changeCount(h)).toBe(0);
  });

  it("超出上限丢掉最早的", () => {
    let h = createAnnotatorHistory(0);
    for (let i = 1; i <= ANNOTATOR_HISTORY_LIMIT + 5; i += 1) h = recordChange(h, i);
    expect(h.past).toHaveLength(ANNOTATOR_HISTORY_LIMIT);
    expect(h.past[0]).toBe(5);
  });

  it("重做时也受上限约束", () => {
    let h = createAnnotatorHistory(0);
    for (let i = 1; i <= ANNOTATOR_HISTORY_LIMIT; i += 1) h = recordChange(h, i);
    h = redoChange(undoChange(h));
    expect(h.past).toHaveLength(ANNOTATOR_HISTORY_LIMIT);
  });
});
