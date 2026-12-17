import { describe, expect, it, vi } from "vitest";
import type { XlsxEditResult } from "../../../generated/commands";
import { rangeValuesOp, type XlsxEditOp } from "./editOps";
import { newStep } from "./undoStack";
import { XlsxEditHistory, type XlsxEditRunner } from "./xlsxEditHistory";

const set = (value: string) => rangeValuesOp("1", { r0: 0, c0: 0, r1: 0, c1: 0 }, [[value]]);
const restore: XlsxEditOp = { kind: "xlsx_session_restore", snapshot: 1 };

/** 假 worker：一格的值，反向 op 是改之前的值。 */
function fakeRunner(start = "old") {
  let value = start;
  const runner: XlsxEditRunner & { run: ReturnType<typeof vi.fn> } = {
    run: vi.fn(async (ops: XlsxEditOp[]) => {
      const before = value;
      for (const op of ops) if (op.kind === "xlsx_set_range_values") value = op.values[0]![0]!;
      return { rev: 0, inverse: [set(before)] } as unknown as XlsxEditResult;
    }),
  };
  return { runner, value: () => value };
}

describe("XlsxEditHistory", () => {
  it("做一步记撤销和草稿；撤销回保存点草稿清空，重做又回来", async () => {
    const { runner, value } = fakeRunner();
    const history = new XlsxEditHistory(runner);
    await history.apply([set("new")]);
    expect(history.isDirty()).toBe(true);
    expect(history.replayOps()).toEqual([set("new")]);
    await history.undo();
    expect(value()).toBe("old");
    expect(history.isDirty()).toBe(false);
    expect(history.canRedo()).toBe(true);
    await history.redo();
    expect(value()).toBe("new");
    expect(history.replayOps()).toEqual([set("new")]);
  });

  it("连点两次撤销按顺序撤两步，不会取到同一步", async () => {
    const { runner, value } = fakeRunner("0");
    const history = new XlsxEditHistory(runner);
    await history.apply([set("1")]);
    await history.apply([set("2")]);
    await Promise.all([history.undo(), history.undo()]);
    expect(value()).toBe("0");
    expect(history.canUndo()).toBe(false);
  });

  it("worker 失败时什么都不记", async () => {
    const runner = { run: vi.fn().mockRejectedValue(new Error("boom")) };
    const history = new XlsxEditHistory(runner);
    await expect(history.apply([set("x")])).rejects.toThrow("boom");
    expect(history.isDirty()).toBe(false);
    expect(history.canUndo()).toBe(false);
  });

  it("保存后草稿清空；保存期间的新动作排在后面、不被清掉；保存后撤销记成反向 op", async () => {
    const { runner } = fakeRunner();
    const history = new XlsxEditHistory(runner);
    await history.apply([set("a")]);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const saving = history.save(async (ops) => {
      expect(ops).toEqual([set("a")]);
      await gate;
      return ops.length;
    });
    const later = history.apply([set("b")]);
    release();
    await expect(saving).resolves.toBe(1);
    await later;
    expect(history.replayOps()).toEqual([set("b")]);
    await history.undo();
    await history.undo();
    expect(history.replayOps()).toEqual([set("old")]);
  });

  it("撤销记不进草稿（带快照回滚）时不发 worker，清掉撤销历史", async () => {
    const runner = { run: vi.fn() };
    const history = new XlsxEditHistory(runner, {
      stack: { done: [newStep(1, [set("x")], [restore])], undone: [], savedDepth: null },
      log: [],
    });
    expect(await history.undo()).toBeNull();
    expect(runner.run).not.toHaveBeenCalled();
    expect(history.canUndo()).toBe(false);
  });

  it("订阅者在状态变化时收到通知", async () => {
    const { runner } = fakeRunner();
    const history = new XlsxEditHistory(runner);
    const listener = vi.fn();
    const off = history.subscribe(listener);
    await history.apply([set("x")]);
    off();
    await history.apply([set("y")]);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
