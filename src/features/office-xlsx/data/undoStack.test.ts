import { describe, expect, it } from "vitest";
import { rangeValuesOp, type XlsxEditOp, type XlsxOfficeOp } from "./editOps";
import {
  EMPTY_UNDO_STACK,
  commitRedo,
  commitUndo,
  dropUndoHistory,
  isAtSavePoint,
  markSaved,
  newStep,
  peekRedo,
  peekUndo,
  pushStep,
} from "./undoStack";

const set = (value: string): XlsxOfficeOp =>
  rangeValuesOp("1", { r0: 0, c0: 0, r1: 0, c1: 0 }, [[value]]);
const restore: XlsxEditOp = { kind: "xlsx_session_restore", snapshot: 3 };
const step = (id: number, inverse: XlsxEditOp[] = [set(`old${id}`)]) =>
  newStep(id, [set(`v${id}`)], inverse);

describe("undoStack", () => {
  it("撤销 / 重做两段式提交，换上 worker 新给的 op", () => {
    let stack = pushStep(EMPTY_UNDO_STACK, step(1));
    expect(isAtSavePoint(stack)).toBe(false);
    stack = commitUndo(stack, 1, [set("redo1")]);
    expect(isAtSavePoint(stack)).toBe(true);
    expect(peekRedo(stack)?.forward).toEqual([set("redo1")]);
    expect(peekRedo(stack)?.ops).toEqual([set("v1")]);
    stack = commitRedo(stack, 1, [set("again")]);
    expect(peekUndo(stack)?.inverse).toEqual([set("again")]);
    expect(commitUndo(stack, 99, [])).toBe(stack);
  });

  it("新动作清空重做栈；保存点在重做栈里就作废", () => {
    let stack = markSaved(pushStep(pushStep(EMPTY_UNDO_STACK, step(1)), step(2)));
    stack = commitUndo(stack, 2, []);
    expect(isAtSavePoint(stack)).toBe(false);
    stack = pushStep(stack, step(3));
    expect(stack.undone).toEqual([]);
    expect(stack.savedDepth).toBeNull();
    expect(isAtSavePoint(commitUndo(stack, 3, []))).toBe(false);
  });

  it("超过上限丢最旧的，保存点跟着平移，被丢掉就回不去", () => {
    let stack = markSaved(pushStep(EMPTY_UNDO_STACK, step(1), 2));
    stack = pushStep(stack, step(2), 2);
    expect(stack.savedDepth).toBe(1);
    stack = pushStep(stack, step(3), 2);
    expect(stack.done.map((s) => s.id)).toEqual([2, 3]);
    expect(stack.savedDepth).toBe(0);
    stack = pushStep(stack, step(4), 2);
    expect(stack.savedDepth).toBeNull();
  });

  it("保存时带快照回滚的步成为屏障，之前的都不能再撤销", () => {
    let stack = pushStep(
      pushStep(pushStep(EMPTY_UNDO_STACK, step(1)), step(2, [restore])),
      step(3),
    );
    stack = markSaved(stack);
    expect(stack.done.map((s) => s.id)).toEqual([3]);
    expect(isAtSavePoint(stack)).toBe(true);
  });

  it("快照过期时清空历史，保存点只在正好已保存时保留", () => {
    const saved = markSaved(pushStep(EMPTY_UNDO_STACK, step(1)));
    expect(dropUndoHistory(saved).savedDepth).toBe(0);
    expect(dropUndoHistory(pushStep(saved, step(2))).savedDepth).toBeNull();
  });
});
