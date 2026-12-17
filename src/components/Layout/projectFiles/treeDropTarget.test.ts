import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TREE_DROP_EXPAND_DELAY_MS,
  clearTreeDropHover,
  noteTreeDropHover,
  subscribeTreeDropHover,
} from "./treeDropTarget";

describe("noteTreeDropHover", () => {
  afterEach(() => {
    clearTreeDropHover();
    vi.useRealTimers();
  });

  it("停留满延迟后才通知应展开的目录", () => {
    vi.useFakeTimers();
    const seen: Array<string | null> = [];
    const stop = subscribeTreeDropHover((dir) => seen.push(dir));
    noteTreeDropHover("/home/wna/src");
    vi.advanceTimersByTime(TREE_DROP_EXPAND_DELAY_MS - 1);
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(["/home/wna/src"]);
    stop();
  });

  it("换目录会重新计时，不会展开一扫而过的文件夹", () => {
    vi.useFakeTimers();
    const seen: Array<string | null> = [];
    const stop = subscribeTreeDropHover((dir) => seen.push(dir));
    noteTreeDropHover("/a");
    vi.advanceTimersByTime(TREE_DROP_EXPAND_DELAY_MS - 100);
    noteTreeDropHover("/b");
    vi.advanceTimersByTime(TREE_DROP_EXPAND_DELAY_MS - 100);
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(100);
    expect(seen).toEqual(["/b"]);
    stop();
  });

  it("离开时取消待展开", () => {
    vi.useFakeTimers();
    const seen: Array<string | null> = [];
    const stop = subscribeTreeDropHover((dir) => seen.push(dir));
    noteTreeDropHover("/a");
    vi.advanceTimersByTime(TREE_DROP_EXPAND_DELAY_MS - 100);
    noteTreeDropHover(null);
    vi.advanceTimersByTime(TREE_DROP_EXPAND_DELAY_MS);
    expect(seen).toEqual([null]);
    stop();
  });
});
