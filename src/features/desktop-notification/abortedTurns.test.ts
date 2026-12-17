import { beforeEach, describe, expect, it } from "vitest";
import { lastTurnAborted, noteTurnEnded, resetAbortedTurns } from "./abortedTurns";

describe("最近一轮是否被中止", () => {
  beforeEach(() => {
    resetAbortedTurns();
  });

  it("没记过的对话不算中止", () => {
    expect(lastTurnAborted("t1")).toBe(false);
  });

  it("中止收尾后记下，只影响这个对话", () => {
    noteTurnEnded("t1", true);
    expect(lastTurnAborted("t1")).toBe(true);
    expect(lastTurnAborted("t2")).toBe(false);
  });

  it("之后的一轮正常收尾就改写回来", () => {
    noteTurnEnded("t1", true);
    noteTurnEnded("t1", false);
    expect(lastTurnAborted("t1")).toBe(false);
  });

  it("没有对话 id 时不记", () => {
    noteTurnEnded("", true);
    expect(lastTurnAborted("")).toBe(false);
  });

  it("重置后全部清空", () => {
    noteTurnEnded("t1", true);
    resetAbortedTurns();
    expect(lastTurnAborted("t1")).toBe(false);
  });
});
