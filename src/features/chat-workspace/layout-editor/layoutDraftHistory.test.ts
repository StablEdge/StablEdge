import { describe, expect, it } from "vitest";
import { LAYOUT_DRAFT_HISTORY_LIMIT } from "./constants";
import {
  checkpoint,
  commitChange,
  createHistory,
  redo,
  replacePresent,
  undo,
} from "./layoutDraftHistory";

describe("layoutDraftHistory", () => {
  it("提交改动后可撤销、可重做", () => {
    let history = createHistory(1);
    history = commitChange(history, 2);
    history = commitChange(history, 3);

    history = undo(history);
    expect(history.present).toBe(2);
    history = redo(history);
    expect(history.present).toBe(3);
  });

  it("新的改动会清空重做栈", () => {
    let history = commitChange(createHistory(1), 2);
    history = undo(history);
    history = commitChange(history, 5);
    expect(history.future).toEqual([]);
    expect(redo(history)).toBe(history);
  });

  it("值没变时不记历史", () => {
    const history = createHistory(1);
    expect(commitChange(history, 1)).toBe(history);
    expect(replacePresent(history, 1)).toBe(history);
  });

  it("连续操作：checkpoint 记一次，replacePresent 不记", () => {
    let history = checkpoint(createHistory(1));
    history = replacePresent(history, 2);
    history = replacePresent(history, 3);
    expect(history.past).toEqual([1]);
    expect(undo(history).present).toBe(1);
  });

  it("空栈撤销 / 重做原样返回", () => {
    const history = createHistory(1);
    expect(undo(history)).toBe(history);
    expect(redo(history)).toBe(history);
  });

  it("历史超出上限时丢掉最早的", () => {
    let history = createHistory(0);
    for (let i = 1; i <= LAYOUT_DRAFT_HISTORY_LIMIT + 5; i += 1) {
      history = commitChange(history, i);
    }
    expect(history.past).toHaveLength(LAYOUT_DRAFT_HISTORY_LIMIT);
    expect(history.past[0]).toBe(5);
  });
});
